import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadConfig, saveRuntimeConfig, readRuntimeConfig } = require('../src/config');
const { YARG_VERSION, YARG_WIN_ZIP_URL, inspectYargDir, isNodeVersionSupported } = require('../src/setup');
const { defaultPrefs, normalizePrefs, VALID_INSTRUMENTS } = require('../src/accounts');
const { createDb } = require('../src/db');
const { processSubmittedScores, getSongLeaderboard } = require('../src/leaderboards');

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

test('setup targets YARG v0.16.0.1 official release', () => {
  assert.equal(YARG_VERSION, 'v0.16.0.1');
  assert.equal(
    YARG_WIN_ZIP_URL,
    'https://github.com/YARC-Official/YARG/releases/download/v0.16.0.1/YARG_v0.16.0.1-Windows-x64.zip'
  );
});

test('account prefs support v0.16 sixFret, PartyVocals, SixLaneKeys, proKeysChordNames, and SP normalization', () => {
  const d = defaultPrefs();
  assert.ok(d.sixFret);
  assert.equal(d.sixFret.preferredInstrument, 'SixFretGuitar');
  assert.equal(d.guitar.starPowerActivation, 'RightmostNote');
  assert.equal(d.keys.proKeysChordNames, false);
  assert.ok(VALID_INSTRUMENTS.vocals.includes('PartyVocals'));
  assert.ok(VALID_INSTRUMENTS.keys.includes('SixLaneKeys'));

  const n = normalizePrefs({
    guitar: { starPowerActivation: 'Freestyle' },
    sixFret: { preferredInstrument: 'SixFretBass', difficulty: 'Hard', noteSpeed: 7.5 },
    drums: { starPowerActivation: 'RightmostLane' },
    vocals: { preferredInstrument: 'PartyVocals' },
    keys: { preferredInstrument: 'SixLaneKeys', proKeysChordNames: true },
  });
  assert.equal(n.guitar.starPowerActivation, 'RightmostNote');
  assert.equal(n.drums.starPowerActivation, 'RightmostNote');
  assert.equal(n.sixFret.preferredInstrument, 'SixFretBass');
  assert.equal(n.sixFret.difficulty, 'Hard');
  assert.equal(n.sixFret.noteSpeed, 7.5);
  assert.equal(n.vocals.preferredInstrument, 'PartyVocals');
  assert.equal(n.keys.preferredInstrument, 'SixLaneKeys');
  assert.equal(n.keys.proKeysChordNames, true);
});

test('leaderboards accept v0.16 SixFretGuitar, PartyVocals, and SixLaneKeys scores', () => {
  const dir = makeTempDir('yarg-lb-v16-');
  const db = createDb(path.join(dir, 'test.db'));
  try {
    const a1 = db.createAccount({
      id: '11111111-1111-1111-1111-111111111111',
      displayName: 'Alex',
      usernameKey: 'alex',
      passwordHash: 'salt:hash',
      prefs: defaultPrefs(),
    });
    const a2 = db.createAccount({
      id: '22222222-2222-2222-2222-222222222222',
      displayName: 'Maya',
      usernameKey: 'maya',
      passwordHash: 'salt:hash',
      prefs: defaultPrefs(),
    });

    const res = processSubmittedScores({
      db,
      accountsMgr: null,
      discordMgr: null,
      yargBridge: null,
      queue: null,
      body: {
        scores: [
          {
            accountId: a1.id,
            songHash: 'hash-6f',
            songName: 'Test Six Fret',
            songArtist: 'Test Band',
            instrument: 'SixFretGuitar',
            difficulty: 'Expert',
            score: 120000,
            percent: 98.5,
            stars: 5,
            isFc: false,
            songSpeed: 1.0,
            enginePresetName: 'Casual',
          },
          {
            accountId: a2.id,
            songHash: 'hash-pv',
            songName: 'Test Party Vocals',
            songArtist: 'Test Band',
            instrument: 'PartyVocals',
            difficulty: 'Medium',
            score: 85000,
            percent: 95.0,
            stars: 5,
            isFc: false,
            songSpeed: 1.0,
            enginePresetName: 'Default',
          },
          {
            accountId: a1.id,
            songHash: 'hash-6k',
            songName: 'Test Six Lane Keys',
            songArtist: 'Test Band',
            instrument: 'SixLaneKeys',
            difficulty: 'Hard',
            score: 91000,
            percent: 92.2,
            stars: 4,
            isFc: false,
            songSpeed: 1.0,
            enginePresetName: 'Default',
          },
        ],
      },
    });
    assert.equal(res.saved, 3);
    const lb6f = getSongLeaderboard({ db, accountsMgr: null, songHash: 'hash-6f', instrument: 'SixFretGuitar', difficulty: 'Expert' });
    assert.equal(lb6f.entries.length, 1);
    assert.equal(lb6f.entries[0].isRanked, true);
    assert.equal(lb6f.entries[0].displayName, 'Alex');

    const lbPv = getSongLeaderboard({ db, accountsMgr: null, songHash: 'hash-pv', instrument: 'PartyVocals', difficulty: 'Medium' });
    assert.equal(lbPv.entries.length, 1);
    assert.equal(lbPv.entries[0].displayName, 'Maya');

    const lb6k = getSongLeaderboard({ db, accountsMgr: null, songHash: 'hash-6k', instrument: 'SixLaneKeys', difficulty: 'Hard' });
    assert.equal(lb6k.entries.length, 1);
    assert.equal(lb6k.entries[0].instrument, 'SixLaneKeys');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
