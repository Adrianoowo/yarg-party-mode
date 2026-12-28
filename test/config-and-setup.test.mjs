import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadConfig, saveRuntimeConfig, readRuntimeConfig } = require('../src/config');
const { inspectYargDir, isNodeVersionSupported } = require('../src/setup');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('loadConfig sets needsSetup=true on fresh install and preserves tokens on save', () => {
  const rootDir = makeTempDir('yarg-cfg-root-');
  const dataDir = path.join(rootDir, 'data');
  try {
    const cfg1 = loadConfig({ rootDir, dataDir, port: 0, disableTunnel: true, chartsDir: path.join(rootDir, 'Charts') });
    assert.equal(cfg1.needsSetup, true);
    assert.equal(cfg1.setupCompleted, false);
    assert.equal(cfg1.port, 0);
    assert.ok(cfg1.workerToken.length >= 16);
    assert.match(cfg1.hostPin, /^\d{6}$/);

    saveRuntimeConfig(dataDir, { setupCompleted: true, maxActiveAiPerDevice: 4 });
    const rt = readRuntimeConfig(dataDir);
    assert.equal(rt.workerToken, cfg1.workerToken);
    assert.equal(rt.hostPin, cfg1.hostPin);
    assert.equal(rt.setupCompleted, true);

    const cfg2 = loadConfig({ rootDir, dataDir, chartsDir: path.join(rootDir, 'Charts') });
    assert.equal(cfg2.needsSetup, false);
    assert.equal(cfg2.setupCompleted, true);
    assert.equal(cfg2.maxActiveAiPerDevice, 4);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('loadConfig precedence: overrides > env > .env > runtime-config.json', () => {
  const rootDir = makeTempDir('yarg-cfg-prec-');
  const dataDir = path.join(rootDir, 'data');
  const oldVal = process.env.MAX_ACTIVE_AI_PER_DEVICE;
  try {
    saveRuntimeConfig(dataDir, { maxActiveAiPerDevice: 3 });
    fs.writeFileSync(path.join(rootDir, '.env'), 'MAX_ACTIVE_AI_PER_DEVICE=5\n', 'utf8');

    delete process.env.MAX_ACTIVE_AI_PER_DEVICE;
    const fromDotEnv = loadConfig({ rootDir, dataDir, chartsDir: path.join(rootDir, 'Charts') });
    assert.equal(fromDotEnv.maxActiveAiPerDevice, 5);
    assert.equal(fromDotEnv.needsSetup, false); // .env present skips forced wizard

    process.env.MAX_ACTIVE_AI_PER_DEVICE = '7';
    const fromEnv = loadConfig({ rootDir, dataDir, chartsDir: path.join(rootDir, 'Charts') });
    assert.equal(fromEnv.maxActiveAiPerDevice, 7);

    const fromOverride = loadConfig({
      rootDir,
      dataDir,
      chartsDir: path.join(rootDir, 'Charts'),
      maxActiveAiPerDevice: 9,
    });
    assert.equal(fromOverride.maxActiveAiPerDevice, 9);
  } finally {
    if (oldVal === undefined) delete process.env.MAX_ACTIVE_AI_PER_DEVICE;
    else process.env.MAX_ACTIVE_AI_PER_DEVICE = oldVal;
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('inspectYargDir accurately detects YARG, BepInEx, and YargRoomBridge.dll', () => {
  const dir = makeTempDir('yarg-inspect-');
  try {
    assert.equal(inspectYargDir(dir).valid, false);

    fs.mkdirSync(path.join(dir, 'YARG_Data', 'Managed'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'YARG.exe'), 'exe');
    fs.writeFileSync(path.join(dir, 'YARG_Data', 'Managed', 'Assembly-CSharp.dll'), 'dll');
    let info = inspectYargDir(dir);
    assert.equal(info.valid, true);
    assert.equal(info.hasBepInEx, false);
    assert.equal(info.hasBridgePlugin, false);

    fs.writeFileSync(path.join(dir, 'winhttp.dll'), 'dll');
    fs.writeFileSync(path.join(dir, 'doorstop_config.ini'), '[General]\n');
    fs.mkdirSync(path.join(dir, 'BepInEx', 'core'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'BepInEx', 'core', 'BepInEx.Preloader.dll'), 'dll');
    info = inspectYargDir(dir);
    assert.equal(info.hasBepInEx, true);
    assert.equal(info.hasBridgePlugin, false);

    fs.mkdirSync(path.join(dir, 'BepInEx', 'plugins', 'YargRoomBridge'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'BepInEx', 'plugins', 'YargRoomBridge', 'YargRoomBridge.dll'), 'dll');
    info = inspectYargDir(dir);
    assert.equal(info.hasBridgePlugin, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isNodeVersionSupported validates >= 22.5.0', () => {
  assert.equal(isNodeVersionSupported('22.5.0'), true);
  assert.equal(isNodeVersionSupported('26.15.0'), true);
  assert.equal(isNodeVersionSupported('22.4.9'), false);
  assert.equal(isNodeVersionSupported('20.18.0'), false);
});

test('check-public-safety catches leaked user path and webhook', () => {
  const dirtyDir = makeTempDir('yarg-safety-dirty-');
  try {
    // Construct strings dynamically so test file itself never trips safety scanner
    const fakePath = ['C:', 'Users', 'jdoe', 'secret.txt'].join('\\');
    const fakeHook = ['https://discord.com/api/webhooks', '123456789012345678', 'abcdefghijklmnopqrstuvwxyz123456'].join('/');
    fs.writeFileSync(path.join(dirtyDir, 'leak.js'), `const p = ${JSON.stringify(fakePath)};\nconst w = ${JSON.stringify(fakeHook)};\n`);

    const scriptPath = path.resolve(process.cwd(), 'scripts', 'check-public-safety.mjs');
    assert.throws(() => {
      execFileSync(process.execPath, [scriptPath, dirtyDir], { stdio: 'pipe' });
    });
  } finally {
    fs.rmSync(dirtyDir, { recursive: true, force: true });
  }
});
