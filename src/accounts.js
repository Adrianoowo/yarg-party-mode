const crypto = require('node:crypto');

const SESSION_COOKIE = 'yarg_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const ACTIVE_WINDOW_MS = 1000 * 60 * 60 * 12; // 12 hours

const VALID_INSTRUMENTS = {
  guitar: ['FiveFretGuitar', 'FiveFretBass', 'FiveFretRhythm', 'FiveFretCoopGuitar'],
  sixFret: ['SixFretGuitar', 'SixFretBass', 'SixFretRhythm', 'SixFretCoopGuitar'],
  drums: ['ProDrums', 'FourLaneDrums', 'FiveLaneDrums', 'EliteDrums'],
  vocals: ['Vocals', 'PartyVocals', 'Harmony'],
  keys: ['Keys', 'ProKeys', 'SixLaneKeys'],
};

const VALID_DIFFICULTIES = ['Beginner', 'Easy', 'Medium', 'Hard', 'Expert'];

const VALID_MODIFIERS = new Set([
  'AllStrums',
  'AllHopos',
  'AllTaps',
  'HoposToTaps',
  'TapsToHopos',
  'NoteShuffle',
  'NoKicks',
  'UnpitchedOnly',
  'NoDynamics',
  'NoVocalPercussion',
  'RangeCompress',
  'OpensToGreens',
]);

const VALID_SP_ACTIVATION = ['Freestyle', 'RightmostLane', 'RightmostNote', 'AllNotes'];
const VALID_OPEN_LANE_DISPLAY = ['IfChartContainsOpens', 'Always', 'Never'];

function defaultInstrumentPrefs(family) {
  return {
    preferredInstrument: VALID_INSTRUMENTS[family][0],
    difficulty: 'Medium',
    noteSpeed: 5.0,
    highwayLength: 1.0,
    leftyFlip: false,
    modifiers: [],
    starPowerActivation: 'RightmostNote',
    openLaneDisplay: 'IfChartContainsOpens',
    rangeEnabled: true,
    proKeysChordNames: false,
    useCymbalModels: true,
    splitProTomsAndCymbals: false,
    swapSnareAndHiHat: false,
    swapCrashAndRide: false,
    inputCalibrationMs: 0,
  };
}

function defaultPrefs() {
  return {
    guitar: defaultInstrumentPrefs('guitar'),
    sixFret: defaultInstrumentPrefs('sixFret'),
    drums: defaultInstrumentPrefs('drums'),
    vocals: defaultInstrumentPrefs('vocals'),
    keys: defaultInstrumentPrefs('keys'),
  };
}

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeFamilyPrefs(family, raw, base = null) {
  const d = base || defaultInstrumentPrefs(family);
  const src = raw && typeof raw === 'object' ? raw : {};
  const allowedInst = VALID_INSTRUMENTS[family];

  const preferredInstrument = allowedInst.includes(src.preferredInstrument)
    ? src.preferredInstrument
    : d.preferredInstrument;
  const rawDiff = String(src.difficulty || '').trim();
  const normalizedDiff = rawDiff.toLowerCase() === 'expertplus' ? 'Expert' : rawDiff;
  const fallbackDiffRaw = String(d.difficulty || '').trim();
  const fallbackDiff = fallbackDiffRaw.toLowerCase() === 'expertplus'
    ? 'Expert'
    : (VALID_DIFFICULTIES.includes(fallbackDiffRaw) ? fallbackDiffRaw : 'Medium');
  const difficulty = VALID_DIFFICULTIES.includes(normalizedDiff)
    ? normalizedDiff
    : fallbackDiff;
  const rawSp = VALID_SP_ACTIVATION.includes(src.starPowerActivation)
    ? src.starPowerActivation
    : d.starPowerActivation;
  const starPowerActivation = (rawSp === 'Freestyle' || rawSp === 'RightmostLane')
    ? 'RightmostNote'
    : rawSp;
  const openLaneDisplay = VALID_OPEN_LANE_DISPLAY.includes(src.openLaneDisplay)
    ? src.openLaneDisplay
    : d.openLaneDisplay;

  let modifiers = Array.isArray(d.modifiers) ? [...d.modifiers] : [];
  if (Array.isArray(src.modifiers)) {
    modifiers = [...new Set(src.modifiers.filter((m) => VALID_MODIFIERS.has(String(m))))];
  }

  return {
    preferredInstrument,
    difficulty,
    noteSpeed: Math.round(clamp(src.noteSpeed ?? d.noteSpeed, 1.0, 15.0, d.noteSpeed) * 100) / 100,
    highwayLength: Math.round(clamp(src.highwayLength ?? d.highwayLength, 0.5, 2.0, d.highwayLength) * 100) / 100,
    leftyFlip: src.leftyFlip !== undefined ? Boolean(src.leftyFlip) : Boolean(d.leftyFlip),
    modifiers,
    starPowerActivation,
    openLaneDisplay,
    rangeEnabled: src.rangeEnabled !== undefined ? Boolean(src.rangeEnabled) : Boolean(d.rangeEnabled),
    proKeysChordNames: src.proKeysChordNames !== undefined ? Boolean(src.proKeysChordNames) : Boolean(d.proKeysChordNames),
    useCymbalModels: src.useCymbalModels !== undefined ? Boolean(src.useCymbalModels) : Boolean(d.useCymbalModels),
    splitProTomsAndCymbals: src.splitProTomsAndCymbals !== undefined ? Boolean(src.splitProTomsAndCymbals) : Boolean(d.splitProTomsAndCymbals),
    swapSnareAndHiHat: src.swapSnareAndHiHat !== undefined ? Boolean(src.swapSnareAndHiHat) : Boolean(d.swapSnareAndHiHat),
    swapCrashAndRide: src.swapCrashAndRide !== undefined ? Boolean(src.swapCrashAndRide) : Boolean(d.swapCrashAndRide),
    inputCalibrationMs: Math.round(clamp(src.inputCalibrationMs ?? d.inputCalibrationMs, -200, 200, d.inputCalibrationMs)),
  };
}

function normalizePrefs(raw, existing = null) {
  const base = existing && typeof existing === 'object' ? existing : defaultPrefs();
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    guitar: normalizeFamilyPrefs('guitar', src.guitar, normalizeFamilyPrefs('guitar', base.guitar)),
    sixFret: normalizeFamilyPrefs('sixFret', src.sixFret, normalizeFamilyPrefs('sixFret', base.sixFret)),
    drums: normalizeFamilyPrefs('drums', src.drums, normalizeFamilyPrefs('drums', base.drums)),
    vocals: normalizeFamilyPrefs('vocals', src.vocals, normalizeFamilyPrefs('vocals', base.vocals)),
    keys: normalizeFamilyPrefs('keys', src.keys, normalizeFamilyPrefs('keys', base.keys)),
  };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(String(password), salt, keyBuf.length);
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  } catch {
    return false;
  }
}

function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function normalizeDisplayName(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ');
}

function toUsernameKey(displayName) {
  return normalizeDisplayName(displayName).toLowerCase();
}

function parseCookies(req) {
  const out = {};
  const header = String(req?.headers?.cookie || '');
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function isRequestHttps(req) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  if (String(req?.headers?.['cf-visitor'] || '').includes('"https"')) return true;
  return Boolean(req?.socket?.encrypted);
}

function buildSessionCookie(token, isHttps) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function buildClearSessionCookie(isHttps) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function createAccountsManager() {
  const activeSessionAccountIds = new Set();
  const webSseCounts = new Map();
  const sseResToAccount = new Map();
  const lastWebSeenAt = new Map();
  const WEB_ONLINE_TTL_MS = 45_000;

  function markActiveTonight(accountId) {
    if (accountId) activeSessionAccountIds.add(String(accountId));
  }

  function isOnlineOnWeb(accountId) {
    const id = String(accountId || '');
    if (!id) return false;
    if ((webSseCounts.get(id) || 0) > 0) return true;
    const seen = lastWebSeenAt.get(id) || 0;
    return seen > 0 && (Date.now() - seen) < WEB_ONLINE_TTL_MS;
  }

  function touchWebPresence(accountId) {
    const id = String(accountId || '');
    if (!id) return false;
    const wasOnline = isOnlineOnWeb(id);
    lastWebSeenAt.set(id, Date.now());
    return !wasOnline;
  }

  function detachSseAccount(res) {
    const id = sseResToAccount.get(res);
    if (!id) return null;
    sseResToAccount.delete(res);
    const next = (webSseCounts.get(id) || 1) - 1;
    if (next <= 0) webSseCounts.delete(id);
    else webSseCounts.set(id, next);
    return id;
  }

  function attachSseAccount(res, accountId) {
    const id = String(accountId || '');
    if (!res || !id) return false;
    const prevId = sseResToAccount.get(res);
    if (prevId === id) {
      return touchWebPresence(id);
    }
    if (prevId) {
      detachSseAccount(res);
    }
    const wasOnline = isOnlineOnWeb(id);
    sseResToAccount.set(res, id);
    webSseCounts.set(id, (webSseCounts.get(id) || 0) + 1);
    lastWebSeenAt.set(id, Date.now());
    return !wasOnline;
  }

  function clearWebPresence(accountId, { force = false } = {}) {
    const id = String(accountId || '');
    if (!id) return false;
    const wasOnline = isOnlineOnWeb(id);
    if (force || (webSseCounts.get(id) || 0) === 0) {
      lastWebSeenAt.delete(id);
      if (force) webSseCounts.delete(id);
    }
    return wasOnline && !isOnlineOnWeb(id);
  }

  function getOnlineSignature(db) {
    const rows = db.listAccounts();
    return rows
      .map((r) => String(r.id))
      .filter((id) => isOnlineOnWeb(id))
      .sort()
      .join(',');
  }

  function getAvatarUrl(row) {
    if (!row || !row.avatar_file) return '';
    const v = row.discord_avatar_hash || row.updated_at || 1;
    return `/api/avatars/${encodeURIComponent(row.id)}?v=${encodeURIComponent(v)}`;
  }

  function sanitizeAccount(row) {
    if (!row) return null;
    const onlineOnWeb = isOnlineOnWeb(row.id);
    const activeTonight =
      onlineOnWeb ||
      activeSessionAccountIds.has(String(row.id)) ||
      (Date.now() - Number(row.last_active_at || 0)) < ACTIVE_WINDOW_MS;
    return {
      id: row.id,
      displayName: row.display_name,
      authType: row.auth_type || 'local',
      discordId: row.discord_id || '',
      discordUsername: row.discord_username || '',
      avatarUrl: getAvatarUrl(row),
      discordSnipePings: row.discord_snipe_pings !== 0,
      hasPassword: Boolean(row.password_hash),
      prefs: normalizePrefs(row.prefs),
      createdAt: Number(row.created_at || 0),
      updatedAt: Number(row.updated_at || 0),
      lastActiveAt: Number(row.last_active_at || 0),
      activeTonight,
      onlineOnWeb,
    };
  }

  function getSessionAccount(db, req, { touchWeb = true } = {}) {
    const cookies = parseCookies(req);
    const token = cookies[SESSION_COOKIE];
    if (!token || token.length < 16) return null;
    const tokenHash = hashSessionToken(token);
    const sess = db.getSessionByTokenHash(tokenHash);
    if (!sess) return null;
    if (Number(sess.expires_at || 0) < Date.now()) {
      db.deleteSession(tokenHash);
      return null;
    }
    const account = db.getAccountById(sess.account_id);
    if (!account) {
      db.deleteSession(tokenHash);
      return null;
    }
    db.touchSession(tokenHash);
    markActiveTonight(account.id);
    const becameOnline = touchWeb ? touchWebPresence(account.id) : false;
    return { account, tokenHash, becameOnline };
  }

  function createSessionForAccount(db, accountId) {
    db.pruneExpiredSessions();
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashSessionToken(token);
    const expiresAt = Date.now() + SESSION_TTL_MS;
    db.createSession({ tokenHash, accountId, expiresAt });
    markActiveTonight(accountId);
    return { token, tokenHash, expiresAt };
  }

  function getAccountsForYargSync(db) {
    const rows = db.listAccounts();
    const sanitized = rows.map(sanitizeAccount);
    sanitized.sort((a, b) => {
      if (a.onlineOnWeb !== b.onlineOnWeb) {
        return a.onlineOnWeb ? -1 : 1;
      }
      if (a.activeTonight !== b.activeTonight) {
        return a.activeTonight ? -1 : 1;
      }
      if (a.activeTonight) {
        return Number(b.lastActiveAt || 0) - Number(a.lastActiveAt || 0);
      }
      return a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' });
    });
    return sanitized;
  }

  function buildAccountPayload(db, accountRow) {
    const account = sanitizeAccount(accountRow);
    const { stats, personalBests } = db.getAccountStatsAndBests(accountRow.id);
    const recentScores = db.getAccountRecentScores(accountRow.id, 50);
    return {
      account,
      stats,
      recentScores,
      personalBests,
    };
  }

  return {
    SESSION_COOKIE,
    defaultPrefs,
    normalizePrefs,
    normalizeDisplayName,
    toUsernameKey,
    hashPassword,
    verifyPassword,
    hashSessionToken,
    parseCookies,
    isRequestHttps,
    buildSessionCookie,
    buildClearSessionCookie,
    markActiveTonight,
    isOnlineOnWeb,
    touchWebPresence,
    attachSseAccount,
    detachSseAccount,
    clearWebPresence,
    getOnlineSignature,
    getAvatarUrl,
    sanitizeAccount,
    getSessionAccount,
    createSessionForAccount,
    getAccountsForYargSync,
    buildAccountPayload,
  };
}

module.exports = {
  createAccountsManager,
  defaultPrefs,
  normalizePrefs,
  VALID_INSTRUMENTS,
  VALID_DIFFICULTIES,
  VALID_SP_ACTIVATION,
  VALID_OPEN_LANE_DISPLAY,
};
