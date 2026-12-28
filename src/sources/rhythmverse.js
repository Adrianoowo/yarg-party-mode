function parseDiff(val) {
  if (val === null || val === undefined || val === '') return false;
  const n = Number(val);
  return Number.isFinite(n) && n > 0;
}

function normalizeDownloadUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return { downloadable: false, downloadUrl: '', externalPageUrl: '' };

  if (url.startsWith('/download_file/')) {
    return {
      downloadable: true,
      downloadUrl: `https://rhythmverse.co${url}`,
      externalPageUrl: '',
    };
  }

  // Direct Google Drive file URLs can be downloaded cleanly
  const gdMatch = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([a-zA-Z0-9_-]+)/);
  if (gdMatch) {
    return {
      downloadable: true,
      downloadUrl: `https://drive.google.com/uc?export=download&id=${gdMatch[1]}`,
      externalPageUrl: url,
    };
  }

  // Direct Dropbox share links
  if (/dropbox\.com\/s\//i.test(url) || /dropbox\.com\/scl\/fi\//i.test(url)) {
    const dlUrl = url.includes('dl=1')
      ? url
      : url.replace(/([?&])dl=0/, '$1dl=1') + (url.includes('?') ? (url.includes('dl=') ? '' : '&dl=1') : '?dl=1');
    return {
      downloadable: true,
      downloadUrl: dlUrl,
      externalPageUrl: url,
    };
  }

  // Direct archive/chart file links
  if (/\.(sng|zip|rb3con|con)(\?.*)?$/i.test(url)) {
    return {
      downloadable: true,
      downloadUrl: url,
      externalPageUrl: url,
    };
  }

  return {
    downloadable: false,
    downloadUrl: '',
    externalPageUrl: url,
  };
}

async function searchRhythmVerse(query, { timeoutMs = 8000, limit = 25 } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const body = new URLSearchParams({
      text: q,
      data_type: 'full',
      page: '1',
      records: String(limit),
    });

    const res = await fetch('https://rhythmverse.co/api/yarg/songfiles/search/live', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'X-Requested-With': 'XMLHttpRequest',
        'Referer': 'https://rhythmverse.co/songfiles/game',
      },
      body: body.toString(),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`RhythmVerse HTTP ${res.status}`);
    }

    const json = await res.json();
    // RhythmVerse returns `songs: false` when there are zero matches
    const rawSongs = Array.isArray(json?.data?.songs) ? json.data.songs : [];

    const seen = new Set();
    const results = [];

    for (const entry of rawSongs) {
      const d = entry?.data || {};
      const f = entry?.file || {};
      const fileId = String(f.file_id || '');
      if (!fileId || seen.has(fileId)) continue;
      // Skip Harmonix/official DLC placeholders that have no downloadable chart
      if (f.source === 'hmx' || !f.download_url) continue;
      seen.add(fileId);

      const resolved = normalizeDownloadUrl(f.download_url);
      const externalPageUrl = f.download_page_url_full || resolved.externalPageUrl || f.file_url_full || '';
      const artist = String(d.artist || f.file_artist || 'Unknown Artist').trim();
      const title = String(d.title || f.file_title || 'Untitled').trim();
      const charter = String(f.author?.name || f.charter || f.user || 'RhythmVerse').trim();
      const lengthSec = Number(d.song_length || f.file_song_length || 0);
      const artPath = d.album_art ? (d.album_art.startsWith('http') ? d.album_art : `https://rhythmverse.co${d.album_art}`) : '';

      results.push({
        id: `rhythmverse:${fileId}`,
        source: 'rhythmverse',
        title,
        artist,
        album: String(d.album || f.file_album || '').trim(),
        charter,
        lengthMs: lengthSec > 0 ? lengthSec * 1000 : 0,
        albumArt: artPath,
        downloadUrl: resolved.downloadUrl,
        downloadable: resolved.downloadable,
        externalPageUrl,
        filename: String(f.file_name || f.filename || `${artist} - ${title}`),
        gameFormat: String(f.gameformat || ''),
        instruments: {
          guitar: parseDiff(f.diff_guitar ?? d.diff_guitar),
          bass: parseDiff(f.diff_bass ?? d.diff_bass),
          drums: parseDiff(f.diff_drums ?? d.diff_drums),
          vocals: parseDiff(f.diff_vocals ?? d.diff_vocals),
          keys: parseDiff(f.diff_keys ?? d.diff_keys) || parseDiff(f.diff_prokeys ?? d.diff_prokeys),
        },
      });
    }

    // Put direct-downloadable charts before external-host-only charts
    results.sort((a, b) => Number(b.downloadable) - Number(a.downloadable));
    return results;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { searchRhythmVerse };
