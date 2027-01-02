const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const OAUTH_STATE_COOKIE = 'yarg_oauth_state';
const STATE_TTL_MS = 10 * 60 * 1000;

const INST_LABELS = {
  FiveFretGuitar: 'Guitar',
  FiveFretBass: 'Bass',
  FiveFretRhythm: 'Rhythm',
  FiveFretCoopGuitar: 'Co-op Guitar',
  SixFretGuitar: '6-Fret Guitar',
  SixFretBass: '6-Fret Bass',
  SixFretRhythm: '6-Fret Rhythm',
  SixFretCoopGuitar: '6-Fret Co-op',
  ProDrums: 'Pro Drums',
  FourLaneDrums: 'Drums',
  FiveLaneDrums: '5-Lane Drums',
  EliteDrums: 'Elite Drums',
  Vocals: 'Vocals',
  PartyVocals: 'Party Vocals',
  Harmony: 'Harmony',
  Keys: 'Keys',
  ProKeys: 'Pro Keys',
  SixLaneKeys: '6-Lane Keys',
};

function isDiscordOAuthConfigured(config) {
  return Boolean(config?.discordClientId && config?.discordClientSecret);
}

function getRequestOrigin(req) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
    || (req?.socket?.encrypted ? 'https' : 'http');
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '127.0.0.1').split(',')[0].trim();
  return `${proto}://${host}`;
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
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

function isRequestHttps(req) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  if (String(req?.headers?.['cf-visitor'] || '').includes('"https"')) return true;
  return Boolean(req?.socket?.encrypted);
}

function buildStateCookie(state, isHttps) {
  const parts = [
    `${OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(STATE_TTL_MS / 1000)}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function buildClearStateCookie(isHttps) {
  const parts = [
    `${OAUTH_STATE_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function createDiscordManager({ config, db }) {
  const oauthStates = new Map();

  function pruneStates() {
    const now = Date.now();
    for (const [key, val] of oauthStates.entries()) {
      if (now - val.createdAt > STATE_TTL_MS) {
        oauthStates.delete(key);
      }
    }
  }

  function isConfigured() {
    return isDiscordOAuthConfigured(config);
  }

  function isWebhookEnabled() {
    return Boolean(config.discordWebhookUrl) && db.getSetting('discord_webhook_enabled', 'true') === 'true';
  }

  function buildAuthStart({ req, publicUrl = '', returnTo = '/' }) {
    if (!isConfigured()) {
      throw Object.assign(new Error('Discord OAuth is not configured on this server (set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET).'), { statusCode: 503 });
    }
    pruneStates();
    const safeReturnTo = returnTo === '/host' ? '/host' : '/';
    const origin = (config.publicUrlOverride || publicUrl || getRequestOrigin(req)).replace(/\/+$/, '');
    const redirectUri = (config.discordRedirectUri || `${origin}/api/auth/discord/callback`).trim();
    const state = crypto.randomBytes(24).toString('hex');

    oauthStates.set(state, {
      redirectUri,
      returnTo: safeReturnTo,
      createdAt: Date.now(),
    });

    const params = new URLSearchParams({
      client_id: config.discordClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'identify',
      state,
      prompt: 'consent',
    });

    return {
      authorizeUrl: `https://discord.com/api/oauth2/authorize?${params.toString()}`,
      stateCookie: buildStateCookie(state, isRequestHttps(req)),
    };
  }

  async function cacheAvatar(discordId, avatarHash) {
    if (!discordId || !avatarHash) return '';
    const fileName = `discord_${String(discordId).replace(/[^0-9]/g, '')}.png`;
    if (!fileName || fileName === 'discord_.png') return '';
    const destPath = path.join(config.avatarsDir, fileName);

    const existingAcct = db.getAccountByDiscordId(discordId);
    if (
      existingAcct &&
      existingAcct.discord_avatar_hash === avatarHash &&
      existingAcct.avatar_file === fileName &&
      fs.existsSync(destPath)
    ) {
      return fileName;
    }

    const avatarUrl = `https://cdn.discordapp.com/avatars/${encodeURIComponent(discordId)}/${encodeURIComponent(avatarHash)}.png?size=128`;
    try {
      const res = await fetchWithTimeout(avatarUrl, { headers: { 'User-Agent': 'YARG-Room-Server/1.0' } }, 5000);
      if (!res.ok) return existingAcct?.avatar_file || '';
      const arrBuf = await res.arrayBuffer();
      const buf = Buffer.from(arrBuf);
      if (buf.length === 0 || buf.length > 2 * 1024 * 1024) return existingAcct?.avatar_file || '';
      fs.mkdirSync(config.avatarsDir, { recursive: true });
      const tmpPath = `${destPath}.tmp`;
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, destPath);
      return fileName;
    } catch (err) {
      console.warn('[discord] Avatar download failed (non-fatal):', err?.message || err);
      return existingAcct?.avatar_file && fs.existsSync(path.join(config.avatarsDir, existingAcct.avatar_file))
        ? existingAcct.avatar_file
        : '';
    }
  }

  async function handleCallback({ req, code, state }) {
    if (!isConfigured()) {
      throw Object.assign(new Error('Discord OAuth is not configured.'), { statusCode: 503 });
    }
    pruneStates();
    const cookies = parseCookies(req);
    const cookieState = String(cookies[OAUTH_STATE_COOKIE] || '');
    const cleanState = String(state || '');
    const record = oauthStates.get(cleanState);
    oauthStates.delete(cleanState);

    if (!cleanState || !record || !cookieState || cookieState !== cleanState) {
      throw Object.assign(new Error('Invalid or expired Discord login session. Please try again.'), { statusCode: 400 });
    }

    const tokenBody = new URLSearchParams({
      client_id: config.discordClientId,
      client_secret: config.discordClientSecret,
      grant_type: 'authorization_code',
      code: String(code || ''),
      redirect_uri: record.redirectUri,
    });

    const tokenRes = await fetchWithTimeout(
      'https://discord.com/api/oauth2/token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: tokenBody.toString(),
      },
      8000
    );

    if (!tokenRes.ok) {
      const text = await tokenRes.text().catch(() => '');
      console.warn('[discord] Token exchange failed:', tokenRes.status, text.slice(0, 200));
      throw Object.assign(new Error('Discord sign-in failed during token exchange.'), { statusCode: 502 });
    }

    const tokenData = await tokenRes.json();
    const accessToken = tokenData?.access_token;
    if (!accessToken) {
      throw Object.assign(new Error('Discord did not return an access token.'), { statusCode: 502 });
    }

    const userRes = await fetchWithTimeout(
      'https://discord.com/api/users/@me',
      { headers: { Authorization: `Bearer ${accessToken}` } },
      8000
    );
    if (!userRes.ok) {
      throw Object.assign(new Error('Failed to fetch Discord profile.'), { statusCode: 502 });
    }

    const discordUser = await userRes.json();
    if (!discordUser?.id) {
      throw Object.assign(new Error('Invalid Discord user profile returned.'), { statusCode: 502 });
    }

    const avatarFile = await cacheAvatar(String(discordUser.id), String(discordUser.avatar || ''));
    return {
      discordUser: {
        id: String(discordUser.id),
        username: String(discordUser.username || ''),
        globalName: String(discordUser.global_name || ''),
        avatar: String(discordUser.avatar || ''),
      },
      avatarFile,
      returnTo: record.returnTo || '/',
      clearStateCookie: buildClearStateCookie(isRequestHttps(req)),
    };
  }

  async function sendWebhookPayload(payload, { throwOnError = false } = {}) {
    if (!config.discordWebhookUrl) {
      if (throwOnError) {
        throw Object.assign(new Error('DISCORD_WEBHOOK_URL is not configured in .env.'), { statusCode: 400 });
      }
      return false;
    }

    try {
      const res = await fetchWithTimeout(
        config.discordWebhookUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        5000
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const msg = `Discord webhook failed (HTTP ${res.status}): ${text.slice(0, 180)}`;
        if (throwOnError) throw Object.assign(new Error(msg), { statusCode: 502 });
        console.warn('[discord]', msg);
        return false;
      }
      return true;
    } catch (err) {
      if (throwOnError) throw err;
      console.warn('[discord] Webhook error (non-fatal):', err?.message || err);
      return false;
    }
  }

  function sendSnipeWebhook({ snipe, newAccount, prevAccount, eventName = '', publicUrl = '' }) {
    if (!isWebhookEnabled()) return;
    const instLabel = INST_LABELS[snipe.instrument] || snipe.instrument;
    const delta = Math.max(0, Number(snipe.new_score || 0) - Number(snipe.prev_score || 0));
    const fcBadge = snipe.new_is_fc ? ' **FC**' : '';
    const shouldMentionPrev = Boolean(prevAccount?.discord_id && prevAccount.discord_snipe_pings !== 0);
    const prevName = prevAccount?.display_name || 'Previous #1';
    const content = shouldMentionPrev
      ? `🎯 <@${prevAccount.discord_id}> — **${newAccount.display_name}** just sniped your #1 on **${snipe.song_name}**!`
      : '';

    const embed = {
      title: `🎯 New #1 Snipe${eventName ? ` • ${eventName}` : ''}`,
      color: 0xf59e0b,
      description: `**${snipe.song_name}**${snipe.song_artist ? ` — ${snipe.song_artist}` : ''}\n${instLabel} • ${snipe.difficulty}`,
      fields: [
        {
          name: 'New #1',
          value: `**${newAccount.display_name}**\n${Number(snipe.new_score || 0).toLocaleString()} (${Number(snipe.new_percent || 0).toFixed(1)}%)${fcBadge}`,
          inline: true,
        },
        {
          name: 'Previous #1',
          value: `${prevName}\n${Number(snipe.prev_score || 0).toLocaleString()} (${Number(snipe.prev_percent || 0).toFixed(1)}%)`,
          inline: true,
        },
        {
          name: 'Delta',
          value: `+${delta.toLocaleString()}`,
          inline: true,
        },
      ],
      timestamp: new Date(Number(snipe.created_at || Date.now())).toISOString(),
    };
    if (publicUrl) embed.url = publicUrl;

    setImmediate(() => {
      sendWebhookPayload({ content, embeds: [embed] }).catch(() => {});
    });
  }

  async function sendEventRecapWebhook({ recap, publicUrl = '' }) {
    if (!config.discordWebhookUrl) {
      throw Object.assign(new Error('DISCORD_WEBHOOK_URL is not configured in .env.'), { statusCode: 400 });
    }
    const title = recap.event?.name ? `📊 Event Recap: ${recap.event.name}` : '📊 YARG Leaderboard Recap';
    const fields = [
      {
        name: 'Totals',
        value: `**${recap.totals.runs}** ranked runs • **${recap.totals.players}** players • **${recap.totals.songs}** songs • **${recap.totals.fcs}** FCs`,
        inline: false,
      },
    ];

    if (recap.topByCategory?.length) {
      const lines = recap.topByCategory.slice(0, 8).map((c) => {
        const inst = INST_LABELS[c.instrument] || c.instrument;
        return `• **${inst} (${c.difficulty})**: ${c.leaderName} (${Number(c.leaderIndex).toFixed(1)} idx)`;
      });
      fields.push({ name: 'Overall Leaders', value: lines.join('\n'), inline: false });
    }

    if (recap.topSnipers?.length) {
      fields.push({
        name: 'Top Snipers',
        value: recap.topSnipers.slice(0, 5).map((s, i) => `${i + 1}. **${s.displayName}** (${s.snipes})`).join('\n'),
        inline: true,
      });
    }

    if (recap.topFcPlayers?.length) {
      fields.push({
        name: 'Most FCs',
        value: recap.topFcPlayers.slice(0, 5).map((s, i) => `${i + 1}. **${s.displayName}** (${s.fcs})`).join('\n'),
        inline: true,
      });
    }

    if (recap.topMatchups?.length) {
      const lines = recap.topMatchups.slice(0, 4).map((m) => {
        const winner = m.participants.find((p) => p.accountId === m.winnerAccountId);
        const others = m.participants.filter((p) => p.accountId !== m.winnerAccountId).map((p) => p.displayName).join(', ');
        return `• **${m.songName}**: ${winner ? `${winner.displayName} def. ${others}` : m.participants.map((p) => p.displayName).join(' vs ')}`;
      });
      fields.push({ name: 'Head-to-Head Highlights', value: lines.join('\n'), inline: false });
    }

    const embed = {
      title,
      color: 0x4f8cff,
      fields,
      timestamp: new Date().toISOString(),
    };
    if (publicUrl) embed.url = publicUrl;

    await sendWebhookPayload({ embeds: [embed] }, { throwOnError: true });
    return true;
  }

  return {
    OAUTH_STATE_COOKIE,
    isConfigured,
    isWebhookEnabled,
    buildAuthStart,
    handleCallback,
    sendSnipeWebhook,
    sendEventRecapWebhook,
    buildClearStateCookie: (req) => buildClearStateCookie(isRequestHttps(req)),
  };
}

module.exports = {
  createDiscordManager,
  isDiscordOAuthConfigured,
};
