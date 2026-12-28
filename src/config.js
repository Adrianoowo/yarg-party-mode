const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

function parseEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function readRuntimeConfig(dataDir) {
  const cfgPath = path.join(dataDir, 'runtime-config.json');
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveRuntimeConfig(dataDir, patch) {
  fs.mkdirSync(dataDir, { recursive: true });
  const cfgPath = path.join(dataDir, 'runtime-config.json');
  const current = readRuntimeConfig(dataDir);
  const next = { ...current, ...(patch && typeof patch === 'object' ? patch : {}) };
  const tmpPath = `${cfgPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmpPath, cfgPath);
  return next;
}

function hasYargExe(dirPath) {
  if (!dirPath) return false;
  try {
    return fs.existsSync(path.join(dirPath, 'YARG.exe'));
  } catch {
    return false;
  }
}

function parseListValue(value, sepRegex = /[;\r\n]+/) {
  if (Array.isArray(value)) {
    return value.map((s) => String(s || '').trim()).filter(Boolean);
  }
  if (value === undefined || value === null || value === '') return [];
  return String(value).split(sepRegex).map((s) => s.trim()).filter(Boolean);
}

function parseBool(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (value === undefined || value === null || value === '') return fallback;
  const s = String(value).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return fallback;
}

function parsePort(value, fallback, allowZero = false) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) return fallback;
  if (allowZero && n === 0) return 0;
  if (n > 0 && n <= 65535) return n;
  return fallback;
}

function loadConfig(overrides = {}) {
  const rootDir = path.resolve(overrides.rootDir || process.env.YARG_ROOT_DIR || path.resolve(__dirname, '..'));
  const dataDir = path.resolve(overrides.dataDir || process.env.YARG_DATA_DIR || path.join(rootDir, 'data'));
  const tmpDir = path.join(dataDir, 'tmp');
  const binDir = path.resolve(overrides.binDir || process.env.YARG_BIN_DIR || path.join(rootDir, 'bin'));
  const publicDir = path.join(rootDir, 'public');
  const avatarsDir = path.join(dataDir, 'avatars');
  const envPath = path.join(rootDir, '.env');
  const hasEnvFile = fs.existsSync(envPath);
  const fileEnv = parseEnvFile(envPath);

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(avatarsDir, { recursive: true });

  let runtimeCfg = readRuntimeConfig(dataDir);
  const patch = {};
  if (!runtimeCfg.hostPin || !/^\d{4,12}$/.test(String(runtimeCfg.hostPin))) {
    patch.hostPin = String(crypto.randomInt(100000, 1000000));
  }
  if (!runtimeCfg.workerToken || String(runtimeCfg.workerToken).length < 16) {
    patch.workerToken = crypto.randomBytes(16).toString('hex');
  }
  if (Object.keys(patch).length > 0) {
    runtimeCfg = saveRuntimeConfig(dataDir, patch);
  }

  // Precedence: overrides > process.env > .env > runtime-config.json > fallback
  const get = (envKey, runtimeKey = null, fallback = '') => {
    if (runtimeKey && overrides[runtimeKey] !== undefined && overrides[runtimeKey] !== null && overrides[runtimeKey] !== '') {
      return overrides[runtimeKey];
    }
    if (overrides[envKey] !== undefined && overrides[envKey] !== null && overrides[envKey] !== '') {
      return overrides[envKey];
    }
    if (process.env[envKey] !== undefined && process.env[envKey] !== '') {
      return process.env[envKey];
    }
    if (fileEnv[envKey] !== undefined && fileEnv[envKey] !== '') {
      return fileEnv[envKey];
    }
    if (runtimeKey && runtimeCfg[runtimeKey] !== undefined && runtimeCfg[runtimeKey] !== null && runtimeCfg[runtimeKey] !== '') {
      return runtimeCfg[runtimeKey];
    }
    return fallback;
  };

  const defaultChartsDir = path.join(os.homedir(), 'Documents', 'Charts');
  const chartsDir = path.resolve(String(get('CHARTS_DIR', 'chartsDir', defaultChartsDir)));
  const downloadedChartsDir = path.join(chartsDir, 'Downloaded');
  const aiChartsDir = path.join(chartsDir, 'autogenerated');

  fs.mkdirSync(chartsDir, { recursive: true });
  fs.mkdirSync(downloadedChartsDir, { recursive: true });
  fs.mkdirSync(aiChartsDir, { recursive: true });

  const extraRaw = get('EXTRA_CHART_DIRS', 'extraChartDirs', '');
  const extraChartDirs = parseListValue(extraRaw, /[;\r\n]+/)
    .map((p) => path.resolve(p))
    .filter((p) => p.toLowerCase() !== chartsDir.toLowerCase());

  let yargDir = '';
  const explicitYargDir = String(get('YARG_DIR', 'yargDir', '')).trim();
  if (explicitYargDir) {
    yargDir = path.resolve(explicitYargDir);
  } else {
    const localRepoYarg = path.join(rootDir, 'YARG');
    const siblingCloneYarg = path.resolve(rootDir, '..', 'yarg-clone', 'YARG');
    if (hasYargExe(localRepoYarg)) {
      yargDir = localRepoYarg;
    } else if (hasYargExe(siblingCloneYarg)) {
      yargDir = siblingCloneYarg;
    }
  }

  const explicitSourcesDir = String(get('YARG_SOURCES_DIR', 'yargSourcesDir', '')).trim();
  const yargSourcesDir = explicitSourcesDir
    ? path.resolve(explicitSourcesDir)
    : (yargDir ? path.join(yargDir, 'YARG_Data', 'StreamingAssets', 'sources', 'OpenSource-master') : '');

  const explicitCustomIconsDir = String(get('YARG_CUSTOM_ICONS_DIR', 'yargCustomIconsDir', '')).trim();
  const yargCustomIconsDir = explicitCustomIconsDir
    ? path.resolve(explicitCustomIconsDir)
    : path.join(os.homedir(), 'AppData', 'LocalLow', 'YARC', 'YARG', 'release', 'custom', 'icons');

  const rawPort = get('PORT', 'port', '3847');
  const port = parsePort(rawPort, 3847, true);
  const yargBridgePort = parsePort(get('YARG_BRIDGE_PORT', 'yargBridgePort', '3848'), 3848, false);
  const maxAiNum = Number(get('MAX_ACTIVE_AI_PER_DEVICE', 'maxActiveAiPerDevice', '2'));

  const hostDiscordIds = parseListValue(get('HOST_DISCORD_IDS', 'hostDiscordIds', ''), /[,\r\n]+/);

  const envSetupBypass = parseBool(get('SKIP_SETUP_WIZARD', null, 'false'), false);
  const setupCompleted = Boolean(runtimeCfg.setupCompleted);
  const needsSetup = !setupCompleted && !hasEnvFile && !envSetupBypass;

  return {
    rootDir,
    dataDir,
    tmpDir,
    binDir,
    publicDir,
    avatarsDir,
    envPath,
    hasEnvFile,
    runtimeConfigPath: path.join(dataDir, 'runtime-config.json'),
    dbPath: path.join(dataDir, 'yarg-room.db'),
    setupCompleted,
    needsSetup,
    port,
    yargBridgePort,
    yargBridgeUrl: String(get('YARG_BRIDGE_URL', 'yargBridgeUrl', `http://127.0.0.1:${yargBridgePort}`)),
    yargDir,
    yargSourcesDir,
    yargCustomIconsDir,
    chartsDir,
    downloadedChartsDir,
    aiChartsDir,
    extraChartDirs,
    hostPin: String(get('HOST_PIN', 'hostPin', runtimeCfg.hostPin)),
    workerToken: String(get('WORKER_TOKEN', 'workerToken', runtimeCfg.workerToken)),
    botApiToken: String(get('BOT_API_TOKEN', 'botApiToken', runtimeCfg.workerToken)),
    discordClientId: String(get('DISCORD_CLIENT_ID', 'discordClientId', '')),
    discordClientSecret: String(get('DISCORD_CLIENT_SECRET', 'discordClientSecret', '')),
    discordRedirectUri: String(get('DISCORD_REDIRECT_URI', 'discordRedirectUri', '')),
    discordWebhookUrl: String(get('DISCORD_WEBHOOK_URL', 'discordWebhookUrl', '')),
    hostDiscordIds,
    maxActiveAiPerDevice: Number.isFinite(maxAiNum) && maxAiNum > 0 ? maxAiNum : 2,
    disableTunnel: parseBool(get('DISABLE_TUNNEL', 'disableTunnel', 'false'), false),
    openDisplay: parseBool(get('OPEN_DISPLAY', 'openDisplay', 'true'), true),
    cloudflareTunnelToken: String(get('CLOUDFLARE_TUNNEL_TOKEN', 'cloudflareTunnelToken', '')),
    publicUrlOverride: String(get('PUBLIC_URL', 'publicUrlOverride', '')),
    maxUploadBytes: 500 * 1024 * 1024,
  };
}

module.exports = {
  loadConfig,
  parseEnvFile,
  readRuntimeConfig,
  saveRuntimeConfig,
};
