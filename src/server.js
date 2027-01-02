const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const QRCode = require('qrcode');

const { loadConfig, saveRuntimeConfig } = require('./config');
const {
  detectEnvironment,
  detectYargInstallations,
  inspectYargDir,
  installYargParty,
  launchYargProcess,
} = require('./setup');
const { createDb } = require('./db');
const { createLibrary } = require('./library');
const { searchEncore } = require('./sources/enchor');
const { searchRhythmVerse } = require('./sources/rhythmverse');
const { installChartFile } = require('./sources/downloader');
const { createQueueManager } = require('./queue');
const { createTunnelManager } = require('./tunnel');
const { createYargBridge } = require('./yargBridge');
const { createAccountsManager } = require('./accounts');
const { createDiscordManager } = require('./discord');
const { validateDisplayName, sanitizeDiscordDisplayName } = require('./profanity');
const leaderboards = require('./leaderboards');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
};

function indexIconsDir(index, iconsDir, jsonPath) {
  if (fs.existsSync(iconsDir)) {
    try {
      for (const f of fs.readdirSync(iconsDir)) {
        if (f.toLowerCase().endsWith('.png')) {
          const key = path.basename(f, path.extname(f)).toLowerCase();
          index.set(key, path.join(iconsDir, f));
        }
      }
    } catch {}
  }
  if (fs.existsSync(jsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const sources = Array.isArray(parsed?.sources) ? parsed.sources : [];
      for (const src of sources) {
        const iconName = String(src?.icon || '').trim();
        if (!iconName) continue;
        const pngPath = path.join(iconsDir, `${iconName}.png`);
        if (!fs.existsSync(pngPath)) continue;
        index.set(iconName.toLowerCase(), pngPath);
        if (Array.isArray(src.ids)) {
          for (const rawId of src.ids) {
            const idKey = String(rawId || '').trim().toLowerCase();
            if (idKey) index.set(idKey, pngPath);
          }
        }
      }
    } catch {}
  }
}

function buildSourceIconIndex(sourcesRoot, customIconsDir = null) {
  const index = new Map();
  if (sourcesRoot && fs.existsSync(sourcesRoot)) {
    for (const sub of ['base', 'extra']) {
      const subDir = path.join(sourcesRoot, sub);
      indexIconsDir(index, path.join(subDir, 'icons'), path.join(subDir, 'index.json'));
    }
  }
  if (customIconsDir && fs.existsSync(customIconsDir)) {
    indexIconsDir(index, customIconsDir, path.join(customIconsDir, 'index.json'));
  }
  return index;
}

function getLanIp() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const list of Object.values(nets)) {
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
        candidates.push(addr.address);
      }
    }
  }
  const preferred = candidates.find((ip) => ip.startsWith('192.168.') || ip.startsWith('10.'));
  return preferred || candidates[0] || '127.0.0.1';
}

function openBrowserUrl(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {}
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function streamBodyToTemp(req, destPath, maxBytes) {
  const contentLen = Number(req.headers['content-length'] || 0);
  if (contentLen > maxBytes) {
    throw Object.assign(new Error(`File exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`), { statusCode: 413 });
  }

  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > maxBytes) {
      req.destroy(Object.assign(new Error('Upload exceeds max size limit'), { statusCode: 413 }));
    }
  });

  const ws = fs.createWriteStream(destPath);
  try {
    await pipeline(req, ws);
  } catch (err) {
    try { fs.unlinkSync(destPath); } catch {}
    throw err;
  }

  if (received === 0) {
    try { fs.unlinkSync(destPath); } catch {}
    throw Object.assign(new Error('Empty upload body'), { statusCode: 400 });
  }

  return received;
}

function getClientIdentity(req) {
  const rawId = String(req.headers['x-client-id'] || '').trim().slice(0, 80);
  const fwd = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const clientIp = fwd || req.socket.remoteAddress || '';
  return { clientId: rawId, clientIp };
}

function startServer(overrideConfig = null, { autoOpen = false } = {}) {
  const config = overrideConfig || loadConfig();
  const db = createDb(config.dbPath);
  const library = createLibrary(config);
  const initialCount = library.rescan();
  const accountsMgr = createAccountsManager();
  const discordMgr = createDiscordManager({ config, db });
  const queue = createQueueManager({ config, db, library });
  const lanUrl = `http://${getLanIp()}:${config.port}`;
  function resolveSourcesDir(yargDir) {
    if (config.yargSourcesDir && fs.existsSync(config.yargSourcesDir)) return config.yargSourcesDir;
    if (yargDir) {
      const candidate = path.join(yargDir, 'YARG_Data', 'StreamingAssets', 'sources', 'OpenSource-master');
      if (fs.existsSync(candidate)) return candidate;
    }
    return '';
  }

  let sourceIconIndex = buildSourceIconIndex(resolveSourcesDir(config.yargDir), config.yargCustomIconsDir);
  function refreshSourceIcons() {
    sourceIconIndex = buildSourceIconIndex(resolveSourcesDir(config.yargDir), config.yargCustomIconsDir);
  }

  let setupInstallJob = {
    status: 'idle',
    percent: 0,
    step: '',
    logs: [],
    error: '',
    result: null,
    startedAt: 0,
    finishedAt: 0,
  };

  function buildQrMatrixPayload(url) {
    const targetUrl = url || queue.getPublicUrl() || lanUrl;
    const qr = QRCode.create(targetUrl, { errorCorrectionLevel: 'M' });
    const size = qr.modules.size;
    const data = qr.modules.data;
    let modules = '';
    for (let i = 0; i < data.length; i++) {
      modules += data[i] ? '1' : '0';
    }
    return {
      url: targetUrl,
      lanUrl,
      publicUrl: queue.getPublicUrl() || '',
      size,
      modules,
    };
  }

  let yargBridge = null;
  const albumArtCacheDir = path.join(config.dataDir, 'album-art-cache');
  fs.mkdirSync(albumArtCacheDir, { recursive: true });
  const albumArtMissing = new Map(); // hash -> timestamp
  const albumArtInflight = new Map(); // hash -> Promise<{status, buffer, contentType}>
  const ALBUM_ART_MISSING_TTL_MS = 10 * 60 * 1000;

  function safeArtCacheKey(hash) {
    const clean = String(hash || '').trim().toLowerCase();
    if (/^[a-f0-9]{16,128}$/.test(clean)) return clean;
    return crypto.createHash('sha256').update(clean).digest('hex');
  }
  let lastOnlineSig = accountsMgr.getOnlineSignature(db);
  let resolvingHashes = false;

  function syncPartyToYarg() {
    if (!yargBridge) return;
    try {
      lastOnlineSig = accountsMgr.getOnlineSignature(db);
      yargBridge.pushPartySyncSafe({
        qr: buildQrMatrixPayload(queue.getPublicUrl() || lanUrl),
        accounts: accountsMgr.getAccountsForYargSync(db),
      });
    } catch {}
  }

  function checkOnlinePresenceSync() {
    const nextSig = accountsMgr.getOnlineSignature(db);
    if (nextSig !== lastOnlineSig) {
      lastOnlineSig = nextSig;
      syncPartyToYarg();
    }
  }

  async function resolveRecentJobHashes() {
    if (resolvingHashes || !yargBridge || !yargBridge.getCachedState()?.connected) return;
    resolvingHashes = true;
    try {
      const jobs = db.getRecentUnresolvedDoneJobs(Date.now() - 24 * 60 * 60 * 1000);
      let updatedAny = false;
      for (const j of jobs) {
        try {
          const res = await yargBridge.findSong({
            path: j.output_path,
            title: j.title,
            artist: j.artist,
            charter: j.charter,
          });
          if (res?.found && res.song?.hash) {
            db.setJobYargHash(j.id, res.song.hash);
            updatedAny = true;
          }
        } catch {}
      }
      if (updatedAny) {
        queue.broadcastState();
      }
    } finally {
      resolvingHashes = false;
    }
  }

  const presenceTimer = setInterval(() => {
    checkOnlinePresenceSync();
  }, 10_000);
  presenceTimer.unref();

  yargBridge = createYargBridge({
    config,
    onStateChange() {
      queue.broadcastState();
    },
    onConnected() {
      syncPartyToYarg();
      resolveRecentJobHashes();
    },
    onRescanComplete() {
      albumArtMissing.clear();
      resolveRecentJobHashes();
    },
  });
  queue.setYargBridge(yargBridge);

  let bannerPrinted = false;
  let displayOpened = false;
  function printBanner(url) {
    const activeUrl = url || lanUrl;
    const setupUrl = `http://127.0.0.1:${config.port}/setup`;
    const displayUrl = `http://127.0.0.1:${config.port}/display`;
    const hostUrl = `http://127.0.0.1:${config.port}/host`;
    console.log('\n================================================================');
    console.log(config.needsSetup ? ' YARG Party Mode — First-Time Setup Required' : ' YARG Room Song Adder is LIVE');
    console.log('================================================================');
    if (config.needsSetup) {
      console.log(` Setup Wizard : ${setupUrl}`);
    }
    console.log(` Guest URL    : ${activeUrl}`);
    console.log(` Display/QR   : ${displayUrl}`);
    console.log(` Host Admin   : ${hostUrl}  (or ${activeUrl}/host)`);
    console.log(` Worker Token : ${config.workerToken}`);
    console.log(` Charts Dir   : ${config.chartsDir}`);
    console.log(` Downloaded   : ${config.downloadedChartsDir}`);
    console.log(` AI Charts    : ${config.aiChartsDir}`);
    console.log(` YARG Dir     : ${config.yargDir || '(not configured yet)'}`);
    console.log(` Local Songs  : ${library.getStats().count}`);
    console.log('================================================================\n');
    bannerPrinted = true;
    if (autoOpen && !displayOpened) {
      displayOpened = true;
      if (config.needsSetup) {
        openBrowserUrl(setupUrl);
      } else if (config.openDisplay) {
        openBrowserUrl(displayUrl);
        openBrowserUrl(hostUrl);
      }
    }
  }

  const tunnel = createTunnelManager({
    config,
    onUrl(url) {
      queue.setPublicUrl(url);
      syncPartyToYarg();
      printBanner(url);
    },
  });

  function isLocalLaptopRequest(req) {
    const fwd = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').trim();
    if (fwd) return false;
    const addr = String(req.socket?.remoteAddress || '');
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  }

  async function getRequesterIdentity(req) {
    const isLocalLaptop = isLocalLaptopRequest(req);
    const sess = accountsMgr.getSessionAccount(db, req);
    const { clientId, clientIp } = getClientIdentity(req);

    if (isLocalLaptop) {
      return {
        isLocalLaptop: true,
        isHost: true,
        isRegistered: Boolean(sess?.account),
        accountId: String(sess?.account?.id || '').trim().toLowerCase(),
        displayName: String(sess?.account?.display_name || '').trim(),
        ownerKey: sess?.account?.id ? `account:${String(sess.account.id).trim().toLowerCase()}` : 'host:laptop',
      };
    }

    if (sess?.account) {
      const accountId = String(sess.account.id || '').trim().toLowerCase();
      let st;
      try {
        st = await yargBridge.getState();
      } catch {
        st = yargBridge.getCachedState();
      }
      const players = st?.players || [];
      const isHost = players.some(
        (p) => p && p.isHost && String(p.accountId || '').trim().toLowerCase() === accountId
      );
      return {
        isLocalLaptop: false,
        isHost,
        isRegistered: true,
        accountId,
        displayName: String(sess.account.display_name || '').trim(),
        ownerKey: `account:${accountId}`,
      };
    }

    const ipHash = crypto.createHash('sha256').update(String(clientIp || 'unknown')).digest('hex').slice(0, 12);
    return {
      isLocalLaptop: false,
      isHost: false,
      isRegistered: false,
      accountId: '',
      displayName: '',
      ownerKey: clientId ? `guest:${clientId}` : `ip:${ipHash}`,
    };
  }

  async function isHostRequester(req) {
    const id = await getRequesterIdentity(req);
    return id.isHost;
  }

  function getHostDiscordWhitelist() {
    const set = new Set((config.hostDiscordIds || []).map((id) => String(id).trim()).filter(Boolean));
    try {
      const saved = JSON.parse(db.getSetting('host_discord_ids_json', '[]'));
      if (Array.isArray(saved)) {
        for (const id of saved) {
          const clean = String(id || '').trim();
          if (clean) set.add(clean);
        }
      }
    } catch {}
    return set;
  }

  function getHostAccessStatus(req) {
    const isLocal = isLocalLaptopRequest(req);
    const sess = accountsMgr.getSessionAccount(db, req, { touchWeb: false });
    const acct = sess?.account || null;
    const discordId = acct?.discord_id ? String(acct.discord_id).trim() : '';
    const isDiscord = Boolean(discordId);
    const whitelist = getHostDiscordWhitelist();
    const isWhitelisted = Boolean(isDiscord && whitelist.has(discordId));
    const allowed = Boolean(isLocal || isWhitelisted);
    return {
      allowed,
      isLocal,
      authenticated: Boolean(acct),
      isDiscord,
      isWhitelisted,
      discordId,
      displayName: acct?.display_name || '',
      avatarUrl: acct ? accountsMgr.getAvatarUrl(acct) : '',
      discordEnabled: discordMgr.isConfigured(),
    };
  }

  function requireBotOrHost(req) {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (token && (safeEqual(token, config.botApiToken) || safeEqual(token, config.workerToken))) {
      return true;
    }
    return getHostAccessStatus(req).allowed;
  }

  function requireWorker(req) {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    return safeEqual(token, config.workerToken);
  }

  function serveStatic(res, relPath) {
    const cleanRel = relPath.replace(/^\/+/, '');
    const fullPath = path.resolve(config.publicDir, cleanRel);
    if (!fullPath.startsWith(config.publicDir + path.sep) && fullPath !== config.publicDir) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    const ext = path.extname(fullPath).toLowerCase();
    const isImage = ['.png', '.svg', '.webp', '.jpg', '.jpeg', '.gif', '.ico'].includes(ext);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ['.html', '.js', '.css'].includes(ext)
        ? 'no-store'
        : isImage
          ? 'public, max-age=86400'
          : 'public, max-age=300',
    });
    fs.createReadStream(fullPath).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${config.port}`);
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    try {
      // Static pages & assets
      if (method === 'GET' && pathname === '/') return serveStatic(res, 'index.html');
      if (method === 'GET' && pathname === '/display') return serveStatic(res, 'display.html');
      if (method === 'GET' && pathname === '/host') return serveStatic(res, 'host.html');
      if (method === 'GET' && pathname === '/setup') return serveStatic(res, 'setup.html');
      if (method === 'GET' && ['/styles.css', '/app.js', '/display.js', '/host.js', '/setup.js'].includes(pathname)) {
        return serveStatic(res, pathname);
      }
      if (method === 'GET' && pathname.startsWith('/assets/')) {
        return serveStatic(res, pathname);
      }

      // ================= FIRST-RUN SETUP WIZARD API (LOCALHOST ONLY) =================
      if (pathname.startsWith('/api/setup/')) {
        if (!isLocalLaptopRequest(req)) {
          return sendJson(res, 403, { error: 'Setup wizard is only accessible from the local host PC (127.0.0.1).' });
        }
        if (method === 'POST' && req.headers['x-yarg-setup'] !== '1') {
          return sendJson(res, 403, { error: 'Missing required X-Yarg-Setup header.' });
        }

        if (method === 'GET' && pathname === '/api/setup/status') {
          const env = detectEnvironment({ config });
          const installs = detectYargInstallations({
            rootDir: config.rootDir,
            configuredYargDir: config.yargDir,
          });
          return sendJson(res, 200, {
            needsSetup: config.needsSetup,
            setupCompleted: config.setupCompleted,
            hasEnvFile: config.hasEnvFile,
            environment: env,
            installs,
            current: {
              yargDir: config.yargDir || '',
              yargInspection: inspectYargDir(config.yargDir),
              chartsDir: config.chartsDir,
              extraChartDirs: config.extraChartDirs || [],
              port: config.port,
              yargBridgePort: config.yargBridgePort,
              maxActiveAiPerDevice: config.maxActiveAiPerDevice,
              disableTunnel: config.disableTunnel,
              hasCloudflareTunnelToken: Boolean(config.cloudflareTunnelToken),
              publicUrlOverride: config.publicUrlOverride || '',
              hasDiscordClientId: Boolean(config.discordClientId),
              hasDiscordClientSecret: Boolean(config.discordClientSecret),
              discordClientId: config.discordClientId || '',
              discordRedirectUri: config.discordRedirectUri || '',
              hasDiscordWebhookUrl: Boolean(config.discordWebhookUrl),
              hostDiscordIds: config.hostDiscordIds || [],
              workerToken: config.workerToken,
              openDisplay: config.openDisplay,
              lanUrl,
              effectiveUrl: queue.getPublicUrl() || lanUrl,
            },
            installJob: setupInstallJob,
          });
        }

        if (method === 'POST' && pathname === '/api/setup/inspect-yarg') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, inspectYargDir(String(body.path || '').trim()));
        }

        if (method === 'GET' && pathname === '/api/setup/install-status') {
          return sendJson(res, 200, setupInstallJob);
        }

        if (method === 'POST' && pathname === '/api/setup/install-yarg') {
          if (setupInstallJob.status === 'running') {
            return sendJson(res, 409, { error: 'An installation is already in progress.' });
          }
          const body = await readJsonBody(req);
          const mode = String(body.mode || '').trim();
          if (!['clone', 'download', 'patch'].includes(mode)) {
            return sendJson(res, 400, { error: 'Mode must be clone, download, or patch.' });
          }
          const sourceYargDir = String(body.sourceYargDir || '').trim();
          const targetYargDir = String(body.targetYargDir || '').trim() || (mode === 'patch' ? sourceYargDir : path.join(config.rootDir, 'YARG'));
          const backupSaves = body.backupSaves !== false;

          setupInstallJob = {
            status: 'running',
            percent: 1,
            step: 'Starting installation...',
            logs: [`[${new Date().toLocaleTimeString()}] Mode: ${mode} -> ${targetYargDir}`],
            error: '',
            result: null,
            startedAt: Date.now(),
            finishedAt: 0,
          };

          setImmediate(async () => {
            try {
              const result = await installYargParty({
                mode,
                sourceYargDir,
                targetYargDir,
                backupSaves,
                config,
                onProgress({ percent, step, log }) {
                  setupInstallJob.percent = Math.max(0, Math.min(100, Number(percent) || 0));
                  if (step) setupInstallJob.step = step;
                  if (log) {
                    setupInstallJob.logs.push(`[${new Date().toLocaleTimeString()}] ${log}`);
                    if (setupInstallJob.logs.length > 150) {
                      setupInstallJob.logs.shift();
                    }
                  }
                },
              });
              config.yargDir = result.yargDir;
              config.yargSourcesDir = path.join(result.yargDir, 'YARG_Data', 'StreamingAssets', 'sources', 'OpenSource-master');
              refreshSourceIcons();
              setupInstallJob.status = 'done';
              setupInstallJob.percent = 100;
              setupInstallJob.step = 'YARG Party Mode is ready!';
              setupInstallJob.result = result;
              setupInstallJob.finishedAt = Date.now();
            } catch (err) {
              setupInstallJob.status = 'error';
              setupInstallJob.error = err?.message || String(err);
              setupInstallJob.step = 'Installation failed';
              setupInstallJob.logs.push(`[ERROR] ${setupInstallJob.error}`);
              setupInstallJob.finishedAt = Date.now();
            }
          });

          return sendJson(res, 202, { ok: true, job: setupInstallJob });
        }

        if (method === 'POST' && pathname === '/api/setup/config') {
          const body = await readJsonBody(req);
          const patch = { setupCompleted: true };
          let restartRequired = false;

          if (body.yargDir !== undefined) {
            const cleanYarg = String(body.yargDir || '').trim();
            patch.yargDir = cleanYarg ? path.resolve(cleanYarg) : '';
          }

          if (body.chartsDir !== undefined) {
            const cleanCharts = String(body.chartsDir || '').trim();
            if (!cleanCharts) {
              return sendJson(res, 400, { error: 'Main Charts folder cannot be empty.' });
            }
            patch.chartsDir = path.resolve(cleanCharts);
          }

          if (body.extraChartDirs !== undefined) {
            const arr = Array.isArray(body.extraChartDirs)
              ? body.extraChartDirs
              : String(body.extraChartDirs || '').split(/[;\r\n]+/);
            patch.extraChartDirs = arr.map((s) => String(s || '').trim()).filter(Boolean).map((p) => path.resolve(p));
          }

          if (body.maxActiveAiPerDevice !== undefined) {
            const n = Number(body.maxActiveAiPerDevice);
            if (!Number.isInteger(n) || n < 1 || n > 20) {
              return sendJson(res, 400, { error: 'Max active AI songs per device must be an integer between 1 and 20.' });
            }
            patch.maxActiveAiPerDevice = n;
          }

          if (body.tunnelMode !== undefined) {
            const mode = String(body.tunnelMode);
            if (!['quick', 'named', 'lan'].includes(mode)) {
              return sendJson(res, 400, { error: 'Invalid tunnel mode.' });
            }
            const nextDisable = mode === 'lan';
            if (nextDisable !== config.disableTunnel) restartRequired = true;
            patch.disableTunnel = nextDisable;
            if (mode !== 'named') {
              patch.cloudflareTunnelToken = '';
              patch.publicUrlOverride = '';
            }
          }

          if (body.cloudflareTunnelToken !== undefined && String(body.cloudflareTunnelToken).trim()) {
            patch.cloudflareTunnelToken = String(body.cloudflareTunnelToken).trim();
            restartRequired = true;
          }

          if (body.publicUrlOverride !== undefined) {
            const pub = String(body.publicUrlOverride || '').trim();
            if (pub) {
              try {
                const u = new URL(pub);
                if (!['http:', 'https:'].includes(u.protocol)) throw new Error('bad protocol');
              } catch {
                return sendJson(res, 400, { error: 'Public URL must start with https:// or http://' });
              }
            }
            patch.publicUrlOverride = pub;
            if (pub !== config.publicUrlOverride) restartRequired = true;
          }

          if (body.discordClientId !== undefined) {
            patch.discordClientId = String(body.discordClientId || '').trim();
          }
          if (body.discordClientSecret !== undefined && String(body.discordClientSecret).trim()) {
            patch.discordClientSecret = String(body.discordClientSecret).trim();
            restartRequired = true;
          }
          if (body.discordRedirectUri !== undefined) {
            const redir = String(body.discordRedirectUri || '').trim();
            if (redir) {
              try { new URL(redir); } catch { return sendJson(res, 400, { error: 'Discord Redirect URI must be a valid URL.' }); }
            }
            patch.discordRedirectUri = redir;
          }
          if (body.discordWebhookUrl !== undefined && String(body.discordWebhookUrl).trim()) {
            const wh = String(body.discordWebhookUrl).trim();
            if (!/^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\//i.test(wh)) {
              return sendJson(res, 400, { error: 'Discord Webhook URL must be a valid https://discord.com/api/webhooks/... URL.' });
            }
            patch.discordWebhookUrl = wh;
            restartRequired = true;
          }
          if (body.hostDiscordIds !== undefined) {
            const rawIds = Array.isArray(body.hostDiscordIds)
              ? body.hostDiscordIds
              : String(body.hostDiscordIds || '').split(/[,\s\r\n]+/);
            const cleanIds = rawIds.map((s) => String(s || '').trim()).filter(Boolean);
            for (const id of cleanIds) {
              if (!/^\d{10,25}$/.test(id)) {
                return sendJson(res, 400, { error: `Invalid Discord User ID: ${id}` });
              }
            }
            patch.hostDiscordIds = cleanIds;
          }
          if (body.openDisplay !== undefined) {
            patch.openDisplay = Boolean(body.openDisplay);
          }

          saveRuntimeConfig(config.dataDir, patch);

          // Apply safe live updates immediately
          config.setupCompleted = true;
          config.needsSetup = false;
          if (patch.yargDir !== undefined) {
            config.yargDir = patch.yargDir;
            config.yargSourcesDir = patch.yargDir
              ? path.join(patch.yargDir, 'YARG_Data', 'StreamingAssets', 'sources', 'OpenSource-master')
              : '';
            refreshSourceIcons();
          }
          if (patch.chartsDir) {
            config.chartsDir = patch.chartsDir;
            config.downloadedChartsDir = path.join(config.chartsDir, 'Downloaded');
            config.aiChartsDir = path.join(config.chartsDir, 'autogenerated');
            fs.mkdirSync(config.chartsDir, { recursive: true });
            fs.mkdirSync(config.downloadedChartsDir, { recursive: true });
            fs.mkdirSync(config.aiChartsDir, { recursive: true });
          }
          if (patch.extraChartDirs !== undefined) {
            config.extraChartDirs = patch.extraChartDirs;
          }
          if (patch.maxActiveAiPerDevice !== undefined) {
            config.maxActiveAiPerDevice = patch.maxActiveAiPerDevice;
          }
          if (patch.hostDiscordIds !== undefined) {
            config.hostDiscordIds = patch.hostDiscordIds;
          }
          if (patch.openDisplay !== undefined) {
            config.openDisplay = patch.openDisplay;
          }

          const libraryCount = library.rescan();
          queue.broadcastState();
          return sendJson(res, 200, {
            ok: true,
            setupCompleted: true,
            restartRequired,
            libraryCount,
          });
        }

        if (method === 'POST' && pathname === '/api/setup/launch-yarg') {
          const body = await readJsonBody(req);
          const dir = String(body.yargDir || config.yargDir || '').trim();
          const resLaunch = launchYargProcess({
            yargDir: dir,
            port: config.port,
            bridgePort: config.yargBridgePort,
          });
          return sendJson(res, 200, resLaunch);
        }

        return sendJson(res, 404, { error: 'Unknown setup endpoint' });
      }

      const srcIconMatch = pathname.match(/^\/api\/source-icon\/([^/]+)$/);
      if (method === 'GET' && srcIconMatch) {
        let key = '';
        try { key = decodeURIComponent(srcIconMatch[1]).trim().toLowerCase(); } catch {}
        const iconPath = key ? sourceIconIndex.get(key) : null;
        if (!iconPath || !fs.existsSync(iconPath)) {
          res.writeHead(404);
          return res.end('Not Found');
        }
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'public, max-age=86400',
        });
        return fs.createReadStream(iconPath).pipe(res);
      }

      // Public status & QR
      if (method === 'GET' && pathname === '/api/status') {
        const sess = accountsMgr.getSessionAccount(db, req);
        if (sess?.account) checkOnlinePresenceSync();
        const snap = queue.getSnapshot();
        return sendJson(res, 200, {
          ...snap,
          activeEvent: db.getActiveEvent(),
          discordEnabled: discordMgr.isConfigured(),
          lanUrl,
          effectiveUrl: snap.publicUrl || lanUrl,
        });
      }

      if (method === 'GET' && pathname === '/api/events/list') {
        return sendJson(res, 200, {
          activeEvent: db.getActiveEvent(),
          events: db.listEvents(),
        });
      }

      if (method === 'GET' && pathname === '/api/avatars/' + '' ) {
        return sendJson(res, 404, { error: 'Avatar not found' });
      }
      const avatarMatch = pathname.match(/^\/api\/avatars\/([^/]+)$/);
      if (method === 'GET' && avatarMatch) {
        const acctId = decodeURIComponent(avatarMatch[1]);
        const acct = db.getAccountById(acctId);
        if (!acct || !acct.avatar_file) {
          res.writeHead(404);
          return res.end('Not Found');
        }
        const safeName = path.basename(acct.avatar_file);
        const fullPath = path.resolve(config.avatarsDir, safeName);
        if (!fullPath.startsWith(config.avatarsDir + path.sep) || !fs.existsSync(fullPath)) {
          res.writeHead(404);
          return res.end('Not Found');
        }
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'public, max-age=86400',
        });
        return fs.createReadStream(fullPath).pipe(res);
      }

      // ================= HOST ACCESS CHECK (PUBLIC) =================
      if (method === 'GET' && pathname === '/api/host/access') {
        return sendJson(res, 200, getHostAccessStatus(req));
      }

      if (method === 'GET' && pathname === '/api/qr.svg') {
        const targetUrl = queue.getPublicUrl() || lanUrl;
        const svg = await QRCode.toString(targetUrl, {
          type: 'svg',
          margin: 2,
          color: { dark: '#0b0e14', light: '#ffffff' },
        });
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        return res.end(svg);
      }

      if (method === 'GET' && pathname === '/api/qr.json') {
        return sendJson(res, 200, buildQrMatrixPayload(queue.getPublicUrl() || lanUrl));
      }

      // ================= PARTY ACCOUNTS & AUTH API =================
      if (method === 'GET' && pathname === '/api/auth/me') {
        const sess = accountsMgr.getSessionAccount(db, req);
        const access = getHostAccessStatus(req);
        if (!sess) {
          return sendJson(res, 200, {
            authenticated: false,
            discordEnabled: discordMgr.isConfigured(),
            hostAllowed: access.allowed,
          });
        }
        return sendJson(res, 200, {
          authenticated: true,
          discordEnabled: discordMgr.isConfigured(),
          hostAllowed: access.allowed,
          linkRequests: sess.account.discord_id ? db.getLinkRequestsForDiscordAccount(sess.account.id) : [],
          ...accountsMgr.buildAccountPayload(db, sess.account),
        });
      }

      if (method === 'GET' && pathname === '/api/auth/discord/start') {
        const returnTo = reqUrl.searchParams.get('returnTo') === '/host' ? '/host' : '/';
        const { authorizeUrl, stateCookie } = discordMgr.buildAuthStart({
          req,
          publicUrl: queue.getPublicUrl() || '',
          returnTo,
        });
        res.writeHead(302, {
          Location: authorizeUrl,
          'Set-Cookie': stateCookie,
          'Cache-Control': 'no-store',
        });
        return res.end();
      }

      if (method === 'GET' && pathname === '/api/auth/discord/callback') {
        const oauthError = reqUrl.searchParams.get('error');
        if (oauthError) {
          res.writeHead(302, {
            Location: `/?authError=${encodeURIComponent('Discord sign-in cancelled.')}`,
            'Set-Cookie': discordMgr.buildClearStateCookie(req),
          });
          return res.end();
        }
        try {
          const code = String(reqUrl.searchParams.get('code') || '');
          const state = String(reqUrl.searchParams.get('state') || '');
          const { discordUser, avatarFile, returnTo, clearStateCookie } = await discordMgr.handleCallback({ req, code, state });

          let account = db.getAccountByDiscordId(discordUser.id);
          if (account) {
            account = db.updateAccountDiscordMeta(account.id, {
              discordUsername: discordUser.username,
              discordAvatarHash: discordUser.avatar,
              avatarFile: avatarFile || account.avatar_file || '',
            });
          } else {
            const baseName = sanitizeDiscordDisplayName(discordUser.globalName || discordUser.username, 'Player');
            let finalName = baseName;
            let key = accountsMgr.toUsernameKey(finalName);
            let suffix = 2;
            while (db.getAccountByUsernameKey(key)) {
              const tail = ` ${suffix++}`;
              finalName = `${baseName.slice(0, 24 - tail.length).trim()}${tail}`;
              key = accountsMgr.toUsernameKey(finalName);
            }
            account = db.createDiscordAccount({
              id: crypto.randomUUID(),
              displayName: finalName,
              usernameKey: key,
              prefs: accountsMgr.defaultPrefs(),
              discordId: discordUser.id,
              discordUsername: discordUser.username,
              discordAvatarHash: discordUser.avatar,
              avatarFile,
            });
          }

          const sess = accountsMgr.createSessionForAccount(db, account.id);
          accountsMgr.touchWebPresence(account.id);
          syncPartyToYarg();

          const sessionCookie = accountsMgr.buildSessionCookie(sess.token, accountsMgr.isRequestHttps(req));
          const redirectTarget = returnTo === '/host' ? '/host' : '/?tab=account';
          res.writeHead(302, {
            Location: redirectTarget,
            'Set-Cookie': [clearStateCookie, sessionCookie],
            'Cache-Control': 'no-store',
          });
          return res.end();
        } catch (err) {
          res.writeHead(302, {
            Location: `/?authError=${encodeURIComponent(err?.message || 'Discord sign-in failed.')}`,
            'Set-Cookie': discordMgr.buildClearStateCookie(req),
          });
          return res.end();
        }
      }

      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const nameCheck = validateDisplayName(body.displayName || body.username);
        if (!nameCheck.ok) {
          return sendJson(res, 400, { error: nameCheck.error });
        }
        const displayName = nameCheck.cleaned;
        const password = String(body.password || '');
        const usernameKey = accountsMgr.toUsernameKey(displayName);
        if (password.length < 3) {
          return sendJson(res, 400, { error: 'Password must be at least 3 characters.' });
        }
        if (db.getAccountByUsernameKey(usernameKey)) {
          return sendJson(res, 409, { error: 'An account with that display name already exists. Try signing in!' });
        }

        const account = db.createAccount({
          id: crypto.randomUUID(),
          displayName,
          usernameKey,
          passwordHash: accountsMgr.hashPassword(password),
          prefs: accountsMgr.defaultPrefs(),
        });
        const sess = accountsMgr.createSessionForAccount(db, account.id);
        accountsMgr.touchWebPresence(account.id);
        syncPartyToYarg();

        const payload = JSON.stringify({
          ok: true,
          authenticated: true,
          discordEnabled: discordMgr.isConfigured(),
          hostAllowed: getHostAccessStatus(req).allowed,
          ...accountsMgr.buildAccountPayload(db, account),
        });
        res.writeHead(201, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Set-Cookie': accountsMgr.buildSessionCookie(sess.token, accountsMgr.isRequestHttps(req)),
        });
        return res.end(payload);
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const displayName = accountsMgr.normalizeDisplayName(body.displayName || body.username);
        const password = String(body.password || '');
        const usernameKey = accountsMgr.toUsernameKey(displayName);

        const account = db.getAccountByUsernameKey(usernameKey);
        if (!account || !accountsMgr.verifyPassword(password, account.password_hash)) {
          return sendJson(res, 401, { error: 'Invalid display name or password.' });
        }

        db.touchAccountActive(account.id);
        const sess = accountsMgr.createSessionForAccount(db, account.id);
        accountsMgr.touchWebPresence(account.id);
        const refreshed = db.getAccountById(account.id);
        syncPartyToYarg();

        const payload = JSON.stringify({
          ok: true,
          authenticated: true,
          ...accountsMgr.buildAccountPayload(db, refreshed),
        });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Set-Cookie': accountsMgr.buildSessionCookie(sess.token, accountsMgr.isRequestHttps(req)),
        });
        return res.end(payload);
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const sess = accountsMgr.getSessionAccount(db, req, { touchWeb: false });
        const cookies = accountsMgr.parseCookies(req);
        const token = cookies[accountsMgr.SESSION_COOKIE];
        if (sess?.account) {
          accountsMgr.clearWebPresence(sess.account.id, { force: true });
        }
        if (token) {
          db.deleteSession(accountsMgr.hashSessionToken(token));
        }
        syncPartyToYarg();
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Set-Cookie': accountsMgr.buildClearSessionCookie(accountsMgr.isRequestHttps(req)),
        });
        return res.end(JSON.stringify({ ok: true }));
      }

      if (method === 'POST' && pathname === '/api/auth/heartbeat') {
        const sess = accountsMgr.getSessionAccount(db, req, { touchWeb: true });
        if (sess?.account) checkOnlinePresenceSync();
        return sendJson(res, 200, { ok: true, authenticated: Boolean(sess?.account) });
      }

      if (method === 'POST' && pathname === '/api/auth/away') {
        const sess = accountsMgr.getSessionAccount(db, req, { touchWeb: false });
        if (sess?.account) {
          accountsMgr.clearWebPresence(sess.account.id, { force: false });
          checkOnlinePresenceSync();
        }
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'PUT' && pathname === '/api/account/prefs') {
        const sess = accountsMgr.getSessionAccount(db, req);
        if (!sess) {
          return sendJson(res, 401, { error: 'Sign in first to save preferences.' });
        }
        const body = await readJsonBody(req);
        const merged = accountsMgr.normalizePrefs(body.prefs || body, sess.account.prefs);
        const updated = db.updateAccountPrefs(sess.account.id, merged);
        accountsMgr.markActiveTonight(sess.account.id);
        syncPartyToYarg();
        return sendJson(res, 200, { ok: true, account: accountsMgr.sanitizeAccount(updated) });
      }

      if (method === 'PUT' && pathname === '/api/account/profile') {
        const sess = accountsMgr.getSessionAccount(db, req);
        if (!sess) {
          return sendJson(res, 401, { error: 'Sign in first.' });
        }
        const body = await readJsonBody(req);
        let nextDisplayName = '';
        let nextUsernameKey = '';
        let nextPasswordHash = '';

        if (body.displayName !== undefined) {
          const nameCheck = validateDisplayName(body.displayName);
          if (!nameCheck.ok) {
            return sendJson(res, 400, { error: nameCheck.error });
          }
          const cleaned = nameCheck.cleaned;
          const key = accountsMgr.toUsernameKey(cleaned);
          const existing = db.getAccountByUsernameKey(key);
          if (existing && existing.id !== sess.account.id) {
            return sendJson(res, 409, { error: 'That display name is already taken.' });
          }
          nextDisplayName = cleaned;
          nextUsernameKey = key;
        }

        if (body.discordSnipePings !== undefined) {
          db.updateAccountSnipePings(sess.account.id, Boolean(body.discordSnipePings));
        }

        if (body.newPassword !== undefined && String(body.newPassword) !== '') {
          if (!sess.account.password_hash) {
            return sendJson(res, 400, { error: 'Password changes are only for local password accounts.' });
          }
          const curPw = String(body.currentPassword || '');
          const newPw = String(body.newPassword || '');
          if (!accountsMgr.verifyPassword(curPw, sess.account.password_hash)) {
            return sendJson(res, 403, { error: 'Current password is incorrect.' });
          }
          if (newPw.length < 3) {
            return sendJson(res, 400, { error: 'New password must be at least 3 characters.' });
          }
          nextPasswordHash = accountsMgr.hashPassword(newPw);
        }

        let updated = db.updateAccountProfile(sess.account.id, {
          displayName: nextDisplayName,
          usernameKey: nextUsernameKey,
          passwordHash: nextPasswordHash,
        });
        if (!updated) updated = db.getAccountById(sess.account.id);
        accountsMgr.markActiveTonight(sess.account.id);
        syncPartyToYarg();
        return sendJson(res, 200, { ok: true, account: accountsMgr.sanitizeAccount(updated) });
      }

      if (method === 'GET' && pathname === '/api/account/link-candidates') {
        const sess = accountsMgr.getSessionAccount(db, req);
        if (!sess) return sendJson(res, 401, { error: 'Sign in first.' });
        if (!sess.account.discord_id) {
          return sendJson(res, 400, { error: 'Only Discord-signed-in accounts can request linking a local profile.' });
        }
        return sendJson(res, 200, {
          candidates: db.getLocalAccountsWithCounts(),
          requests: db.getLinkRequestsForDiscordAccount(sess.account.id),
        });
      }

      if (method === 'POST' && pathname === '/api/account/link-request') {
        const sess = accountsMgr.getSessionAccount(db, req);
        if (!sess) return sendJson(res, 401, { error: 'Sign in first.' });
        if (!sess.account.discord_id) {
          return sendJson(res, 400, { error: 'Sign in with Discord first to request a profile link.' });
        }
        const body = await readJsonBody(req);
        const localAccountId = String(body.localAccountId || '').trim();
        const localAcct = db.getAccountById(localAccountId);
        if (!localAcct || localAcct.id === sess.account.id || localAcct.discord_id) {
          return sendJson(res, 400, { error: 'Select a valid unlinked local profile.' });
        }
        const request = db.createLinkRequest({
          id: crypto.randomUUID(),
          discordAccountId: sess.account.id,
          localAccountId: localAcct.id,
        });
        return sendJson(res, 201, {
          ok: true,
          request,
          requests: db.getLinkRequestsForDiscordAccount(sess.account.id),
        });
      }

      if (method === 'GET' && pathname === '/api/account/scores') {
        const sess = accountsMgr.getSessionAccount(db, req);
        if (!sess) {
          return sendJson(res, 401, { error: 'Sign in first.' });
        }
        const payload = accountsMgr.buildAccountPayload(db, sess.account);
        return sendJson(res, 200, {
          stats: payload.stats,
          recentScores: payload.recentScores,
          personalBests: payload.personalBests,
        });
      }

      if (method === 'GET' && pathname === '/api/accounts/sync') {
        return sendJson(res, 200, { accounts: accountsMgr.getAccountsForYargSync(db) });
      }

      if (method === 'POST' && pathname === '/api/accounts/prefs/sync') {
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const family = String(body.family || '').trim();
        const validFamilies = ['guitar', 'sixFret', 'drums', 'vocals', 'keys'];
        if (!accountId || !validFamilies.includes(family) || !body.prefs || typeof body.prefs !== 'object') {
          return sendJson(res, 400, { error: 'Invalid accountId, family, or prefs payload.' });
        }
        const existing = db.getAccountById(accountId);
        if (!existing) {
          return sendJson(res, 404, { error: 'Account not found.' });
        }
        const merged = accountsMgr.normalizePrefs({ [family]: body.prefs }, existing.prefs);
        const updated = db.updateAccountPrefs(existing.id, merged);
        accountsMgr.markActiveTonight(existing.id);
        syncPartyToYarg();
        return sendJson(res, 200, { ok: true, accountId: updated.id, family, prefs: merged[family] });
      }

      if (method === 'POST' && pathname === '/api/accounts/scores') {
        const body = await readJsonBody(req);
        const result = leaderboards.processSubmittedScores({
          db,
          accountsMgr,
          discordMgr,
          yargBridge,
          queue,
          body,
        });
        if (result.saved > 0) {
          syncPartyToYarg();
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      // ================= LEADERBOARDS API =================
      if (method === 'GET' && pathname === '/api/leaderboards/overall') {
        const instrument = String(reqUrl.searchParams.get('instrument') || 'FiveFretGuitar').trim();
        const difficulty = String(reqUrl.searchParams.get('difficulty') || 'Expert').trim();
        const eventId = String(reqUrl.searchParams.get('eventId') || '').trim() || null;
        return sendJson(res, 200, leaderboards.getOverallLeaderboard({
          db,
          accountsMgr,
          instrument,
          difficulty,
          eventId,
          topN: 3,
          minSongs: 3,
        }));
      }

      if (method === 'GET' && pathname === '/api/leaderboards/songs') {
        const eventId = String(reqUrl.searchParams.get('eventId') || '').trim() || null;
        const q = String(reqUrl.searchParams.get('q') || '').trim();
        const instrument = String(reqUrl.searchParams.get('instrument') || '').trim();
        const difficulty = String(reqUrl.searchParams.get('difficulty') || '').trim();
        const limit = Number(reqUrl.searchParams.get('limit') || 80);
        return sendJson(res, 200, {
          songs: leaderboards.getSongsLeaderboardIndex({
            db,
            accountsMgr,
            eventId,
            q,
            instrument,
            difficulty,
            limit,
          }),
        });
      }

      if (method === 'GET' && pathname === '/api/leaderboards/song') {
        const songHash = String(reqUrl.searchParams.get('songHash') || '').trim();
        if (!songHash) return sendJson(res, 400, { error: 'songHash is required.' });
        const instrument = String(reqUrl.searchParams.get('instrument') || '').trim();
        const difficulty = String(reqUrl.searchParams.get('difficulty') || '').trim();
        const eventId = String(reqUrl.searchParams.get('eventId') || '').trim() || null;
        const includeUnranked = reqUrl.searchParams.get('includeUnranked') === 'true' || reqUrl.searchParams.get('includeUnranked') === '1';
        return sendJson(res, 200, leaderboards.getSongLeaderboard({
          db,
          accountsMgr,
          songHash,
          instrument,
          difficulty,
          eventId,
          includeUnranked,
        }));
      }

      if (method === 'GET' && pathname === '/api/leaderboards/feed') {
        const eventId = String(reqUrl.searchParams.get('eventId') || '').trim() || null;
        const limit = Number(reqUrl.searchParams.get('limit') || 30);
        return sendJson(res, 200, {
          items: leaderboards.getLiveFeed({ db, accountsMgr, eventId, limit }),
        });
      }

      // ================= EXTERNAL DISCORD BOT API =================
      if (pathname.startsWith('/api/discord/')) {
        if (!requireBotOrHost(req)) {
          return sendJson(res, 401, { error: 'Unauthorized: Bearer BOT_API_TOKEN or host access required.' });
        }
        if (method === 'GET' && pathname === '/api/discord/mappings') {
          return sendJson(res, 200, { mappings: db.getDiscordMappings() });
        }
        if (method === 'GET' && pathname === '/api/discord/snipes') {
          const eventId = String(reqUrl.searchParams.get('eventId') || '').trim() || null;
          const limit = Number(reqUrl.searchParams.get('limit') || 30);
          return sendJson(res, 200, { snipes: db.listSnipeEvents({ eventId, limit }) });
        }
        if (method === 'GET' && pathname === '/api/discord/recap') {
          const eventId = String(reqUrl.searchParams.get('eventId') || '').trim() || null;
          return sendJson(res, 200, leaderboards.buildEventRecap({ db, accountsMgr, eventId }));
        }
        return sendJson(res, 404, { error: 'Unknown Discord API route' });
      }

      if (method === 'GET' && pathname === '/api/events') {
        const sess = accountsMgr.getSessionAccount(db, req);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        if (sess?.account) {
          accountsMgr.attachSseAccount(res, sess.account.id);
          checkOnlinePresenceSync();
        }
        res.on('close', () => {
          const detachedId = accountsMgr.detachSseAccount(res);
          if (detachedId) {
            checkOnlinePresenceSync();
          }
        });
        queue.addSseClient(res);
        return;
      }

      if (method === 'GET' && pathname === '/api/queue') {
        return sendJson(res, 200, queue.getSnapshot());
      }

      // Search across Local, Encore, RhythmVerse
      if (method === 'GET' && pathname === '/api/search') {
        const q = String(reqUrl.searchParams.get('q') || '').trim();
        if (!q) {
          return sendJson(res, 200, { query: '', local: [], enchor: [], rhythmverse: [], errors: {} });
        }

        const local = library.searchLocal(q, 20);
        const [encRes, rvRes] = await Promise.allSettled([
          searchEncore(q, { timeoutMs: 8000, limit: 20 }),
          searchRhythmVerse(q, { timeoutMs: 8000, limit: 25 }),
        ]);

        const errors = {};
        const tagInstalled = (list) =>
          list.map((item) => ({
            ...item,
            alreadyInstalled: library.isInstalled(item.artist, item.title),
          }));

        let enchor = [];
        if (encRes.status === 'fulfilled') {
          enchor = tagInstalled(encRes.value);
        } else {
          errors.enchor = encRes.reason?.message || 'Chorus Encore unavailable';
        }

        let rhythmverse = [];
        if (rvRes.status === 'fulfilled') {
          rhythmverse = tagInstalled(rvRes.value);
        } else {
          errors.rhythmverse = rvRes.reason?.message || 'RhythmVerse unavailable';
        }

        return sendJson(res, 200, { query: q, local, enchor, rhythmverse, errors });
      }

      // ================= YARG CLONE LIVE BRIDGE API =================
      if (pathname.startsWith('/api/yarg/')) {
        if (method === 'GET' && pathname === '/api/yarg/state') {
          const state = await yargBridge.getState();
          return sendJson(res, 200, state);
        }

        if (method === 'GET' && pathname === '/api/yarg/library') {
          const data = await yargBridge.searchLibrary({
            q: String(reqUrl.searchParams.get('q') || '').trim(),
            instrument: String(reqUrl.searchParams.get('instrument') || '').trim(),
            genre: String(reqUrl.searchParams.get('genre') || '').trim(),
            source: String(reqUrl.searchParams.get('source') || '').trim(),
            decade: String(reqUrl.searchParams.get('decade') || '').trim(),
            yearMin: String(reqUrl.searchParams.get('yearMin') || '').trim(),
            yearMax: String(reqUrl.searchParams.get('yearMax') || '').trim(),
            charter: String(reqUrl.searchParams.get('charter') || '').trim(),
            length: String(reqUrl.searchParams.get('length') || '').trim(),
            diffMin: String(reqUrl.searchParams.get('diffMin') || '').trim(),
            diffMax: String(reqUrl.searchParams.get('diffMax') || '').trim(),
            playlist: String(reqUrl.searchParams.get('playlist') || '').trim(),
            format: String(reqUrl.searchParams.get('format') || '').trim(),
            fullBand: String(reqUrl.searchParams.get('fullBand') || '').trim(),
            sort: String(reqUrl.searchParams.get('sort') || '').trim(),
            order: String(reqUrl.searchParams.get('order') || '').trim(),
            seed: String(reqUrl.searchParams.get('seed') || '').trim(),
            limit: reqUrl.searchParams.get('limit') || '50',
            offset: reqUrl.searchParams.get('offset') || '0',
          });
          return sendJson(res, 200, data);
        }

        if (method === 'GET' && pathname === '/api/yarg/library/facets') {
          const data = await yargBridge.getLibraryFacets();
          return sendJson(res, 200, data);
        }

        if (method === 'GET' && pathname === '/api/yarg/album-art') {
          const hash = String(reqUrl.searchParams.get('hash') || '').trim();
          if (!hash) {
            res.writeHead(400);
            return res.end('Missing hash');
          }
          const cacheKey = safeArtCacheKey(hash);
          const cachePath = path.join(albumArtCacheDir, `${cacheKey}.jpg`);
          if (fs.existsSync(cachePath)) {
            res.writeHead(200, {
              'Content-Type': 'image/jpeg',
              'Cache-Control': 'public, max-age=604800, immutable',
            });
            return fs.createReadStream(cachePath).pipe(res);
          }

          const missingAt = albumArtMissing.get(cacheKey);
          if (missingAt && (Date.now() - missingAt) < ALBUM_ART_MISSING_TTL_MS) {
            res.writeHead(404, { 'Cache-Control': 'public, max-age=300' });
            return res.end('No album art');
          }

          let pending = albumArtInflight.get(cacheKey);
          if (!pending) {
            pending = yargBridge.fetchAlbumArt(hash).then((result) => {
              if (result.status === 200 && result.buffer && result.buffer.length > 0) {
                try {
                  const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
                  fs.writeFileSync(tmpPath, result.buffer);
                  fs.renameSync(tmpPath, cachePath);
                } catch {}
                albumArtMissing.delete(cacheKey);
              } else if (result.status === 404) {
                if (albumArtMissing.size > 5000) albumArtMissing.clear();
                albumArtMissing.set(cacheKey, Date.now());
              }
              return result;
            }).finally(() => {
              albumArtInflight.delete(cacheKey);
            });
            albumArtInflight.set(cacheKey, pending);
          }

          const artRes = await pending;
          if (artRes.status === 200 && artRes.buffer && artRes.buffer.length > 0) {
            res.writeHead(200, {
              'Content-Type': artRes.contentType || 'image/jpeg',
              'Cache-Control': 'public, max-age=604800, immutable',
              'Content-Length': artRes.buffer.length,
            });
            return res.end(artRes.buffer);
          }
          if (artRes.status === 404) {
            res.writeHead(404, { 'Cache-Control': 'public, max-age=300' });
            return res.end('No album art');
          }
          res.writeHead(artRes.status || 503, { 'Cache-Control': 'no-store' });
          return res.end('Album art unavailable');
        }

        if (method === 'POST' && pathname === '/api/yarg/setlist/add') {
          const body = await readJsonBody(req);
          const id = await getRequesterIdentity(req);
          const st = await yargBridge.getState();
          const setlist = st?.setlist || [];
          const reqHash = String(body.hash || '').trim().toLowerCase();
          const alreadyInSetlist = reqHash && setlist.some((s) => String(s.hash || '').trim().toLowerCase() === reqHash);

          if (!id.isHost && !alreadyInSetlist) {
            const limit = id.isRegistered ? 4 : 2;
            const currentCount = setlist.filter((s) => s.ownerKey && s.ownerKey === id.ownerKey).length;
            if (currentCount >= limit) {
              const msg = id.isRegistered
                ? `Limit reached: registered users can have at most ${limit} songs in the setlist at once.`
                : `Guest limit reached: you can have at most ${limit} songs in the setlist at once. Sign in to raise your limit to 4!`;
              return sendJson(res, 403, { error: msg, limit, count: currentCount });
            }
          }

          const requestedBy = String(id.displayName || body.requestedBy || '').trim();
          const data = await yargBridge.addToSetlist({
            hash: body.hash,
            requestedBy,
            ownerKey: id.ownerKey,
          });
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/setlist/remove') {
          const body = await readJsonBody(req);
          const id = await getRequesterIdentity(req);
          if (!id.isHost) {
            const st = await yargBridge.getState();
            const reqHash = String(body.hash || '').trim().toLowerCase();
            const target = (st?.setlist || []).find((s) => String(s.hash || '').trim().toLowerCase() === reqHash);
            if (!target || !target.ownerKey || target.ownerKey !== id.ownerKey) {
              return sendJson(res, 403, { error: 'Only the current YARG Host can remove other people\'s songs from the setlist.' });
            }
          }
          const data = await yargBridge.removeFromSetlist(body);
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/setlist/move') {
          if (!(await isHostRequester(req))) {
            return sendJson(res, 403, { error: 'Only the current YARG Host can reorder the setlist.' });
          }
          const body = await readJsonBody(req);
          const data = await yargBridge.moveInSetlist(body);
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/setlist/clear') {
          if (!(await isHostRequester(req))) {
            return sendJson(res, 403, { error: 'Only the current YARG Host can clear the setlist.' });
          }
          const data = await yargBridge.clearSetlist();
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/setlist/start') {
          if (!(await isHostRequester(req))) {
            return sendJson(res, 403, { error: 'Only the current YARG Host can start the setlist.' });
          }
          const body = await readJsonBody(req);
          const data = await yargBridge.startSetlist(body);
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        async function handleEnqueueHighlight(req, res, body, id) {
          const st = await yargBridge.getState();
          const hlQueue = st?.highlightQueue || [];
          const reqHash = String(body.hash || '').trim().toLowerCase();
          const alreadyQueued = reqHash && hlQueue.some((s) => String(s.hash || '').trim().toLowerCase() === reqHash);

          if (!id.isHost && !alreadyQueued) {
            const limit = id.isRegistered ? 8 : 4;
            const currentCount = hlQueue.filter((s) => s.ownerKey && s.ownerKey === id.ownerKey).length;
            if (currentCount >= limit) {
              const msg = id.isRegistered
                ? `Limit reached: registered users can have at most ${limit} highlight requests queued at once.`
                : `Guest limit reached: you can have at most ${limit} highlight requests queued at once. Sign in to raise your limit to 8!`;
              return sendJson(res, 403, { error: msg, limit, count: currentCount });
            }
          }

          const requestedBy = String(id.displayName || body.requestedBy || '').trim();
          const data = await yargBridge.enqueueHighlight({
            hash: body.hash,
            requestedBy,
            ownerKey: id.ownerKey,
          });
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/select') {
          const body = await readJsonBody(req);
          const mode = String(body.mode || 'highlight').toLowerCase();
          const id = await getRequesterIdentity(req);
          if (mode === 'play') {
            if (!id.isHost) {
              return sendJson(res, 403, { error: 'Only the current YARG Host can press Play from their phone.' });
            }
            const data = await yargBridge.selectSong(body);
            setImmediate(() => yargBridge.pollOnce());
            return sendJson(res, 200, data);
          }

          if (id.isHost) {
            const data = await yargBridge.selectSong({ ...body, mode: 'highlight' });
            setImmediate(() => yargBridge.pollOnce());
            return sendJson(res, 200, data);
          }

          return await handleEnqueueHighlight(req, res, body, id);
        }

        if (method === 'POST' && pathname === '/api/yarg/highlight/enqueue') {
          const body = await readJsonBody(req);
          const id = await getRequesterIdentity(req);
          return await handleEnqueueHighlight(req, res, body, id);
        }

        if (method === 'POST' && pathname === '/api/yarg/highlight/next') {
          if (!(await isHostRequester(req))) {
            return sendJson(res, 403, { error: 'Only the current YARG Host can jump to highlighted songs.' });
          }
          const data = await yargBridge.highlightNext();
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/highlight/remove') {
          if (!(await isHostRequester(req))) {
            return sendJson(res, 403, { error: 'Only the current YARG Host can remove highlight requests.' });
          }
          const body = await readJsonBody(req);
          const data = await yargBridge.removeHighlight(body);
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/highlight/clear') {
          if (!(await isHostRequester(req))) {
            return sendJson(res, 403, { error: 'Only the current YARG Host can clear highlight requests.' });
          }
          const data = await yargBridge.clearHighlights();
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'GET' && pathname === '/api/yarg/playlists') {
          const data = await yargBridge.getPlaylists();
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/playlists/create') {
          const body = await readJsonBody(req);
          if (body.fromSetlist && !(await isHostRequester(req))) {
            return sendJson(res, 403, { error: 'Only the current YARG Host can save the setlist as a playlist.' });
          }
          const data = await yargBridge.createPlaylist(body);
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/playlists/add') {
          const body = await readJsonBody(req);
          const data = await yargBridge.addSongToPlaylist(body);
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/playlists/remove') {
          const body = await readJsonBody(req);
          const data = await yargBridge.removeSongFromPlaylist(body);
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/playlists/delete') {
          const body = await readJsonBody(req);
          const data = await yargBridge.deletePlaylist(body);
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/playlists/load-to-setlist') {
          const body = await readJsonBody(req);
          const hostAllowed = await isHostRequester(req);
          if (body.start && !hostAllowed) {
            return sendJson(res, 403, { error: 'Only the current YARG Host can play a playlist.' });
          }
          if (body.replace !== false && !hostAllowed) {
            return sendJson(res, 403, { error: 'Only the current YARG Host can replace the setlist.' });
          }
          const data = await yargBridge.loadPlaylistToSetlist(body);
          setImmediate(() => yargBridge.pollOnce());
          return sendJson(res, 200, data);
        }

        if (method === 'GET' && pathname === '/api/yarg/find-song') {
          const data = await yargBridge.findSong({
            path: String(reqUrl.searchParams.get('path') || '').trim(),
            title: String(reqUrl.searchParams.get('title') || '').trim(),
            artist: String(reqUrl.searchParams.get('artist') || '').trim(),
            charter: String(reqUrl.searchParams.get('charter') || '').trim(),
          });
          return sendJson(res, 200, data);
        }

        if (method === 'POST' && pathname === '/api/yarg/rescan') {
          const body = await readJsonBody(req);
          library.rescan();
          albumArtMissing.clear();
          const data = await yargBridge.rescan({ quick: Boolean(body?.quick === true) });
          setTimeout(() => yargBridge.pollOnce(), 600).unref();
          return sendJson(res, 200, data);
        }

        return sendJson(res, 404, { error: 'Unknown YARG bridge route' });
      }

      // Queue online chart download
      if (method === 'POST' && pathname === '/api/jobs/download') {
        const body = await readJsonBody(req);
        const { clientId, clientIp } = getClientIdentity(req);
        const sess = accountsMgr.getSessionAccount(db, req);
        const result = queue.enqueueDownload({
          source: body.source || 'url',
          title: body.title,
          artist: body.artist,
          charter: body.charter,
          downloadUrl: body.downloadUrl,
          filename: body.filename,
          instruments: body.instruments,
          albumArt: body.albumArt,
          clientId,
          clientIp,
          requestedBy: body.requestedBy || sess?.account?.display_name || '',
        });
        return sendJson(res, result.deduplicated ? 200 : 201, result);
      }

      // Direct chart upload from guest phone (streamed to disk)
      if (method === 'POST' && pathname === '/api/jobs/upload') {
        const { clientId, clientIp } = getClientIdentity(req);
        const sess = accountsMgr.getSessionAccount(db, req);
        const rawName = String(req.headers['x-filename'] || 'uploaded_chart.zip');
        let decodedName = rawName;
        try { decodedName = decodeURIComponent(rawName); } catch {}
        const titleHint = String(req.headers['x-title'] || '').trim();
        const artistHint = String(req.headers['x-artist'] || '').trim();
        const tempPath = path.join(config.tmpDir, `upload-${crypto.randomUUID()}`);

        await streamBodyToTemp(req, tempPath, config.maxUploadBytes);
        const job = await queue.installDirectUpload({
          tempPath,
          filename: decodedName,
          title: titleHint,
          artist: artistHint,
          clientId,
          clientIp,
          requestedBy: sess?.account?.display_name || '',
        });
        return sendJson(res, 201, { job });
      }

      // Queue AI generation job (no song length limit; max 2 active per device)
      if (method === 'POST' && pathname === '/api/jobs/ai') {
        const body = await readJsonBody(req);
        const { clientId, clientIp } = getClientIdentity(req);
        const sess = accountsMgr.getSessionAccount(db, req);
        const job = queue.enqueueAi({
          query: body.query || body.url,
          title: body.title,
          artist: body.artist,
          clientId,
          clientIp,
          requestedBy: body.requestedBy || sess?.account?.display_name || '',
        });
        return sendJson(res, 201, { job });
      }

      // ================= COLAB WORKER API =================
      if (pathname.startsWith('/api/worker/')) {
        if (!requireWorker(req)) {
          return sendJson(res, 401, { error: 'Invalid worker token' });
        }

        if (method === 'POST' && pathname === '/api/worker/heartbeat') {
          const body = await readJsonBody(req);
          db.updateWorkerHeartbeat(body);
          queue.broadcastState();
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'GET' && pathname === '/api/worker/next') {
          const job = db.claimNextQueued('ai', 'Colab worker starting...');
          if (!job) {
            res.writeHead(204);
            return res.end();
          }
          db.updateWorkerHeartbeat({ status: 'busy', currentJobId: job.id });
          queue.broadcastState();

          let aiOptions = {};
          try {
            aiOptions = JSON.parse(db.getSetting('ai_options_json', '{}'));
          } catch {}

          return sendJson(res, 200, {
            id: job.id,
            query: job.query_or_url,
            title: job.title,
            artist: job.artist,
            options: {
              separation_quality: 'Fast (1 shift)',
              chart_drums: true,
              chart_guitar: true,
              chart_bass: true,
              chart_keys: false,
              vocals_mode: 'Auto (Apple Music TTML -> MMS-300M -> Whisper)',
              add_preview_overdrive_and_diffs: true,
              ai_source_tag: true,
              ...aiOptions,
            },
          });
        }

        const statusMatch = pathname.match(/^\/api\/worker\/job\/([^/]+)\/status$/);
        if (method === 'GET' && statusMatch) {
          const job = db.getJob(statusMatch[1]);
          if (!job) return sendJson(res, 404, { error: 'Job not found' });
          return sendJson(res, 200, { status: job.status });
        }

        const progMatch = pathname.match(/^\/api\/worker\/job\/([^/]+)\/progress$/);
        if (method === 'POST' && progMatch) {
          const job = db.getJob(progMatch[1]);
          if (!job) return sendJson(res, 404, { error: 'Job not found' });
          if (job.status === 'cancelled') {
            return sendJson(res, 200, { status: 'cancelled' });
          }
          const body = await readJsonBody(req);
          const updated = db.updateJobProgress(
            job.id,
            body.progress,
            body.stage,
            body.title,
            body.artist
          );
          queue.broadcastState();
          return sendJson(res, 200, { status: updated.status });
        }

        const uploadMatch = pathname.match(/^\/api\/worker\/job\/([^/]+)\/upload$/);
        if (method === 'POST' && uploadMatch) {
          const job = db.getJob(uploadMatch[1]);
          if (!job) return sendJson(res, 404, { error: 'Job not found' });

          const tempPath = path.join(config.tmpDir, `ai-${job.id}.zip`);
          await streamBodyToTemp(req, tempPath, config.maxUploadBytes);

          if (job.status === 'cancelled') {
            try { fs.unlinkSync(tempPath); } catch {}
            return sendJson(res, 200, { ok: false, status: 'cancelled' });
          }

          let title = String(req.headers['x-song-title'] || job.title || '').trim();
          let artist = String(req.headers['x-song-artist'] || job.artist || '').trim();
          try { title = decodeURIComponent(title); } catch {}
          try { artist = decodeURIComponent(artist); } catch {}

          const outPath = await installChartFile(tempPath, {
            originalFilename: `${artist || 'AI'} - ${title || job.id}.zip`,
            title,
            artist,
            isAi: true,
            config,
          });

          const completed = db.completeJob(job.id, outPath, title, artist);
          db.incrementWorkerCompleted();
          library.rescan();
          const aiLabel = [completed?.artist || artist, completed?.title || title].filter(Boolean).join(' - ') || 'AI chart';
          const aiWho = String(completed?.requested_by || job.requested_by || '').trim();
          yargBridge.notifySafe(aiWho ? `${aiWho} • AI ready: ${aiLabel}` : `AI ready: ${aiLabel}`, 'ai');
          yargBridge.requestAutoRescan();
          queue.broadcastState();
          return sendJson(res, 200, { ok: true, job: completed });
        }

        const failMatch = pathname.match(/^\/api\/worker\/job\/([^/]+)\/fail$/);
        if (method === 'POST' && failMatch) {
          const job = db.getJob(failMatch[1]);
          if (!job) return sendJson(res, 404, { error: 'Job not found' });
          const body = await readJsonBody(req);
          if (job.status !== 'cancelled') {
            db.failJob(job.id, body.error || 'Colab generation failed');
          }
          db.updateWorkerHeartbeat({ status: 'idle', currentJobId: '' });
          queue.broadcastState();
          return sendJson(res, 200, { ok: true });
        }
      }

      // ================= HOST ADMIN API =================
      if (pathname.startsWith('/api/host/')) {
        const hostAccess = getHostAccessStatus(req);
        if (!hostAccess.allowed) {
          return sendJson(res, 403, { error: 'Host access requires localhost or a whitelisted Discord account.' });
        }
        const hostActor = hostAccess.isLocal ? 'localhost' : `discord:${hostAccess.discordId}`;

        if (method === 'POST' && pathname === '/api/host/verify') {
          return sendJson(res, 200, {
            ok: true,
            access: hostAccess,
            workerToken: config.workerToken,
            publicUrl: queue.getPublicUrl() || lanUrl,
            lanUrl,
            chartsDir: config.chartsDir,
            downloadedChartsDir: config.downloadedChartsDir,
            aiChartsDir: config.aiChartsDir,
            extraChartDirs: config.extraChartDirs,
            discordConfigured: discordMgr.isConfigured(),
            webhookConfigured: Boolean(config.discordWebhookUrl),
            webhookEnabled: db.getSetting('discord_webhook_enabled', 'true') === 'true',
          });
        }

        // Events & Recap
        if (method === 'GET' && pathname === '/api/host/events') {
          return sendJson(res, 200, {
            activeEvent: db.getActiveEvent(),
            events: db.listEvents(),
            webhookConfigured: Boolean(config.discordWebhookUrl),
            webhookEnabled: db.getSetting('discord_webhook_enabled', 'true') === 'true',
          });
        }

        if (method === 'POST' && pathname === '/api/host/events/start') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim().slice(0, 60);
          if (name.length < 2) return sendJson(res, 400, { error: 'Event name must be at least 2 characters.' });
          const ev = db.startEvent(crypto.randomUUID(), name);
          queue.broadcastState();
          queue.broadcastLeaderboard();
          return sendJson(res, 201, { ok: true, event: ev, events: db.listEvents() });
        }

        if (method === 'POST' && pathname === '/api/host/events/end') {
          const ended = db.endActiveEvent();
          queue.broadcastState();
          queue.broadcastLeaderboard();
          return sendJson(res, 200, { ok: true, event: ended, events: db.listEvents() });
        }

        if (method === 'GET' && pathname === '/api/host/events/recap') {
          const eventId = String(reqUrl.searchParams.get('eventId') || '').trim() || null;
          return sendJson(res, 200, leaderboards.buildEventRecap({ db, accountsMgr, eventId }));
        }

        if (method === 'POST' && pathname === '/api/host/events/post-recap') {
          const body = await readJsonBody(req);
          const eventId = String(body.eventId || '').trim() || null;
          const recap = leaderboards.buildEventRecap({ db, accountsMgr, eventId });
          await discordMgr.sendEventRecapWebhook({ recap, publicUrl: queue.getPublicUrl() || '' });
          return sendJson(res, 200, { ok: true, recap });
        }

        if (method === 'POST' && pathname === '/api/host/discord-webhook-toggle') {
          const body = await readJsonBody(req);
          const enabled = Boolean(body.enabled);
          db.setSetting('discord_webhook_enabled', enabled ? 'true' : 'false');
          return sendJson(res, 200, { ok: true, webhookEnabled: enabled });
        }

        // Link Approvals
        if (method === 'GET' && pathname === '/api/host/link-requests') {
          const pending = db.getPendingLinkRequests().map((r) => ({
            ...r,
            discordAvatarUrl: r.avatar_file ? `/api/avatars/${encodeURIComponent(r.discord_account_id)}` : '',
          }));
          return sendJson(res, 200, { requests: pending });
        }

        const approveMatch = pathname.match(/^\/api\/host\/link-requests\/([^/]+)\/approve$/);
        if (method === 'POST' && approveMatch) {
          const merged = db.approveAndMergeLinkRequest(approveMatch[1], hostActor);
          syncPartyToYarg();
          queue.broadcastLeaderboard();
          return sendJson(res, 200, { ok: true, account: accountsMgr.sanitizeAccount(merged) });
        }

        const rejectMatch = pathname.match(/^\/api\/host\/link-requests\/([^/]+)\/reject$/);
        if (method === 'POST' && rejectMatch) {
          const reqRow = db.rejectLinkRequest(rejectMatch[1], hostActor);
          if (!reqRow) return sendJson(res, 404, { error: 'Link request not found.' });
          return sendJson(res, 200, { ok: true, request: reqRow });
        }

        // Host Discord Whitelist
        if (method === 'GET' && pathname === '/api/host/whitelist') {
          let dbIds = [];
          try { dbIds = JSON.parse(db.getSetting('host_discord_ids_json', '[]')); } catch {}
          return sendJson(res, 200, {
            envIds: config.hostDiscordIds || [],
            dbIds: Array.isArray(dbIds) ? dbIds : [],
            allIds: Array.from(getHostDiscordWhitelist()),
          });
        }

        if (method === 'POST' && pathname === '/api/host/whitelist') {
          const body = await readJsonBody(req);
          const discordId = String(body.discordId || '').trim();
          if (!/^\d{10,25}$/.test(discordId)) {
            return sendJson(res, 400, { error: 'Enter a valid numeric Discord user ID.' });
          }
          let dbIds = [];
          try { dbIds = JSON.parse(db.getSetting('host_discord_ids_json', '[]')); } catch {}
          const next = Array.from(new Set([...(Array.isArray(dbIds) ? dbIds : []), discordId]));
          db.setSetting('host_discord_ids_json', JSON.stringify(next));
          return sendJson(res, 200, { ok: true, dbIds: next, allIds: Array.from(getHostDiscordWhitelist()) });
        }

        const delWhitelistMatch = pathname.match(/^\/api\/host\/whitelist\/([^/]+)$/);
        if (method === 'DELETE' && delWhitelistMatch) {
          const targetId = String(decodeURIComponent(delWhitelistMatch[1]) || '').trim();
          let dbIds = [];
          try { dbIds = JSON.parse(db.getSetting('host_discord_ids_json', '[]')); } catch {}
          const next = (Array.isArray(dbIds) ? dbIds : []).filter((id) => String(id) !== targetId);
          db.setSetting('host_discord_ids_json', JSON.stringify(next));
          return sendJson(res, 200, { ok: true, dbIds: next, allIds: Array.from(getHostDiscordWhitelist()) });
        }

        // Run Moderation
        if (method === 'GET' && pathname === '/api/host/scores') {
          const q = String(reqUrl.searchParams.get('q') || '').trim();
          const limit = Number(reqUrl.searchParams.get('limit') || 80);
          const rows = db.listRecentScoresForModeration({ q, limit }).map((s) => ({
            ...s,
            avatarUrl: s.avatar_file ? `/api/avatars/${encodeURIComponent(s.account_id)}` : '',
          }));
          return sendJson(res, 200, { scores: rows });
        }

        const invScoreMatch = pathname.match(/^\/api\/host\/scores\/([^/]+)\/invalidate$/);
        if (method === 'POST' && invScoreMatch) {
          const score = db.getScoreById(invScoreMatch[1]);
          if (!score) return sendJson(res, 404, { error: 'Score not found.' });
          const body = await readJsonBody(req);
          const invalidated = Boolean(body.invalidated);
          const integrity = leaderboards.evaluateRunIntegrity({
            ...score,
            isStandardEngine: score.enginePresetName
              ? ['default', 'casual'].includes(score.enginePresetName.toLowerCase())
              : true,
            hostInvalidated: invalidated,
          });
          const updated = db.setScoreHostInvalidated(score.id, invalidated, integrity.isRanked, integrity.unrankedReason);
          queue.broadcastLeaderboard();
          return sendJson(res, 200, { ok: true, score: updated });
        }

        const delScoreMatch = pathname.match(/^\/api\/host\/scores\/([^/]+)$/);
        if (method === 'DELETE' && delScoreMatch) {
          const changes = db.deleteScore(delScoreMatch[1]);
          if (!changes) return sendJson(res, 404, { error: 'Score not found.' });
          queue.broadcastLeaderboard();
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'POST' && pathname === '/api/host/ai-pause') {
          const body = await readJsonBody(req);
          const paused = queue.toggleAiPaused(Boolean(body.paused));
          return sendJson(res, 200, { aiPaused: paused });
        }

        if (method === 'POST' && pathname === '/api/host/rescan') {
          const count = library.rescan();
          let yargRescanStarted = false;
          if (yargBridge.getCachedState()?.connected) {
            try {
              await yargBridge.rescan({ quick: false });
              yargRescanStarted = true;
            } catch {}
          }
          queue.broadcastState();
          return sendJson(res, 200, { count, yargRescanStarted });
        }

        if (method === 'POST' && pathname === '/api/host/jobs/clear') {
          const deleted = db.clearFinishedJobs();
          queue.broadcastState();
          return sendJson(res, 200, { deleted });
        }

        const cancelMatch = pathname.match(/^\/api\/host\/jobs\/([^/]+)\/cancel$/);
        if (method === 'POST' && cancelMatch) {
          const job = queue.cancelJob(cancelMatch[1]);
          if (!job) return sendJson(res, 404, { error: 'Job not found' });
          return sendJson(res, 200, { job });
        }

        const retryMatch = pathname.match(/^\/api\/host\/jobs\/([^/]+)\/retry$/);
        if (method === 'POST' && retryMatch) {
          const job = queue.retryJob(retryMatch[1]);
          if (!job) return sendJson(res, 404, { error: 'Job not found' });
          return sendJson(res, 200, { job });
        }

        if (method === 'GET' && pathname === '/api/host/accounts') {
          const counts = db.getScoreCountsByAccount();
          const whitelist = getHostDiscordWhitelist();
          const accounts = accountsMgr.getAccountsForYargSync(db).map((a) => ({
            ...a,
            scoreCount: counts.get(String(a.id)) || 0,
            isWhitelistedHost: Boolean(a.discordId && whitelist.has(a.discordId)),
          }));
          return sendJson(res, 200, { accounts });
        }

        const renameAcctMatch = pathname.match(/^\/api\/host\/accounts\/([^/]+)\/rename$/);
        if (method === 'PUT' && renameAcctMatch) {
          const acct = db.getAccountById(renameAcctMatch[1]);
          if (!acct) return sendJson(res, 404, { error: 'Account not found.' });
          const body = await readJsonBody(req);
          const check = validateDisplayName(body.displayName);
          if (!check.ok) return sendJson(res, 400, { error: check.error });
          const key = accountsMgr.toUsernameKey(check.cleaned);
          const existing = db.getAccountByUsernameKey(key);
          if (existing && existing.id !== acct.id) {
            return sendJson(res, 409, { error: 'Display name already taken.' });
          }
          const updated = db.updateAccountProfile(acct.id, { displayName: check.cleaned, usernameKey: key });
          syncPartyToYarg();
          queue.broadcastLeaderboard();
          return sendJson(res, 200, { ok: true, account: accountsMgr.sanitizeAccount(updated) });
        }

        const resetPwMatch = pathname.match(/^\/api\/host\/accounts\/([^/]+)\/reset-password$/);
        if (method === 'POST' && resetPwMatch) {
          const acct = db.getAccountById(resetPwMatch[1]);
          if (!acct) return sendJson(res, 404, { error: 'Account not found' });
          const body = await readJsonBody(req);
          const newPw = String(body.newPassword || '').trim();
          if (newPw.length < 3) return sendJson(res, 400, { error: 'New password must be at least 3 characters.' });
          db.updateAccountProfile(acct.id, { passwordHash: accountsMgr.hashPassword(newPw) });
          db.deleteSessionsForAccount(acct.id);
          return sendJson(res, 200, { ok: true });
        }

        const delAcctMatch = pathname.match(/^\/api\/host\/accounts\/([^/]+)$/);
        if (method === 'DELETE' && delAcctMatch) {
          const changes = db.deleteAccount(delAcctMatch[1]);
          if (!changes) return sendJson(res, 404, { error: 'Account not found' });
          syncPartyToYarg();
          queue.broadcastLeaderboard();
          return sendJson(res, 200, { ok: true });
        }
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const code = Number(err?.statusCode) || 500;
      if (code >= 500 && code !== 503) {
        console.error(`[http] ${method} ${pathname}:`, err);
      }
      if (!res.headersSent) {
        sendJson(res, code, { error: err?.message || 'Internal server error' });
      }
    }
  });

  server.requestTimeout = 0; // allow large streamed Colab zip uploads over slower connections
  server.headersTimeout = 60_000;

  let shuttingDown = false;
  function shutdown({ exit = true } = {}) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[server] Shutting down cleanly...');
    clearInterval(presenceTimer);
    yargBridge.stop();
    tunnel.stop();
    queue.stop();
    db.close();
    server.close(() => {
      if (exit) process.exit(0);
    });
    if (exit) {
      setTimeout(() => process.exit(0), 2000).unref();
    }
  }

  server.listen(config.port, '0.0.0.0', () => {
    const addr = server.address();
    if (addr && typeof addr === 'object' && addr.port) {
      config.port = addr.port;
    }
    console.log(`[library] Indexed ${initialCount} existing chart(s) from ${config.chartsDir}`);

    if (process.env.LAUNCH_YARG_ON_START === 'true' && !config.needsSetup && config.yargDir && inspectYargDir(config.yargDir).valid) {
      try {
        launchYargProcess({
          yargDir: config.yargDir,
          port: config.port,
          bridgePort: config.yargBridgePort,
        });
        console.log(`[yarg] Launched YARG from ${config.yargDir}`);
      } catch (err) {
        console.warn('[yarg] Auto-launch skipped:', err.message);
      }
    }

    if (config.disableTunnel || config.needsSetup) {
      printBanner(config.publicUrlOverride || lanUrl);
    } else {
      console.log(`[server] Listening on http://127.0.0.1:${config.port} (starting Cloudflare tunnel...)`);
      tunnel.start();
      setTimeout(() => {
        if (!bannerPrinted) printBanner(queue.getPublicUrl() || lanUrl);
      }, 10000).unref();
    }
  });

  return { server, config, db, library, queue, tunnel, shutdown };
}

if (require.main === module) {
  const ctx = startServer(null, { autoOpen: true });
  process.on('SIGINT', ctx.shutdown);
  process.on('SIGTERM', ctx.shutdown);
}

module.exports = { startServer };
