const fs = require('node:fs');
const path = require('node:path');

function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function parseSongIni(iniPath) {
  const content = fs.readFileSync(iniPath, 'utf8');
  const data = {};
  let inSongSection = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      const sec = line.slice(1, -1).trim().toLowerCase();
      inSongSection = sec === 'song';
      continue;
    }
    if (!inSongSection && Object.keys(data).length > 0 && line.startsWith('[')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim();
    if (!(key in data) || inSongSection) {
      data[key] = val;
    }
  }
  if (!data.name && !data.artist) return null;
  return {
    title: data.name || path.basename(path.dirname(iniPath)),
    artist: data.artist || 'Unknown Artist',
    album: data.album || '',
    charter: data.charter || data.frets || '',
    icon: data.icon || '',
    sourceTag: data.source || '',
    lengthMs: Number(data.song_length) || 0,
    instruments: extractInstrumentsFromMeta(data),
    format: 'folder',
    path: path.dirname(iniPath),
  };
}

function extractInstrumentsFromMeta(meta) {
  const hasDiff = (k) => {
    if (meta[k] === undefined || meta[k] === '') return false;
    const n = Number(meta[k]);
    return Number.isFinite(n) && n >= 0;
  };
  return {
    guitar: hasDiff('diff_guitar') || hasDiff('diff_guitar_coop') || hasDiff('diff_rhythm'),
    bass: hasDiff('diff_bass'),
    drums: hasDiff('diff_drums') || hasDiff('diff_drums_real'),
    vocals: hasDiff('diff_vocals') || hasDiff('diff_vocals_harm'),
    keys: hasDiff('diff_keys') || hasDiff('diff_keys_real'),
  };
}

function parseSngHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(42);
    const bytesRead = fs.readSync(fd, head, 0, 42, 0);
    if (bytesRead < 42) return null;
    if (head.subarray(0, 6).toString('ascii') !== 'SNGPKG') return null;

    const metaLenBig = head.readBigUInt64LE(26);
    const metaCountBig = head.readBigUInt64LE(34);
    const metaLen = Number(metaLenBig);
    const metaCount = Number(metaCountBig);

    if (!Number.isFinite(metaLen) || metaLen <= 0 || metaLen > 512 * 1024) return null;

    const buf = Buffer.alloc(metaLen);
    const readMeta = fs.readSync(fd, buf, 0, metaLen, 34);
    let offset = 8; // skip metaCount (already read at 34..41)
    const meta = {};
    const maxPairs = Math.min(metaCount, 200);
    for (let i = 0; i < maxPairs && offset + 8 <= readMeta; i++) {
      const kLen = buf.readInt32LE(offset);
      offset += 4;
      if (kLen < 0 || offset + kLen + 4 > readMeta) break;
      const key = buf.subarray(offset, offset + kLen).toString('utf8').toLowerCase();
      offset += kLen;
      const vLen = buf.readInt32LE(offset);
      offset += 4;
      if (vLen < 0 || offset + vLen > readMeta) break;
      const val = buf.subarray(offset, offset + vLen).toString('utf8');
      offset += vLen;
      meta[key] = val;
    }

    return {
      title: meta.name || path.basename(filePath, '.sng'),
      artist: meta.artist || 'Unknown Artist',
      album: meta.album || '',
      charter: meta.charter || '',
      icon: meta.icon || '',
      sourceTag: meta.source || '',
      lengthMs: Number(meta.song_length) || 0,
      instruments: extractInstrumentsFromMeta(meta),
      format: 'sng',
      path: filePath,
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function parseConHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(0x0500);
    const bytesRead = fs.readSync(fd, head, 0, head.length, 0);
    if (bytesRead < 4) return null;
    const magic = head.subarray(0, 4).toString('ascii');
    if (magic !== 'CON ' && magic !== 'LIVE' && magic !== 'PIRS') return null;

    // Xbox 360 STFS display name starts at 0x0411 (UTF-16BE, 128 bytes)
    let displayName = '';
    if (bytesRead >= 0x0491) {
      const raw = head.subarray(0x0411, 0x0491);
      // Swap BE to LE to decode UTF-16
      const swapped = Buffer.alloc(raw.length);
      for (let i = 0; i + 1 < raw.length; i += 2) {
        swapped[i] = raw[i + 1];
        swapped[i + 1] = raw[i];
      }
      displayName = swapped.toString('utf16le').replace(/\0.*$/, '').trim();
    }

    const baseName = path.basename(filePath).replace(/\.rb3con$|_rb3con$/i, '');
    const label = displayName || baseName;
    let artist = '';
    let title = label;
    const sep = label.indexOf(' - ');
    if (sep > 0) {
      artist = label.slice(0, sep).trim();
      title = label.slice(sep + 3).trim();
    }

    return {
      title,
      artist: artist || 'RB3CON',
      album: '',
      charter: '',
      icon: 'rb3con',
      sourceTag: '',
      lengthMs: 0,
      instruments: {},
      format: 'rb3con',
      path: filePath,
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function createLibrary(config) {
  let songs = [];
  let keySet = new Set();
  let lastScanAt = 0;

  function scanDir(dirPath, isAutogenRoot = false, depth = 0) {
    if (depth > 8 || !dirPath || !fs.existsSync(dirPath)) return;
    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    const hasIni = entries.some((e) => e.isFile() && e.name.toLowerCase() === 'song.ini');
    if (hasIni) {
      const parsed = parseSongIni(path.join(dirPath, 'song.ini'));
      if (parsed) {
        if (isAutogenRoot && !parsed.sourceTag) parsed.sourceTag = 'AI';
        addSong(parsed);
      }
      return;
    }

    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const subAutogen = isAutogenRoot || (depth === 0 && entry.name.toLowerCase() === 'autogenerated');
        scanDir(full, subAutogen, depth + 1);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.sng')) {
          const parsed = parseSngHeader(full);
          if (parsed) addSong(parsed);
        } else if (lower.endsWith('.rb3con') || lower.endsWith('_rb3con') || !path.extname(lower)) {
          const parsed = parseConHeader(full);
          if (parsed) addSong(parsed);
        }
      }
    }
  }

  function addSong(song) {
    const normTitle = normalizeText(song.title);
    const normArtist = normalizeText(song.artist);
    song._searchBlob = `${normArtist} ${normTitle} ${normalizeText(song.album)}`.trim();
    song._key = `${normArtist}::${normTitle}`;
    song._titleOnlyKey = normTitle;
    songs.push(song);
    if (normTitle) {
      keySet.add(song._key);
    }
  }

  function rescan() {
    songs = [];
    keySet = new Set();
    const roots = [config.chartsDir, ...config.extraChartDirs];
    for (const r of roots) {
      scanDir(r, false, 0);
    }
    lastScanAt = Date.now();
    return songs.length;
  }

  function isInstalled(artist, title) {
    const nt = normalizeText(title);
    const na = normalizeText(artist);
    if (!nt) return false;
    if (keySet.has(`${na}::${nt}`)) return true;
    for (const s of songs) {
      if (s._titleOnlyKey === nt && (na === '' || s._searchBlob.includes(na) || na.includes(normalizeText(s.artist)))) {
        return true;
      }
    }
    return false;
  }

  function searchLocal(query, limit = 20) {
    const tokens = normalizeText(query).split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    const matches = [];
    for (const s of songs) {
      let score = 0;
      let matchedAll = true;
      for (const tok of tokens) {
        if (s._searchBlob.includes(tok)) {
          score += 1;
        } else {
          matchedAll = false;
          break;
        }
      }
      if (matchedAll) {
        matches.push({
          id: `local:${s.path}`,
          source: s.sourceTag.toLowerCase() === 'ai' || s.icon.toLowerCase() === 'ai' ? 'local-ai' : 'local',
          title: s.title,
          artist: s.artist,
          album: s.album,
          charter: s.charter,
          lengthMs: s.lengthMs,
          instruments: s.instruments,
          format: s.format,
          alreadyInstalled: true,
          isAi: s.sourceTag.toLowerCase() === 'ai' || s.icon.toLowerCase() === 'ai',
          score,
        });
      }
      if (matches.length >= limit) break;
    }
    return matches;
  }

  function getStats() {
    return {
      count: songs.length,
      lastScanAt,
    };
  }

  return {
    rescan,
    isInstalled,
    searchLocal,
    getStats,
    normalizeText,
  };
}

module.exports = { createLibrary, normalizeText };
