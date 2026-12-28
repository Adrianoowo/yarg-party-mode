function sanitizeHint(s) {
  return String(s || '').trim();
}

function normTokens(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function scoreMatch(item, query) {
  const qNorm = normTokens(query).join(' ');
  const qTokens = normTokens(query);
  const titleNorm = normTokens(item.title).join(' ');
  const artistNorm = normTokens(item.artist).join(' ');
  const albumNorm = normTokens(item.album).join(' ');
  const combined = `${artistNorm} ${titleNorm} ${albumNorm}`;

  let score = 0;
  if (titleNorm === qNorm) score += 120;
  else if (qNorm && titleNorm.includes(qNorm)) score += 80;
  else if (qNorm && combined.includes(qNorm)) score += 45;

  if (qTokens.length) {
    let matched = 0;
    let titleMatched = 0;
    for (const tok of qTokens) {
      if (titleNorm.includes(tok)) titleMatched += 1;
      if (combined.includes(tok)) matched += 1;
    }
    if (matched === qTokens.length) score += 50;
    score += titleMatched * 15 + matched * 6;
  }

  // Prefer fuller charts slightly when relevance ties
  const instCount = Object.values(item.instruments || {}).filter(Boolean).length;
  score += instCount * 1.5;
  return score;
}

function mapEncoreItem(item) {
  const artist = sanitizeHint(item.artist) || 'Unknown Artist';
  const title = sanitizeHint(item.name) || 'Untitled';
  const hasDiff = (v) => typeof v === 'number' && v >= 0;

  return {
    id: `enchor:${item.md5}`,
    md5: item.md5,
    source: 'enchor',
    title,
    artist,
    album: sanitizeHint(item.album),
    charter: sanitizeHint(item.charter) || 'Unknown Charter',
    lengthMs: Number(item.song_length) || 0,
    albumArt: item.albumArtMd5 ? `https://files.enchor.us/${item.albumArtMd5}.jpg` : '',
    downloadUrl: `https://files.enchor.us/${item.md5}.sng`,
    downloadable: true,
    externalPageUrl: `https://www.enchor.us/chart/${item.md5}`,
    filename: `${artist} - ${title}.sng`,
    hasVideo: Boolean(item.hasVideoBackground),
    isPack: Boolean(item.driveChartIsPack),
    instruments: {
      guitar: hasDiff(item.diff_guitar) || hasDiff(item.diff_guitar_coop) || hasDiff(item.diff_rhythm),
      bass: hasDiff(item.diff_bass),
      drums: hasDiff(item.diff_drums) || hasDiff(item.diff_drums_real),
      vocals: hasDiff(item.diff_vocals),
      keys: hasDiff(item.diff_keys),
    },
  };
}

async function postEncore(path, payload, signal) {
  const res = await fetch(`https://api.enchor.us${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'YARG-Room-Server/1.0',
    },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Chorus Encore HTTP ${res.status}`);
  }
  const json = await res.json();
  return Array.isArray(json?.data) ? json.data : [];
}

async function searchEncore(query, { timeoutMs = 8000, limit = 25 } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Query general search + name-targeted advanced search in parallel so exact song titles
    // aren't buried behind partial keyword hits.
    const [generalRes, nameRes] = await Promise.allSettled([
      postEncore('/search', { search: q, page: 1, per_page: 100 }, controller.signal),
      postEncore('/search/advanced', { name: { value: q, exact: false, exclude: false }, page: 1 }, controller.signal),
    ]);

    if (generalRes.status === 'rejected' && nameRes.status === 'rejected') {
      throw generalRes.reason;
    }

    const combinedRaw = [
      ...(nameRes.status === 'fulfilled' ? nameRes.value : []),
      ...(generalRes.status === 'fulfilled' ? generalRes.value : []),
    ];

    const byMd5 = new Map();
    for (const raw of combinedRaw) {
      if (!raw || !raw.md5 || byMd5.has(raw.md5)) continue;
      const mapped = mapEncoreItem(raw);
      mapped._score = scoreMatch(mapped, q);
      byMd5.set(raw.md5, mapped);
    }

    return Array.from(byMd5.values())
      .sort((a, b) => b._score - a._score)
      .slice(0, limit)
      .map(({ _score, md5, ...rest }) => rest);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { searchEncore };
