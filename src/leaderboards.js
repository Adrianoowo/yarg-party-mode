const crypto = require('node:crypto');

const ALLOWED_ENGINES = new Set(['default', 'casual']);

const INST_SHORT_LABELS = {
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

function cleanModifiersString(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  if (low === 'none' || low === '0') return '';
  return s;
}

function evaluateRunIntegrity(entry) {
  const reasons = [];
  const speed = Number(entry?.songSpeed ?? entry?.song_speed ?? 1.0);
  if (Number.isFinite(speed) && Math.abs(speed - 1.0) > 0.001) {
    reasons.push('speed');
  }

  const mods = cleanModifiersString(entry?.modifiers);
  if (mods) {
    reasons.push('modifiers');
  }

  const presetName = String(entry?.enginePresetName ?? entry?.engine_preset_name ?? '').trim();
  if (entry?.isStandardEngine === false) {
    reasons.push('engine');
  } else if (presetName && !ALLOWED_ENGINES.has(presetName.toLowerCase())) {
    reasons.push('engine');
  }

  if (entry?.playerHasFailed) {
    reasons.push('failed');
  }
  if (entry?.isBot) {
    reasons.push('bot');
  }
  if (entry?.hostInvalidated || entry?.host_invalidated) {
    reasons.push('host_invalidated');
  }

  return {
    isRanked: reasons.length === 0 ? 1 : 0,
    unrankedReason: reasons.join(','),
    modifiers: mods,
  };
}

function formatAvatarForAccount(accountsMgr, acct) {
  if (!acct) return '';
  if (accountsMgr && typeof accountsMgr.getAvatarUrl === 'function') {
    return accountsMgr.getAvatarUrl(acct);
  }
  return acct.avatar_file ? `/api/avatars/${encodeURIComponent(acct.id)}` : '';
}

function buildAccountMap(db, accountsMgr) {
  const map = new Map();
  for (const acct of db.listAccounts()) {
    map.set(acct.id, {
      id: acct.id,
      displayName: acct.display_name,
      authType: acct.auth_type || 'local',
      discordId: acct.discord_id || '',
      avatarUrl: formatAvatarForAccount(accountsMgr, acct),
      discordSnipePings: acct.discord_snipe_pings !== 0,
      raw: acct,
    });
  }
  return map;
}

function processSubmittedScores({ db, accountsMgr, discordMgr, yargBridge, queue, body }) {
  const entries = Array.isArray(body?.scores) ? body.scores : [];
  if (!entries.length) {
    return { saved: 0, snipes: [], matchCard: null };
  }

  const activeEvent = db.getActiveEvent();
  const eventId = activeEvent ? activeEvent.id : null;
  const matchId = String(body?.matchId || crypto.randomUUID());
  const bandScore = Math.round(Number(body?.bandScore || 0));
  const bandStars = Math.round(Number(body?.bandStars || 0));
  const publicUrl = queue?.getPublicUrl ? queue.getPublicUrl() : '';

  const inserted = [];
  const snipes = [];
  let firedSnipeToast = false;

  for (const entry of entries) {
    const accountId = String(entry?.accountId || '').trim();
    if (!accountId) continue;
    const acct = db.getAccountById(accountId);
    if (!acct) continue;

    const integrity = evaluateRunIntegrity(entry);
    const songHash = String(entry.songHash || '');
    const songName = String(entry.songName || 'Unknown Song');
    const songArtist = String(entry.songArtist || '');
    const songCharter = String(entry.songCharter || '');
    const instrument = String(entry.instrument || 'FiveFretGuitar');
    const difficulty = String(entry.difficulty || 'Medium');
    const score = Math.round(Number(entry.score || 0));
    const percent = Number(entry.percent || 0);
    const stars = Math.round(Number(entry.stars || 0));
    const isFc = Boolean(entry.isFc);
    const playedAt = Number(entry.playedAt || Date.now());

    // Check previous #1 before inserting (scoped to active event, or all-time if no event active)
    let prevTop = null;
    if (integrity.isRanked === 1 && songHash) {
      prevTop = db.getCurrentTopRankedScore({
        songHash,
        instrument,
        difficulty,
        eventId,
      });
    }

    const scoreRow = db.insertAccountScore({
      id: crypto.randomUUID(),
      accountId: acct.id,
      songHash,
      songName,
      songArtist,
      songCharter,
      instrument,
      difficulty,
      score,
      stars,
      percent,
      notesHit: entry.notesHit || 0,
      notesMissed: entry.notesMissed || 0,
      isFc,
      songSpeed: entry.songSpeed ?? 1.0,
      modifiers: integrity.modifiers,
      playedAt,
      eventId,
      matchId,
      isRanked: integrity.isRanked,
      unrankedReason: integrity.unrankedReason,
      enginePresetId: entry.enginePresetId || '',
      enginePresetName: entry.enginePresetName || '',
      baseScore: entry.baseScore || 0,
      goldStarScore: entry.goldStarScore || 0,
      bandScore,
      bandStars,
      hostInvalidated: 0,
    });

    accountsMgr?.markActiveTonight?.(acct.id);
    inserted.push({ row: scoreRow, acct });

    // Record #1 Snipe when beating a DIFFERENT player's #1 ranked score
    if (
      integrity.isRanked === 1 &&
      prevTop &&
      prevTop.account_id !== acct.id &&
      score > Number(prevTop.score || 0)
    ) {
      const prevAcct = db.getAccountById(prevTop.account_id);
      const snipe = db.insertSnipeEvent({
        id: crypto.randomUUID(),
        eventId,
        songHash,
        songName,
        songArtist,
        instrument,
        difficulty,
        newAccountId: acct.id,
        newScoreId: scoreRow.id,
        newScore: score,
        newPercent: percent,
        newIsFc: isFc,
        prevAccountId: prevTop.account_id,
        prevScore: prevTop.score,
        prevPercent: prevTop.percent,
        createdAt: playedAt,
      });
      snipes.push(snipe);

      const instLabel = INST_SHORT_LABELS[instrument] || instrument;
      const prevName = prevAcct?.display_name || 'previous #1';
      if (yargBridge?.notifySafe) {
        yargBridge.notifySafe(
          `#1 Snipe! ${acct.display_name} beat ${prevName} on ${songName} (${instLabel} ${difficulty})`,
          'snipe'
        );
        firedSnipeToast = true;
      }

      if (discordMgr?.sendSnipeWebhook) {
        discordMgr.sendSnipeWebhook({
          snipe,
          newAccount: acct,
          prevAccount: prevAcct,
          eventName: activeEvent?.name || '',
          publicUrl,
        });
      }
    }
  }

  // Auto-generate 1v1 Head-to-Head or Band Run match card when 2+ registered accounts finish the same song together
  let matchCard = null;
  if (inserted.length >= 2) {
    const first = inserted[0].row;
    const sameSong = inserted.every((x) => x.row.song_hash === first.song_hash);
    if (sameSong) {
      const groups = new Map();
      for (const item of inserted) {
        const key = `${item.row.instrument}::${item.row.difficulty}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }

      let bestSharedGroup = null;
      for (const grp of groups.values()) {
        if (grp.length >= 2) {
          if (!bestSharedGroup || grp.length > bestSharedGroup.length) {
            bestSharedGroup = grp;
          }
        }
      }

      let cardType = 'band_run';
      let winnerAccountId = null;
      if (bestSharedGroup) {
        cardType = 'head_to_head';
        const sorted = [...bestSharedGroup].sort(
          (a, b) => Number(b.row.score || 0) - Number(a.row.score || 0) ||
            Number(b.row.percent || 0) - Number(a.row.percent || 0)
        );
        if (
          Number(sorted[0].row.score || 0) !== Number(sorted[1].row.score || 0) ||
          Number(sorted[0].row.percent || 0) !== Number(sorted[1].row.percent || 0)
        ) {
          winnerAccountId = sorted[0].acct.id;
        }
      }

      const participants = inserted
        .map(({ row, acct }) => ({
          accountId: acct.id,
          displayName: acct.display_name,
          instrument: row.instrument,
          difficulty: row.difficulty,
          score: Number(row.score || 0),
          percent: Number(row.percent || 0),
          stars: Number(row.stars || 0),
          isFc: Boolean(row.isFc),
          isRanked: Boolean(row.isRanked),
          unrankedReason: row.unrankedReason || '',
        }))
        .sort((a, b) => b.score - a.score || b.percent - a.percent);

      matchCard = db.insertMatchCard({
        id: matchId,
        eventId,
        songHash: first.song_hash,
        songName: first.song_name,
        songArtist: first.song_artist,
        songCharter: first.song_charter,
        cardType,
        winnerAccountId,
        participants,
        bandScore,
        bandStars,
        playedAt: first.played_at,
      });

      if (cardType === 'head_to_head' && winnerAccountId && !firedSnipeToast && yargBridge?.notifySafe) {
        const winner = inserted.find((x) => x.acct.id === winnerAccountId);
        if (winner) {
          yargBridge.notifySafe(
            `Face-Off: ${winner.acct.display_name} won on ${first.song_name} (${Number(winner.row.score).toLocaleString()})`,
            'faceoff'
          );
        }
      }
    }
  }

  if (inserted.length > 0) {
    queue?.broadcastState?.();
    queue?.broadcastLeaderboard?.();
  }

  return {
    saved: inserted.length,
    snipes,
    matchCard,
    eventId,
  };
}

function getSongLeaderboard({ db, accountsMgr, songHash, instrument = '', difficulty = '', eventId = null, includeUnranked = false }) {
  const acctMap = buildAccountMap(db, accountsMgr);
  const buckets = db.getSongBuckets({ songHash, eventId });
  let selectedInst = String(instrument || '');
  let selectedDiff = String(difficulty || '');

  if ((!selectedInst || !selectedDiff) && buckets.length > 0) {
    selectedInst = buckets[0].instrument;
    selectedDiff = buckets[0].difficulty;
  }

  let entries = [];
  if (selectedInst && selectedDiff) {
    const rawRows = db.getSongLeaderboardEntries({
      songHash,
      instrument: selectedInst,
      difficulty: selectedDiff,
      eventId,
      includeUnranked,
    });

    // Deduplicate to each player's best ranked run (keep unranked runs visible when requested)
    const seenRanked = new Set();
    let rankCounter = 0;
    for (const r of rawRows) {
      const acct = acctMap.get(r.account_id);
      if (!acct) continue;
      if (r.isRanked && seenRanked.has(r.account_id)) continue;
      if (r.isRanked) seenRanked.add(r.account_id);
      const rank = r.isRanked ? ++rankCounter : null;
      entries.push({
        id: r.id,
        rank,
        accountId: acct.id,
        displayName: acct.displayName,
        authType: acct.authType,
        avatarUrl: acct.avatarUrl,
        songHash: r.song_hash,
        songName: r.song_name,
        songArtist: r.song_artist,
        songCharter: r.song_charter,
        instrument: r.instrument,
        difficulty: r.difficulty,
        score: Number(r.score || 0),
        stars: Number(r.stars || 0),
        percent: Number(r.percent || 0),
        isFc: Boolean(r.isFc),
        isRanked: Boolean(r.isRanked),
        unrankedReason: r.unrankedReason || '',
        songSpeed: Number(r.song_speed || 1.0),
        modifiers: r.modifiers || '',
        enginePresetName: r.enginePresetName || '',
        playedAt: Number(r.played_at || 0),
      });
    }
  }

  const first = entries[0] || null;
  return {
    songHash,
    songName: first?.songName || '',
    songArtist: first?.songArtist || '',
    songCharter: first?.songCharter || '',
    instrument: selectedInst,
    difficulty: selectedDiff,
    eventId: eventId || null,
    includeUnranked: Boolean(includeUnranked),
    buckets,
    entries,
  };
}

function getOverallLeaderboard({ db, accountsMgr, instrument, difficulty, eventId = null, topN = 3, minSongs = 3 }) {
  const acctMap = buildAccountMap(db, accountsMgr);
  const runs = db.getOverallRankedRuns({ instrument, difficulty, eventId });

  // Reference score per unique song: MAX(base_score) if available (>0), else MAX(score)
  const chartRefs = new Map();
  const bestByPlayerSong = new Map();

  for (const r of runs) {
    if (!acctMap.has(r.account_id)) continue;
    const chartKey = `${r.song_hash}::${r.instrument}::${r.difficulty}`;
    let ref = chartRefs.get(chartKey);
    if (!ref) {
      ref = { maxBase: 0, maxScore: 0 };
      chartRefs.set(chartKey, ref);
    }
    if (Number(r.baseScore || 0) > ref.maxBase) ref.maxBase = Number(r.baseScore);
    if (Number(r.score || 0) > ref.maxScore) ref.maxScore = Number(r.score);

    const psKey = `${r.account_id}::${chartKey}`;
    const prev = bestByPlayerSong.get(psKey);
    if (!prev || Number(r.score || 0) > Number(prev.score || 0) ||
        (Number(r.score || 0) === Number(prev.score || 0) && Number(r.percent || 0) > Number(prev.percent || 0))) {
      bestByPlayerSong.set(psKey, r);
    }
  }

  const playerBuckets = new Map();
  for (const r of bestByPlayerSong.values()) {
    const chartKey = `${r.song_hash}::${r.instrument}::${r.difficulty}`;
    const refObj = chartRefs.get(chartKey) || { maxBase: 0, maxScore: 0 };
    const refScore = refObj.maxBase > 0 ? refObj.maxBase : refObj.maxScore;
    if (refScore <= 0) continue;

    const indexVal = (Number(r.score || 0) / refScore) * 100;
    let p = playerBuckets.get(r.account_id);
    if (!p) {
      const acct = acctMap.get(r.account_id);
      p = {
        accountId: acct.id,
        displayName: acct.displayName,
        authType: acct.authType,
        avatarUrl: acct.avatarUrl,
        songs: [],
        fcCount: 0,
      };
      playerBuckets.set(r.account_id, p);
    }
    p.songs.push({
      songHash: r.song_hash,
      songName: r.song_name,
      score: Number(r.score || 0),
      percent: Number(r.percent || 0),
      isFc: Boolean(r.isFc),
      indexVal,
      refType: refObj.maxBase > 0 ? 'base' : 'top',
    });
    if (r.isFc) p.fcCount++;
  }

  const allPlayers = [];
  for (const p of playerBuckets.values()) {
    p.songs.sort((a, b) => b.indexVal - a.indexVal || b.percent - a.percent);
    const counted = p.songs.slice(0, topN);
    const avgIndex = counted.reduce((sum, s) => sum + s.indexVal, 0) / counted.length;
    const avgPercent = counted.reduce((sum, s) => sum + s.percent, 0) / counted.length;
    allPlayers.push({
      accountId: p.accountId,
      displayName: p.displayName,
      authType: p.authType,
      avatarUrl: p.avatarUrl,
      indexScore: Math.round(avgIndex * 10) / 10,
      avgPercent: Math.round(avgPercent * 10) / 10,
      uniqueSongs: p.songs.length,
      countedSongs: counted.length,
      fcCount: p.fcCount,
      topSongs: counted.map((s) => ({
        songHash: s.songHash,
        songName: s.songName,
        score: s.score,
        percent: s.percent,
        indexScore: Math.round(s.indexVal * 10) / 10,
      })),
    });
  }

  const sortFn = (a, b) => b.indexScore - a.indexScore || b.avgPercent - a.avgPercent || b.uniqueSongs - a.uniqueSongs;
  const ranked = allPlayers
    .filter((p) => p.uniqueSongs >= minSongs)
    .sort(sortFn)
    .map((p, i) => ({ ...p, rank: i + 1 }));
  const provisional = allPlayers
    .filter((p) => p.uniqueSongs < minSongs)
    .sort(sortFn)
    .map((p) => ({ ...p, rank: null }));

  return {
    instrument,
    difficulty,
    eventId: eventId || null,
    topN,
    minSongs,
    ranked,
    provisional,
  };
}

function getSongsLeaderboardIndex({ db, accountsMgr, eventId = null, q = '', instrument = '', difficulty = '', limit = 80 }) {
  const acctMap = buildAccountMap(db, accountsMgr);
  const songs = db.getSongsWithScores({ eventId, q, instrument, difficulty, limit });

  return songs.map((s) => {
    const buckets = db.getSongBuckets({ songHash: s.song_hash, eventId });
    const topBucket = buckets[0];
    let topEntry = null;
    if (topBucket && topBucket.ranked_runs > 0) {
      const topRow = db.getCurrentTopRankedScore({
        songHash: s.song_hash,
        instrument: topBucket.instrument,
        difficulty: topBucket.difficulty,
        eventId,
      });
      if (topRow) {
        const acct = acctMap.get(topRow.account_id);
        topEntry = {
          displayName: acct?.displayName || 'Unknown',
          avatarUrl: acct?.avatarUrl || '',
          instrument: topRow.instrument,
          difficulty: topRow.difficulty,
          score: Number(topRow.score || 0),
          percent: Number(topRow.percent || 0),
          isFc: Boolean(topRow.isFc),
        };
      }
    }
    return {
      songHash: s.song_hash,
      songName: s.song_name,
      songArtist: s.song_artist,
      songCharter: s.song_charter,
      runCount: Number(s.run_count || 0),
      rankedCount: Number(s.ranked_count || 0),
      lastPlayedAt: Number(s.last_played_at || 0),
      instruments: String(s.instruments_csv || '').split(',').filter(Boolean),
      topEntry,
    };
  });
}

function getLiveFeed({ db, accountsMgr, eventId = null, limit = 30 }) {
  const acctMap = buildAccountMap(db, accountsMgr);
  const snipes = db.listSnipeEvents({ eventId, limit }).map((s) => {
    const newAcct = acctMap.get(s.new_account_id);
    const prevAcct = s.prev_account_id ? acctMap.get(s.prev_account_id) : null;
    return {
      type: 'snipe',
      id: s.id,
      timestamp: Number(s.created_at || 0),
      songHash: s.song_hash,
      songName: s.song_name,
      songArtist: s.song_artist,
      instrument: s.instrument,
      difficulty: s.difficulty,
      newPlayer: {
        accountId: s.new_account_id,
        displayName: newAcct?.displayName || 'Unknown',
        avatarUrl: newAcct?.avatarUrl || '',
        score: Number(s.new_score || 0),
        percent: Number(s.new_percent || 0),
        isFc: Boolean(s.new_is_fc),
      },
      prevPlayer: prevAcct || s.prev_score ? {
        accountId: s.prev_account_id || '',
        displayName: prevAcct?.displayName || 'Previous #1',
        avatarUrl: prevAcct?.avatarUrl || '',
        score: Number(s.prev_score || 0),
        percent: Number(s.prev_percent || 0),
      } : null,
      delta: Math.max(0, Number(s.new_score || 0) - Number(s.prev_score || 0)),
    };
  });

  const matches = db.listMatchCards({ eventId, limit }).map((m) => ({
    type: 'match',
    id: m.id,
    timestamp: Number(m.played_at || 0),
    songHash: m.song_hash,
    songName: m.song_name,
    songArtist: m.song_artist,
    songCharter: m.song_charter,
    cardType: m.card_type,
    winnerAccountId: m.winner_account_id || null,
    bandScore: Number(m.band_score || 0),
    bandStars: Number(m.band_stars || 0),
    participants: (m.participants || []).map((p) => {
      const acct = acctMap.get(p.accountId);
      return {
        ...p,
        displayName: acct?.displayName || p.displayName || 'Unknown',
        avatarUrl: acct?.avatarUrl || '',
      };
    }),
  }));

  return [...snipes, ...matches]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, Math.max(1, Math.min(100, Number(limit) || 30)));
}

function buildEventRecap({ db, accountsMgr, eventId = null }) {
  const acctMap = buildAccountMap(db, accountsMgr);
  const event = eventId ? db.getEventById(eventId) : db.getActiveEvent();
  const targetEventId = event ? event.id : null;
  const runs = db.getOverallRankedRuns({ eventId: targetEventId });
  const snipes = db.listSnipeEvents({ eventId: targetEventId, limit: 200 });
  const matches = db.listMatchCards({ eventId: targetEventId, limit: 200 });

  const playersSet = new Set();
  const songsSet = new Set();
  const fcCounts = new Map();
  const categories = new Map();
  let totalFcs = 0;

  for (const r of runs) {
    playersSet.add(r.account_id);
    songsSet.add(r.song_hash);
    if (r.isFc) {
      totalFcs++;
      fcCounts.set(r.account_id, (fcCounts.get(r.account_id) || 0) + 1);
    }
    const catKey = `${r.instrument}::${r.difficulty}`;
    if (!categories.has(catKey)) {
      categories.set(catKey, { instrument: r.instrument, difficulty: r.difficulty, count: 0 });
    }
    categories.get(catKey).count++;
  }

  const topByCategory = [];
  for (const cat of [...categories.values()].sort((a, b) => b.count - a.count)) {
    const board = getOverallLeaderboard({
      db,
      accountsMgr,
      instrument: cat.instrument,
      difficulty: cat.difficulty,
      eventId: targetEventId,
      topN: 3,
      minSongs: 1,
    });
    const leader = board.ranked[0] || board.provisional[0];
    if (leader) {
      topByCategory.push({
        instrument: cat.instrument,
        difficulty: cat.difficulty,
        leaderAccountId: leader.accountId,
        leaderName: leader.displayName,
        leaderIndex: leader.indexScore,
        uniqueSongs: leader.uniqueSongs,
        runsCount: cat.count,
      });
    }
  }

  const snipeCounts = new Map();
  for (const s of snipes) {
    snipeCounts.set(s.new_account_id, (snipeCounts.get(s.new_account_id) || 0) + 1);
  }

  const topSnipers = [...snipeCounts.entries()]
    .map(([accountId, count]) => ({
      accountId,
      displayName: acctMap.get(accountId)?.displayName || 'Unknown',
      snipes: count,
    }))
    .sort((a, b) => b.snipes - a.snipes)
    .slice(0, 5);

  const topFcPlayers = [...fcCounts.entries()]
    .map(([accountId, count]) => ({
      accountId,
      displayName: acctMap.get(accountId)?.displayName || 'Unknown',
      fcs: count,
    }))
    .sort((a, b) => b.fcs - a.fcs)
    .slice(0, 5);

  const topMatchups = matches
    .filter((m) => m.card_type === 'head_to_head')
    .slice(0, 5)
    .map((m) => ({
      id: m.id,
      songName: m.song_name,
      songArtist: m.song_artist,
      winnerAccountId: m.winner_account_id,
      participants: (m.participants || []).map((p) => ({
        ...p,
        displayName: acctMap.get(p.accountId)?.displayName || p.displayName || 'Unknown',
      })),
    }));

  return {
    event: event || null,
    totals: {
      runs: runs.length,
      players: playersSet.size,
      songs: songsSet.size,
      fcs: totalFcs,
      snipes: snipes.length,
      matchCards: matches.length,
    },
    topByCategory,
    topSnipers,
    topFcPlayers,
    topMatchups,
  };
}

module.exports = {
  evaluateRunIntegrity,
  processSubmittedScores,
  getSongLeaderboard,
  getOverallLeaderboard,
  getSongsLeaderboardIndex,
  getLiveFeed,
  buildEventRecap,
};
