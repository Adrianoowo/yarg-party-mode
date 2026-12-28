const fs = require('node:fs');
const path = require('node:path');
const dns = require('node:dns');
const { spawn, execFileSync } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const CLOUDFLARED_WIN_URL =
  'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';

const publicResolver = new dns.promises.Resolver();
try {
  publicResolver.setServers(['1.1.1.1', '8.8.8.8']);
} catch {}

async function checkHostResolves(hostname) {
  try {
    const addrs = await publicResolver.resolve4(hostname);
    if (Array.isArray(addrs) && addrs.length > 0) return true;
  } catch {}
  try {
    const res = await dns.promises.lookup(hostname);
    if (res && res.address) return true;
  } catch {}
  return false;
}

function findCloudflaredOnPath() {
  try {
    const out = execFileSync('where.exe', ['cloudflared'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  } catch {}
  return '';
}

async function ensureCloudflaredBinary(binDir) {
  const fromPath = findCloudflaredOnPath();
  if (fromPath) return fromPath;

  const localExe = path.join(binDir, 'cloudflared.exe');
  if (fs.existsSync(localExe) && fs.statSync(localExe).size > 1_000_000) {
    return localExe;
  }

  console.log('[tunnel] Downloading official cloudflared binary for Windows...');
  const res = await fetch(CLOUDFLARED_WIN_URL, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download cloudflared (HTTP ${res.status})`);
  }

  const tmpExe = `${localExe}.tmp`;
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpExe));
  fs.renameSync(tmpExe, localExe);
  console.log('[tunnel] cloudflared ready at', localExe);
  return localExe;
}

function createTunnelManager({ config, onUrl }) {
  let child = null;
  let stopped = false;
  let restartDelayMs = 2000;
  let restartTimer = null;
  let readyTimer = null;

  async function start() {
    if (config.disableTunnel) {
      if (config.publicUrlOverride) onUrl(config.publicUrlOverride);
      return;
    }

    let binPath;
    try {
      binPath = await ensureCloudflaredBinary(config.binDir);
    } catch (err) {
      console.error('[tunnel] Could not acquire cloudflared:', err.message);
      console.error('[tunnel] Server will stay available on LAN/localhost only.');
      return;
    }

    if (stopped) return;

    const args = config.cloudflareTunnelToken
      ? ['tunnel', '--no-autoupdate', 'run', '--token', config.cloudflareTunnelToken]
      : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${config.port}`];

    if (config.publicUrlOverride) {
      onUrl(config.publicUrlOverride);
    }

    child = spawn(binPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let pendingUrl = '';
    let announcedUrl = '';
    let registered = false;
    let verifying = false;
    const thisChild = child;

    const announceUrl = (url) => {
      if (!url || url === announcedUrl || stopped || child !== thisChild) return;
      announcedUrl = url;
      restartDelayMs = 2000;
      onUrl(url);
    };

    const verifyAndAnnounce = async (url) => {
      if (verifying || !url || announcedUrl || stopped || child !== thisChild) return;
      verifying = true;
      let hostname = '';
      try {
        hostname = new URL(url).hostname;
      } catch {
        verifying = false;
        return;
      }

      console.log(`[tunnel] Verifying DNS for ${hostname}...`);
      const maxAttempts = 40;
      for (let i = 1; i <= maxAttempts; i++) {
        if (stopped || child !== thisChild || announcedUrl) {
          verifying = false;
          return;
        }
        const ok = await checkHostResolves(hostname);
        if (ok) {
          console.log(`[tunnel] DNS ready for ${hostname} (attempt ${i}/${maxAttempts})`);
          verifying = false;
          announceUrl(url);
          return;
        }
        await new Promise((r) => setTimeout(r, 3000));
      }

      verifying = false;
      if (!stopped && child === thisChild && !announcedUrl) {
        console.warn(`[tunnel] ${hostname} still returns NXDOMAIN after ${maxAttempts * 3}s; restarting cloudflared for a fresh URL...`);
        try { thisChild.kill(); } catch {}
      }
    };

    const scheduleReady = (delayMs) => {
      if (readyTimer) clearTimeout(readyTimer);
      readyTimer = setTimeout(() => verifyAndAnnounce(pendingUrl), delayMs);
      readyTimer.unref();
    };

    const handleChunk = (buf) => {
      const text = buf.toString('utf8');
      if (/Registered tunnel connection/i.test(text)) {
        registered = true;
      }
      const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m && !pendingUrl) {
        pendingUrl = m[0];
        scheduleReady(registered ? 2000 : 5000);
      } else if (pendingUrl && !announcedUrl && !verifying && registered && /Registered tunnel connection/i.test(text)) {
        scheduleReady(2000);
      }
    };

    child.stdout.on('data', handleChunk);
    child.stderr.on('data', handleChunk);

    child.on('exit', (code) => {
      if (readyTimer) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
      child = null;
      if (stopped) return;
      console.warn(`[tunnel] cloudflared exited (code ${code}); restarting in ${Math.round(restartDelayMs / 1000)}s...`);
      restartTimer = setTimeout(() => {
        restartDelayMs = Math.min(15_000, restartDelayMs * 2);
        start();
      }, restartDelayMs);
    });
  }

  function stop() {
    stopped = true;
    if (restartTimer) clearTimeout(restartTimer);
    if (readyTimer) clearTimeout(readyTimer);
    if (child) {
      try { child.kill(); } catch {}
      child = null;
    }
  }

  return { start, stop };
}

module.exports = { createTunnelManager };
