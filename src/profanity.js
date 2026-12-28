const LEET_MAP = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  '$': 's',
  '!': 'i',
};

// Severe slurs matched as substrings even inside compound words
const SEVERE_SUBSTRINGS = [
  'nigger',
  'nigga',
  'faggot',
  'kike',
  'chink',
  'tranny',
  'retard',
  'spic',
  'wetback',
];

// Common profanity matched on word boundaries to avoid Scunthorpe false positives (e.g. "Scunthorpe", "Bass", "Class", "Cass")
const BLOCKED_WORDS = [
  'fuck',
  'fucking',
  'fucker',
  'fucked',
  'shit',
  'shitty',
  'bullshit',
  'bitch',
  'bitches',
  'cunt',
  'dick',
  'dickhead',
  'cock',
  'pussy',
  'asshole',
  'bastard',
  'whore',
  'slut',
  'motherfucker',
  'penis',
  'vagina',
  'rape',
  'rapist',
  'nazi',
  'hitler',
  'fag',
  'twat',
  'wanker',
  'prick',
  'jizz',
  'cum',
];

const BLOCKED_WORD_SET = new Set(BLOCKED_WORDS);

function normalizeForCheck(raw) {
  const lowered = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  let mapped = '';
  for (const ch of lowered) {
    mapped += LEET_MAP[ch] || ch;
  }

  return mapped;
}

function containsProfanity(text) {
  if (!text) return false;
  const normalized = normalizeForCheck(text);
  const compact = normalized.replace(/[^a-z]/g, '');

  for (const term of SEVERE_SUBSTRINGS) {
    if (compact.includes(term)) return true;
  }

  // Collapse 3+ repeated letters (e.g. "fuuuuck" -> "fuuck") and 2+ for word matching
  const tokens = normalized
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  for (const tok of tokens) {
    if (BLOCKED_WORD_SET.has(tok)) return true;
    const collapsed1 = tok.replace(/(.)\1+/g, '$1');
    const collapsed2 = tok.replace(/(.)\1{2,}/g, '$1$1');
    if (BLOCKED_WORD_SET.has(collapsed1) || BLOCKED_WORD_SET.has(collapsed2)) return true;
  }

  return false;
}

function normalizeDisplayName(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ');
}

function validateDisplayName(raw) {
  const cleaned = normalizeDisplayName(raw);
  if (cleaned.length < 2 || cleaned.length > 24) {
    return { ok: false, cleaned, error: 'Display name must be between 2 and 24 characters.' };
  }
  if (cleaned.toLowerCase() === 'guest') {
    return { ok: false, cleaned, error: '"Guest" is reserved for walk-up players. Pick another name!' };
  }
  if (containsProfanity(cleaned)) {
    return { ok: false, cleaned, error: 'Please choose a family-friendly display name.' };
  }
  return { ok: true, cleaned, error: '' };
}

function sanitizeDiscordDisplayName(name, fallback = 'Player') {
  let cleaned = normalizeDisplayName(name).slice(0, 24);
  if (cleaned.length < 2 || cleaned.toLowerCase() === 'guest' || containsProfanity(cleaned)) {
    cleaned = normalizeDisplayName(fallback).slice(0, 24);
  }
  if (cleaned.length < 2 || cleaned.toLowerCase() === 'guest' || containsProfanity(cleaned)) {
    cleaned = 'Player';
  }
  return cleaned;
}

module.exports = {
  containsProfanity,
  validateDisplayName,
  sanitizeDiscordDisplayName,
};
