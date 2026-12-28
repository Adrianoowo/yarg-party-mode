#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');

const ROOT = path.resolve(process.cwd());
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function parseArgs(argv) {
  const args = {
    version: `v${pkg.version}`,
    pluginDll: '',
    outDir: path.join(ROOT, 'dist'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--version' && argv[i + 1]) args.version = argv[++i];
    else if (a === '--plugin-dll' && argv[i + 1]) args.pluginDll = path.resolve(argv[++i]);
    else if (a === '--out-dir' && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
  }
  return args;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toLowerCase();
}

function addDirToZip(zip, absDir, zipPrefix) {
  if (!fs.existsSync(absDir)) return;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const full = path.join(absDir, entry.name);
    const rel = `${zipPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      if (['node_modules', 'bin', 'obj', 'dist', '__pycache__'].includes(entry.name)) continue;
      addDirToZip(zip, full, rel);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.pyc') || entry.name === 'Directory.Build.user.props' || entry.name === '.env') continue;
      zip.addLocalFile(full, path.posix.dirname(rel), entry.name);
    }
  }
}

function addFileIfExists(zip, absPath, zipName = '') {
  if (!fs.existsSync(absPath)) return;
  const targetName = zipName || path.basename(absPath);
  const zipDir = path.posix.dirname(targetName);
  zip.addLocalFile(absPath, zipDir === '.' ? '' : zipDir, path.posix.basename(targetName));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = args.version.replace(/[^A-Za-z0-9._-]/g, '');
  const outDir = args.outDir;
  fs.mkdirSync(outDir, { recursive: true });

  const pluginCandidate = args.pluginDll || path.join(ROOT, 'plugin', 'dist', 'YargRoomBridge.dll');
  const hasPluginDll = fs.existsSync(pluginCandidate);

  const zip = new AdmZip();
  addDirToZip(zip, path.join(ROOT, 'src'), 'src');
  addDirToZip(zip, path.join(ROOT, 'public'), 'public');
  addDirToZip(zip, path.join(ROOT, 'colab'), 'colab');
  addDirToZip(zip, path.join(ROOT, 'scripts'), 'scripts');

  // Plugin source files (no bin/obj/Directory.Build.user.props)
  const pluginDir = path.join(ROOT, 'plugin');
  if (fs.existsSync(pluginDir)) {
    for (const entry of fs.readdirSync(pluginDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (
        entry.name.endsWith('.cs') ||
        entry.name === 'YargRoomBridge.csproj' ||
        entry.name === 'Directory.Build.user.props.example' ||
        entry.name === 'build.bat'
      ) {
        addFileIfExists(zip, path.join(pluginDir, entry.name), `plugin/${entry.name}`);
      }
    }
  }

  if (hasPluginDll) {
    addFileIfExists(zip, pluginCandidate, 'plugin/dist/YargRoomBridge.dll');
  }

  for (const file of [
    'package.json',
    'package-lock.json',
    '.env.example',
    'start-party-mode.bat',
    'start-yarg-room.bat',
    'README.md',
    'LICENSE',
    'SECURITY.md',
  ]) {
    addFileIfExists(zip, path.join(ROOT, file), file);
  }

  // Verify zip contains no forbidden personal files
  const forbidden = [
    /(^|\/)\.env$/i,
    /(^|\/)data\//i,
    /(^|\/)node_modules\//i,
    /(^|\/)YARG\.exe$/i,
    /(^|\/)Directory\.Build\.user\.props$/i,
    /(^|\/)yarg-room\.db/i,
  ];
  for (const e of zip.getEntries()) {
    const name = e.entryName.replace(/\\/g, '/');
    for (const re of forbidden) {
      if (re.test(name)) {
        throw new Error(`Forbidden entry detected in release zip: ${name}`);
      }
    }
  }

  const zipName = `yarg-party-mode-${version}-win-x64.zip`;
  const zipPath = path.join(outDir, zipName);
  zip.writeZip(zipPath);

  const outputs = [zipPath];
  if (hasPluginDll) {
    const dllName = `YargRoomBridge-${version}.dll`;
    const dllOut = path.join(outDir, dllName);
    fs.copyFileSync(pluginCandidate, dllOut);
    outputs.push(dllOut);
  }

  const sumsLines = outputs.map((p) => `${sha256File(p)}  ${path.basename(p)}`);
  const sumsPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(sumsPath, sumsLines.join('\n') + '\n', 'utf8');

  console.log(`[package] Built ${zipPath} (${zip.getEntries().length} entries)`);
  if (hasPluginDll) {
    console.log(`[package] Copied standalone plugin DLL to ${outputs[1]}`);
  } else {
    console.log('[package] Note: no plugin DLL found; packaged server + plugin source only.');
  }
  console.log(`[package] Wrote ${sumsPath}:\n${sumsLines.join('\n')}`);
}

main();
