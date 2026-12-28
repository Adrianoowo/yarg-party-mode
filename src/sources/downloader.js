const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const AdmZip = require('adm-zip');

const execFileAsync = promisify(execFile);

function sanitizeName(str, maxLen = 96) {
  const cleaned = String(str || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  return (cleaned || 'Unknown Song').slice(0, maxLen).trim();
}

function uniquePath(baseDir, baseName, ext = '') {
  let candidate = path.join(baseDir, `${baseName}${ext}`);
  if (!fs.existsSync(candidate)) return candidate;
  for (let i = 2; i < 1000; i++) {
    candidate = path.join(baseDir, `${baseName} (${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(baseDir, `${baseName}-${Date.now()}${ext}`);
}

function detectFileKind(filePath, filenameHint = '') {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(16);
    const n = fs.readSync(fd, head, 0, 16, 0);
    if (n >= 6 && head.subarray(0, 6).toString('ascii') === 'SNGPKG') return 'sng';
    if (n >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05)) return 'zip';
    if (n >= 4) {
      const m4 = head.subarray(0, 4).toString('ascii');
      if (m4 === 'CON ' || m4 === 'LIVE' || m4 === 'PIRS') return 'rb3con';
      if (m4 === 'Rar!') return 'rar';
    }
    if (n >= 6 && head[0] === 0x37 && head[1] === 0x7a && head[2] === 0xbc && head[3] === 0xaf) return '7z';
    const textHead = head.toString('utf8').trimStart().toLowerCase();
    if (textHead.startsWith('<!doctype') || textHead.startsWith('<html')) return 'html';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }

  const lower = String(filenameHint || '').toLowerCase();
  if (lower.endsWith('.sng')) return 'sng';
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.rb3con') || lower.endsWith('_rb3con')) return 'rb3con';
  if (lower.endsWith('.rar')) return 'rar';
  if (lower.endsWith('.7z')) return '7z';
  return 'unknown';
}

function parseDispositionFilename(headerVal) {
  if (!headerVal) return '';
  const utf8Match = headerVal.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match) {
    try { return decodeURIComponent(utf8Match[1].trim()); } catch {}
  }
  const plainMatch = headerVal.match(/filename="?([^";]+)"?/i);
  return plainMatch ? plainMatch[1].trim() : '';
}

async function downloadToTemp(url, destPath, { onProgress, abortSignal, maxBytes = 500 * 1024 * 1024 } = {}) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  };
  if (url.includes('rhythmverse.co')) {
    headers['Referer'] = 'https://rhythmverse.co/songfiles/game';
  }

  const res = await fetch(url, { headers, redirect: 'follow', signal: abortSignal });
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (HTTP ${res.status})`);
  }

  const totalBytes = Number(res.headers.get('content-length') || 0);
  if (totalBytes > maxBytes) {
    throw new Error(`File exceeds max allowed size (${Math.round(maxBytes / (1024 * 1024))} MB)`);
  }

  const dispName = parseDispositionFilename(res.headers.get('content-disposition'));
  let downloaded = 0;
  let lastPct = -1;

  const nodeStream = Readable.fromWeb(res.body);
  nodeStream.on('data', (chunk) => {
    downloaded += chunk.length;
    if (downloaded > maxBytes) {
      nodeStream.destroy(new Error('File exceeded max download size'));
      return;
    }
    if (totalBytes > 0 && onProgress) {
      const pct = Math.min(95, Math.round((downloaded / totalBytes) * 90));
      if (pct !== lastPct) {
        lastPct = pct;
        onProgress(pct, downloaded, totalBytes);
      }
    }
  });

  const out = fs.createWriteStream(destPath);
  await pipeline(nodeStream, out, { signal: abortSignal });

  return {
    bytes: downloaded,
    filename: dispName || path.basename(new URL(res.url || url).pathname),
    contentType: res.headers.get('content-type') || '',
  };
}

function findSongIniRecursive(dirPath, depth = 0) {
  if (depth > 3 || !fs.existsSync(dirPath)) return null;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const e of entries) {
    if (e.isFile() && e.name.toLowerCase() === 'song.ini') {
      return path.join(dirPath, e.name);
    }
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const found = findSongIniRecursive(path.join(dirPath, e.name), depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function ensureAiSongIniTags(songDir) {
  const iniPath = findSongIniRecursive(songDir, 2);
  if (!iniPath) return;

  let text = fs.readFileSync(iniPath, 'utf8');
  const lines = text.split(/\r?\n/);
  let hasSource = false;
  let hasIcon = false;
  let songSectionIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^\[song\]$/i.test(trimmed)) {
      songSectionIdx = i;
      continue;
    }
    if (/^source\s*=/i.test(trimmed)) {
      lines[i] = 'source = AI';
      hasSource = true;
    } else if (/^icon\s*=/i.test(trimmed)) {
      const val = trimmed.split('=').slice(1).join('=').trim();
      if (!val || val.toLowerCase() === 'ai') {
        lines[i] = 'icon = AI';
      }
      hasIcon = true;
    }
  }

  const toAppend = [];
  if (!hasIcon) toAppend.push('icon = AI');
  if (!hasSource) toAppend.push('source = AI');

  if (toAppend.length > 0) {
    if (songSectionIdx >= 0) {
      lines.splice(songSectionIdx + 1, 0, ...toAppend);
    } else {
      lines.unshift('[Song]', ...toAppend);
    }
  }

  fs.writeFileSync(iniPath, lines.join('\n'), 'utf8');
}

function flattenSingleWrapperDir(resolvedRoot) {
  const topEntries = fs.readdirSync(resolvedRoot, { withFileTypes: true }).filter((e) => e.name !== '__MACOSX');
  if (topEntries.length === 1 && topEntries[0].isDirectory()) {
    const innerDir = path.join(resolvedRoot, topEntries[0].name);
    const innerItems = fs.readdirSync(innerDir);
    if (innerItems.some((n) => n.toLowerCase() === 'song.ini' || n.toLowerCase().startsWith('notes.'))) {
      for (const item of innerItems) {
        const src = path.join(innerDir, item);
        const dst = path.join(resolvedRoot, item);
        if (!fs.existsSync(dst)) {
          fs.renameSync(src, dst);
        }
      }
      try { fs.rmSync(innerDir, { recursive: true, force: true }); } catch {}
    }
  }
}

function safeExtractZip(zipPath, targetDir) {
  const zip = new AdmZip(zipPath);
  const resolvedRoot = path.resolve(targetDir);
  fs.mkdirSync(resolvedRoot, { recursive: true });

  const entries = zip.getEntries();
  if (!entries.length) {
    throw new Error('Zip archive is empty');
  }

  for (const entry of entries) {
    const relName = entry.entryName.replace(/\\/g, '/');
    if (!relName || relName.startsWith('/') || relName.includes('..')) {
      throw new Error(`Unsafe zip entry path: ${entry.entryName}`);
    }
    const outPath = path.resolve(resolvedRoot, relName);
    if (!outPath.startsWith(resolvedRoot + path.sep) && outPath !== resolvedRoot) {
      throw new Error(`Zip slip blocked: ${entry.entryName}`);
    }
    if (entry.isDirectory) {
      fs.mkdirSync(outPath, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, entry.getData());
    }
  }

  flattenSingleWrapperDir(resolvedRoot);
}

function moveFileReplace(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    if (err.code === 'EXDEV') {
      fs.copyFileSync(src, dst);
      fs.unlinkSync(src);
    } else {
      throw err;
    }
  }
}

async function installChartFile(tempPath, { originalFilename = '', title = '', artist = '', isAi = false, config }) {
  const kind = detectFileKind(tempPath, originalFilename);
  if (kind === 'html') {
    throw new Error('Downloaded link returned an HTML webpage instead of a chart file (likely needs manual download from host site)');
  }

  const baseRoot = isAi
    ? config.aiChartsDir
    : (config.downloadedChartsDir || path.join(config.chartsDir, 'Downloaded'));
  fs.mkdirSync(baseRoot, { recursive: true });

  const labelBase = sanitizeName(
    artist && title ? `${artist} - ${title}` : title || path.basename(originalFilename, path.extname(originalFilename))
  );

  if (kind === 'sng') {
    const dst = uniquePath(baseRoot, labelBase, '.sng');
    moveFileReplace(tempPath, dst);
    return dst;
  }

  if (kind === 'rb3con') {
    const rawExt = path.extname(originalFilename || '');
    const ext = rawExt.toLowerCase() === '.rb3con' ? '.rb3con' : '_rb3con';
    const dst = uniquePath(baseRoot, labelBase, ext);
    moveFileReplace(tempPath, dst);
    return dst;
  }

  if (kind === 'zip') {
    const folderDst = uniquePath(baseRoot, labelBase, '');
    try {
      safeExtractZip(tempPath, folderDst);
      // Verify it contains a valid song or nested .sng
      const ini = findSongIniRecursive(folderDst, 2);
      const folderFiles = fs.readdirSync(folderDst);
      const hasChartFiles =
        Boolean(ini) ||
        folderFiles.some((f) => /\.(sng|mid|chart|rb3con)$/i.test(f) || f.toLowerCase().endsWith('_rb3con'));

      if (!hasChartFiles) {
        throw new Error('Extracted archive did not contain song.ini, notes.mid, notes.chart, or .sng');
      }

      if (isAi) {
        ensureAiSongIniTags(folderDst);
      }
      return folderDst;
    } catch (err) {
      try { fs.rmSync(folderDst, { recursive: true, force: true }); } catch {}
      throw err;
    } finally {
      try { fs.unlinkSync(tempPath); } catch {}
    }
  }

  if (kind === 'rar' || kind === '7z') {
    const folderDst = uniquePath(baseRoot, labelBase, '');
    fs.mkdirSync(folderDst, { recursive: true });
    try {
      await execFileAsync('tar', ['-xf', tempPath, '-C', folderDst], { timeout: 60_000 });
      flattenSingleWrapperDir(folderDst);
      if (isAi) {
        ensureAiSongIniTags(folderDst);
      }
      return folderDst;
    } catch {
      try { fs.rmSync(folderDst, { recursive: true, force: true }); } catch {}
      throw new Error(`Archive format (${kind}) could not be extracted automatically. Please upload a .zip or .sng file.`);
    } finally {
      try { fs.unlinkSync(tempPath); } catch {}
    }
  }

  throw new Error('Unrecognized chart file format (expected .sng, .zip, or .rb3con)');
}

module.exports = {
  sanitizeName,
  downloadToTemp,
  installChartFile,
  ensureAiSongIniTags,
};
