const DEFAULT_OFFLINE_STATE = {
  connected: false,
  scene: 'Offline',
  topMenu: 'None',
  loading: false,
  rescanning: false,
  demoMode: 'off',
  libraryCount: 0,
  playerCount: 0,
  players: [],
  currentSong: null,
  playingAShow: false,
  showIndex: 0,
  showSongs: [],
  setlist: [],
  highlightQueue: [],
  playlists: [],
};

function createYargBridge({ config, onStateChange, onConnected, onRescanComplete }) {
  const baseUrl = config.yargBridgeUrl || `http://127.0.0.1:${config.yargBridgePort || 3848}`;
  let cachedState = { ...DEFAULT_OFFLINE_STATE };
  let lastSig = JSON.stringify(cachedState);
  let wasConnected = false;
  let wasRescanning = false;
  let prevLibCount = 0;
  let pendingAutoRescan = false;
  let rescanTimer = null;
  let stopped = false;

  async function request(method, pathname, { query = null, body = null, timeoutMs = 8000 } = {}) {
    let url = `${baseUrl}${pathname}`;
    if (query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') {
          qs.set(k, String(v));
        }
      }
      const str = qs.toString();
      if (str) url += `?${str}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const opts = {
        method,
        signal: controller.signal,
        headers: {},
      };
      if (body !== null && body !== undefined && method !== 'GET') {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }

      const res = await fetch(url, opts);
      const text = await res.text();
      let data = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { raw: text };
        }
      }

      if (!res.ok) {
        const err = new Error(data.error || `YARG bridge error (HTTP ${res.status})`);
        err.statusCode = res.status;
        throw err;
      }

      return data;
    } catch (err) {
      if (err && typeof err.statusCode === 'number') {
        throw err;
      }
      const offline = new Error(
        'YARG Party Mode is not connected yet. Start it with start-party-mode.bat or configure YARG at /setup.'
      );
      offline.statusCode = 503;
      throw offline;
    } finally {
      clearTimeout(timer);
    }
  }

  function stateSignature(st) {
    return JSON.stringify({
      connected: st.connected,
      scene: st.scene,
      topMenu: st.topMenu,
      paused: st.paused,
      loading: st.loading,
      rescanning: st.rescanning,
      demoMode: st.demoMode || 'off',
      libraryCount: st.libraryCount,
      playerCount: st.playerCount,
      currentSong: st.currentSong ? st.currentSong.hash : '',
      playingAShow: st.playingAShow,
      showIndex: st.showIndex,
      setlist: (st.setlist || []).map((s) => s.hash),
      highlightQueue: (st.highlightQueue || []).map((s) => s.hash),
      players: (st.players || []).map((p) => `${p.accountId || ''}:${p.isHost ? 1 : 0}`),
      playlists: (st.playlists || []).map((p) => `${p.id}:${p.name}:${p.count}`),
    });
  }

  async function pollOnce() {
    if (stopped) return;
    let next;
    try {
      next = await request('GET', '/api/state', { timeoutMs: 2500 });
      if (!next || typeof next !== 'object') {
        next = { ...DEFAULT_OFFLINE_STATE };
      } else {
        next.connected = true;
      }
    } catch {
      next = { ...DEFAULT_OFFLINE_STATE };
    }

    cachedState = next;
    const isNowConnected = Boolean(next.connected);
    const isNowRescanning = Boolean(isNowConnected && next.rescanning);
    const nextLibCount = isNowConnected ? Number(next.libraryCount || 0) : prevLibCount;

    if (isNowConnected && !wasConnected && typeof onConnected === 'function') {
      wasConnected = true;
      setImmediate(() => {
        try { onConnected(); } catch {}
      });
    } else {
      wasConnected = isNowConnected;
    }

    const finishedRescan = (wasRescanning && !isNowRescanning) || (isNowConnected && prevLibCount > 0 && nextLibCount > prevLibCount);
    wasRescanning = isNowRescanning;
    if (isNowConnected) {
      prevLibCount = nextLibCount;
    }

    if (finishedRescan && typeof onRescanComplete === 'function') {
      setImmediate(() => {
        try { onRescanComplete(cachedState); } catch {}
      });
    }

    if (pendingAutoRescan && isNowConnected && next.scene === 'Menu' && !next.rescanning && !next.loading) {
      pendingAutoRescan = false;
      requestAutoRescan();
    }

    const sig = stateSignature(next);
    if (sig !== lastSig) {
      lastSig = sig;
      if (typeof onStateChange === 'function') {
        onStateChange(cachedState);
      }
    }
  }

  function requestAutoRescan() {
    if (stopped) return;
    if (!cachedState.connected || cachedState.scene !== 'Menu' || cachedState.rescanning || cachedState.loading) {
      pendingAutoRescan = true;
      return;
    }
    pendingAutoRescan = false;
    if (rescanTimer) clearTimeout(rescanTimer);
    rescanTimer = setTimeout(async () => {
      rescanTimer = null;
      if (stopped) return;
      if (!cachedState.connected || cachedState.scene !== 'Menu' || cachedState.rescanning || cachedState.loading) {
        pendingAutoRescan = true;
        return;
      }
      try {
        await request('POST', '/api/rescan', { body: { quick: false }, timeoutMs: 5000 });
        setTimeout(() => pollOnce(), 700).unref();
      } catch {
        // Non-fatal: song is already installed on disk
      }
    }, 500);
    rescanTimer.unref();
  }

  const pollInterval = setInterval(() => {
    pollOnce();
  }, 2000);
  pollInterval.unref();
  // Kick first poll immediately
  setImmediate(() => pollOnce());

  return {
    getCachedState() {
      return cachedState;
    },
    pollOnce,
    requestAutoRescan,
    getState() {
      return request('GET', '/api/state', { timeoutMs: 4000 });
    },
    searchLibrary({
      q,
      instrument,
      genre,
      source,
      decade,
      yearMin,
      yearMax,
      charter,
      length,
      diffMin,
      diffMax,
      playlist,
      format,
      fullBand,
      sort,
      order,
      seed,
      limit,
      offset,
    }) {
      return request('GET', '/api/library', {
        query: {
          q,
          instrument,
          genre,
          source,
          decade,
          yearMin,
          yearMax,
          charter,
          length,
          diffMin,
          diffMax,
          playlist,
          format,
          fullBand,
          sort,
          order,
          seed,
          limit,
          offset,
        },
        timeoutMs: 8000,
      });
    },
    getLibraryFacets() {
      return request('GET', '/api/library/facets', { timeoutMs: 8000 });
    },
    async fetchAlbumArt(hash, { timeoutMs = 6000 } = {}) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${baseUrl}/api/album-art?hash=${encodeURIComponent(String(hash || ''))}`, {
          method: 'GET',
          signal: controller.signal,
        });
        if (res.status === 404) {
          return { status: 404, buffer: null, contentType: '' };
        }
        if (!res.ok) {
          return { status: res.status, buffer: null, contentType: '' };
        }
        const arrBuf = await res.arrayBuffer();
        return {
          status: 200,
          buffer: Buffer.from(arrBuf),
          contentType: res.headers.get('content-type') || 'image/jpeg',
        };
      } catch {
        return { status: 503, buffer: null, contentType: '' };
      } finally {
        clearTimeout(timer);
      }
    },
    addToSetlist(payload) {
      return request('POST', '/api/setlist/add', { body: payload });
    },
    removeFromSetlist(payload) {
      return request('POST', '/api/setlist/remove', { body: payload });
    },
    moveInSetlist(payload) {
      return request('POST', '/api/setlist/move', { body: payload });
    },
    clearSetlist() {
      return request('POST', '/api/setlist/clear', { body: {} });
    },
    startSetlist(payload) {
      return request('POST', '/api/setlist/start', { body: payload || {} });
    },
    selectSong(payload) {
      return request('POST', '/api/select', { body: payload });
    },
    enqueueHighlight(payload) {
      return request('POST', '/api/highlight/enqueue', { body: payload });
    },
    removeHighlight(payload) {
      return request('POST', '/api/highlight/remove', { body: payload });
    },
    highlightNext() {
      return request('POST', '/api/highlight/next', { body: {} });
    },
    clearHighlights() {
      return request('POST', '/api/highlight/clear', { body: {} });
    },
    getPlaylists() {
      return request('GET', '/api/playlists');
    },
    createPlaylist(payload) {
      return request('POST', '/api/playlists/create', { body: payload });
    },
    addSongToPlaylist(payload) {
      return request('POST', '/api/playlists/add', { body: payload });
    },
    removeSongFromPlaylist(payload) {
      return request('POST', '/api/playlists/remove', { body: payload });
    },
    deletePlaylist(payload) {
      return request('POST', '/api/playlists/delete', { body: payload });
    },
    loadPlaylistToSetlist(payload) {
      return request('POST', '/api/playlists/load-to-setlist', { body: payload });
    },
    rescan(payload) {
      return request('POST', '/api/rescan', { body: payload || { quick: false } });
    },
    findSong({ path, title, artist, charter }) {
      return request('GET', '/api/song/find', {
        query: { path, title, artist, charter },
        timeoutMs: 5000,
      });
    },
    notify(payload) {
      return request('POST', '/api/notify', { body: payload, timeoutMs: 3000 });
    },
    notifySafe(message, kind = 'success') {
      if (stopped || !message) return;
      request('POST', '/api/notify', { body: { message, kind }, timeoutMs: 2500 }).catch(() => {});
    },
    pushPartySync(payload) {
      return request('POST', '/api/party/sync', { body: payload, timeoutMs: 4000 });
    },
    pushPartySyncSafe(payload) {
      if (stopped) return;
      request('POST', '/api/party/sync', { body: payload, timeoutMs: 4000 }).catch(() => {});
    },
    stop() {
      stopped = true;
      clearInterval(pollInterval);
      if (rescanTimer) clearTimeout(rescanTimer);
    },
  };
}

module.exports = { createYargBridge };
