#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(process.argv[2] || process.cwd());

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'data',
  'bin',
  'YARG',
  'backups',
  'downloads',
  'dist',
  '.worktrees',
  'obj',
]);

const FORBIDDEN_PATH_PATTERNS = [
  { re: /(^|\/)\.env($|\.(?!example$))/i, reason: 'Real .env file must never be tracked' },
  { re: /^data\//i, reason: 'Runtime data directory must never be tracked' },
  { re: /^bin\//i, reason: 'Local binary directory must never be tracked' },
  { re: /^YARG\//i, reason: 'Game binaries must never be tracked' },
  { re: /^backups\//i, reason: 'Personal backups must never be tracked' },
  { re: /^downloads\//i, reason: 'Downloaded archives must never be tracked' },
  { re: /(^|\/)node_modules\//i, reason: 'node_modules must never be tracked' },
  { re: /^dist\//i, reason: 'Build dist artifacts must never be tracked' },
  { re: /(^|\/)Directory\.Build\.user\.props$/i, reason: 'Local user MSBuild override must never be tracked' },
  { re: /\.(db|db-shm|db-wal|exe|dll|zip|tar\.gz)$/i, reason: 'Binary or database artifact must never be tracked' },
];

const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.cs', '.csproj', '.props', '.py', '.json',
  '.yml', '.yaml', '.md', '.txt', '.html', '.css', '.bat', '.ps1', '.sh',
  '.example', '.ini', '.ipynb', '',
]);

const CONTENT_PATTERNS = [
  {
    name: 'hardcoded-user-path',
    re: /[A-Za-z]:[\\/]+Users[\\/]+(?!<user>|YourName|username|runneradmin|example)[A-Za-z0-9._-]+/gi,
    reason: 'Hardcoded Windows user home path detected',
  },
  {
    name: 'discord-webhook',
    re: /https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}/gi,
    reason: 'Live Discord webhook URL detected',
  },
  {
    name: 'cloudflare-jwt',
    re: /\beyJ[A-Za-z0-9_-]{80,}\b/g,
    reason: 'Possible JWT / Cloudflare tunnel token detected',
  },
  {
    name: 'github-pat',
    re: /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g,
    reason: 'GitHub Personal Access Token detected',
  },
  {
    name: 'private-key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
    reason: 'Private key block detected',
  },
  {
    name: 'personal-email',
    re: /\b[a-zA-Z0-9._%+-]+@(?:gmail|yahoo|outlook|hotmail|icloud)\.com\b/gi,
    reason: 'Personal email address detected',
  },
];

function listFiles(rootDir) {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (out) {
      return out.split('\0').filter(Boolean);
    }
  } catch {
    // Fallback to directory walk when outside git or no tracked files yet
  }

  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        if (rel === 'plugin/bin' || rel === 'plugin/dist') continue;
        walk(full);
      } else if (entry.isFile()) {
        if (entry.name === '.env' || entry.name === 'Directory.Build.user.props') continue;
        files.push(rel);
      }
    }
  }
  walk(rootDir);
  return files;
}

function scan() {
  const files = listFiles(ROOT);
  const violations = [];

  for (const relRaw of files) {
    const rel = relRaw.replace(/\\/g, '/');
    for (const rule of FORBIDDEN_PATH_PATTERNS) {
      if (rule.re.test(rel)) {
        violations.push({ file: rel, line: 0, reason: rule.reason, match: rel });
      }
    }

    const fullPath = path.join(ROOT, rel);
    if (!fs.existsSync(fullPath)) continue;
    const ext = path.extname(rel).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext) && path.basename(rel) !== '.env.example') continue;

    // Skip scanning self for regex definitions
    if (rel === 'scripts/check-public-safety.mjs') continue;

    let text;
    try {
      const stat = fs.statSync(fullPath);
      if (stat.size > 5 * 1024 * 1024) continue;
      text = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }

    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const pat of CONTENT_PATTERNS) {
        pat.re.lastIndex = 0;
        const m = pat.re.exec(line);
        if (m) {
          violations.push({
            file: rel,
            line: i + 1,
            reason: `${pat.reason} (${pat.name})`,
            match: m[0].slice(0, 80),
          });
        }
      }
    }
  }

  if (violations.length > 0) {
    console.error(`[safety] FAILED — found ${violations.length} violation(s):`);
    for (const v of violations) {
      const loc = v.line > 0 ? `${v.file}:${v.line}` : v.file;
      console.error(`  - ${loc}: ${v.reason} -> ${v.match}`);
    }
    process.exit(1);
  }

  console.log(`[safety] OK — scanned ${files.length} file(s), 0 violations.`);
}

scan();
