#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(process.cwd());
const TARGET_DIRS = ['src', 'public', 'scripts', 'docs', 'test'];
const files = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && /\.(js|mjs|cjs)$/i.test(entry.name)) files.push(full);
  }
}

for (const d of TARGET_DIRS) {
  walk(path.join(ROOT, d));
}

let failed = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    failed++;
    console.error(`[syntax] FAIL: ${path.relative(ROOT, file)}`);
    if (err.stderr) console.error(err.stderr.toString('utf8'));
  }
}

if (failed > 0) {
  console.error(`[syntax] ${failed} file(s) failed syntax check.`);
  process.exit(1);
}
console.log(`[syntax] OK — checked ${files.length} JS/MJS file(s).`);
