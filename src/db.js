const { DatabaseSync } = require('node:sqlite');

function toPlain(row) {
  return row ? { ...row } : null;
}

function createDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -4000;

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      artist TEXT DEFAULT '',
      charter TEXT DEFAULT '',
      query_or_url TEXT DEFAULT '',
      download_url TEXT DEFAULT '',
      filename TEXT DEFAULT '',
      instruments_json TEXT DEFAULT '{}',
      album_art TEXT DEFAULT '',
      progress INTEGER DEFAULT 0,
      stage TEXT DEFAULT '',
      error TEXT DEFAULT '',
      output_path TEXT DEFAULT '',
      client_id TEXT DEFAULT '',
      client_ip TEXT DEFAULT '',
      created_at INTEGER NOT NULL,
      started_at INTEGER DEFAULT 0,
      finished_at INTEGER DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_status_type ON jobs(status, type, created_at);
    CREATE INDEX IF NOT EXISTS idx_jobs_client ON jobs(client_id, type, status);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS worker_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_seen INTEGER DEFAULT 0,
      status TEXT DEFAULT 'offline',
      current_job_id TEXT DEFAULT '',
      gpu_name TEXT DEFAULT '',
      ram_used_mb REAL DEFAULT 0,
      ram_total_mb REAL DEFAULT 0,
      vram_used_mb REAL DEFAULT 0,
      vram_total_mb REAL DEFAULT 0,
      disk_free_gb REAL DEFAULT 0,
      jobs_completed INTEGER DEFAULT 0,
      uptime_sec INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      username_key TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      prefs_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS account_sessions (
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS account_scores (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      song_hash TEXT NOT NULL,
      song_name TEXT NOT NULL,
      song_artist TEXT DEFAULT '',
      song_charter TEXT DEFAULT '',
      instrument TEXT NOT NULL,
      difficulty TEXT NOT NULL,
      score INTEGER NOT NULL,
      stars INTEGER NOT NULL,
      percent REAL NOT NULL,
      notes_hit INTEGER NOT NULL,
      notes_missed INTEGER NOT NULL,
      is_fc INTEGER NOT NULL DEFAULT 0,
      song_speed REAL NOT NULL DEFAULT 1.0,
      modifiers TEXT DEFAULT '',
      played_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_account_sessions_account ON account_sessions(account_id);
    CREATE INDEX IF NOT EXISTS idx_account_scores_account_time ON account_scores(account_id, played_at DESC);
    CREATE INDEX IF NOT EXISTS idx_account_scores_best ON account_scores(account_id, song_hash, instrument, score DESC);

    INSERT OR IGNORE INTO worker_state (id, status) VALUES (1, 'offline');
    INSERT OR IGNORE INTO settings (key, value) VALUES ('ai_paused', 'false');
    INSERT OR IGNORE INTO settings (key, value) VALUES (
      'ai_options_json',
      '{"separation_quality":"Fast (1 shift)","chart_drums":true,"chart_guitar":true,"chart_bass":true,"chart_keys":false,"vocals_mode":"Auto (Apple Music TTML -> MMS-300M -> Whisper)","add_preview_overdrive_and_diffs":true,"ai_source_tag":true}'
    );
  `);

  try { db.exec('PRAGMA foreign_keys = ON;'); } catch {}
  try { db.exec("ALTER TABLE jobs ADD COLUMN requested_by TEXT DEFAULT '';"); } catch {}
  try { db.exec("ALTER TABLE jobs ADD COLUMN yarg_hash TEXT DEFAULT '';"); } catch {}

  // Accounts migrations (Discord OAuth + cached avatar + snipe pings)
  try { db.exec("ALTER TABLE accounts ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'local';"); } catch {}
  try { db.exec('ALTER TABLE accounts ADD COLUMN discord_id TEXT DEFAULT NULL;'); } catch {}
  try { db.exec("ALTER TABLE accounts ADD COLUMN discord_username TEXT DEFAULT '';"); } catch {}
  try { db.exec("ALTER TABLE accounts ADD COLUMN discord_avatar_hash TEXT DEFAULT '';"); } catch {}
  try { db.exec("ALTER TABLE accounts ADD COLUMN avatar_file TEXT DEFAULT '';"); } catch {}
  try { db.exec('ALTER TABLE accounts ADD COLUMN discord_snipe_pings INTEGER NOT NULL DEFAULT 1;'); } catch {}
  try {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_discord_id
      ON accounts(discord_id)
      WHERE discord_id IS NOT NULL AND discord_id != '';
    `);
  } catch {}

  // Account scores migrations (events, matches, integrity/unranked, engine, chart reference)
  try { db.exec('ALTER TABLE account_scores ADD COLUMN event_id TEXT DEFAULT NULL;'); } catch {}
  try { db.exec("ALTER TABLE account_scores ADD COLUMN match_id TEXT DEFAULT '';"); } catch {}
  try { db.exec('ALTER TABLE account_scores ADD COLUMN is_ranked INTEGER NOT NULL DEFAULT 1;'); } catch {}
  try { db.exec("ALTER TABLE account_scores ADD COLUMN unranked_reason TEXT DEFAULT '';"); } catch {}
  try { db.exec("ALTER TABLE account_scores ADD COLUMN engine_preset_id TEXT DEFAULT '';"); } catch {}
  try { db.exec("ALTER TABLE account_scores ADD COLUMN engine_preset_name TEXT DEFAULT '';"); } catch {}
  try { db.exec('ALTER TABLE account_scores ADD COLUMN base_score INTEGER NOT NULL DEFAULT 0;'); } catch {}
  try { db.exec('ALTER TABLE account_scores ADD COLUMN gold_star_score INTEGER NOT NULL DEFAULT 0;'); } catch {}
  try { db.exec('ALTER TABLE account_scores ADD COLUMN band_score INTEGER NOT NULL DEFAULT 0;'); } catch {}
  try { db.exec('ALTER TABLE account_scores ADD COLUMN band_stars INTEGER NOT NULL DEFAULT 0;'); } catch {}
  try { db.exec('ALTER TABLE account_scores ADD COLUMN host_invalidated INTEGER NOT NULL DEFAULT 0;'); } catch {}

  // Safe one-time backfill for historical rows with non-standard speed or modifiers
  try {
    db.exec(`
      UPDATE account_scores
      SET is_ranked = 0,
          unranked_reason = CASE
            WHEN ABS(song_speed - 1.0) > 0.001 AND TRIM(COALESCE(modifiers, '')) NOT IN ('', 'None', '0') THEN 'speed,modifiers'
            WHEN ABS(song_speed - 1.0) > 0.001 THEN 'speed'
            ELSE 'modifiers'
          END
      WHERE is_ranked = 1
        AND COALESCE(unranked_reason, '') = ''
        AND (
          ABS(song_speed - 1.0) > 0.001
          OR TRIM(COALESCE(modifiers, '')) NOT IN ('', 'None', '0')
        );
    `);
  } catch {}

  // New tables for events, Discord link requests, #1 snipe events, and 1v1 / Band match cards
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      ended_at INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS discord_link_requests (
      id TEXT PRIMARY KEY,
      discord_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      local_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      resolved_at INTEGER DEFAULT 0,
      resolved_by TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS snipe_events (
      id TEXT PRIMARY KEY,
      event_id TEXT DEFAULT NULL,
      song_hash TEXT NOT NULL,
      song_name TEXT NOT NULL,
      song_artist TEXT DEFAULT '',
      instrument TEXT NOT NULL,
      difficulty TEXT NOT NULL,
      new_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      new_score_id TEXT NOT NULL REFERENCES account_scores(id) ON DELETE CASCADE,
      new_score INTEGER NOT NULL,
      new_percent REAL NOT NULL,
      new_is_fc INTEGER NOT NULL DEFAULT 0,
      prev_account_id TEXT DEFAULT NULL,
      prev_score INTEGER DEFAULT 0,
      prev_percent REAL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS match_cards (
      id TEXT PRIMARY KEY,
      event_id TEXT DEFAULT NULL,
      song_hash TEXT NOT NULL,
      song_name TEXT NOT NULL,
      song_artist TEXT DEFAULT '',
      song_charter TEXT DEFAULT '',
      card_type TEXT NOT NULL,
      winner_account_id TEXT DEFAULT NULL,
      participants_json TEXT NOT NULL,
      band_score INTEGER NOT NULL DEFAULT 0,
      band_stars INTEGER NOT NULL DEFAULT 0,
      played_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_account_scores_song_board ON account_scores(song_hash, instrument, difficulty, is_ranked, score DESC);
    CREATE INDEX IF NOT EXISTS idx_account_scores_event ON account_scores(event_id, is_ranked, played_at DESC);
    CREATE INDEX IF NOT EXISTS idx_account_scores_match ON account_scores(match_id);
    CREATE INDEX IF NOT EXISTS idx_snipe_events_time ON snipe_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_snipe_events_event_time ON snipe_events(event_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_match_cards_time ON match_cards(played_at DESC);
    CREATE INDEX IF NOT EXISTS idx_match_cards_event_time ON match_cards(event_id, played_at DESC);
    CREATE INDEX IF NOT EXISTS idx_link_requests_status ON discord_link_requests(status, created_at ASC);

    INSERT OR IGNORE INTO settings (key, value) VALUES ('discord_webhook_enabled', 'true');
    INSERT OR IGNORE INTO settings (key, value) VALUES ('host_discord_ids_json', '[]');
  `);

  const now = Date.now();
  db.prepare(`
    UPDATE jobs
    SET status = 'failed',
        error = 'Server restarted during download',
        finished_at = ?,
        updated_at = ?
    WHERE status = 'processing' AND type IN ('download', 'upload')
  `).run(now, now);

  db.prepare(`
    UPDATE jobs
    SET status = 'queued',
        progress = 0,
        stage = 'Re-queued after server restart',
        started_at = 0,
        updated_at = ?
    WHERE status = 'processing' AND type = 'ai'
  `).run(now);

  const stmts = {
    insertJob: db.prepare(`
      INSERT INTO jobs (
        id, type, source, status, title, artist, charter, query_or_url,
        download_url, filename, instruments_json, album_art, progress, stage,
        error, output_path, client_id, client_ip, requested_by, created_at, started_at,
        finished_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    getJob: db.prepare('SELECT * FROM jobs WHERE id = ?'),
    nextQueuedByType: db.prepare(`
      SELECT * FROM jobs
      WHERE type = ? AND status = 'queued'
      ORDER BY created_at ASC
      LIMIT 1
    `),
    claimJob: db.prepare(`
      UPDATE jobs
      SET status = 'processing',
          started_at = ?,
          updated_at = ?,
          stage = ?
      WHERE id = ? AND status = 'queued'
    `),
    updateProgress: db.prepare(`
      UPDATE jobs
      SET progress = ?,
          stage = ?,
          title = COALESCE(NULLIF(?, ''), title),
          artist = COALESCE(NULLIF(?, ''), artist),
          updated_at = ?
      WHERE id = ? AND status = 'processing'
    `),
    completeJob: db.prepare(`
      UPDATE jobs
      SET status = 'done',
          progress = 100,
          stage = 'Ready in YARG',
          output_path = ?,
          title = COALESCE(NULLIF(?, ''), title),
          artist = COALESCE(NULLIF(?, ''), artist),
          finished_at = ?,
          updated_at = ?
      WHERE id = ?
    `),
    failJob: db.prepare(`
      UPDATE jobs
      SET status = 'failed',
          error = ?,
          stage = 'Failed',
          finished_at = ?,
          updated_at = ?
      WHERE id = ?
    `),
    cancelJob: db.prepare(`
      UPDATE jobs
      SET status = 'cancelled',
          stage = 'Cancelled by host',
          finished_at = ?,
          updated_at = ?
      WHERE id = ? AND status IN ('queued', 'processing')
    `),
    retryJob: db.prepare(`
      UPDATE jobs
      SET status = 'queued',
          progress = 0,
          stage = 'Waiting in queue',
          error = '',
          started_at = 0,
          finished_at = 0,
          updated_at = ?
      WHERE id = ? AND status IN ('failed', 'cancelled')
    `),
    clearFinished: db.prepare(`
      DELETE FROM jobs
      WHERE status IN ('done', 'failed', 'cancelled')
    `),
    activeJobs: db.prepare(`
      SELECT * FROM jobs
      WHERE status = 'processing'
      ORDER BY started_at ASC, created_at ASC
    `),
    queuedJobs: db.prepare(`
      SELECT * FROM jobs
      WHERE status = 'queued'
      ORDER BY created_at ASC
    `),
    recentJobs: db.prepare(`
      SELECT * FROM jobs
      WHERE status IN ('done', 'failed', 'cancelled')
      ORDER BY finished_at DESC, updated_at DESC
      LIMIT ?
    `),
    setJobYargHash: db.prepare(`
      UPDATE jobs SET yarg_hash = ?, updated_at = ? WHERE id = ?
    `),
    recentUnresolvedDoneJobs: db.prepare(`
      SELECT * FROM jobs
      WHERE status = 'done'
        AND (yarg_hash IS NULL OR yarg_hash = '')
        AND finished_at > ?
      ORDER BY finished_at DESC
      LIMIT 20
    `),
    countActiveAiByClient: db.prepare(`
      SELECT COUNT(*) AS cnt FROM jobs
      WHERE type = 'ai'
        AND status IN ('queued', 'processing')
        AND ((client_id != '' AND client_id = ?) OR (client_id = '' AND client_ip = ?))
    `),
    findActiveDuplicateDownload: db.prepare(`
      SELECT * FROM jobs
      WHERE type = 'download'
        AND status IN ('queued', 'processing')
        AND download_url != ''
        AND download_url = ?
      LIMIT 1
    `),
    getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    setSetting: db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `),
    getWorker: db.prepare('SELECT * FROM worker_state WHERE id = 1'),
    updateWorker: db.prepare(`
      UPDATE worker_state
      SET last_seen = ?,
          status = ?,
          current_job_id = ?,
          gpu_name = ?,
          ram_used_mb = ?,
          ram_total_mb = ?,
          vram_used_mb = ?,
          vram_total_mb = ?,
          disk_free_gb = ?,
          jobs_completed = COALESCE(?, jobs_completed),
          uptime_sec = ?
      WHERE id = 1
    `),
    incrementWorkerCompleted: db.prepare(`
      UPDATE worker_state
      SET jobs_completed = jobs_completed + 1,
          status = 'idle',
          current_job_id = ''
      WHERE id = 1
    `),
    markWorkerOffline: db.prepare(`
      UPDATE worker_state
      SET status = 'offline',
          current_job_id = ''
      WHERE id = 1
    `),
    processingAiJobs: db.prepare(`
      SELECT * FROM jobs WHERE type = 'ai' AND status = 'processing'
    `),
    insertAccount: db.prepare(`
      INSERT INTO accounts (
        id, display_name, username_key, password_hash, prefs_json, auth_type,
        discord_id, discord_username, discord_avatar_hash, avatar_file, discord_snipe_pings,
        created_at, updated_at, last_active_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    getAccountById: db.prepare('SELECT * FROM accounts WHERE id = ?'),
    getAccountByUsernameKey: db.prepare('SELECT * FROM accounts WHERE username_key = ?'),
    getAccountByDiscordId: db.prepare('SELECT * FROM accounts WHERE discord_id = ?'),
    listAccounts: db.prepare('SELECT * FROM accounts ORDER BY last_active_at DESC, LOWER(display_name) ASC'),
    listLocalAccountsWithCounts: db.prepare(`
      SELECT a.id, a.display_name, a.created_at, a.last_active_at,
             COUNT(s.id) AS score_count
      FROM accounts a
      LEFT JOIN account_scores s ON s.account_id = a.id
      WHERE a.auth_type = 'local' AND (a.discord_id IS NULL OR a.discord_id = '')
      GROUP BY a.id
      ORDER BY LOWER(a.display_name) ASC
    `),
    listDiscordMappings: db.prepare(`
      SELECT id, display_name, discord_id, discord_username, discord_avatar_hash, avatar_file, discord_snipe_pings, last_active_at
      FROM accounts
      WHERE discord_id IS NOT NULL AND discord_id != ''
      ORDER BY LOWER(display_name) ASC
    `),
    updateAccountPrefs: db.prepare(`
      UPDATE accounts SET prefs_json = ?, updated_at = ?, last_active_at = ? WHERE id = ?
    `),
    updateAccountName: db.prepare(`
      UPDATE accounts SET display_name = ?, username_key = ?, updated_at = ?, last_active_at = ? WHERE id = ?
    `),
    updateAccountPassword: db.prepare(`
      UPDATE accounts SET password_hash = ?, updated_at = ? WHERE id = ?
    `),
    updateAccountDiscordMeta: db.prepare(`
      UPDATE accounts
      SET discord_username = ?,
          discord_avatar_hash = ?,
          avatar_file = ?,
          updated_at = ?,
          last_active_at = ?
      WHERE id = ?
    `),
    updateAccountSnipePings: db.prepare(`
      UPDATE accounts SET discord_snipe_pings = ?, updated_at = ? WHERE id = ?
    `),
    touchAccountActive: db.prepare(`
      UPDATE accounts SET last_active_at = ? WHERE id = ?
    `),
    deleteAccount: db.prepare('DELETE FROM accounts WHERE id = ?'),
    insertSession: db.prepare(`
      INSERT INTO account_sessions (token_hash, account_id, created_at, expires_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?)
    `),
    getSessionByTokenHash: db.prepare(`
      SELECT * FROM account_sessions WHERE token_hash = ?
    `),
    touchSession: db.prepare(`
      UPDATE account_sessions SET last_seen_at = ? WHERE token_hash = ?
    `),
    deleteSession: db.prepare('DELETE FROM account_sessions WHERE token_hash = ?'),
    deleteSessionsForAccount: db.prepare('DELETE FROM account_sessions WHERE account_id = ?'),
    pruneExpiredSessions: db.prepare('DELETE FROM account_sessions WHERE expires_at < ?'),
    insertAccountScore: db.prepare(`
      INSERT INTO account_scores (
        id, account_id, song_hash, song_name, song_artist, song_charter,
        instrument, difficulty, score, stars, percent, notes_hit, notes_missed,
        is_fc, song_speed, modifiers, played_at,
        event_id, match_id, is_ranked, unranked_reason,
        engine_preset_id, engine_preset_name, base_score, gold_star_score,
        band_score, band_stars, host_invalidated
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    getScoreById: db.prepare('SELECT * FROM account_scores WHERE id = ?'),
    setScoreIntegrity: db.prepare(`
      UPDATE account_scores
      SET host_invalidated = ?,
          is_ranked = ?,
          unranked_reason = ?
      WHERE id = ?
    `),
    deleteScore: db.prepare('DELETE FROM account_scores WHERE id = ?'),
    countScoresByAccount: db.prepare(`
      SELECT account_id, COUNT(*) AS cnt FROM account_scores GROUP BY account_id
    `),
    recentScoresByAccount: db.prepare(`
      SELECT * FROM account_scores
      WHERE account_id = ?
      ORDER BY played_at DESC
      LIMIT ?
    `),
    allScoresByAccount: db.prepare(`
      SELECT * FROM account_scores
      WHERE account_id = ?
      ORDER BY played_at DESC
    `),
    // Events
    insertEvent: db.prepare(`
      INSERT INTO events (id, name, is_active, started_at, ended_at) VALUES (?, ?, 1, ?, 0)
    `),
    deactivateAllEvents: db.prepare(`
      UPDATE events SET is_active = 0, ended_at = CASE WHEN ended_at = 0 THEN ? ELSE ended_at END WHERE is_active = 1
    `),
    getActiveEvent: db.prepare('SELECT * FROM events WHERE is_active = 1 ORDER BY started_at DESC LIMIT 1'),
    getEventById: db.prepare('SELECT * FROM events WHERE id = ?'),
    listEvents: db.prepare('SELECT * FROM events ORDER BY is_active DESC, started_at DESC'),
    // Link requests
    insertLinkRequest: db.prepare(`
      INSERT INTO discord_link_requests (id, discord_account_id, local_account_id, status, created_at, resolved_at, resolved_by)
      VALUES (?, ?, ?, 'pending', ?, 0, '')
    `),
    getLinkRequestById: db.prepare('SELECT * FROM discord_link_requests WHERE id = ?'),
    getPendingLinkRequests: db.prepare(`
      SELECT r.*,
             d.display_name AS discord_display_name, d.discord_id, d.discord_username, d.discord_avatar_hash, d.avatar_file,
             l.display_name AS local_display_name,
             (SELECT COUNT(*) FROM account_scores WHERE account_id = d.id) AS discord_score_count,
             (SELECT COUNT(*) FROM account_scores WHERE account_id = l.id) AS local_score_count
      FROM discord_link_requests r
      JOIN accounts d ON d.id = r.discord_account_id
      JOIN accounts l ON l.id = r.local_account_id
      WHERE r.status = 'pending'
      ORDER BY r.created_at ASC
    `),
    getLinkRequestsForDiscordAccount: db.prepare(`
      SELECT r.*, l.display_name AS local_display_name
      FROM discord_link_requests r
      LEFT JOIN accounts l ON l.id = r.local_account_id
      WHERE r.discord_account_id = ?
      ORDER BY r.created_at DESC
    `),
    findPendingLinkRequest: db.prepare(`
      SELECT * FROM discord_link_requests
      WHERE discord_account_id = ? AND local_account_id = ? AND status = 'pending'
      LIMIT 1
    `),
    updateLinkRequestStatus: db.prepare(`
      UPDATE discord_link_requests
      SET status = ?, resolved_at = ?, resolved_by = ?
      WHERE id = ?
    `),
    rejectOtherLinkRequestsForAccounts: db.prepare(`
      UPDATE discord_link_requests
      SET status = 'rejected', resolved_at = ?, resolved_by = ?
      WHERE status = 'pending'
        AND id != ?
        AND (discord_account_id IN (?, ?) OR local_account_id IN (?, ?))
    `),
    // Snipes & match cards
    insertSnipeEvent: db.prepare(`
      INSERT INTO snipe_events (
        id, event_id, song_hash, song_name, song_artist, instrument, difficulty,
        new_account_id, new_score_id, new_score, new_percent, new_is_fc,
        prev_account_id, prev_score, prev_percent, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insertMatchCard: db.prepare(`
      INSERT INTO match_cards (
        id, event_id, song_hash, song_name, song_artist, song_charter,
        card_type, winner_account_id, participants_json, band_score, band_stars, played_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
  };

  function hydrateAccount(row) {
    const a = toPlain(row);
    if (!a) return null;
    try {
      a.prefs = JSON.parse(a.prefs_json || '{}');
    } catch {
      a.prefs = {};
    }
    delete a.prefs_json;
    return a;
  }

  function hydrateScore(row) {
    const s = toPlain(row);
    if (!s) return null;
    s.isFc = Boolean(s.is_fc);
    s.isRanked = s.is_ranked !== 0 && !s.host_invalidated;
    s.unrankedReason = String(s.unranked_reason || '');
    s.eventId = s.event_id || null;
    s.matchId = s.match_id || '';
    s.enginePresetId = s.engine_preset_id || '';
    s.enginePresetName = s.engine_preset_name || '';
    s.baseScore = Number(s.base_score || 0);
    s.goldStarScore = Number(s.gold_star_score || 0);
    s.bandScore = Number(s.band_score || 0);
    s.bandStars = Number(s.band_stars || 0);
    s.hostInvalidated = Boolean(s.host_invalidated);
    return s;
  }

  function hydrateJob(row) {
    const j = toPlain(row);
    if (!j) return null;
    try {
      j.instruments = JSON.parse(j.instruments_json || '{}');
    } catch {
      j.instruments = {};
    }
    delete j.instruments_json;
    return j;
  }

  return {
    raw: db,
    close() {
      try { db.close(); } catch {}
    },
    insertJob(job) {
      const ts = Date.now();
      stmts.insertJob.run(
        job.id,
        job.type,
        job.source,
        job.status || 'queued',
        job.title,
        job.artist || '',
        job.charter || '',
        job.queryOrUrl || '',
        job.downloadUrl || '',
        job.filename || '',
        JSON.stringify(job.instruments || {}),
        job.albumArt || '',
        job.progress || 0,
        job.stage || 'Waiting in queue',
        job.error || '',
        job.outputPath || '',
        job.clientId || '',
        job.clientIp || '',
        job.requestedBy || '',
        ts,
        0,
        0,
        ts
      );
      return hydrateJob(stmts.getJob.get(job.id));
    },
    getJob(id) {
      return hydrateJob(stmts.getJob.get(id));
    },
    claimNextQueued(type, stage) {
      const next = toPlain(stmts.nextQueuedByType.get(type));
      if (!next) return null;
      const ts = Date.now();
      const res = stmts.claimJob.run(ts, ts, stage, next.id);
      if (!res || res.changes === 0) return null;
      return hydrateJob(stmts.getJob.get(next.id));
    },
    updateJobProgress(id, progress, stage, title = '', artist = '') {
      const p = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
      stmts.updateProgress.run(p, stage || '', title || '', artist || '', Date.now(), id);
      return hydrateJob(stmts.getJob.get(id));
    },
    completeJob(id, outputPath, title = '', artist = '') {
      const ts = Date.now();
      stmts.completeJob.run(outputPath || '', title || '', artist || '', ts, ts, id);
      return hydrateJob(stmts.getJob.get(id));
    },
    failJob(id, errorMsg) {
      const ts = Date.now();
      stmts.failJob.run(String(errorMsg || 'Unknown error').slice(0, 500), ts, ts, id);
      return hydrateJob(stmts.getJob.get(id));
    },
    cancelJob(id) {
      const ts = Date.now();
      stmts.cancelJob.run(ts, ts, id);
      return hydrateJob(stmts.getJob.get(id));
    },
    retryJob(id) {
      stmts.retryJob.run(Date.now(), id);
      return hydrateJob(stmts.getJob.get(id));
    },
    clearFinishedJobs() {
      return stmts.clearFinished.run().changes;
    },
    setJobYargHash(id, yargHash) {
      if (!id || !yargHash) return;
      stmts.setJobYargHash.run(String(yargHash), Date.now(), id);
    },
    getRecentUnresolvedDoneJobs(sinceMs) {
      return stmts.recentUnresolvedDoneJobs.all(Number(sinceMs || 0)).map(hydrateJob);
    },
    getQueueSnapshot(recentLimit = 30) {
      return {
        active: stmts.activeJobs.all().map(hydrateJob),
        queued: stmts.queuedJobs.all().map(hydrateJob),
        recent: stmts.recentJobs.all(recentLimit).map(hydrateJob),
      };
    },
    countActiveAiForClient(clientId, clientIp) {
      const row = toPlain(stmts.countActiveAiByClient.get(clientId || '', clientIp || ''));
      return row ? Number(row.cnt || 0) : 0;
    },
    findActiveDuplicateDownload(downloadUrl) {
      return hydrateJob(stmts.findActiveDuplicateDownload.get(downloadUrl || ''));
    },
    getSetting(key, fallback = '') {
      const row = toPlain(stmts.getSetting.get(key));
      return row ? row.value : fallback;
    },
    setSetting(key, value) {
      stmts.setSetting.run(key, String(value));
    },
    getWorkerState() {
      const w = toPlain(stmts.getWorker.get());
      if (!w) return { status: 'offline', last_seen: 0 };
      const ageMs = Date.now() - Number(w.last_seen || 0);
      const online = Number(w.last_seen || 0) > 0 && ageMs < 90_000 && w.status !== 'offline';
      return { ...w, online, ageMs };
    },
    updateWorkerHeartbeat(payload) {
      stmts.updateWorker.run(
        Date.now(),
        payload.status || 'idle',
        payload.currentJobId || '',
        payload.gpuName || '',
        Number(payload.ramUsedMb || 0),
        Number(payload.ramTotalMb || 0),
        Number(payload.vramUsedMb || 0),
        Number(payload.vramTotalMb || 0),
        Number(payload.diskFreeGb || 0),
        payload.jobsCompleted !== undefined ? Number(payload.jobsCompleted) : null,
        Number(payload.uptimeSec || 0)
      );
    },
    incrementWorkerCompleted() {
      stmts.incrementWorkerCompleted.run();
    },
    markWorkerOffline() {
      stmts.markWorkerOffline.run();
    },
    getProcessingAiJobs() {
      return stmts.processingAiJobs.all().map(hydrateJob);
    },
    createAccount({
      id,
      displayName,
      usernameKey,
      passwordHash = '',
      prefs,
      authType = 'local',
      discordId = null,
      discordUsername = '',
      discordAvatarHash = '',
      avatarFile = '',
      discordSnipePings = 1,
    }) {
      const ts = Date.now();
      stmts.insertAccount.run(
        id,
        displayName,
        usernameKey,
        passwordHash || '',
        JSON.stringify(prefs || {}),
        authType || 'local',
        discordId || null,
        discordUsername || '',
        discordAvatarHash || '',
        avatarFile || '',
        discordSnipePings ? 1 : 0,
        ts,
        ts,
        ts
      );
      return hydrateAccount(stmts.getAccountById.get(id));
    },
    createDiscordAccount({
      id,
      displayName,
      usernameKey,
      prefs,
      discordId,
      discordUsername = '',
      discordAvatarHash = '',
      avatarFile = '',
    }) {
      const ts = Date.now();
      stmts.insertAccount.run(
        id,
        displayName,
        usernameKey,
        '',
        JSON.stringify(prefs || {}),
        'discord',
        String(discordId),
        discordUsername || '',
        discordAvatarHash || '',
        avatarFile || '',
        1,
        ts,
        ts,
        ts
      );
      return hydrateAccount(stmts.getAccountById.get(id));
    },
    getAccountById(id) {
      return hydrateAccount(stmts.getAccountById.get(id));
    },
    getAccountByUsernameKey(usernameKey) {
      return hydrateAccount(stmts.getAccountByUsernameKey.get(usernameKey));
    },
    getAccountByDiscordId(discordId) {
      if (!discordId) return null;
      return hydrateAccount(stmts.getAccountByDiscordId.get(String(discordId)));
    },
    listAccounts() {
      return stmts.listAccounts.all().map(hydrateAccount);
    },
    getLocalAccountsWithCounts() {
      return stmts.listLocalAccountsWithCounts.all().map(toPlain);
    },
    getDiscordMappings() {
      return stmts.listDiscordMappings.all().map(toPlain);
    },
    updateAccountDiscordMeta(id, { discordUsername, discordAvatarHash, avatarFile }) {
      const ts = Date.now();
      stmts.updateAccountDiscordMeta.run(
        discordUsername || '',
        discordAvatarHash || '',
        avatarFile || '',
        ts,
        ts,
        id
      );
      return hydrateAccount(stmts.getAccountById.get(id));
    },
    updateAccountSnipePings(id, enabled) {
      stmts.updateAccountSnipePings.run(enabled ? 1 : 0, Date.now(), id);
      return hydrateAccount(stmts.getAccountById.get(id));
    },
    updateAccountPrefs(id, prefs) {
      const ts = Date.now();
      stmts.updateAccountPrefs.run(JSON.stringify(prefs || {}), ts, ts, id);
      return hydrateAccount(stmts.getAccountById.get(id));
    },
    updateAccountProfile(id, { displayName, usernameKey, passwordHash }) {
      const ts = Date.now();
      if (displayName && usernameKey) {
        stmts.updateAccountName.run(displayName, usernameKey, ts, ts, id);
      }
      if (passwordHash) {
        stmts.updateAccountPassword.run(passwordHash, ts, id);
      }
      return hydrateAccount(stmts.getAccountById.get(id));
    },
    touchAccountActive(id) {
      stmts.touchAccountActive.run(Date.now(), id);
    },
    deleteAccount(id) {
      return stmts.deleteAccount.run(id).changes;
    },
    getScoreCountsByAccount() {
      const out = new Map();
      for (const row of stmts.countScoresByAccount.all()) {
        out.set(String(row.account_id), Number(row.cnt || 0));
      }
      return out;
    },
    // Events
    listEvents() {
      return stmts.listEvents.all().map((r) => {
        const e = toPlain(r);
        e.isActive = Boolean(e.is_active);
        return e;
      });
    },
    getActiveEvent() {
      const r = toPlain(stmts.getActiveEvent.get());
      if (!r) return null;
      r.isActive = Boolean(r.is_active);
      return r;
    },
    getEventById(id) {
      if (!id) return null;
      const r = toPlain(stmts.getEventById.get(id));
      if (!r) return null;
      r.isActive = Boolean(r.is_active);
      return r;
    },
    startEvent(id, name) {
      const ts = Date.now();
      db.exec('BEGIN IMMEDIATE;');
      try {
        stmts.deactivateAllEvents.run(ts);
        stmts.insertEvent.run(id, String(name || 'LAN Event').trim(), ts);
        db.exec('COMMIT;');
      } catch (err) {
        try { db.exec('ROLLBACK;'); } catch {}
        throw err;
      }
      return this.getEventById(id);
    },
    endActiveEvent() {
      const active = this.getActiveEvent();
      if (!active) return null;
      const ts = Date.now();
      stmts.deactivateAllEvents.run(ts);
      return this.getEventById(active.id);
    },
    // Link Requests
    createLinkRequest({ id, discordAccountId, localAccountId }) {
      const existing = toPlain(stmts.findPendingLinkRequest.get(discordAccountId, localAccountId));
      if (existing) return existing;
      const ts = Date.now();
      stmts.insertLinkRequest.run(id, discordAccountId, localAccountId, ts);
      return toPlain(stmts.getLinkRequestById.get(id));
    },
    getPendingLinkRequests() {
      return stmts.getPendingLinkRequests.all().map(toPlain);
    },
    getLinkRequestsForDiscordAccount(discordAccountId) {
      return stmts.getLinkRequestsForDiscordAccount.all(discordAccountId).map(toPlain);
    },
    getLinkRequestById(id) {
      return toPlain(stmts.getLinkRequestById.get(id));
    },
    rejectLinkRequest(id, resolvedBy = 'host') {
      const req = toPlain(stmts.getLinkRequestById.get(id));
      if (!req || req.status !== 'pending') return null;
      stmts.updateLinkRequestStatus.run('rejected', Date.now(), resolvedBy, id);
      return toPlain(stmts.getLinkRequestById.get(id));
    },
    approveAndMergeLinkRequest(requestId, resolvedBy = 'host') {
      const req = toPlain(stmts.getLinkRequestById.get(requestId));
      if (!req || req.status !== 'pending') {
        throw Object.assign(new Error('Link request not found or already resolved.'), { statusCode: 404 });
      }
      const discordAcct = toPlain(stmts.getAccountById.get(req.discord_account_id));
      const localAcct = toPlain(stmts.getAccountById.get(req.local_account_id));
      if (!discordAcct || !localAcct) {
        throw Object.assign(new Error('One of the linked accounts no longer exists.'), { statusCode: 404 });
      }
      if (discordAcct.id === localAcct.id) {
        throw Object.assign(new Error('Cannot merge an account into itself.'), { statusCode: 400 });
      }
      if (localAcct.discord_id) {
        throw Object.assign(new Error('That local profile is already linked to a Discord account.'), { statusCode: 409 });
      }

      const ts = Date.now();
      db.exec('BEGIN IMMEDIATE;');
      try {
        // Free the unique partial index on discord_id before copying it to localAcct
        db.prepare('UPDATE accounts SET discord_id = NULL WHERE id = ?').run(discordAcct.id);

        db.prepare(`
          UPDATE accounts
          SET auth_type = 'discord',
              discord_id = ?,
              discord_username = ?,
              discord_avatar_hash = ?,
              avatar_file = ?,
              discord_snipe_pings = ?,
              updated_at = ?,
              last_active_at = MAX(last_active_at, ?)
          WHERE id = ?
        `).run(
          discordAcct.discord_id,
          discordAcct.discord_username || '',
          discordAcct.discord_avatar_hash || '',
          discordAcct.avatar_file || '',
          discordAcct.discord_snipe_pings ? 1 : 0,
          ts,
          Number(discordAcct.last_active_at || 0),
          localAcct.id
        );

        // Re-parent scores, sessions, snipe events
        db.prepare('UPDATE account_scores SET account_id = ? WHERE account_id = ?').run(localAcct.id, discordAcct.id);
        db.prepare('UPDATE account_sessions SET account_id = ? WHERE account_id = ?').run(localAcct.id, discordAcct.id);
        db.prepare('UPDATE snipe_events SET new_account_id = ? WHERE new_account_id = ?').run(localAcct.id, discordAcct.id);
        db.prepare('UPDATE snipe_events SET prev_account_id = ? WHERE prev_account_id = ?').run(localAcct.id, discordAcct.id);

        // Re-parent match cards winner_account_id & participants_json
        db.prepare('UPDATE match_cards SET winner_account_id = ? WHERE winner_account_id = ?').run(localAcct.id, discordAcct.id);
        const mcRows = db.prepare('SELECT id, participants_json FROM match_cards WHERE participants_json LIKE ?').all(`%${discordAcct.id}%`);
        const updateMc = db.prepare('UPDATE match_cards SET participants_json = ? WHERE id = ?');
        for (const row of mcRows) {
          try {
            const parts = JSON.parse(row.participants_json || '[]');
            let changed = false;
            const nextParts = parts.map((p) => {
              if (p && p.accountId === discordAcct.id) {
                changed = true;
                return { ...p, accountId: localAcct.id, displayName: localAcct.display_name };
              }
              return p;
            });
            if (changed) {
              updateMc.run(JSON.stringify(nextParts), row.id);
            }
          } catch {}
        }

        // Resolve this request & reject any other pending requests referencing either account
        stmts.updateLinkRequestStatus.run('approved', ts, resolvedBy, requestId);
        stmts.rejectOtherLinkRequestsForAccounts.run(ts, resolvedBy, requestId, discordAcct.id, localAcct.id, discordAcct.id, localAcct.id);

        // Delete the temporary Discord account row (CASCADE removes its resolved link request record, which is fine)
        db.prepare('DELETE FROM accounts WHERE id = ?').run(discordAcct.id);

        db.exec('COMMIT;');
      } catch (err) {
        try { db.exec('ROLLBACK;'); } catch {}
        throw err;
      }

      return hydrateAccount(stmts.getAccountById.get(localAcct.id));
    },
    // Scores & Moderation
    createSession({ tokenHash, accountId, expiresAt }) {
      const ts = Date.now();
      stmts.insertSession.run(tokenHash, accountId, ts, expiresAt, ts);
    },
    getSessionByTokenHash(tokenHash) {
      return toPlain(stmts.getSessionByTokenHash.get(tokenHash));
    },
    touchSession(tokenHash) {
      stmts.touchSession.run(Date.now(), tokenHash);
    },
    deleteSession(tokenHash) {
      stmts.deleteSession.run(tokenHash);
    },
    deleteSessionsForAccount(accountId) {
      stmts.deleteSessionsForAccount.run(accountId);
    },
    pruneExpiredSessions() {
      stmts.pruneExpiredSessions.run(Date.now());
    },
    insertAccountScore(entry) {
      const ts = Number(entry.playedAt || Date.now());
      stmts.insertAccountScore.run(
        entry.id,
        entry.accountId,
        String(entry.songHash || ''),
        String(entry.songName || 'Unknown Song'),
        String(entry.songArtist || ''),
        String(entry.songCharter || ''),
        String(entry.instrument || 'FiveFretGuitar'),
        String(entry.difficulty || 'Medium'),
        Math.round(Number(entry.score || 0)),
        Math.round(Number(entry.stars || 0)),
        Number(entry.percent || 0),
        Math.round(Number(entry.notesHit || 0)),
        Math.round(Number(entry.notesMissed || 0)),
        entry.isFc ? 1 : 0,
        Number(entry.songSpeed || 1.0),
        String(entry.modifiers || ''),
        ts,
        entry.eventId || null,
        String(entry.matchId || ''),
        entry.isRanked === 0 || entry.isRanked === false ? 0 : 1,
        String(entry.unrankedReason || ''),
        String(entry.enginePresetId || ''),
        String(entry.enginePresetName || ''),
        Math.round(Number(entry.baseScore || 0)),
        Math.round(Number(entry.goldStarScore || 0)),
        Math.round(Number(entry.bandScore || 0)),
        Math.round(Number(entry.bandStars || 0)),
        entry.hostInvalidated ? 1 : 0
      );
      stmts.touchAccountActive.run(ts, entry.accountId);
      return hydrateScore(stmts.getScoreById.get(entry.id));
    },
    getScoreById(id) {
      return hydrateScore(stmts.getScoreById.get(id));
    },
    setScoreHostInvalidated(scoreId, invalidated, isRanked, unrankedReason) {
      stmts.setScoreIntegrity.run(invalidated ? 1 : 0, isRanked ? 1 : 0, String(unrankedReason || ''), scoreId);
      return hydrateScore(stmts.getScoreById.get(scoreId));
    },
    deleteScore(scoreId) {
      return stmts.deleteScore.run(scoreId).changes;
    },
    listRecentScoresForModeration({ q = '', limit = 80 } = {}) {
      const cleanQ = String(q || '').trim().toLowerCase();
      const lim = Math.max(1, Math.min(200, Number(limit) || 80));
      if (cleanQ) {
        const like = `%${cleanQ}%`;
        return db.prepare(`
          SELECT s.*, a.display_name, a.auth_type, a.avatar_file, a.discord_avatar_hash, a.updated_at AS account_updated_at
          FROM account_scores s
          JOIN accounts a ON a.id = s.account_id
          WHERE LOWER(s.song_name) LIKE ? OR LOWER(s.song_artist) LIKE ? OR LOWER(a.display_name) LIKE ?
          ORDER BY s.played_at DESC
          LIMIT ?
        `).all(like, like, like, lim).map(hydrateScore);
      }
      return db.prepare(`
        SELECT s.*, a.display_name, a.auth_type, a.avatar_file, a.discord_avatar_hash, a.updated_at AS account_updated_at
        FROM account_scores s
        JOIN accounts a ON a.id = s.account_id
        ORDER BY s.played_at DESC
        LIMIT ?
      `).all(lim).map(hydrateScore);
    },
    // Leaderboard & Feed queries
    getCurrentTopRankedScore({ songHash, instrument, difficulty, eventId = null }) {
      const params = [String(songHash || ''), String(instrument || ''), String(difficulty || '')];
      let whereEvent = '';
      if (eventId) {
        whereEvent = 'AND event_id = ?';
        params.push(String(eventId));
      }
      const row = db.prepare(`
        SELECT s.*
        FROM account_scores s
        WHERE s.song_hash = ?
          AND s.instrument = ?
          AND s.difficulty = ?
          AND s.is_ranked = 1
          AND s.host_invalidated = 0
          ${whereEvent}
        ORDER BY s.score DESC, s.percent DESC, s.played_at ASC
        LIMIT 1
      `).get(...params);
      return hydrateScore(row);
    },
    getSongBuckets({ songHash, eventId = null }) {
      const params = [String(songHash || '')];
      let whereEvent = '';
      if (eventId) {
        whereEvent = 'AND event_id = ?';
        params.push(String(eventId));
      }
      return db.prepare(`
        SELECT instrument, difficulty,
               COUNT(*) AS total_runs,
               SUM(CASE WHEN is_ranked = 1 AND host_invalidated = 0 THEN 1 ELSE 0 END) AS ranked_runs
        FROM account_scores
        WHERE song_hash = ? ${whereEvent}
        GROUP BY instrument, difficulty
        ORDER BY ranked_runs DESC, total_runs DESC
      `).all(...params).map(toPlain);
    },
    getSongLeaderboardEntries({ songHash, instrument, difficulty, eventId = null, includeUnranked = false }) {
      const params = [String(songHash || ''), String(instrument || ''), String(difficulty || '')];
      let whereEvent = '';
      if (eventId) {
        whereEvent = 'AND s.event_id = ?';
        params.push(String(eventId));
      }
      const whereRanked = includeUnranked ? '' : 'AND s.is_ranked = 1 AND s.host_invalidated = 0';
      return db.prepare(`
        SELECT s.*
        FROM account_scores s
        WHERE s.song_hash = ?
          AND s.instrument = ?
          AND s.difficulty = ?
          ${whereEvent}
          ${whereRanked}
        ORDER BY s.is_ranked DESC, s.host_invalidated ASC, s.score DESC, s.percent DESC, s.played_at ASC
      `).all(...params).map(hydrateScore);
    },
    getOverallRankedRuns({ instrument = '', difficulty = '', eventId = null } = {}) {
      const conds = ['s.is_ranked = 1', 's.host_invalidated = 0'];
      const params = [];
      if (instrument) {
        conds.push('s.instrument = ?');
        params.push(String(instrument));
      }
      if (difficulty) {
        conds.push('s.difficulty = ?');
        params.push(String(difficulty));
      }
      if (eventId) {
        conds.push('s.event_id = ?');
        params.push(String(eventId));
      }
      return db.prepare(`
        SELECT s.*
        FROM account_scores s
        WHERE ${conds.join(' AND ')}
        ORDER BY s.score DESC, s.percent DESC, s.played_at ASC
      `).all(...params).map(hydrateScore);
    },
    getSongsWithScores({ eventId = null, q = '', instrument = '', difficulty = '', limit = 100 } = {}) {
      const conds = ['1=1'];
      const params = [];
      if (eventId) {
        conds.push('s.event_id = ?');
        params.push(String(eventId));
      }
      if (instrument) {
        conds.push('s.instrument = ?');
        params.push(String(instrument));
      }
      if (difficulty) {
        conds.push('s.difficulty = ?');
        params.push(String(difficulty));
      }
      if (q) {
        const like = `%${String(q).toLowerCase()}%`;
        conds.push('(LOWER(s.song_name) LIKE ? OR LOWER(s.song_artist) LIKE ?)');
        params.push(like, like);
      }
      params.push(Math.max(1, Math.min(200, Number(limit) || 100)));
      return db.prepare(`
        SELECT s.song_hash,
               MAX(s.song_name) AS song_name,
               MAX(s.song_artist) AS song_artist,
               MAX(s.song_charter) AS song_charter,
               COUNT(*) AS run_count,
               SUM(CASE WHEN s.is_ranked = 1 AND s.host_invalidated = 0 THEN 1 ELSE 0 END) AS ranked_count,
               MAX(s.played_at) AS last_played_at,
               GROUP_CONCAT(DISTINCT s.instrument) AS instruments_csv
        FROM account_scores s
        WHERE ${conds.join(' AND ')}
        GROUP BY s.song_hash
        ORDER BY last_played_at DESC
        LIMIT ?
      `).all(...params).map(toPlain);
    },
    insertSnipeEvent(snipe) {
      const ts = Number(snipe.createdAt || Date.now());
      stmts.insertSnipeEvent.run(
        snipe.id,
        snipe.eventId || null,
        String(snipe.songHash || ''),
        String(snipe.songName || 'Unknown Song'),
        String(snipe.songArtist || ''),
        String(snipe.instrument || 'FiveFretGuitar'),
        String(snipe.difficulty || 'Medium'),
        snipe.newAccountId,
        snipe.newScoreId,
        Math.round(Number(snipe.newScore || 0)),
        Number(snipe.newPercent || 0),
        snipe.newIsFc ? 1 : 0,
        snipe.prevAccountId || null,
        Math.round(Number(snipe.prevScore || 0)),
        Number(snipe.prevPercent || 0),
        ts
      );
      return toPlain(db.prepare('SELECT * FROM snipe_events WHERE id = ?').get(snipe.id));
    },
    listSnipeEvents({ eventId = null, limit = 30 } = {}) {
      const lim = Math.max(1, Math.min(100, Number(limit) || 30));
      if (eventId) {
        return db.prepare(`
          SELECT * FROM snipe_events
          WHERE event_id = ?
          ORDER BY created_at DESC
          LIMIT ?
        `).all(String(eventId), lim).map(toPlain);
      }
      return db.prepare(`
        SELECT * FROM snipe_events
        ORDER BY created_at DESC
        LIMIT ?
      `).all(lim).map(toPlain);
    },
    insertMatchCard(card) {
      const ts = Number(card.playedAt || Date.now());
      stmts.insertMatchCard.run(
        card.id,
        card.eventId || null,
        String(card.songHash || ''),
        String(card.songName || 'Unknown Song'),
        String(card.songArtist || ''),
        String(card.songCharter || ''),
        card.cardType || 'band_run',
        card.winnerAccountId || null,
        JSON.stringify(card.participants || []),
        Math.round(Number(card.bandScore || 0)),
        Math.round(Number(card.bandStars || 0)),
        ts
      );
      return toPlain(db.prepare('SELECT * FROM match_cards WHERE id = ?').get(card.id));
    },
    listMatchCards({ eventId = null, limit = 30 } = {}) {
      const lim = Math.max(1, Math.min(100, Number(limit) || 30));
      const rows = eventId
        ? db.prepare(`SELECT * FROM match_cards WHERE event_id = ? ORDER BY played_at DESC LIMIT ?`).all(String(eventId), lim)
        : db.prepare(`SELECT * FROM match_cards ORDER BY played_at DESC LIMIT ?`).all(lim);
      return rows.map((r) => {
        const c = toPlain(r);
        try { c.participants = JSON.parse(c.participants_json || '[]'); } catch { c.participants = []; }
        delete c.participants_json;
        return c;
      });
    },
    getAccountRecentScores(accountId, limit = 50) {
      return stmts.recentScoresByAccount.all(accountId, limit).map(hydrateScore);
    },
    getAccountStatsAndBests(accountId) {
      const rows = stmts.allScoresByAccount.all(accountId).map(hydrateScore);
      const songsPlayed = rows.length;
      let totalScore = 0;
      let fcCount = 0;
      let pctSum = 0;
      const instCounts = new Map();
      const bestMap = new Map();

      for (const r of rows) {
        totalScore += Number(r.score || 0);
        if (r.isFc) fcCount++;
        pctSum += Number(r.percent || 0);
        instCounts.set(r.instrument, (instCounts.get(r.instrument) || 0) + 1);

        const bestKey = `${r.song_hash}::${r.instrument}`;
        const prev = bestMap.get(bestKey);
        if (!prev || Number(r.score || 0) > Number(prev.score || 0) ||
            (Number(r.score || 0) === Number(prev.score || 0) && Number(r.percent || 0) > Number(prev.percent || 0))) {
          bestMap.set(bestKey, r);
        }
      }

      let favoriteInstrument = '';
      let maxInstCount = 0;
      for (const [inst, cnt] of instCounts.entries()) {
        if (cnt > maxInstCount) {
          maxInstCount = cnt;
          favoriteInstrument = inst;
        }
      }

      const personalBests = Array.from(bestMap.values())
        .sort((a, b) => Number(b.score || 0) - Number(a.score || 0) || Number(b.played_at || 0) - Number(a.played_at || 0))
        .slice(0, 50);

      return {
        stats: {
          songsPlayed,
          totalScore,
          fcCount,
          avgPercent: songsPlayed > 0 ? Math.round((pctSum / songsPlayed) * 10) / 10 : 0,
          favoriteInstrument,
        },
        personalBests,
      };
    },
  };
}

module.exports = { createDb };
