#!/usr/bin/env node
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadConfig } = require('../src/config');
const {
  detectEnvironment,
  detectYargInstallations,
  installYargParty,
} = require('../src/setup');

function parseArgs(argv) {
  const args = { detect: false, mode: '', source: '', target: '', backup: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--detect') args.detect = true;
    else if (a === '--no-backup') args.backup = false;
    else if (a === '--mode' && argv[i + 1]) args.mode = argv[++i];
    else if (a === '--source' && argv[i + 1]) args.source = argv[++i];
    else if (a === '--target' && argv[i + 1]) args.target = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log(`Usage: node scripts/install-yarg-party.mjs [options]

Options:
  --detect                List detected YARG installations and environment status
  --mode <mode>           Install mode: clone | download | patch
  --source <dir>          Source YARG folder (for clone mode)
  --target <dir>          Target YARG folder (defaults to ./YARG)
  --no-backup             Skip backing up existing YARG saves
`);
      process.exit(0);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const env = detectEnvironment({ config });
  const installs = detectYargInstallations({
    rootDir: config.rootDir,
    configuredYargDir: config.yargDir,
  });

  if (args.detect || !args.mode) {
    console.log(JSON.stringify({ environment: env, installs }, null, 2));
    return;
  }

  const res = await installYargParty({
    mode: args.mode,
    sourceYargDir: args.source,
    targetYargDir: args.target,
    backupSaves: args.backup,
    config,
    onProgress({ percent, step, log }) {
      const prefix = `[${String(percent).padStart(3, ' ')}%]`;
      console.log(`${prefix} ${step}${log ? ` — ${log}` : ''}`);
    },
  });

  console.log('\nDone:', JSON.stringify(res, null, 2));
}

main().catch((err) => {
  console.error('Setup failed:', err.message);
  process.exit(1);
});
