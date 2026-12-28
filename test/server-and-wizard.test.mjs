import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadConfig } = require('../src/config');
const { startServer } = require('../src/server');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitListening(server) {
  if (server.listening) return;
  await new Promise((resolve) => server.once('listening', resolve));
}

test('server serves all pages, blocks remote/CSRF /api/setup calls, and saves wizard config', async () => {
  const tmpRoot = makeTempDir('yarg-srv-test-');
  const dataDir = path.join(tmpRoot, 'data');
  const chartsDir = path.join(tmpRoot, 'Charts');
  const config = loadConfig({
    rootDir: process.cwd(),
    dataDir,
    binDir: path.join(tmpRoot, 'bin'),
    chartsDir,
    port: 0,
    yargBridgePort: 59991,
    disableTunnel: true,
    openDisplay: false,
    yargDir: '',
  });
  // Force fresh-install state regardless of whether developer has local .env
  config.hasEnvFile = false;
  config.setupCompleted = false;
  config.needsSetup = true;

  const ctx = startServer(config, { autoOpen: false });
  try {
    await waitListening(ctx.server);
    const { port } = ctx.server.address();
    const base = `http://127.0.0.1:${port}`;

    for (const route of ['/', '/display', '/host', '/setup', '/setup.js', '/api/status']) {
      const res = await fetch(`${base}${route}`);
      assert.equal(res.status, 200, `Expected 200 for ${route}, got ${res.status}`);
    }

    // Localhost GET /api/setup/status succeeds and reports needsSetup=true
    const statusRes = await fetch(`${base}/api/setup/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.needsSetup, true);
    assert.ok(statusJson.environment.nodeOk);

    // Proxied/remote request is blocked with 403
    const remoteRes = await fetch(`${base}/api/setup/status`, {
      headers: { 'X-Forwarded-For': '203.0.113.42' },
    });
    assert.equal(remoteRes.status, 403);

    // Missing CSRF header is blocked with 403
    const noCsrfRes = await fetch(`${base}/api/setup/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chartsDir }),
    });
    assert.equal(noCsrfRes.status, 403);

    // Valid local save succeeds
    const saveRes = await fetch(`${base}/api/setup/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Yarg-Setup': '1' },
      body: JSON.stringify({
        chartsDir,
        maxActiveAiPerDevice: 3,
        tunnelMode: 'lan',
        openDisplay: false,
      }),
    });
    assert.equal(saveRes.status, 200);
    const saveJson = await saveRes.json();
    assert.equal(saveJson.ok, true);
    assert.equal(saveJson.setupCompleted, true);

    const statusAfter = await (await fetch(`${base}/api/setup/status`)).json();
    assert.equal(statusAfter.needsSetup, false);
    assert.equal(statusAfter.current.maxActiveAiPerDevice, 3);
  } finally {
    ctx.shutdown({ exit: false });
    await new Promise((r) => setTimeout(r, 150));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('GitHub Pages docs/index.html references only existing local assets', () => {
  const docsDir = path.join(process.cwd(), 'docs');
  const htmlPath = path.join(docsDir, 'index.html');
  if (!fs.existsSync(htmlPath)) {
    return; // Created in Step 6
  }
  const html = fs.readFileSync(htmlPath, 'utf8');
  const refs = [];
  const attrRe = /(?:src|href)="([^"]+)"/gi;
  let m;
  while ((m = attrRe.exec(html)) !== null) {
    const val = m[1];
    if (!val || val.startsWith('http://') || val.startsWith('https://') || val.startsWith('#') || val.startsWith('mailto:')) {
      continue;
    }
    const clean = val.split('?')[0].split('#')[0].replace(/^\.\//, '');
    if (clean) refs.push(clean);
  }
  assert.ok(refs.length > 0, 'Expected local asset references in docs/index.html');
  for (const rel of refs) {
    const target = path.join(docsDir, rel);
    assert.equal(fs.existsSync(target), true, `Missing docs asset referenced by docs/index.html: ${rel}`);
  }
});
