(() => {
  const $ = (id) => document.getElementById(id);
  let lastUrl = '';

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function renderJob(j, showProgress = false) {
    const isAi = j.type === 'ai';
    const badge =
      j.status === 'processing' ? `<span class="badge warn">${j.progress || 0}%</span>` :
      j.status === 'queued' ? `<span class="badge">${j.type === 'download' ? 'Adding' : 'Queued'}</span>` :
      j.status === 'done' ? `<span class="badge ok">${j.type === 'download' ? 'Added' : 'Ready'}</span>` :
      j.status === 'cancelled' ? `<span class="badge warn">Cancelled</span>` :
      `<span class="badge err">Failed</span>`;

    const bar = showProgress
      ? `<div class="progress-track"><div class="progress-fill" style="width:${Math.max(4, j.progress || 0)}%"></div></div>`
      : '';

    const sub = [j.artist, j.stage || j.error].filter(Boolean).join(' • ');
    return `
      <div class="card ${isAi ? 'card-ai' : ''}">
        <div class="song-row">
          <div class="song-meta">
            <div class="song-title" style="font-size:17px;">${esc(j.title)}</div>
            <div class="song-sub">${esc(sub)}</div>
          </div>
          <div class="badges" style="margin:0;">
            <span class="badge ${isAi ? 'ai' : ''}">${isAi ? 'AI' : esc(j.source)}</span>
            ${badge}
          </div>
        </div>
        ${bar}
      </div>`;
  }

  function render(state) {
    const y = state.yarg || {};
    const libCount = y.connected && y.libraryCount ? y.libraryCount : (state.libraryCount || 0);
    $('poolCount').textContent = `${libCount} songs installed`;

    const url = state.publicUrl || window.location.origin;
    $('publicUrlText').textContent = url;
    if (url !== lastUrl) {
      lastUrl = url;
      $('qrImg').src = `/api/qr.svg?t=${Date.now()}`;
    }

    const demoActive = Boolean(y.demoMode && y.demoMode !== 'off');
    $('dispYargDot').className = 'dot ' + (y.connected ? (y.scene === 'Gameplay' || demoActive ? 'busy' : 'ok') : 'err');
    $('dispYargText').textContent = y.connected
      ? demoActive
        ? `YARG Demo Mode (${y.demoMode === 'manual' ? 'Manual' : 'Auto'})`
        : `YARG Live • ${y.scene || 'Menu'}${y.playerCount ? ` • ${y.playerCount}p` : ''}`
      : 'YARG Party: Offline';

    const w = state.worker || {};
    $('dispWorkerDot').className = 'dot ' + (w.online ? (w.status === 'busy' ? 'busy' : 'ok') : 'err');
    $('dispWorkerText').textContent = state.aiPaused
      ? 'AI Worker: Paused by Host'
      : w.online
      ? (w.status === 'busy' ? `AI Busy${w.gpu_name ? ' • ' + w.gpu_name : ''}` : `AI Ready${w.gpu_name ? ' • ' + w.gpu_name : ''}`)
      : 'AI Worker: Offline';

    // Now playing + live setlist
    if (y.connected && y.currentSong && (y.scene === 'Gameplay' || demoActive)) {
      $('dispNowPlaying').innerHTML = `
        <div class="card card-ai" style="margin-bottom:10px;">
          <div class="song-row">
            <div class="song-meta">
              <div class="song-title" style="font-size:19px;">♪ ${esc(y.currentSong.name)}</div>
              <div class="song-sub">${esc(y.currentSong.artist)}</div>
            </div>
            <span class="badge ${demoActive ? 'warn' : 'ok'}">${demoActive ? 'Demo Mode' : 'Playing Now'}</span>
          </div>
        </div>`;
    } else {
      $('dispNowPlaying').innerHTML = '';
    }

    const setlist = y.setlist || [];
    $('dispSetlistLabel').textContent = y.connected
      ? (setlist.length ? `${setlist.length} queued` : 'Empty')
      : 'Offline';
    $('dispSetlistArea').innerHTML = setlist.length
      ? setlist.slice(0, 8).map((s, idx) => `
        <div class="setlist-row">
          <div class="setlist-num">${idx + 1}</div>
          <div class="song-meta">
            <div class="song-title" style="font-size:16px;">${esc(s.name)}</div>
            <div class="song-sub">${esc(s.artist)}${s.requestedBy ? ` • req by ${esc(s.requestedBy)}` : ''}</div>
          </div>
        </div>`).join('')
      : `<div class="empty">${y.connected ? 'Scan the QR code to add songs to the live setlist!' : 'Launch YARG Party Mode for live phone setlists.'}</div>`;

    const active = state.active || [];
    const queued = state.queued || [];
    const recent = (state.recent || []).filter((j) => j.status === 'done');

    $('queuedCountLabel').textContent = queued.length ? `${queued.length} waiting` : '';
    $('activeArea').innerHTML = active.length
      ? active.map((j) => renderJob(j, true)).join('')
      : `<div class="empty">Download/AI queue is idle.</div>`;

    $('queuedArea').innerHTML = queued.slice(0, 6).map((j) => renderJob(j, false)).join('');
    $('recentArea').innerHTML = recent.length
      ? recent.slice(0, 10).map((j) => renderJob(j, false)).join('')
      : `<div class="empty">No songs added yet in this session.</div>`;
  }

  let lastSseAt = 0;
  async function refreshStatus() {
    try {
      const data = await fetch('/api/status', { cache: 'no-store' }).then((r) => r.json());
      if (data && typeof data === 'object') render(data);
    } catch {}
  }

  refreshStatus();
  setInterval(() => {
    if (Date.now() - lastSseAt > 4000) refreshStatus();
  }, 3000);

  const es = new EventSource('/api/events');
  es.addEventListener('state', (ev) => {
    lastSseAt = Date.now();
    try { render(JSON.parse(ev.data)); } catch {}
  });
})();
