const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const AdmZip = require('adm-zip');

const { saveRuntimeConfig } = require('./config');

const execFileAsync = promisify(execFile);

const YARG_VERSION = 'v0.16.0.1';
const YARG_WIN_ZIP_URL =
  'https://github.com/YARC-Official/YARG/releases/download/v0.16.0.1/YARG_v0.16.0.1-Windows-x64.zip';
const BEPINEX_VERSION = '5.4.23.6';
const BEPINEX_WIN_ZIP_URL =
  'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.6/BepInEx_win_x64_5.4.23.6.zip';
const BEPINEX_WIN_SHA256 =
  '6c57a714a892efb4e9e1fef63d608a3391f30ec984031c465404e4ee381a0755';

function getYargSavesDir() {
  return path.join(os.homedir(), 'AppData', 'LocalLow', 'YARC', 'YARG', 'release');
}

function inspectYargDir(dirPath) {
  const clean = String(dirPath || '').trim();
  if (!clean) {
    return {
      valid: false,
      path: '',
      hasBepInEx: false,
      hasBridgePlugin: false,
      hasSources: false,
    };
  }

  const resolved = path.resolve(clean);
  const exePath = path.join(resolved, 'YARG.exe');
  const assemblyPath = path.join(resolved, 'YARG_Data', 'Managed', 'Assembly-CSharp.dll');
  const valid = fs.existsSync(exePath) && fs.existsSync(assemblyPath);

  const hasBepInEx =
    fs.existsSync(path.join(resolved, 'winhttp.dll')) &&
    fs.existsSync(path.join(resolved, 'doorstop_config.ini')) &&
    fs.existsSync(path.join(resolved, 'BepInEx', 'core', 'BepInEx.Preloader.dll'));

  const hasBridgePlugin = fs.existsSync(
    path.join(resolved, 'BepInEx', 'plugins', 'YargRoomBridge', 'YargRoomBridge.dll')
  );

  const hasSources = fs.existsSync(
    path.join(resolved, 'YARG_Data', 'StreamingAssets', 'sources', 'OpenSource-master')
  );

  return {
    valid,
    path: resolved,
    hasBepInEx,
    hasBridgePlugin,
    hasSources,
  };
}

function scanYargInstallsContainer(installsDir, sourceLabel, results, seen) {
  if (!installsDir || !fs.existsSync(installsDir)) return;
  let entries;
  try {
    entries = fs.readdirSync(installsDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const base = path.join(installsDir, entry.name);
    const candidates = [path.join(base, 'installation'), base];
    for (const cand of candidates) {
      const key = path.resolve(cand).toLowerCase();
      if (seen.has(key)) continue;
      const info = inspectYargDir(cand);
      if (info.valid) {
        seen.add(key);
        results.push({ ...info, sourceLabel });
      }
    }
  }
}

function detectYargInstallations({ rootDir, configuredYargDir = '' }) {
  const results = [];
  const seen = new Set();

  const tryAdd = (dirPath, sourceLabel) => {
    if (!dirPath) return;
    const resolved = path.resolve(dirPath);
    const key = resolved.toLowerCase();
    if (seen.has(key)) return;
    const info = inspectYargDir(resolved);
    if (info.valid) {
      seen.add(key);
      results.push({ ...info, sourceLabel });
    }
  };

  tryAdd(configuredYargDir, 'Configured');
  tryAdd(path.join(rootDir, 'YARG'), 'Local folder');
  tryAdd(path.resolve(rootDir, '..', 'yarg-clone', 'YARG'), 'Sibling yarg-clone');

  // Read YARC Launcher settings.json to find custom downloadLocation
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const yarcSettingsPath = path.join(appData, 'in.yarg.launcher', 'settings.json');
  if (fs.existsSync(yarcSettingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(yarcSettingsPath, 'utf8'));
      const dlLoc = String(parsed?.downloadLocation || '').trim();
      if (dlLoc) {
        scanYargInstallsContainer(path.join(dlLoc, 'YARG Installs'), 'YARC Launcher', results, seen);
      }
    } catch {}
  }

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  scanYargInstallsContainer(path.join(localAppData, 'YARC', 'YARG Installs'), 'YARC Launcher (default)', results, seen);

  return results;
}

function isNodeVersionSupported(versionStr = process.versions.node) {
  const [major = 0, minor = 0] = String(versionStr || '0.0').split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 5);
}

function detectDotnet() {
  const candidates = ['dotnet'];
  if (process.platform === 'win32') {
    candidates.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'dotnet', 'dotnet.exe'));
  }
  for (const bin of candidates) {
    try {
      const version = execFileSync(bin, ['--version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
      }).trim();
      if (version) return { available: true, version, path: bin };
    } catch {}
  }
  return { available: false, version: '', path: '' };
}

function detectCloudflared(binDir) {
  const localExe = path.join(binDir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  if (fs.existsSync(localExe)) {
    try {
      if (fs.statSync(localExe).size > 1_000_000) {
        return { available: true, path: localExe, source: 'local' };
      }
    } catch {}
  }
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(cmd, ['cloudflared'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4000,
    });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) {
      return { available: true, path: first, source: 'PATH' };
    }
  } catch {}
  return { available: false, path: '', source: '' };
}

function detectEnvironment({ config }) {
  const dotnet = detectDotnet();
  const cloudflared = detectCloudflared(config.binDir);
  const prebuiltPluginPath = path.join(config.rootDir, 'plugin', 'dist', 'YargRoomBridge.dll');
  const hasPrebuiltPlugin = fs.existsSync(prebuiltPluginPath);
  const hasPluginSource = fs.existsSync(path.join(config.rootDir, 'plugin', 'YargRoomBridge.csproj'));
  const savesDir = getYargSavesDir();

  return {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    nodeOk: isNodeVersionSupported(),
    dotnetAvailable: dotnet.available,
    dotnetVersion: dotnet.version,
    dotnetPath: dotnet.path,
    hasPrebuiltPlugin,
    prebuiltPluginPath: hasPrebuiltPlugin ? prebuiltPluginPath : '',
    hasPluginSource,
    canInstallPlugin: hasPrebuiltPlugin || (dotnet.available && hasPluginSource),
    cloudflaredAvailable: cloudflared.available,
    cloudflaredSource: cloudflared.source,
    yargSavesExist: fs.existsSync(savesDir),
    yargSavesDir: savesDir,
    yargVersion: YARG_VERSION,
    bepinexVersion: BEPINEX_VERSION,
  };
}

function copyDirRecursive(srcDir, dstDir, { skipPredicate = null, preserveExisting = false } = {}) {
  fs.mkdirSync(dstDir, { recursive: true });
  let count = 0;
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (skipPredicate && skipPredicate(srcPath, entry)) continue;
    if (entry.isDirectory()) {
      count += copyDirRecursive(srcPath, dstPath, { skipPredicate, preserveExisting });
    } else if (entry.isFile()) {
      if (preserveExisting && fs.existsSync(dstPath)) continue;
      fs.copyFileSync(srcPath, dstPath);
      count += 1;
    }
  }
  return count;
}

function backupYargSaves(backupsRoot) {
  const savesDir = getYargSavesDir();
  if (!fs.existsSync(savesDir)) {
    return { backedUp: false, backupDir: '', fileCount: 0 };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(backupsRoot, `yarg-saves-${stamp}`);
  const fileCount = copyDirRecursive(savesDir, backupDir, {
    skipPredicate(srcPath, entry) {
      const lower = entry.name.toLowerCase();
      if (entry.isDirectory() && lower === 'logs') return true;
      if (entry.isFile() && lower === 'songcache.bin') return true;
      return false;
    },
  });

  return { backedUp: true, backupDir, fileCount };
}

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('error', reject);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

async function downloadFileWithProgress(url, destPath, { expectedSha256 = '', onProgress = null } = {}) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;

  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'YARG-Party-Mode-Setup/1.0' },
  });
  if (!res.ok || !res.body) {
    throw new Error(`Download failed for ${url} (HTTP ${res.status})`);
  }

  const totalBytes = Number(res.headers.get('content-length') || 0);
  let received = 0;
  let lastPct = -1;

  const nodeStream = Readable.fromWeb(res.body);
  nodeStream.on('data', (chunk) => {
    received += chunk.length;
    if (totalBytes > 0 && typeof onProgress === 'function') {
      const pct = Math.min(100, Math.round((received / totalBytes) * 100));
      if (pct !== lastPct && (pct === 100 || pct - lastPct >= 5)) {
        lastPct = pct;
        onProgress(pct, received, totalBytes);
      }
    }
  });

  try {
    await pipeline(nodeStream, fs.createWriteStream(tmpPath));
    const actualSha256 = await computeFileSha256(tmpPath);
    if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
      throw new Error(
        `SHA-256 verification failed for ${path.basename(destPath)}. Expected ${expectedSha256}, got ${actualSha256}.`
      );
    }
    if (fs.existsSync(destPath)) {
      fs.rmSync(destPath, { force: true });
    }
    fs.renameSync(tmpPath, destPath);
    return { path: destPath, bytes: received, sha256: actualSha256 };
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    throw err;
  }
}

async function extractZipFast(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(tarExe)) {
      try {
        await execFileAsync(tarExe, ['-xf', zipPath, '-C', destDir], {
          windowsHide: true,
          timeout: 180_000,
        });
        return;
      } catch {
        // Fallback to AdmZip below
      }
    }
  }
  const zip = new AdmZip(zipPath);
  zip.extractAllTo(destDir, true);
}

function locateExtractedYargRoot(stagingDir) {
  if (inspectYargDir(stagingDir).valid) return stagingDir;
  const entries = fs.readdirSync(stagingDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  for (const entry of entries) {
    const sub = path.join(stagingDir, entry.name);
    if (inspectYargDir(sub).valid) return sub;
  }
  return '';
}

function runDotnetBuild(dotnetBin, csprojPath, targetYargDir, onLog) {
  return new Promise((resolve, reject) => {
    const args = [
      'build',
      csprojPath,
      '-c',
      'Release',
      `-p:YargDir=${targetYargDir}`,
    ];
    const child = spawn(dotnetBin, args, {
      cwd: path.dirname(csprojPath),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const forward = (chunk) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed && typeof onLog === 'function') onLog(trimmed);
      }
    };
    child.stdout.on('data', forward);
    child.stderr.on('data', forward);
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`dotnet build failed with exit code ${code}`));
    });
  });
}

async function installYargParty({
  mode,
  sourceYargDir = '',
  targetYargDir = '',
  backupSaves = true,
  config,
  onProgress = () => {},
}) {
  const emit = (percent, step, log = '') => {
    onProgress({ percent, step, log });
  };

  if (!['clone', 'download', 'patch'].includes(mode)) {
    throw new Error(`Unsupported install mode: ${mode}`);
  }

  const defaultTarget = path.join(config.rootDir, 'YARG');
  const resolvedTarget = path.resolve(targetYargDir || (mode === 'patch' ? sourceYargDir : defaultTarget));
  if (!resolvedTarget) {
    throw new Error('Target YARG directory is required.');
  }

  // Step A: Back up saves
  let backupResult = { backedUp: false, backupDir: '', fileCount: 0 };
  if (backupSaves) {
    emit(5, 'Backing up YARG saves...', 'Checking existing YARG saves directory...');
    backupResult = backupYargSaves(path.join(config.dataDir, 'backups'));
    if (backupResult.backedUp) {
      emit(10, 'Saves backed up', `Backed up ${backupResult.fileCount} file(s) to ${backupResult.backupDir}`);
    } else {
      emit(10, 'No existing saves found', 'Skipping save backup (no YARC release saves directory yet).');
    }
  }

  // Step B: Provision YARG game files
  if (mode === 'clone') {
    const resolvedSource = path.resolve(sourceYargDir || '');
    const srcInfo = inspectYargDir(resolvedSource);
    if (!srcInfo.valid) {
      throw new Error(`Selected source folder does not look like a valid YARG install: ${resolvedSource}`);
    }
    if (resolvedSource.toLowerCase() !== resolvedTarget.toLowerCase()) {
      emit(18, 'Cloning YARG installation...', `Copying from ${resolvedSource} to ${resolvedTarget}...`);
      copyDirRecursive(resolvedSource, resolvedTarget, {
        preserveExisting: false,
        skipPredicate(srcPath) {
          // Preserve existing user plugin config when re-cloning into an existing target
          const rel = path.relative(resolvedSource, srcPath).replace(/\\/g, '/').toLowerCase();
          if (rel.startsWith('bepinex/config/') && fs.existsSync(path.join(resolvedTarget, rel))) {
            return true;
          }
          return false;
        },
      });
      emit(45, 'YARG clone complete', `Cloned YARG into ${resolvedTarget}`);
    } else {
      emit(45, 'Using existing target folder', 'Source and target are identical; skipping copy.');
    }
  } else if (mode === 'download') {
    const downloadsDir = path.join(config.dataDir, 'downloads');
    const yargZip = path.join(downloadsDir, `YARG_${YARG_VERSION}-Windows-x64.zip`);
    if (!fs.existsSync(yargZip) || fs.statSync(yargZip).size < 20_000_000) {
      emit(15, `Downloading official YARG ${YARG_VERSION}...`, `Fetching ${YARG_WIN_ZIP_URL}`);
      await downloadFileWithProgress(YARG_WIN_ZIP_URL, yargZip, {
        onProgress(pct) {
          emit(15 + Math.round(pct * 0.3), `Downloading YARG ${YARG_VERSION} (${pct}%)...`);
        },
      });
    } else {
      emit(45, `Using cached YARG ${YARG_VERSION} archive`, `Found ${yargZip}`);
    }

    const stagingDir = path.join(config.tmpDir, `yarg-extract-${Date.now()}`);
    try {
      emit(48, `Extracting YARG ${YARG_VERSION}...`, `Extracting archive to staging folder...`);
      await extractZipFast(yargZip, stagingDir);
      const extractedRoot = locateExtractedYargRoot(stagingDir);
      if (!extractedRoot) {
        throw new Error('Downloaded YARG archive did not contain YARG.exe and Assembly-CSharp.dll.');
      }
      copyDirRecursive(extractedRoot, resolvedTarget, {
        skipPredicate(srcPath) {
          const rel = path.relative(extractedRoot, srcPath).replace(/\\/g, '/').toLowerCase();
          if (rel.startsWith('bepinex/config/') && fs.existsSync(path.join(resolvedTarget, rel))) {
            return true;
          }
          return false;
        },
      });
      emit(60, 'YARG extracted', `Installed YARG ${YARG_VERSION} into ${resolvedTarget}`);
    } finally {
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
    }
  } else if (mode === 'patch') {
    const targetInfo = inspectYargDir(resolvedTarget);
    if (!targetInfo.valid) {
      throw new Error(`Selected folder does not look like a valid YARG install: ${resolvedTarget}`);
    }
    emit(55, 'Validated existing YARG folder', `Patching ${resolvedTarget}`);
  }

  // Step C: Install official BepInEx (SHA-256 verified)
  const postYarg = inspectYargDir(resolvedTarget);
  if (!postYarg.hasBepInEx) {
    const downloadsDir = path.join(config.dataDir, 'downloads');
    const bepZip = path.join(downloadsDir, `BepInEx_win_x64_${BEPINEX_VERSION}.zip`);
    let needDownload = true;
    if (fs.existsSync(bepZip)) {
      const existingHash = await computeFileSha256(bepZip);
      if (existingHash === BEPINEX_WIN_SHA256.toLowerCase()) {
        needDownload = false;
        emit(68, `Using verified cached BepInEx v${BEPINEX_VERSION}`, `SHA-256 matched: ${existingHash}`);
      }
    }
    if (needDownload) {
      emit(64, `Downloading BepInEx v${BEPINEX_VERSION}...`, `Fetching ${BEPINEX_WIN_ZIP_URL}`);
      const dl = await downloadFileWithProgress(BEPINEX_WIN_ZIP_URL, bepZip, {
        expectedSha256: BEPINEX_WIN_SHA256,
        onProgress(pct) {
          emit(64 + Math.round(pct * 0.1), `Downloading BepInEx v${BEPINEX_VERSION} (${pct}%)...`);
        },
      });
      emit(74, 'BepInEx verified', `SHA-256 OK: ${dl.sha256}`);
    }

    const bepStaging = path.join(config.tmpDir, `bepinex-extract-${Date.now()}`);
    try {
      emit(76, 'Installing BepInEx...', `Extracting BepInEx v${BEPINEX_VERSION} into ${resolvedTarget}`);
      await extractZipFast(bepZip, bepStaging);
      copyDirRecursive(bepStaging, resolvedTarget, {
        skipPredicate(srcPath) {
          const rel = path.relative(bepStaging, srcPath).replace(/\\/g, '/').toLowerCase();
          if (rel.startsWith('bepinex/config/') && fs.existsSync(path.join(resolvedTarget, rel))) {
            return true;
          }
          return false;
        },
      });
      emit(82, 'BepInEx installed', 'BepInEx preloader & Doorstop are ready.');
    } finally {
      try { fs.rmSync(bepStaging, { recursive: true, force: true }); } catch {}
    }
  } else {
    emit(82, 'BepInEx already installed', 'Existing BepInEx installation verified.');
  }

  // Step D: Install YargRoomBridge.dll (prebuilt preferred, dotnet build fallback)
  const prebuiltDll = path.join(config.rootDir, 'plugin', 'dist', 'YargRoomBridge.dll');
  const destPluginDir = path.join(resolvedTarget, 'BepInEx', 'plugins', 'YargRoomBridge');
  const destPluginDll = path.join(destPluginDir, 'YargRoomBridge.dll');
  const csprojPath = path.join(config.rootDir, 'plugin', 'YargRoomBridge.csproj');

  if (fs.existsSync(prebuiltDll)) {
    emit(88, 'Installing YargRoomBridge.dll...', `Copying prebuilt plugin to ${destPluginDll}`);
    fs.mkdirSync(destPluginDir, { recursive: true });
    fs.copyFileSync(prebuiltDll, destPluginDll);
  } else {
    const dotnet = detectDotnet();
    if (dotnet.available && fs.existsSync(csprojPath)) {
      emit(86, 'Building YargRoomBridge plugin...', `Compiling with .NET ${dotnet.version}...`);
      await runDotnetBuild(dotnet.path, csprojPath, resolvedTarget, (line) => {
        emit(90, 'Building YargRoomBridge plugin...', line);
      });
    } else {
      throw new Error(
        'YargRoomBridge.dll was not found in plugin/dist/ and .NET 8 SDK is not installed. Download the official GitHub Release zip (includes YargRoomBridge.dll) or install .NET 8 SDK.'
      );
    }
  }

  const finalInfo = inspectYargDir(resolvedTarget);
  if (!finalInfo.valid || !finalInfo.hasBepInEx || !finalInfo.hasBridgePlugin) {
    throw new Error('Installation finished, but final verification failed (missing YARG.exe, BepInEx, or YargRoomBridge.dll).');
  }

  // Step E: Persist yargDir
  saveRuntimeConfig(config.dataDir, { yargDir: resolvedTarget });
  emit(100, 'YARG Party Mode ready!', `Verified install at ${resolvedTarget}`);

  return {
    ok: true,
    yargDir: resolvedTarget,
    backup: backupResult,
    inspection: finalInfo,
  };
}

function launchYargProcess({ yargDir, port = 3847, bridgePort = 3848 }) {
  const info = inspectYargDir(yargDir);
  if (!info.valid) {
    throw Object.assign(new Error(`Valid YARG.exe not found at: ${yargDir || '(not configured)'}`), {
      statusCode: 400,
    });
  }
  const exePath = path.join(info.path, 'YARG.exe');
  const child = spawn(exePath, [], {
    cwd: info.path,
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      YARG_SERVER_PORT: String(port),
      YARG_BRIDGE_PORT: String(bridgePort),
    },
  });
  child.unref();
  return { launched: true, pid: child.pid || 0, yargDir: info.path };
}

module.exports = {
  YARG_VERSION,
  YARG_WIN_ZIP_URL,
  BEPINEX_VERSION,
  BEPINEX_WIN_ZIP_URL,
  BEPINEX_WIN_SHA256,
  getYargSavesDir,
  inspectYargDir,
  detectYargInstallations,
  detectEnvironment,
  backupYargSaves,
  extractZipFast,
  downloadFileWithProgress,
  installYargParty,
  launchYargProcess,
  isNodeVersionSupported,
};
