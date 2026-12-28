const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { downloadToTemp, installChartFile, sanitizeName } = require('./sources/downloader');

function createQueueManager({ config, db, library, yargBridge = null }) {
  const sseClients = new Set();
  const activeAbortControllers = new Map();
  let downloadLoopRunning = false;
  let publicUrl = config.publicUrlOverride || '';

  function setYargBridge(bridge) {
    yargBridge = bridge;
  }

  function broadcast(event, payload) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(msg);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function broadcastState() {
    broadcast('state', getSnapshot());
  }

  function broadcastLeaderboard() {
    broadcast('leaderboard', { ts: Date.now() });
  }

  function getSnapshot() {
    const snap = db.getQueueSnapshot(30);
    const worker = db.getWorkerState();
    const aiPaused = db.getSetting('ai_paused', 'false') === 'true';
    const libStats = library.getStats();
    return {
      publicUrl,
      aiPaused,
      worker,
      yarg: yargBridge ? yargBridge.getCachedState() : null,
      libraryCount: libStats.count,
      maxActiveAiPerDevice: config.maxActiveAiPerDevice,
      ...snap,
    };
  }

  function addSseClient(res) {
    sseClients.add(res);
    try { res.flushHeaders?.(); } catch {}
    // Send 2KB padding comment so Cloudflare/reverse proxies flush SSE immediately
    res.write(`: ${' '.repeat(2048)}\n\n`);
    res.write(`event: state\ndata: ${JSON.stringify(getSnapshot())}\n\n`);
    const timer = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(timer);
        sseClients.delete(res);
      }
    }, 25_000);

    res.on('close', () => {
      clearInterval(timer);
      sseClients.delete(res);
    });
  }

  function setPublicUrl(url) {
    if (url && url !== publicUrl) {
      publicUrl = url;
      broadcastState();
    }
  }

  function getPublicUrl() {
    return publicUrl;
  }

  function formatInstallToast(job, verb) {
    const label = [job.artist, job.title].filter(Boolean).join(' - ') || job.title || 'New chart';
    const who = String(job.requested_by || '').trim();
    return who ? `${who} • ${verb}: ${label}` : `${verb}: ${label}`;
  }

  async function processDownloadQueue() {
    if (downloadLoopRunning) return;
    downloadLoopRunning = true;
    try {
      while (true) {
        const job = db.claimNextQueued('download', 'Downloading chart...');
        if (!job) break;

        const controller = new AbortController();
        activeAbortControllers.set(job.id, controller);
        const tempPath = path.join(config.tmpDir, `dl-${job.id}`);

        try {
          db.updateJobProgress(job.id, 5, 'Connecting to chart host...');
          broadcastState();

          const dlMeta = await downloadToTemp(job.download_url, tempPath, {
            abortSignal: controller.signal,
            maxBytes: config.maxUploadBytes,
            onProgress(pct) {
              db.updateJobProgress(job.id, pct, `Downloading (${pct}%)...`);
              broadcastState();
            },
          });

          const latest = db.getJob(job.id);
          if (!latest || latest.status === 'cancelled') {
            throw new Error('Cancelled by host');
          }

          db.updateJobProgress(job.id, 95, 'Installing into Charts folder...');
          broadcastState();

          const outPath = await installChartFile(tempPath, {
            originalFilename: dlMeta.filename || job.filename,
            title: job.title,
            artist: job.artist,
            isAi: false,
            config,
          });

          const completed = db.completeJob(job.id, outPath);
          library.rescan();
          if (yargBridge) {
            yargBridge.notifySafe(formatInstallToast(completed || job, 'Installed'), 'success');
            yargBridge.requestAutoRescan();
          }
          broadcastState();
        } catch (err) {
          try { fs.unlinkSync(tempPath); } catch {}
          const current = db.getJob(job.id);
          if (current && current.status !== 'cancelled') {
            const msg = controller.signal.aborted ? 'Cancelled by host' : (err?.message || 'Download failed');
            if (controller.signal.aborted) {
              db.cancelJob(job.id);
            } else {
              db.failJob(job.id, msg);
            }
          }
          broadcastState();
        } finally {
          activeAbortControllers.delete(job.id);
        }
      }
    } finally {
      downloadLoopRunning = false;
    }
  }

  function enqueueDownload({ source, title, artist, charter, downloadUrl, filename, instruments, albumArt, clientId, clientIp, requestedBy }) {
    const cleanUrl = String(downloadUrl || '').trim();
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
      const err = new Error('A valid http(s) download URL is required');
      err.statusCode = 400;
      throw err;
    }

    const dup = db.findActiveDuplicateDownload(cleanUrl);
    if (dup) {
      return { job: dup, deduplicated: true };
    }

    const job = db.insertJob({
      id: crypto.randomUUID(),
      type: 'download',
      source: source || 'url',
      status: 'queued',
      title: String(title || 'Chart Download').trim(),
      artist: String(artist || '').trim(),
      charter: String(charter || '').trim(),
      queryOrUrl: cleanUrl,
      downloadUrl: cleanUrl,
      filename: filename || sanitizeName(title || 'chart'),
      instruments: instruments || {},
      albumArt: albumArt || '',
      stage: 'Adding to YARG...',
      clientId: clientId || '',
      clientIp: clientIp || '',
      requestedBy: requestedBy || '',
    });

    broadcastState();
    setImmediate(() => processDownloadQueue());
    return { job, deduplicated: false };
  }

  async function installDirectUpload({ tempPath, filename, title, artist, clientId, clientIp, requestedBy }) {
    const baseLabel = path.basename(filename || 'Uploaded Chart', path.extname(filename || ''));
    const job = db.insertJob({
      id: crypto.randomUUID(),
      type: 'upload',
      source: 'upload',
      status: 'processing',
      title: String(title || baseLabel || 'Uploaded Chart').trim(),
      artist: String(artist || '').trim(),
      filename: filename || 'chart.sng',
      stage: 'Installing uploaded chart...',
      progress: 80,
      clientId: clientId || '',
      clientIp: clientIp || '',
      requestedBy: requestedBy || '',
    });
    broadcastState();

    try {
      const outPath = await installChartFile(tempPath, {
        originalFilename: filename,
        title: job.title,
        artist: job.artist,
        isAi: false,
        config,
      });
      const done = db.completeJob(job.id, outPath);
      library.rescan();
      if (yargBridge) {
        yargBridge.notifySafe(formatInstallToast(done || job, 'Uploaded'), 'success');
        yargBridge.requestAutoRescan();
      }
      broadcastState();
      return done;
    } catch (err) {
      try { fs.unlinkSync(tempPath); } catch {}
      db.failJob(job.id, err?.message || 'Upload install failed');
      broadcastState();
      throw err;
    }
  }

  function enqueueAi({ query, title, artist, clientId, clientIp, requestedBy }) {
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery) {
      const err = new Error('Enter a song name or music link (YouTube, Spotify, etc.)');
      err.statusCode = 400;
      throw err;
    }

    if (db.getSetting('ai_paused', 'false') === 'true') {
      const err = new Error('AI generation is currently paused by the host');
      err.statusCode = 503;
      throw err;
    }

    const activeCount = db.countActiveAiForClient(clientId, clientIp);
    if (activeCount >= config.maxActiveAiPerDevice) {
      const err = new Error(`Limit reached: you already have ${activeCount} AI song(s) waiting/processing (max ${config.maxActiveAiPerDevice} per phone).`);
      err.statusCode = 429;
      throw err;
    }

    let guessedArtist = String(artist || '').trim();
    let guessedTitle = String(title || '').trim();
    if (!guessedTitle) {
      if (/^https?:\/\//i.test(cleanQuery)) {
        guessedTitle = cleanQuery;
      } else if (cleanQuery.includes(' - ')) {
        const idx = cleanQuery.indexOf(' - ');
        guessedArtist = cleanQuery.slice(0, idx).trim();
        guessedTitle = cleanQuery.slice(idx + 3).trim();
      } else {
        guessedTitle = cleanQuery;
      }
    }

    const job = db.insertJob({
      id: crypto.randomUUID(),
      type: 'ai',
      source: 'ai',
      status: 'queued',
      title: guessedTitle || cleanQuery,
      artist: guessedArtist,
      charter: 'AI (STRUM)',
      queryOrUrl: cleanQuery,
      instruments: { guitar: true, bass: true, drums: true, vocals: true, keys: false },
      stage: 'Waiting for Colab AI worker...',
      clientId: clientId || '',
      clientIp: clientIp || '',
      requestedBy: requestedBy || '',
    });

    broadcastState();
    return job;
  }

  function cancelJob(id) {
    const existing = db.getJob(id);
    if (!existing) return null;

    const controller = activeAbortControllers.get(id);
    if (controller) {
      controller.abort();
    }

    const updated = db.cancelJob(id);
    broadcastState();
    return updated;
  }

  function retryJob(id) {
    const existing = db.getJob(id);
    if (!existing) return null;
    const updated = db.retryJob(id);
    broadcastState();
    if (updated && updated.type === 'download') {
      setImmediate(() => processDownloadQueue());
    }
    return updated;
  }

  function toggleAiPaused(paused) {
    db.setSetting('ai_paused', paused ? 'true' : 'false');
    broadcastState();
    return paused;
  }

  // Watchdog: if Colab stops heartbeating for > 95s while an AI job is processing, mark offline & fail job so host can retry
  const watchdogTimer = setInterval(() => {
    const w = db.getWorkerState();
    if (Number(w.last_seen || 0) > 0 && w.ageMs > 95_000) {
      let changed = false;
      if (w.status !== 'offline') {
        db.markWorkerOffline();
        changed = true;
      }
      const stuck = db.getProcessingAiJobs();
      for (const job of stuck) {
        db.failJob(job.id, 'Colab worker disconnected — tap Retry on /host once Colab reconnects');
        changed = true;
      }
      if (changed) broadcastState();
    }
  }, 15_000);
  watchdogTimer.unref();

  return {
    addSseClient,
    broadcastState,
    broadcastLeaderboard,
    getSnapshot,
    setYargBridge,
    setPublicUrl,
    getPublicUrl,
    enqueueDownload,
    installDirectUpload,
    enqueueAi,
    cancelJob,
    retryJob,
    toggleAiPaused,
    kickDownloads: processDownloadQueue,
    stop() {
      clearInterval(watchdogTimer);
      for (const controller of activeAbortControllers.values()) {
        controller.abort();
      }
      for (const res of sseClients) {
        try { res.end(); } catch {}
      }
      sseClients.clear();
    },
  };
}

module.exports = { createQueueManager };
