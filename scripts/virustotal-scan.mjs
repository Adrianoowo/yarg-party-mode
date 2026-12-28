#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
let outFile = '';
const targetFiles = [];
for (let i = 0; i < args.length; i++) {
  if (i === outIndex) {
    outFile = args[++i] || '';
  } else if (args[i] !== '--out') {
    targetFiles.push(path.resolve(args[i]));
  }
}

if (!targetFiles.length) {
  console.error('Usage: node scripts/virustotal-scan.mjs <file...> [--out notes.md]');
  process.exit(1);
}

const apiKey = String(process.env.VIRUSTOTAL_API_KEY || '').trim();

function sha256(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').toLowerCase();
}

async function scanFileWithVt(filePath, hash) {
  const name = path.basename(filePath);
  const guiUrl = `https://www.virustotal.com/gui/file/${hash}`;
  if (!apiKey) {
    return {
      name,
      hash,
      guiUrl,
      status: 'Pending (add `VIRUSTOTAL_API_KEY` secret for auto-upload)',
    };
  }

  // First check if VirusTotal already knows this exact SHA-256
  try {
    const existing = await fetch(`https://www.virustotal.com/api/v3/files/${hash}`, {
      headers: { 'x-apikey': apiKey },
    });
    if (existing.ok) {
      const json = await existing.json();
      const stats = json?.data?.attributes?.last_analysis_stats;
      if (stats) {
        const mal = Number(stats.malicious || 0);
        const total = Object.values(stats).reduce((a, b) => a + Number(b || 0), 0);
        return { name, hash, guiUrl, status: `${mal} / ${total} engines flagged` };
      }
    }
  } catch {}

  // Upload file for analysis
  try {
    const bytes = fs.readFileSync(filePath);
    const form = new FormData();
    form.append('file', new Blob([bytes]), name);

    const upRes = await fetch('https://www.virustotal.com/api/v3/files', {
      method: 'POST',
      headers: { 'x-apikey': apiKey },
      body: form,
    });
    if (!upRes.ok) {
      return { name, hash, guiUrl, status: `Upload failed (HTTP ${upRes.status})` };
    }
    const upJson = await upRes.json();
    const analysisId = upJson?.data?.id;
    if (!analysisId) {
      return { name, hash, guiUrl, status: 'Submitted (no analysis ID returned)' };
    }

    // Poll analysis for up to ~90 seconds
    for (let attempt = 0; attempt < 9; attempt++) {
      await new Promise((r) => setTimeout(r, 10_000));
      const pollRes = await fetch(`https://www.virustotal.com/api/v3/analyses/${encodeURIComponent(analysisId)}`, {
        headers: { 'x-apikey': apiKey },
      });
      if (!pollRes.ok) continue;
      const pollJson = await pollRes.json();
      const attrs = pollJson?.data?.attributes;
      if (attrs?.status === 'completed' && attrs?.stats) {
        const mal = Number(attrs.stats.malicious || 0);
        const total = Object.values(attrs.stats).reduce((a, b) => a + Number(b || 0), 0);
        return { name, hash, guiUrl, status: `${mal} / ${total} engines flagged` };
      }
    }
    return { name, hash, guiUrl, status: 'Analysis queued (check link shortly)' };
  } catch (err) {
    return { name, hash, guiUrl, status: `VT error: ${err.message}` };
  }
}

async function main() {
  const rows = [];
  for (const file of targetFiles) {
    if (!fs.existsSync(file)) continue;
    const hash = sha256(file);
    rows.push(await scanFileWithVt(file, hash));
  }

  const lines = [
    '## Verification, Checksums & VirusTotal',
    '',
    'Built transparently from public source via GitHub Actions with Artifact Build Provenance attestations.',
    '',
    '| Artifact | SHA-256 | VirusTotal |',
    '| --- | --- | --- |',
    ...rows.map((r) => `| \`${r.name}\` | \`${r.hash}\` | [${r.status}](${r.guiUrl}) |`),
    '',
    '### Verify locally (PowerShell)',
    '```powershell',
    'Get-FileHash .\\yarg-party-mode-*-win-x64.zip -Algorithm SHA256',
    '```',
  ];

  const md = lines.join('\n') + '\n';
  if (outFile) {
    fs.writeFileSync(path.resolve(outFile), md, 'utf8');
  }
  console.log(md);
}

main().catch((err) => {
  console.error('[vt] Failed:', err.message);
  process.exit(1);
});
