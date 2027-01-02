(() => {
  const CLIENT_ID_KEY = 'yarg_room_client_id';
  let clientId = localStorage.getItem(CLIENT_ID_KEY);
  if (!clientId) {
    clientId = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)) + '-' + Date.now();
    localStorage.setItem(CLIENT_ID_KEY, clientId);
  }

  let latestState = null;
  let lastQuery = '';
  let lastYargScene = '';
  let toastTimer = null;

  // Account state
  let currentAccount = null;
  let accountStats = null;
  let accountRecentScores = [];
  let accountPersonalBests = [];
  let activePrefFamily = 'guitar';
  let draftPrefs = null;
  let scoresViewMode = 'recent';

  // Live YARG Library browse state
  let yargLibQuery = '';
  let yargLibInst = '';
  let yargLibGenre = '';
  let yargLibSource = '';
  let yargLibDecade = '';
  let yargLibLength = '';
  let yargLibDiff = '';
  let yargLibPlaylist = '';
  let yargLibFormat = '';
  let yargLibCharter = '';
  let yargLibFullBand = false;
  let yargLibSort = 'artist';
  let yargLibOrder = 'asc';
  let yargLibSeed = Math.floor(Math.random() * 1000000) + 1;
  let yargLibFacetsLoaded = false;
  let yargLibFacetsCount = -1;
  let yargLibCharterDebounce = null;
  let lastLibActionSig = '';
  let yargLibOffset = 0;
  let yargLibItems = [];
  let yargLibTotal = 0;
  let yargLibInitialLoaded = false;
  let wasYargRescanning = false;
  let lastYargLibraryCount = 0;
  let yargLibDebounce = null;
  let yargLibReqSeq = 0;
  let searchDebounce = null;
  let searchReqSeq = 0;
  let activeEventSource = null;
  let currentSseAccountId = '';
  let heartbeatTimer = null;
  const trackedDownloads = new Map(); // downloadUrl -> { jobId, title, artist, charter }

  // Leaderboards & Discord state
  let discordEnabled = false;
  let hostAllowed = false;
  let eventsList = [];
  let activeEvent = null;
  let lbEventId = '';
  let lbSubTab = 'overall';
  let lbEventInitialized = false;
  let modalSongHash = '';
  let modalSongTitle = '';
  let modalSongArtist = '';
  let modalInst = '';
  let modalDiff = '';
  let modalEventId = '';
  let linkRequests = [];

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtDuration(ms) {
    const totalSec = Math.round(Number(ms || 0) / 1000);
    if (!totalSec || totalSec <= 0) return '';
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  async function apiFetch(url, opts = {}) {
    const headers = {
      'X-Client-Id': clientId,
      ...(opts.headers || {}),
    };
    const res = await fetch(url, { credentials: 'same-origin', ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  // Navigation & Sub-tabs
  const SUPPORTS_POPOVER = Object.hasOwn(HTMLElement.prototype, 'popover');
  let activeNav = 'setlist';
  let activeAddSub = 'search';

  function closePopover(el) {
    if (!el) return;
    if (SUPPORTS_POPOVER) {
      try {
        if (el.matches(':popover-open')) el.hidePopover();
      } catch {}
    } else {
      el.classList.remove('is-open-fallback');
    }
  }

  function setupPopoverFallback(triggerId, popId) {
    if (SUPPORTS_POPOVER) return;
    const trigger = $(triggerId);
    const pop = $(popId);
    if (!trigger || !pop) return;
    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      pop.classList.toggle('is-open-fallback');
    });
    document.addEventListener('click', (e) => {
      if (!pop.contains(e.target) && e.target !== trigger && !trigger.contains(e.target)) {
        pop.classList.remove('is-open-fallback');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') pop.classList.remove('is-open-fallback');
    });
  }
  setupPopoverFallback('accountMenuBtn', 'accountPopover');

  function setAddSubTab(sub) {
    activeAddSub = ['search', 'queue', 'upload'].includes(sub) ? sub : 'search';
    document.querySelectorAll('.add-subtabs [data-addsub]').forEach((b) => {
      const selected = b.dataset.addsub === activeAddSub;
      b.classList.toggle('active', selected);
      b.setAttribute('aria-selected', String(selected));
    });
    $('addSubSearch').classList.toggle('hidden', activeAddSub !== 'search');
    $('addSubQueue').classList.toggle('hidden', activeAddSub !== 'queue');
    $('addSubUpload').classList.toggle('hidden', activeAddSub !== 'upload');
  }

  function setPrimaryNav(target, { scrollTop = false } = {}) {
    activeNav = target;
    document.querySelectorAll('#primaryNav [data-nav]').forEach((b) => {
      if (b.dataset.nav === target) {
        b.setAttribute('aria-current', 'page');
      } else {
        b.removeAttribute('aria-current');
      }
    });
    const acctBtn = $('accountNavBtn');
    const acctMenu = $('accountMenuBtn');
    if (target === 'account') {
      acctBtn?.setAttribute('aria-current', 'page');
      acctMenu?.setAttribute('aria-current', 'page');
    } else {
      acctBtn?.removeAttribute('aria-current');
      acctMenu?.removeAttribute('aria-current');
    }

    ['setlist', 'add', 'boards', 'account'].forEach((t) => {
      const section = $(`tab-${t}`);
      if (section) section.classList.toggle('hidden', t !== target);
    });

    if (target === 'account' && currentAccount) {
      refreshAccountScores();
    }
    if (target === 'boards') {
      loadEventsList().then(() => refreshActiveLeaderboardTab());
    }
    if (scrollTop) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }

  document.querySelectorAll('#primaryNav [data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.nav;
      const changed = target !== activeNav;
      setPrimaryNav(target, { scrollTop: changed });
    });
  });

  document.querySelectorAll('.add-subtabs [data-addsub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setAddSubTab(btn.dataset.addsub);
    });
  });

  $('accountNavBtn')?.addEventListener('click', () => {
    setPrimaryNav('account', { scrollTop: activeNav !== 'account' });
  });

  $('popGoAccountBtn')?.addEventListener('click', () => {
    closePopover($('accountPopover'));
    setPrimaryNav('account', { scrollTop: activeNav !== 'account' });
  });

  $('popLogoutBtn')?.addEventListener('click', () => {
    closePopover($('accountPopover'));
    $('logoutBtn')?.click();
  });

  function switchToTab(name) {
    if (name === 'search' || name === 'queue' || name === 'upload') {
      setPrimaryNav('add', { scrollTop: true });
      setAddSubTab(name);
      return;
    }
    if (name === 'add') {
      setPrimaryNav('add', { scrollTop: true });
      return;
    }
    if (name === 'setlist' || name === 'boards' || name === 'account') {
      setPrimaryNav(name, { scrollTop: true });
    }
  }

  const INST_ICON_MAP = {
    guitar: 'guitar',
    sixFret: 'guitar6',
    bass: 'bass',
    drums: 'drums',
    vocals: 'vocals',
    keys: 'keys',
    FiveFretGuitar: 'guitar',
    FiveFretBass: 'bass',
    FiveFretRhythm: 'rhythm',
    FiveFretCoopGuitar: 'guitarCoop',
    SixFretGuitar: 'guitar6',
    SixFretBass: 'bass6',
    SixFretRhythm: 'rhythm6',
    SixFretCoopGuitar: 'coop6',
    FourLaneDrums: 'drums',
    ProDrums: 'realDrums',
    FiveLaneDrums: 'ghDrums',
    EliteDrums: 'eliteDrums',
    Vocals: 'vocals',
    PartyVocals: 'twoVocals',
    Harmony: 'harmVocals',
    Keys: 'keys',
    ProKeys: 'realKeys',
    SixLaneKeys: 'keys6',
  };

  const MODIFIER_ICONS = new Set([
    'OpensToGreens',
    'RangeCompress',
    'NoKicks',
    'AllHopos',
    'AllTaps',
    'AllStrums',
    'HoposToTaps',
    'TapsToHopos',
    'UnpitchedOnly',
    'NoVocalPercussion',
  ]);

  function getInstIconUrl(name) {
    const key = INST_ICON_MAP[name];
    return key ? `/assets/yarg/instruments/${key}.png` : '';
  }

  function renderInstBadges(inst) {
    if (!inst) return '';
    const map = [
      ['guitar', 'Guitar'],
      ['sixFret', '6-Fret'],
      ['bass', 'Bass'],
      ['drums', 'Drums'],
      ['vocals', 'Vocals'],
      ['keys', 'Keys'],
    ];
    return map
      .filter(([k]) => inst[k])
      .map(([k, label]) => `<span class="badge inst icon-badge" title="${label}"><img src="${getInstIconUrl(k)}" alt="${label}"></span>`)
      .join('');
  }

  function renderSourceBadge(source) {
    if (!source) return '';
    return `<span class="badge source-badge"><img class="source-icon" src="/api/source-icon/${encodeURIComponent(source)}" alt="" onerror="this.remove()"><span>${esc(source)}</span></span>`;
  }

  function normalizeDifficultyValue(raw) {
    const val = String(raw || '').trim();
    if (!val) return 'Medium';
    if (val.toLowerCase() === 'expertplus') return 'Expert';
    const valid = ['Beginner', 'Easy', 'Medium', 'Hard', 'Expert'];
    const found = valid.find((v) => v.toLowerCase() === val.toLowerCase());
    return found || 'Medium';
  }

  function getActionContext() {
    const isHost = isCurrentPhoneHost();
    const myLimit = getMySetlistLimit();
    const myCount = getMySetlistCount();
    const myHlLimit = getMyHighlightLimit();
    const myHlCount = getMyHighlightCount();
    return {
      isHost,
      myLimit,
      myCount,
      atLimit: !isHost && myCount >= myLimit,
      myHlLimit,
      myHlCount,
      atHlLimit: !isHost && myHlCount >= myHlLimit,
      connected: Boolean(latestState?.yarg?.connected),
      canControlMenu: Boolean(latestState?.yarg?.connected && latestState?.yarg?.scene === 'Menu'),
      setlistHashes: new Set((latestState?.yarg?.setlist || []).map((s) => s.hash)),
      hlHashes: new Set((latestState?.yarg?.highlightQueue || []).map((s) => s.hash)),
    };
  }

  function renderAvatarHtml(name, avatarUrl, sizeClass = '') {
    const cls = ['avatar-circle', sizeClass].filter(Boolean).join(' ');
    const initial = String(name || '?').trim().charAt(0).toUpperCase() || '?';
    if (avatarUrl) {
      return `<img class="${cls}" src="${esc(avatarUrl)}" alt="${esc(initial)}" loading="lazy" onerror="this.outerHTML='<span class=&quot;${cls}&quot;>${esc(initial)}</span>'">`;
    }
    return `<span class="${cls}">${esc(initial)}</span>`;
  }

  function renderUnrankedBadge(reason) {
    const text = String(reason || '').trim();
    const label = text ? `Unranked (${text.replace(/,/g, ', ')})` : 'Unranked';
    return `<span class="badge unranked" title="${esc(label)}">Unranked</span>`;
  }

  function renderYargSongActionButtons(hash, ctx = getActionContext(), songMeta = null) {
    if (!hash) return '';
    const inSet = ctx.setlistHashes.has(hash);
    const inHl = ctx.hlHashes.has(hash);
    const addLabel = inSet ? 'Added ✓' : (ctx.atLimit ? `Limit (${ctx.myCount}/${ctx.myLimit})` : '+ Setlist');
    const addDisabled = !ctx.connected || inSet || ctx.atLimit;
    const hlLabel = ctx.isHost ? 'Highlight' : (inHl ? 'Queued ✓' : (ctx.atHlLimit ? `Limit (${ctx.myHlCount}/${ctx.myHlLimit})` : 'Highlight'));
    const hlDisabled = ctx.isHost ? !ctx.canControlMenu : (!ctx.connected || inHl || ctx.atHlLimit);
    const metaAttrs = songMeta
      ? ` data-title="${esc(songMeta.name || '')}" data-artist="${esc(songMeta.artist || '')}"`
      : '';
    return `
      <button class="btn ${inSet || ctx.atLimit ? 'btn-ghost' : 'btn-primary'} btn-sm yarg-add-btn" data-hash="${esc(hash)}" ${addDisabled ? 'disabled' : ''}>
        ${addLabel}
      </button>
      <button class="btn btn-ghost btn-sm yarg-hl-btn" data-hash="${esc(hash)}" ${hlDisabled ? 'disabled' : ''}>
        ${hlLabel}
      </button>
      <button class="btn btn-ghost btn-sm open-song-lb-btn" data-hash="${esc(hash)}"${metaAttrs}>Scores</button>
      ${ctx.isHost ? `<button class="btn btn-ai btn-sm yarg-play-btn" data-hash="${esc(hash)}" ${ctx.canControlMenu ? '' : 'disabled'}>Play</button>` : ''}
    `;
  }

  function findJobForDownload(downloadUrl) {
    if (!downloadUrl) return null;
    const tracked = trackedDownloads.get(downloadUrl);
    const all = [
      ...(latestState?.active || []),
      ...(latestState?.queued || []),
      ...(latestState?.recent || []),
    ];
    if (tracked?.jobId) {
      const byId = all.find((j) => j.id === tracked.jobId);
      if (byId) return byId;
    }
    return all.find((j) => j.download_url === downloadUrl) || null;
  }

  function renderDownloadCardActions(item, ctx = getActionContext()) {
    const dlUrl = item.downloadUrl || '';
    const job = findJobForDownload(dlUrl);
    const payloadStr = JSON.stringify({
      source: item.source,
      title: item.title,
      artist: item.artist,
      charter: item.charter,
      downloadUrl: dlUrl,
      filename: item.filename,
      instruments: item.instruments,
      albumArt: item.albumArt,
    });

    if (job) {
      if (job.status === 'queued') {
        return `<button class="btn btn-ghost btn-sm" disabled>Adding...</button>`;
      }
      if (job.status === 'processing') {
        const pct = Number(job.progress || 0);
        return `<button class="btn btn-ghost btn-sm" disabled>${pct > 0 ? `Downloading ${pct}%...` : 'Adding...'}</button>`;
      }
      if (job.status === 'done') {
        if (job.yarg_hash && ctx.connected) {
          return `<span class="badge ok">Added ✓</span>${renderYargSongActionButtons(job.yarg_hash, ctx)}`;
        }
        if (!ctx.connected) {
          return `<span class="badge ok">Added ✓</span><span class="badge">Launch YARG to play</span>`;
        }
        const waitLabel = latestState?.yarg?.scene === 'Gameplay' ? 'Ready after song' : 'Scanning YARG…';
        return `<span class="badge ok">Added ✓</span><span class="badge">${waitLabel}</span>`;
      }
      if (job.status === 'failed' || job.status === 'cancelled') {
        return `
          <span class="badge err" title="${esc(job.error || '')}">${job.status === 'cancelled' ? 'Cancelled' : 'Failed'}</span>
          <button class="btn btn-primary btn-sm dl-btn" data-payload="${esc(payloadStr)}">Retry Add</button>`;
      }
    }

    return `
      <button class="btn btn-primary btn-sm dl-btn" data-payload="${esc(payloadStr)}">
        ${item.alreadyInstalled ? 'Download Anyway' : 'Add to YARG'}
      </button>`;
  }

  function updateSearchDownloadCards() {
    const cards = document.querySelectorAll('#searchResults .card[data-dl-url]');
    if (!cards.length) return;
    const ctx = getActionContext();
    cards.forEach((card) => {
      const actions = card.querySelector('.song-actions');
      if (!actions) return;
      let item = null;
      try { item = JSON.parse(card.dataset.dlMeta || '{}'); } catch {}
      if (!item || !item.downloadUrl) return;
      actions.innerHTML = renderDownloadCardActions(item, ctx);
    });
  }

  // ================= LIVE YARG SETLIST & LIBRARY =================
  const LIB_SORT_DEFAULT_ORDER = {
    artist: 'asc',
    title: 'asc',
    album: 'asc',
    genre: 'asc',
    source: 'asc',
    charter: 'asc',
    year: 'desc',
    length: 'desc',
    difficulty: 'desc',
    random: 'asc',
  };

  const LIB_SORT_LABELS = {
    artist: 'Artist',
    title: 'Title',
    album: 'Album',
    year: 'Year',
    length: 'Length',
    difficulty: 'Difficulty',
    genre: 'Genre',
    source: 'Source',
    charter: 'Charter',
    random: 'Random',
  };

  const LIB_LENGTH_LABELS = {
    short: 'Under 3 min',
    medium: '3–5 min',
    long: '5–8 min',
    marathon: '8+ min',
  };

  const LIB_DIFF_LABELS = {
    '0-1': 'Easy (0–1)',
    '2-3': 'Moderate (2–3)',
    '4-5': 'Challenging (4–5)',
    '6-6': 'Intense (6+)',
  };

  function getYargLibSortLabel(sortKey, orderKey) {
    if (sortKey === 'random') return 'Random order';
    const base = LIB_SORT_LABELS[sortKey] || 'Artist';
    if (sortKey === 'year') return `${base} (${orderKey === 'desc' ? 'newest first' : 'oldest first'})`;
    if (sortKey === 'length') return `${base} (${orderKey === 'desc' ? 'longest first' : 'shortest first'})`;
    if (sortKey === 'difficulty') return `${base} (${orderKey === 'desc' ? 'hardest first' : 'easiest first'})`;
    return `${base} (${orderKey === 'desc' ? 'Z–A' : 'A–Z'})`;
  }

  function updateLibToolbarUi() {
    const sortSel = $('yargLibSort');
    const orderBtn = $('yargLibOrderBtn');
    const shuffleBtn = $('yargLibShuffleBtn');
    const diffLabel = $('yargLibDiffLabel');
    if (sortSel && sortSel.value !== yargLibSort) sortSel.value = yargLibSort;

    const isRandom = yargLibSort === 'random';
    if (orderBtn) {
      orderBtn.classList.toggle('hidden', isRandom);
      const isDesc = yargLibOrder === 'desc';
      orderBtn.setAttribute('aria-pressed', isDesc ? 'true' : 'false');
      orderBtn.setAttribute('aria-label', isDesc ? 'Sort descending' : 'Sort ascending');
      orderBtn.textContent = isDesc ? '↓ Desc' : '↑ Asc';
    }
    if (shuffleBtn) {
      shuffleBtn.classList.toggle('hidden', !isRandom);
    }
    if (diffLabel) {
      const labelMap = {
        guitar: 'Difficulty (Guitar)',
        sixFret: 'Difficulty (6-Fret)',
        bass: 'Difficulty (Bass)',
        drums: 'Difficulty (Drums)',
        vocals: 'Difficulty (Vocals)',
        keys: 'Difficulty (Keys)',
      };
      diffLabel.textContent = labelMap[yargLibInst] || 'Difficulty (Band)';
    }

    // Active secondary filter count & chips
    const chips = [];
    if (yargLibGenre) chips.push({ key: 'genre', label: yargLibGenre });
    if (yargLibSource) chips.push({ key: 'source', label: `Source: ${yargLibSource}` });
    if (yargLibDecade) {
      const lbl = yargLibDecade === 'earlier' ? 'Before 1960' : (yargLibDecade === 'unknown' ? 'Unknown Year' : yargLibDecade);
      chips.push({ key: 'decade', label: lbl });
    }
    if (yargLibLength) chips.push({ key: 'length', label: LIB_LENGTH_LABELS[yargLibLength] || yargLibLength });
    if (yargLibDiff) chips.push({ key: 'diff', label: `Tier ${LIB_DIFF_LABELS[yargLibDiff] || yargLibDiff}` });
    if (yargLibPlaylist) {
      const plOpt = $('yargLibPlaylist')?.selectedOptions?.[0];
      const plName = plOpt?.dataset?.name || 'Playlist';
      chips.push({ key: 'playlist', label: `Playlist: ${plName}` });
    }
    if (yargLibFormat) chips.push({ key: 'format', label: yargLibFormat.toUpperCase() });
    if (yargLibCharter) chips.push({ key: 'charter', label: `Charter: ${yargLibCharter}` });
    if (yargLibFullBand) chips.push({ key: 'fullBand', label: 'Full Band' });

    const countBadge = $('yargLibActiveFilterCount');
    if (countBadge) {
      countBadge.textContent = String(chips.length);
      countBadge.classList.toggle('hidden', chips.length === 0);
    }

    const chipsWrap = $('yargLibActiveChips');
    if (chipsWrap) {
      if (!chips.length) {
        chipsWrap.classList.add('hidden');
        chipsWrap.innerHTML = '';
      } else {
        chipsWrap.classList.remove('hidden');
        chipsWrap.innerHTML = chips
          .map((c) => `<button type="button" class="active-filter-chip" data-clear-filter="${esc(c.key)}">${esc(c.label)} <span aria-hidden="true">×</span></button>`)
          .join('') + `<button type="button" class="active-filter-chip clear-all" data-clear-filter="all">Clear all</button>`;
      }
    }
  }

  function clearSingleLibFilter(key) {
    if (key === 'all' || key === 'genre') { yargLibGenre = ''; if ($('yargLibGenre')) $('yargLibGenre').value = ''; }
    if (key === 'all' || key === 'source') { yargLibSource = ''; if ($('yargLibSource')) $('yargLibSource').value = ''; }
    if (key === 'all' || key === 'decade') { yargLibDecade = ''; if ($('yargLibDecade')) $('yargLibDecade').value = ''; }
    if (key === 'all' || key === 'length') { yargLibLength = ''; if ($('yargLibLength')) $('yargLibLength').value = ''; }
    if (key === 'all' || key === 'diff') { yargLibDiff = ''; if ($('yargLibDiff')) $('yargLibDiff').value = ''; }
    if (key === 'all' || key === 'playlist') { yargLibPlaylist = ''; if ($('yargLibPlaylist')) $('yargLibPlaylist').value = ''; }
    if (key === 'all' || key === 'format') { yargLibFormat = ''; if ($('yargLibFormat')) $('yargLibFormat').value = ''; }
    if (key === 'all' || key === 'charter') { yargLibCharter = ''; if ($('yargLibCharter')) $('yargLibCharter').value = ''; }
    if (key === 'all' || key === 'fullBand') { yargLibFullBand = false; if ($('yargLibFullBand')) $('yargLibFullBand').checked = false; }
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  }

  function populateFacetSelect(selectEl, items, defaultLabel, currentValue, { labelFn = null, valueFn = null, useNameAttr = false } = {}) {
    if (!selectEl) return;
    const opts = [`<option value="">${esc(defaultLabel)}</option>`];
    for (const item of (items || [])) {
      const val = valueFn ? valueFn(item) : item.value;
      const baseLbl = labelFn ? labelFn(item) : (item.label || item.value);
      const count = Number(item.count || 0);
      const nameAttr = useNameAttr ? ` data-name="${esc(baseLbl)}"` : '';
      const selected = String(val) === String(currentValue) ? ' selected' : '';
      opts.push(`<option value="${esc(val)}"${nameAttr}${selected}>${esc(baseLbl)}${count ? ` (${count})` : ''}</option>`);
    }
    selectEl.innerHTML = opts.join('');
    if (currentValue && !Array.from(selectEl.options).some((o) => o.value === currentValue)) {
      selectEl.value = '';
    }
  }

  async function loadYargLibraryFacets({ force = false } = {}) {
    if (!latestState?.yarg?.connected) return;
    const libCount = Number(latestState?.yarg?.libraryCount || 0);
    if (!force && yargLibFacetsLoaded && yargLibFacetsCount === libCount) return;
    try {
      const data = await apiFetch('/api/yarg/library/facets');
      populateFacetSelect($('yargLibGenre'), data.genres, 'All Genres', yargLibGenre);
      populateFacetSelect($('yargLibSource'), data.sources, 'All Sources', yargLibSource);
      populateFacetSelect($('yargLibDecade'), data.decades, 'All Decades', yargLibDecade);
      populateFacetSelect($('yargLibFormat'), data.formats, 'All Formats', yargLibFormat);
      populateFacetSelect($('yargLibPlaylist'), data.playlists, 'All Songs', yargLibPlaylist, {
        valueFn: (p) => p.id,
        labelFn: (p) => p.name,
        useNameAttr: true,
      });
      const datalist = $('yargLibCharterList');
      if (datalist) {
        datalist.innerHTML = (data.charters || [])
          .map((c) => `<option value="${esc(c.value)}">${c.count} chart${c.count === 1 ? '' : 's'}</option>`)
          .join('');
      }
      yargLibFacetsLoaded = true;
      yargLibFacetsCount = libCount;
      updateLibToolbarUi();
    } catch {
      // Facets are progressive enhancement; library browse still works without them
    }
  }

  async function loadYargLibrary({ reset = true } = {}) {
    if (!latestState?.yarg?.connected) {
      $('yargLibResults').innerHTML =
        '<div class="empty">YARG Party Mode is not connected yet. Launch it on the PC to browse and select songs.</div>';
      $('yargLibMoreBtn').classList.add('hidden');
      $('yargLibCountLabel').textContent = '';
      return;
    }

    if (reset) {
      yargLibOffset = 0;
      yargLibItems = [];
      $('yargLibResults').innerHTML = '<div class="empty">Loading YARG library...</div>';
    } else {
      const moreBtn = $('yargLibMoreBtn');
      if (moreBtn) {
        moreBtn.disabled = true;
        moreBtn.textContent = 'Loading...';
      }
    }

    const reqSeq = ++yargLibReqSeq;
    const limit = 30;
    try {
      const params = new URLSearchParams({
        q: yargLibQuery,
        instrument: yargLibInst,
        genre: yargLibGenre,
        source: yargLibSource,
        decade: yargLibDecade,
        length: yargLibLength,
        playlist: yargLibPlaylist,
        format: yargLibFormat,
        charter: yargLibCharter,
        sort: yargLibSort,
        order: yargLibOrder,
        limit: String(limit),
        offset: String(yargLibOffset),
      });
      if (yargLibFullBand) params.set('fullBand', '1');
      if (yargLibDiff) {
        const [dMin, dMax] = yargLibDiff.split('-');
        if (dMin !== undefined && dMin !== '') params.set('diffMin', dMin);
        if (dMax !== undefined && dMax !== '') params.set('diffMax', dMax);
      }
      if (yargLibSort === 'random') {
        params.set('seed', String(yargLibSeed));
      }

      const data = await apiFetch(`/api/yarg/library?${params.toString()}`);
      if (reqSeq !== yargLibReqSeq) return;
      const newItems = data.items || [];
      yargLibTotal = Number(data.total || 0);
      yargLibItems = reset ? newItems : [...yargLibItems, ...newItems];
      yargLibOffset = yargLibItems.length;
      yargLibInitialLoaded = true;
      renderYargLibrary({ appendItems: reset ? null : newItems });
      const statusEl = $('yargLibStatus');
      if (statusEl) {
        statusEl.textContent = reset
          ? `Sorted by ${getYargLibSortLabel(yargLibSort, yargLibOrder)}, ${yargLibTotal} match${yargLibTotal === 1 ? '' : 'es'}`
          : `Loaded ${newItems.length} more song${newItems.length === 1 ? '' : 's'} (${yargLibItems.length} of ${yargLibTotal})`;
      }
    } catch (err) {
      if (reqSeq !== yargLibReqSeq) return;
      if (reset) {
        $('yargLibResults').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
        $('yargLibMoreBtn').classList.add('hidden');
      } else {
        showToast(err.message || 'Failed to load more songs');
      }
    } finally {
      if (reqSeq === yargLibReqSeq) {
        const moreBtn = $('yargLibMoreBtn');
        if (moreBtn) {
          moreBtn.disabled = false;
          moreBtn.textContent = 'Load More Songs';
        }
      }
    }
  }

  function isCurrentPhoneHost() {
    const acctId = String(currentAccount?.id || '').trim().toLowerCase();
    const players = latestState?.yarg?.players || [];
    if (!acctId || !players.length) return false;
    return players.some(
      (p) => p && p.isHost && String(p.accountId || '').trim().toLowerCase() === acctId
    );
  }

  function getCurrentOwnerKey() {
    if (currentAccount?.id) {
      return `account:${String(currentAccount.id).trim().toLowerCase()}`;
    }
    return `guest:${clientId}`;
  }

  function getMySetlistLimit() {
    if (isCurrentPhoneHost()) return Infinity;
    return currentAccount?.id ? 4 : 2;
  }

  function getMySetlistCount() {
    const ownerKey = getCurrentOwnerKey();
    const setlist = latestState?.yarg?.setlist || [];
    return setlist.filter((s) => s.ownerKey && s.ownerKey === ownerKey).length;
  }

  function getMyHighlightLimit() {
    if (isCurrentPhoneHost()) return Infinity;
    return currentAccount?.id ? 8 : 4;
  }

  function getMyHighlightCount() {
    const ownerKey = getCurrentOwnerKey();
    const hlQueue = latestState?.yarg?.highlightQueue || [];
    return hlQueue.filter((s) => s.ownerKey && s.ownerKey === ownerKey).length;
  }

  function updateAccountTabHostDot() {
    const btn = $('accountMenuBtn');
    if (!btn) return;
    const isHost = Boolean(currentAccount && isCurrentPhoneHost());
    btn.classList.toggle('is-host', isHost);
    const popSub = $('popAuthSub');
    if (popSub && currentAccount) {
      const base = currentAccount.discordId ? 'Discord Profile' : 'Local Profile';
      popSub.textContent = isHost ? `${base} • Host` : base;
    }
  }

  function getLibActionSignature(ctx = getActionContext()) {
    return JSON.stringify({
      connected: ctx.connected,
      canControlMenu: ctx.canControlMenu,
      isHost: ctx.isHost,
      atLimit: ctx.atLimit,
      atHlLimit: ctx.atHlLimit,
      set: Array.from(ctx.setlistHashes).sort(),
      hl: Array.from(ctx.hlHashes).sort(),
    });
  }

  function formatDiffBadge(song) {
    const diffs = song.diffs || {};
    const instKey = yargLibInst || 'band';
    const val = Number(diffs[instKey] ?? (instKey === 'band' ? song.bandDiff : -1));
    if (!Number.isFinite(val) || val < 0) return '';
    const labelMap = {
      band: 'Band',
      guitar: 'Guitar',
      sixFret: '6-Fret',
      bass: 'Bass',
      drums: 'Drums',
      vocals: 'Vocals',
      keys: 'Keys',
    };
    return `<span class="badge diff-badge" title="${esc(labelMap[instKey] || 'Band')} difficulty tier">${esc(labelMap[instKey] || 'Band')} ★${val}</span>`;
  }

  function renderLibCardHtml(song, ctx) {
    const inSet = ctx.setlistHashes.has(song.hash);
    const inHl = ctx.hlHashes.has(song.hash);
    const dur = fmtDuration(song.lengthMs);
    const yearStr = song.year > 0 ? String(song.year) : '';
    const subParts = [song.artist, song.album, yearStr, song.charter, dur].filter(Boolean);
    const sub = subParts.join(' • ');
    const monogram = esc(((song.artist || song.name || '♪').trim()[0] || '♪').toUpperCase());
    const artUrl = `/api/yarg/album-art?hash=${encodeURIComponent(song.hash)}`;
    const fmtBadge = song.format && song.format !== 'Ini'
      ? `<span class="badge">${esc(song.format === 'ExCON' || song.format === 'CON' ? 'CON' : song.format)}</span>`
      : '';
    const genreBadge = song.genre
      ? `<span class="badge genre-badge">${esc(song.genre)}</span>`
      : '';
    return `
      <div class="card lib-card" data-song-hash="${esc(song.hash)}">
        <div class="song-row">
          <div class="art-wrap" aria-hidden="true">
            <span>${monogram}</span>
            <img class="art-img" src="${artUrl}" alt="" width="54" height="54" loading="lazy" decoding="async" onerror="this.onerror=null;this.remove();">
          </div>
          <div class="song-meta">
            <div class="song-title">${esc(song.name)}</div>
            <div class="song-sub" title="${esc(sub)}">${esc(sub)}</div>
            <div class="badges">
              ${renderSourceBadge(song.source)}
              ${genreBadge}
              ${formatDiffBadge(song)}
              ${fmtBadge}
              ${inSet ? '<span class="badge ok">In Setlist</span>' : ''}
              ${inHl ? '<span class="badge warn">Highlight Queued</span>' : ''}
              ${renderInstBadges(song.instruments)}
            </div>
          </div>
        </div>
        <div class="song-actions" style="gap:6px;flex-wrap:wrap;">
          ${renderYargSongActionButtons(song.hash, ctx, song)}
        </div>
      </div>`;
  }

  function renderYargLibrary({ appendItems = null } = {}) {
    $('yargLibCountLabel').textContent = yargLibTotal ? `${yargLibTotal} match${yargLibTotal === 1 ? '' : 'es'}` : '';

    if (!yargLibItems.length) {
      $('yargLibResults').innerHTML = '<div class="empty">No matching songs in YARG library.</div>';
      $('yargLibMoreBtn').classList.add('hidden');
      return;
    }

    const ctx = getActionContext();
    lastLibActionSig = getLibActionSignature(ctx);
    const resultsEl = $('yargLibResults');

    if (appendItems) {
      if (appendItems.length) {
        const html = appendItems.map((song) => renderLibCardHtml(song, ctx)).join('');
        resultsEl.insertAdjacentHTML('beforeend', html);
      }
    } else {
      const html = yargLibItems.map((song) => renderLibCardHtml(song, ctx)).join('');
      resultsEl.innerHTML = html;
    }

    $('yargLibMoreBtn').classList.toggle('hidden', yargLibItems.length >= yargLibTotal);
  }

  function renderYargState(yarg) {
    const y = yarg || {};
    $('yargOfflineBanner').classList.toggle('hidden', Boolean(y.connected));
    $('yargRescanBtn').disabled = !y.connected || Boolean(y.rescanning) || y.scene !== 'Menu';

    if (y.connected) {
      const demoLabel = y.demoMode && y.demoMode !== 'off'
        ? `Demo Mode (${y.demoMode === 'manual' ? 'Manual' : 'Auto'})`
        : '';
      const modeText = y.rescanning
        ? 'Scanning songs...'
        : y.loading
        ? 'Loading...'
        : demoLabel
        ? (y.currentSong ? `${demoLabel}: ${y.currentSong.artist} - ${y.currentSong.name}` : demoLabel)
        : y.scene === 'Gameplay' && y.currentSong
        ? `Playing: ${y.currentSong.artist} - ${y.currentSong.name}`
        : `Ready • ${y.topMenu || y.scene}`;
      $('yargStatusTitle').textContent = modeText;
      $('yargStatusSub').textContent = `${y.libraryCount || 0} songs loaded • ${y.playerCount || 0} player(s) connected`;
      if (!yargLibInitialLoaded && !y.loading) {
        loadYargLibraryFacets();
        loadYargLibrary({ reset: true });
      } else if ((wasYargRescanning && !y.rescanning) || (lastYargLibraryCount > 0 && Number(y.libraryCount || 0) !== lastYargLibraryCount)) {
        loadYargLibraryFacets({ force: true });
        loadYargLibrary({ reset: true });
      } else if (!yargLibFacetsLoaded && !y.loading) {
        loadYargLibraryFacets();
      }
      wasYargRescanning = Boolean(y.rescanning);
      lastYargLibraryCount = Number(y.libraryCount || 0);
    } else {
      yargLibInitialLoaded = false;
      yargLibFacetsLoaded = false;
      wasYargRescanning = false;
      lastYargLibraryCount = 0;
      $('yargStatusTitle').textContent = 'YARG Offline';
      $('yargStatusSub').textContent = 'Waiting for localhost bridge (start-party-mode.bat)';
    }

    const isHost = isCurrentPhoneHost();
    updateAccountTabHostDot();

    // Highlight request queue section
    const hlQueue = y.highlightQueue || [];
    const hlCard = $('highlightQueueCard');
    hlCard.classList.toggle('hidden', !y.connected || hlQueue.length === 0);
    if (y.connected && hlQueue.length > 0) {
      const myHlLimit = getMyHighlightLimit();
      const myHlCount = getMyHighlightCount();
      $('highlightQueueCount').textContent = isHost
        ? `(${hlQueue.length})`
        : `(${hlQueue.length} • yours ${myHlCount}/${myHlLimit})`;
      $('highlightQueueHostBtns').classList.toggle('hidden', !isHost);
      $('highlightNextBtn').disabled = y.scene !== 'Menu';
      $('highlightQueueItems').innerHTML = hlQueue.map((s, idx) => `
        <div class="setlist-row">
          <div class="setlist-num">${idx + 1}</div>
          <div class="song-meta">
            <div class="song-title">${esc(s.name)}</div>
            <div class="song-sub">${esc(s.artist)}${s.requestedBy ? ` • ${esc(s.requestedBy)}` : ''}</div>
          </div>
          ${isHost ? `<div class="setlist-actions"><button class="icon-btn danger hlq-rm-btn" data-hash="${esc(s.hash)}" title="Remove">✕</button></div>` : ''}
        </div>`).join('');
    }

    // Setlist section
    const setlist = y.setlist || [];
    const myOwnerKey = getCurrentOwnerKey();
    const myLimit = getMySetlistLimit();
    const myCount = getMySetlistCount();
    const setBadge = $('setlistBadge');
    setBadge.textContent = String(setlist.length);
    setBadge.classList.toggle('hidden', setlist.length === 0);
    $('setlistCountText').textContent = isHost
      ? `(${setlist.length})`
      : `(${setlist.length} • yours ${myCount}/${myLimit})`;

    $('saveSetlistBtn').disabled = !y.connected || !isHost || setlist.length === 0;
    $('clearSetlistBtn').disabled = !y.connected || !isHost || setlist.length === 0;
    $('saveSetlistBtn').classList.toggle('hidden', !isHost);
    $('clearSetlistBtn').classList.toggle('hidden', !isHost);
    $('startSetlistBtn').disabled = !y.connected || !isHost || setlist.length === 0 || y.scene !== 'Menu';
    $('startSetlistBtn').classList.toggle('hidden', !isHost);
    $('hostOnlyHint').classList.toggle('hidden', !y.connected || isHost);

    if (!setlist.length) {
      $('setlistItems').innerHTML =
        `<div class="empty" style="padding:16px;">${y.connected ? 'No songs in the live setlist yet. Search below to add songs!' : 'Connect YARG Party Mode to build a live setlist.'}</div>`;
    } else {
      $('setlistItems').innerHTML = setlist.map((s, idx) => {
        const canRemove = isHost || (s.ownerKey && s.ownerKey === myOwnerKey);
        const actionsHtml = (isHost || canRemove)
          ? `<div class="setlist-actions">
              ${isHost ? `<button class="icon-btn sl-up-btn" data-hash="${esc(s.hash)}" ${idx === 0 ? 'disabled' : ''} title="Move up">▲</button>` : ''}
              ${isHost ? `<button class="icon-btn sl-down-btn" data-hash="${esc(s.hash)}" ${idx === setlist.length - 1 ? 'disabled' : ''} title="Move down">▼</button>` : ''}
              ${canRemove ? `<button class="icon-btn danger sl-rm-btn" data-hash="${esc(s.hash)}" title="Remove">✕</button>` : ''}
            </div>`
          : '';
        return `
        <div class="setlist-row">
          <div class="setlist-num">${idx + 1}</div>
          <div class="song-meta">
            <div class="song-title">${esc(s.name)}</div>
            <div class="song-sub">${esc(s.artist)}${s.requestedBy ? ` • ${esc(s.requestedBy)}` : ''}</div>
          </div>
          ${actionsHtml}
        </div>`;
      }).join('');
    }

    // Saved playlists strip
    const playlists = y.playlists || [];
    $('newPlaylistBtn').disabled = !y.connected;
    if (!y.connected) {
      $('playlistsArea').innerHTML = '<div class="empty" style="width:100%;padding:12px;">Connect YARG Party Mode to see saved playlists.</div>';
    } else if (!playlists.length) {
      $('playlistsArea').innerHTML = '<div class="empty" style="width:100%;padding:12px;">No saved playlists yet.</div>';
    } else {
      $('playlistsArea').innerHTML = playlists.map((p) => `
        <div class="playlist-chip">
          <div class="playlist-chip-title">${esc(p.name)}</div>
          <div class="playlist-chip-sub">${p.count || 0} song${p.count === 1 ? '' : 's'}</div>
          <div class="btn-row">
            ${isHost ? `<button class="btn btn-ghost btn-sm pl-load-btn" style="padding:4px 8px;font-size:11px;" data-id="${esc(p.id)}" ${p.count ? '' : 'disabled'}>Load</button>` : ''}
            ${isHost ? `<button class="btn btn-primary btn-sm pl-play-btn" style="padding:4px 8px;font-size:11px;" data-id="${esc(p.id)}" ${p.count && y.scene === 'Menu' ? '' : 'disabled'}>Play</button>` : ''}
            ${p.isFavorites ? '' : `<button class="icon-btn danger pl-del-btn" style="width:26px;height:26px;font-size:11px;" data-id="${esc(p.id)}" data-name="${esc(p.name)}" title="Delete">✕</button>`}
          </div>
        </div>`).join('');
    }

    // Refresh setlist badges/buttons only when action state actually changed (avoids flickering album art)
    if (yargLibItems.length) {
      const nextSig = getLibActionSignature();
      if (nextSig !== lastLibActionSig) {
        lastLibActionSig = nextSig;
        const ctx = getActionContext();
        document.querySelectorAll('#yargLibResults .lib-card[data-song-hash]').forEach((card) => {
          const hash = card.dataset.songHash;
          const song = yargLibItems.find((s) => s.hash === hash);
          const actionsEl = card.querySelector('.song-actions');
          if (actionsEl && song) {
            actionsEl.innerHTML = renderYargSongActionButtons(hash, ctx, song);
          }
          const badgesEl = card.querySelector('.badges');
          if (badgesEl && song) {
            const hasInSet = Boolean(badgesEl.querySelector('.badge.ok'));
            const wantInSet = ctx.setlistHashes.has(hash);
            const hasInHl = Boolean(badgesEl.querySelector('.badge.warn'));
            const wantInHl = ctx.hlHashes.has(hash);
            if (hasInSet !== wantInSet || hasInHl !== wantInHl) {
              const fmtBadge = song.format && song.format !== 'Ini'
                ? `<span class="badge">${esc(song.format === 'ExCON' || song.format === 'CON' ? 'CON' : song.format)}</span>`
                : '';
              const genreBadge = song.genre ? `<span class="badge genre-badge">${esc(song.genre)}</span>` : '';
              badgesEl.innerHTML = `
                ${renderSourceBadge(song.source)}
                ${genreBadge}
                ${formatDiffBadge(song)}
                ${fmtBadge}
                ${wantInSet ? '<span class="badge ok">In Setlist</span>' : ''}
                ${wantInHl ? '<span class="badge warn">Highlight Queued</span>' : ''}
                ${renderInstBadges(song.instruments)}
              `;
            }
          }
        });
      }
    }
  }

  $('yargLibInput').addEventListener('input', () => {
    clearTimeout(yargLibDebounce);
    const next = $('yargLibInput').value.trim();
    yargLibDebounce = setTimeout(() => {
      if (next === yargLibQuery && yargLibInitialLoaded) return;
      yargLibQuery = next;
      loadYargLibrary({ reset: true });
    }, 180);
  });

  $('yargLibSearchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(yargLibDebounce);
    yargLibQuery = $('yargLibInput').value.trim();
    loadYargLibrary({ reset: true });
  });

  $('instFilters').addEventListener('click', (e) => {
    const pill = e.target.closest('.filter-pill');
    if (!pill) return;
    document.querySelectorAll('#instFilters .filter-pill').forEach((p) => p.classList.toggle('active', p === pill));
    yargLibInst = pill.dataset.inst || '';
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });

  $('yargLibSort').addEventListener('change', () => {
    const nextSort = $('yargLibSort').value || 'artist';
    if (nextSort !== yargLibSort) {
      yargLibSort = nextSort;
      yargLibOrder = LIB_SORT_DEFAULT_ORDER[nextSort] || 'asc';
      if (nextSort === 'random') {
        yargLibSeed = Math.floor(Math.random() * 1000000) + 1;
      }
    }
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });

  $('yargLibOrderBtn').addEventListener('click', () => {
    yargLibOrder = yargLibOrder === 'desc' ? 'asc' : 'desc';
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });

  $('yargLibShuffleBtn').addEventListener('click', () => {
    yargLibSeed = Math.floor(Math.random() * 1000000) + 1;
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });

  $('yargLibGenre').addEventListener('change', () => {
    yargLibGenre = $('yargLibGenre').value;
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });
  $('yargLibSource').addEventListener('change', () => {
    yargLibSource = $('yargLibSource').value;
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });
  $('yargLibDecade').addEventListener('change', () => {
    yargLibDecade = $('yargLibDecade').value;
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });
  $('yargLibLength').addEventListener('change', () => {
    yargLibLength = $('yargLibLength').value;
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });
  $('yargLibDiff').addEventListener('change', () => {
    yargLibDiff = $('yargLibDiff').value;
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });
  $('yargLibPlaylist').addEventListener('change', () => {
    yargLibPlaylist = $('yargLibPlaylist').value;
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });
  $('yargLibFormat').addEventListener('change', () => {
    yargLibFormat = $('yargLibFormat').value;
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });
  $('yargLibFullBand').addEventListener('change', () => {
    yargLibFullBand = Boolean($('yargLibFullBand').checked);
    updateLibToolbarUi();
    loadYargLibrary({ reset: true });
  });
  $('yargLibCharter').addEventListener('input', () => {
    clearTimeout(yargLibCharterDebounce);
    const next = $('yargLibCharter').value.trim();
    yargLibCharterDebounce = setTimeout(() => {
      if (next === yargLibCharter) return;
      yargLibCharter = next;
      updateLibToolbarUi();
      loadYargLibrary({ reset: true });
    }, 220);
  });
  $('yargLibResetFiltersBtn').addEventListener('click', () => clearSingleLibFilter('all'));
  $('yargLibActiveChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-clear-filter]');
    if (!chip) return;
    clearSingleLibFilter(chip.dataset.clearFilter);
  });
  updateLibToolbarUi();

  $('yargLibMoreBtn').addEventListener('click', () => {
    loadYargLibrary({ reset: false });
  });

  $('yargRescanBtn').addEventListener('click', async () => {
    try {
      await apiFetch('/api/yarg/rescan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quick: false }),
      });
      showToast('Scanning YARG library...');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('highlightNextBtn').addEventListener('click', async () => {
    try {
      await apiFetch('/api/yarg/highlight/next', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      showToast('Highlighted next requested song!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('highlightClearBtn').addEventListener('click', async () => {
    try {
      await apiFetch('/api/yarg/highlight/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      showToast('Highlight queue cleared');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('highlightQueueItems').addEventListener('click', async (e) => {
    const rm = e.target.closest('.hlq-rm-btn');
    if (!rm) return;
    try {
      await apiFetch('/api/yarg/highlight/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hash: rm.dataset.hash }),
      });
    } catch (err) {
      showToast(err.message);
    }
  });

  $('startSetlistBtn').addEventListener('click', async () => {
    try {
      await apiFetch('/api/yarg/setlist/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      showToast('Started setlist in YARG!');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('clearSetlistBtn').addEventListener('click', async () => {
    try {
      await apiFetch('/api/yarg/setlist/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      showToast('Setlist cleared');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('saveSetlistBtn').addEventListener('click', async () => {
    const name = prompt('Save live setlist as playlist name:', 'Party Night');
    if (!name || !name.trim()) return;
    try {
      await apiFetch('/api/yarg/playlists/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), fromSetlist: true }),
      });
      showToast(`Saved playlist "${name.trim()}"!`);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('newPlaylistBtn').addEventListener('click', async () => {
    const name = prompt('New YARG playlist name:');
    if (!name || !name.trim()) return;
    try {
      await apiFetch('/api/yarg/playlists/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), fromSetlist: false }),
      });
      showToast(`Created playlist "${name.trim()}"!`);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('setlistItems').addEventListener('click', async (e) => {
    const up = e.target.closest('.sl-up-btn');
    const down = e.target.closest('.sl-down-btn');
    const rm = e.target.closest('.sl-rm-btn');
    try {
      if (up) {
        await apiFetch('/api/yarg/setlist/move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hash: up.dataset.hash, direction: 'up' }),
        });
      } else if (down) {
        await apiFetch('/api/yarg/setlist/move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hash: down.dataset.hash, direction: 'down' }),
        });
      } else if (rm) {
        await apiFetch('/api/yarg/setlist/remove', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hash: rm.dataset.hash }),
        });
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  $('playlistsArea').addEventListener('click', async (e) => {
    const loadBtn = e.target.closest('.pl-load-btn');
    const playBtn = e.target.closest('.pl-play-btn');
    const delBtn = e.target.closest('.pl-del-btn');
    try {
      if (loadBtn) {
        await apiFetch('/api/yarg/playlists/load-to-setlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ playlistId: loadBtn.dataset.id, replace: true, start: false }),
        });
        showToast('Playlist loaded into live setlist!');
      } else if (playBtn) {
        await apiFetch('/api/yarg/playlists/load-to-setlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ playlistId: playBtn.dataset.id, replace: true, start: true }),
        });
        showToast('Starting playlist in YARG!');
      } else if (delBtn) {
        if (!confirm(`Delete playlist "${delBtn.dataset.name}" from YARG?`)) return;
        await apiFetch('/api/yarg/playlists/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ playlistId: delBtn.dataset.id }),
        });
        showToast('Playlist deleted');
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  async function handleYargSongActionClick(e) {
    const addBtn = e.target.closest('.yarg-add-btn');
    const hlBtn = e.target.closest('.yarg-hl-btn');
    const playBtn = e.target.closest('.yarg-play-btn');
    if (!addBtn && !hlBtn && !playBtn) return false;
    try {
      if (addBtn) {
        addBtn.disabled = true;
        await apiFetch('/api/yarg/setlist/add', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hash: addBtn.dataset.hash,
            requestedBy: currentAccount?.displayName || '',
          }),
        });
        showToast('Added to live setlist!');
      } else if (hlBtn) {
        const res = await apiFetch('/api/yarg/select', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hash: hlBtn.dataset.hash,
            mode: 'highlight',
            requestedBy: currentAccount?.displayName || '',
          }),
        });
        if (res.queued) {
          showToast(res.alreadyQueued ? 'Already in highlight queue!' : 'Added to highlight queue for host!');
        } else {
          showToast('Highlighted in YARG!');
        }
      } else if (playBtn) {
        await apiFetch('/api/yarg/select', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hash: playBtn.dataset.hash, mode: 'play' }),
        });
        showToast('Selected in YARG!');
      }
    } catch (err) {
      if (addBtn) addBtn.disabled = false;
      showToast(err.message);
    }
    return true;
  }

  $('yargLibResults').addEventListener('click', handleYargSongActionClick);
  $('queueBody').addEventListener('click', handleYargSongActionClick);

  // ================= ONLINE SEARCH & AI TAB =================
  function renderChartCard(item) {
    const artHtml = item.albumArt
      ? `<img class="art" src="${esc(item.albumArt)}" alt="" loading="lazy">`
      : `<div class="art">${esc((item.artist || item.title || '♪')[0].toUpperCase())}</div>`;

    const dur = fmtDuration(item.lengthMs);
    const srcLabel =
      item.source === 'enchor' ? 'Encore' :
      item.source === 'rhythmverse' ? 'RhythmVerse' :
      item.source === 'local-ai' ? 'Local (AI)' : 'Local';

    const installedBadge = item.alreadyInstalled
      ? `<span class="badge ok">Already in YARG</span>`
      : '';

    let actionBtn = '';
    let dlAttrs = '';
    if (item.source === 'local' || item.source === 'local-ai') {
      if (latestState?.yarg?.connected) {
        actionBtn = `
          <button class="btn btn-primary btn-sm jump-setlist-btn" data-q="${esc(`${item.artist || ''} ${item.title || ''}`.trim())}">
            Pick in Setlist
          </button>`;
      } else {
        actionBtn = `<span class="badge ok">Ready in YARG</span>`;
      }
    } else if (item.downloadable) {
      dlAttrs = ` data-dl-url="${esc(item.downloadUrl)}" data-dl-meta="${esc(JSON.stringify({
        source: item.source,
        title: item.title,
        artist: item.artist,
        charter: item.charter,
        downloadUrl: item.downloadUrl,
        filename: item.filename,
        instruments: item.instruments,
        albumArt: item.albumArt,
        alreadyInstalled: Boolean(item.alreadyInstalled),
      }))}"`;
      actionBtn = renderDownloadCardActions(item);
    } else if (item.externalPageUrl) {
      actionBtn = `
        <a class="btn btn-ghost btn-sm" href="${esc(item.externalPageUrl)}" target="_blank" rel="noopener">
          External Host ↗
        </a>`;
    }

    return `
      <div class="card"${dlAttrs}>
        <div class="song-row">
          ${artHtml}
          <div class="song-meta">
            <div class="song-title">${esc(item.title)}</div>
            <div class="song-sub">${esc(item.artist)}${item.charter ? ` • ${esc(item.charter)}` : ''}${dur ? ` • ${dur}` : ''}</div>
            <div class="badges">
              <span class="badge ${item.source === 'local-ai' ? 'ai' : ''}">${srcLabel}</span>
              ${installedBadge}
              ${renderInstBadges(item.instruments)}
            </div>
          </div>
        </div>
        <div class="song-actions" style="gap:6px;flex-wrap:wrap;">${actionBtn}</div>
      </div>`;
  }

  function renderAiCard(query) {
    const workerOnline = latestState?.worker?.online;
    const aiPaused = latestState?.aiPaused;
    const activeAiCount =
      (latestState?.active || []).filter((j) => j.type === 'ai').length +
      (latestState?.queued || []).filter((j) => j.type === 'ai').length;

    const statusLine = aiPaused
      ? '<span class="badge warn">Paused by host</span>'
      : workerOnline
      ? `<span class="badge ok">Colab AI Online</span>`
      : `<span class="badge warn">Colab Offline (queues until online)</span>`;

    const waitHint = activeAiCount > 0
      ? `${activeAiCount} AI track(s) ahead/active (~2-3 min each)`
      : 'Generates Drums, Guitar, Bass, Vocals + all difficulties (~2-3 min)';

    return `
      <div class="section-title"><span>AI Chart Generator</span></div>
      <div class="card card-ai">
        <div style="font-weight:700;font-size:15px;margin-bottom:4px;">
          Generate with AI: “${esc(query)}”
        </div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:8px;">
          ${waitHint}
        </div>
        <div class="badges" style="margin-bottom:10px;align-items:center;">
          ${statusLine}
          <span class="badge ai">Saved in autogenerated</span>
          ${renderInstBadges({ drums: true, guitar: true, bass: true, vocals: true })}
        </div>
        <button
          id="aiGenBtn"
          class="btn btn-ai"
          style="width:100%;"
          data-query="${esc(query)}"
          ${aiPaused ? 'disabled' : ''}
        >
          Generate Full-Band AI Chart
        </button>
      </div>`;
  }

  async function runSearch(query) {
    const q = query.trim();
    if (!q) {
      searchReqSeq++;
      lastQuery = '';
      $('searchLoading').classList.add('hidden');
      $('searchResults').classList.add('hidden');
      $('searchResults').innerHTML = '';
      $('searchHint').classList.remove('hidden');
      return;
    }
    lastQuery = q;
    const reqSeq = ++searchReqSeq;

    $('searchHint').classList.add('hidden');
    $('searchResults').classList.add('hidden');
    $('searchLoading').classList.remove('hidden');

    try {
      const data = await apiFetch(`/api/search?q=${encodeURIComponent(q)}`);
      if (reqSeq !== searchReqSeq) return;
      let html = '';

      if (data.local?.length) {
        html += `<div class="section-title"><span>Already in YARG (${data.local.length})</span></div>`;
        html += data.local.map(renderChartCard).join('');
      }

      const online = [
        ...(data.enchor || []),
        ...(data.rhythmverse || []),
      ];

      if (online.length) {
        html += `<div class="section-title"><span>Online Charts (${online.length})</span></div>`;
        html += online.map(renderChartCard).join('');
      } else {
        html += `<div class="empty" style="margin-top:8px;">No existing charts matched “${esc(q)}” on Encore or RhythmVerse.</div>`;
      }

      if (data.errors?.enchor || data.errors?.rhythmverse) {
        const errs = [data.errors.enchor, data.errors.rhythmverse].filter(Boolean).join(' • ');
        html += `<div class="banner warn" style="margin-top:10px;">Source note: ${esc(errs)}</div>`;
      }

      html += renderAiCard(q);
      $('searchResults').innerHTML = html;
      $('searchResults').classList.remove('hidden');
    } catch (err) {
      if (reqSeq !== searchReqSeq) return;
      showToast(err.message);
      $('searchHint').classList.remove('hidden');
    } finally {
      if (reqSeq === searchReqSeq) {
        $('searchLoading').classList.add('hidden');
      }
    }
  }

  $('searchInput').addEventListener('input', () => {
    clearTimeout(searchDebounce);
    const val = $('searchInput').value;
    const trimmed = val.trim();
    if (!trimmed) {
      runSearch('');
      return;
    }
    if (trimmed.length < 2) return;
    searchDebounce = setTimeout(() => {
      if (trimmed === lastQuery) return;
      runSearch(trimmed);
    }, 350);
  });

  $('searchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(searchDebounce);
    runSearch($('searchInput').value);
  });

  $('searchResults').addEventListener('click', async (e) => {
    if (await handleYargSongActionClick(e)) return;

    const jumpBtn = e.target.closest('.jump-setlist-btn');
    if (jumpBtn) {
      const q = jumpBtn.dataset.q || '';
      $('yargLibInput').value = q;
      yargLibQuery = q;
      switchToTab('setlist');
      loadYargLibrary({ reset: true });
      return;
    }

    const dlBtn = e.target.closest('.dl-btn');
    if (dlBtn) {
      dlBtn.disabled = true;
      const orig = dlBtn.textContent;
      dlBtn.textContent = 'Adding...';
      try {
        const payload = JSON.parse(dlBtn.dataset.payload);
        const res = await apiFetch('/api/jobs/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (payload.downloadUrl) {
          trackedDownloads.set(payload.downloadUrl, {
            jobId: res.job?.id || '',
            title: payload.title,
            artist: payload.artist,
            charter: payload.charter,
          });
        }
        const msg = res.deduplicated
          ? 'Already adding!'
          : (res.job?.status === 'done' ? `Added: ${payload.title}` : `Adding: ${payload.title}`);
        showToast(msg);
        updateSearchDownloadCards();
      } catch (err) {
        showToast(err.message);
        dlBtn.disabled = false;
        dlBtn.textContent = orig;
      }
      return;
    }

    const aiBtn = e.target.closest('#aiGenBtn');
    if (aiBtn) {
      aiBtn.disabled = true;
      aiBtn.textContent = 'Queueing AI job...';
      try {
        await apiFetch('/api/jobs/ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: aiBtn.dataset.query }),
        });
        showToast('AI song added to queue!');
        switchToTab('queue');
      } catch (err) {
        showToast(err.message);
        aiBtn.disabled = false;
        aiBtn.textContent = 'Generate Full-Band AI Chart';
      }
    }
  });

  // Direct URL form
  $('directUrlForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const downloadUrl = $('directUrlInput').value.trim();
      const title = $('directTitleInput').value.trim() || 'Direct Chart URL';
      await apiFetch('/api/jobs/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'url', title, downloadUrl }),
      });
      $('directUrlForm').reset();
      showToast('Chart URL queued!');
      switchToTab('queue');
    } catch (err) {
      showToast(err.message);
    }
  });

  // File upload form
  $('uploadForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = $('uploadFileInput').files?.[0];
    if (!file) return;
    const btn = $('uploadBtn');
    btn.disabled = true;
    btn.textContent = 'Uploading...';
    try {
      await apiFetch('/api/jobs/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
        },
        body: file,
      });
      $('uploadForm').reset();
      showToast(`Installed ${file.name}!`);
      switchToTab('queue');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Upload to YARG';
    }
  });

  function renderJobCard(j, ctx = getActionContext()) {
    const isAi = j.type === 'ai';
    const isDownload = j.type === 'download';
    const statusBadge =
      j.status === 'processing' ? `<span class="badge warn">${j.progress || 0}%</span>` :
      j.status === 'queued' ? `<span class="badge">${isDownload ? 'Adding' : 'Queued'}</span>` :
      j.status === 'done' ? `<span class="badge ok">Added</span>` :
      j.status === 'cancelled' ? `<span class="badge warn">Cancelled</span>` :
      `<span class="badge err">Failed</span>`;

    const progressHtml = j.status === 'processing'
      ? `<div class="progress-track"><div class="progress-fill" style="width:${Math.max(4, j.progress || 0)}%"></div></div>`
      : '';

    const actionsHtml = (j.status === 'done' && j.yarg_hash && ctx.connected)
      ? `<div class="song-actions" style="gap:6px;flex-wrap:wrap;">${renderYargSongActionButtons(j.yarg_hash, ctx)}</div>`
      : '';

    const sub = [j.artist, j.stage || j.error].filter(Boolean).join(' • ');
    return `
      <div class="card ${isAi ? 'card-ai' : ''}">
        <div class="song-row">
          <div class="song-meta">
            <div class="song-title">${esc(j.title)}</div>
            <div class="song-sub">${esc(sub)}</div>
            <div class="badges">
              <span class="badge ${isAi ? 'ai' : ''}">${isAi ? 'AI (STRUM)' : esc(j.source)}</span>
              ${statusBadge}
            </div>
          </div>
        </div>
        ${progressHtml}
        ${actionsHtml}
      </div>`;
  }

  function renderState(state) {
    latestState = state;
    const libCount = state.yarg?.connected && state.yarg.libraryCount
      ? state.yarg.libraryCount
      : (state.libraryCount || 0);
    $('libSummary').textContent = `${libCount} songs in YARG pool`;

    $('aiPausedBanner').classList.toggle('hidden', !state.aiPaused);

    const activeCount = (state.active?.length || 0) + (state.queued?.length || 0);
    ['queueBadge', 'queueSubBadge'].forEach((id) => {
      const badge = $(id);
      if (!badge) return;
      badge.textContent = String(activeCount);
      badge.classList.toggle('hidden', activeCount === 0);
    });

    const ctx = getActionContext();
    let qHtml = '';
    if (state.active?.length) {
      qHtml += `<div class="section-title"><span>Processing Now</span></div>`;
      qHtml += state.active.map((j) => renderJobCard(j, ctx)).join('');
    }
    if (state.queued?.length) {
      qHtml += `<div class="section-title"><span>Up Next (${state.queued.length})</span></div>`;
      qHtml += state.queued.map((j) => renderJobCard(j, ctx)).join('');
    }
    if (!state.active?.length && !state.queued?.length) {
      qHtml += `<div class="empty" style="margin-bottom:14px;">Nothing currently processing.</div>`;
    }
    if (state.recent?.length) {
      qHtml += `<div class="section-title"><span>Recently Added</span></div>`;
      qHtml += state.recent.slice(0, 15).map((j) => renderJobCard(j, ctx)).join('');
    }
    $('queueBody').innerHTML = qHtml;

    const aiBtn = $('aiGenBtn');
    if (aiBtn && lastQuery) {
      aiBtn.disabled = Boolean(state.aiPaused);
    }

    renderYargState(state.yarg);
    updateSearchDownloadCards();

    const nextScene = state.yarg?.scene || '';
    if (lastYargScene === 'Gameplay' && (nextScene === 'Score' || nextScene === 'Menu') && currentAccount) {
      refreshAccountScores();
    }
    lastYargScene = nextScene;
  }

  // ================= PARTY ACCOUNTS =================
  const FAMILY_INSTRUMENTS = {
    guitar: [
      ['FiveFretGuitar', '5-Fret Guitar'],
      ['FiveFretBass', '5-Fret Bass'],
      ['FiveFretRhythm', 'Rhythm'],
      ['FiveFretCoopGuitar', 'Co-op Guitar'],
    ],
    sixFret: [
      ['SixFretGuitar', '6-Fret Guitar'],
      ['SixFretBass', '6-Fret Bass'],
      ['SixFretRhythm', '6-Fret Rhythm'],
      ['SixFretCoopGuitar', '6-Fret Co-op'],
    ],
    drums: [
      ['ProDrums', 'Pro Drums'],
      ['FourLaneDrums', '4-Lane Drums'],
      ['FiveLaneDrums', '5-Lane Drums'],
      ['EliteDrums', 'Elite Drums'],
    ],
    vocals: [
      ['Vocals', 'Lead Vocals'],
      ['PartyVocals', 'Party Vocals'],
      ['Harmony', 'Harmony'],
    ],
    keys: [
      ['Keys', '5-Lane Keys'],
      ['ProKeys', 'Pro Keys'],
      ['SixLaneKeys', '6-Lane Keys'],
    ],
  };

  const FAMILY_MODIFIERS = {
    guitar: [
      ['AllStrums', 'All Strums'],
      ['AllHopos', 'All HOPOs'],
      ['AllTaps', 'All Taps'],
      ['HoposToTaps', 'HOPOs to Taps'],
      ['TapsToHopos', 'Taps to HOPOs'],
      ['NoteShuffle', 'Note Shuffle'],
      ['OpensToGreens', 'Opens to Greens'],
    ],
    sixFret: [
      ['AllStrums', 'All Strums'],
      ['AllHopos', 'All HOPOs'],
      ['AllTaps', 'All Taps'],
      ['HoposToTaps', 'HOPOs to Taps'],
      ['TapsToHopos', 'Taps to HOPOs'],
      ['NoteShuffle', 'Note Shuffle'],
      ['OpensToGreens', 'Opens to Greens'],
    ],
    drums: [
      ['NoKicks', 'No Kicks'],
      ['NoDynamics', 'No Dynamics'],
      ['NoteShuffle', 'Note Shuffle'],
    ],
    vocals: [
      ['UnpitchedOnly', 'Unpitched Only'],
      ['NoVocalPercussion', 'No Percussion'],
    ],
    keys: [
      ['RangeCompress', 'Range Compress'],
      ['NoteShuffle', 'Note Shuffle'],
    ],
  };

  const INST_LABELS = {
    FiveFretGuitar: 'Guitar',
    FiveFretBass: 'Bass',
    FiveFretRhythm: 'Rhythm',
    FiveFretCoopGuitar: 'Co-op',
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

  function fmtRelativeTime(ms) {
    const diff = Math.max(0, Date.now() - Number(ms || 0));
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return 'just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const days = Math.floor(hr / 24);
    return `${days}d ago`;
  }

  function renderStarsHtml(stars) {
    const n = Number(stars || 0);
    if (n <= 0) return '—';
    const count = Math.min(5, Math.max(0, n));
    if (n >= 6) {
      return Array(5).fill('<img src="/assets/yarg/stars/gold.png" alt="★" class="star-icon">').join('');
    }
    let html = '';
    for (let i = 0; i < 5; i++) {
      html += `<img src="/assets/yarg/stars/${i < count ? 'standard' : 'empty'}.png" alt="${i < count ? '★' : '☆'}" class="star-icon">`;
    }
    return html;
  }

  function normalizeSpActivationValue(val) {
    const raw = String(val || '').trim();
    if (raw === 'AllNotes') return 'AllNotes';
    if (raw === 'Freestyle' || raw === 'RightmostLane' || raw === 'RightmostNote') return 'RightmostNote';
    return 'RightmostNote';
  }

  function defaultFamilyPrefs(family) {
    const defaults = {
      guitar: 'FiveFretGuitar',
      sixFret: 'SixFretGuitar',
      drums: 'ProDrums',
      vocals: 'Vocals',
      keys: 'Keys',
    };
    return {
      preferredInstrument: defaults[family] || 'FiveFretGuitar',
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

  function canonicalizePrefs(raw) {
    const out = {};
    for (const fam of ['guitar', 'sixFret', 'drums', 'vocals', 'keys']) {
      const d = defaultFamilyPrefs(fam);
      const src = raw?.[fam] || {};
      const mods = Array.isArray(src.modifiers) ? [...new Set(src.modifiers.map(String))].sort() : [];
      out[fam] = {
        preferredInstrument: src.preferredInstrument || d.preferredInstrument,
        difficulty: normalizeDifficultyValue(src.difficulty || d.difficulty),
        noteSpeed: Math.round(Number(src.noteSpeed ?? d.noteSpeed) * 100) / 100,
        highwayLength: Math.round(Number(src.highwayLength ?? d.highwayLength) * 100) / 100,
        leftyFlip: Boolean(src.leftyFlip),
        modifiers: mods,
        starPowerActivation: normalizeSpActivationValue(src.starPowerActivation || d.starPowerActivation),
        openLaneDisplay: src.openLaneDisplay || d.openLaneDisplay,
        rangeEnabled: src.rangeEnabled !== false,
        proKeysChordNames: Boolean(src.proKeysChordNames),
        useCymbalModels: src.useCymbalModels !== false,
        splitProTomsAndCymbals: Boolean(src.splitProTomsAndCymbals),
        swapSnareAndHiHat: Boolean(src.swapSnareAndHiHat),
        swapCrashAndRide: Boolean(src.swapCrashAndRide),
        inputCalibrationMs: Math.round(Number(src.inputCalibrationMs ?? 0)),
      };
    }
    return out;
  }

  function hasUnsavedPrefs() {
    if (!currentAccount || !draftPrefs) return false;
    return JSON.stringify(canonicalizePrefs(draftPrefs)) !== JSON.stringify(canonicalizePrefs(currentAccount.prefs));
  }

  function updatePrefsDirtyUi() {
    const dirty = hasUnsavedPrefs();
    $('prefsDirtyBadge')?.classList.toggle('hidden', !dirty);
    const btn = $('savePrefsBtn');
    if (btn && !btn.dataset.saving) {
      btn.textContent = dirty ? 'Save Preferences' : 'Saved ✓';
      btn.classList.toggle('btn-primary', dirty);
      btn.classList.toggle('btn-ghost', !dirty);
      btn.classList.toggle('btn-saved', !dirty);
    }
  }

  function setAuthMode(mode) {
    const isLogin = mode === 'login';
    $('authModeLoginBtn').classList.toggle('active', isLogin);
    $('authModeRegisterBtn').classList.toggle('active', !isLogin);
    $('loginForm').classList.toggle('hidden', !isLogin);
    $('registerForm').classList.toggle('hidden', isLogin);
    $('loginError').classList.add('hidden');
    $('regError').classList.add('hidden');
  }

  function sendPresenceHeartbeat() {
    if (!currentAccount || document.visibilityState !== 'visible') return;
    fetch('/api/auth/heartbeat', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  }

  function syncPresenceHeartbeatLoop() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (currentAccount) {
      heartbeatTimer = setInterval(sendPresenceHeartbeat, 20_000);
    }
  }

  function syncHeaderAccountUI() {
    const signInBtn = $('accountNavBtn');
    const menuBtn = $('accountMenuBtn');
    const pop = $('accountPopover');
    if (!currentAccount) {
      closePopover(pop);
      signInBtn?.classList.remove('hidden');
      menuBtn?.classList.add('hidden');
      menuBtn?.classList.remove('is-host');
      return;
    }
    signInBtn?.classList.add('hidden');
    menuBtn?.classList.remove('hidden');
    const shortName = currentAccount.displayName.length > 10
      ? currentAccount.displayName.slice(0, 9) + '…'
      : currentAccount.displayName;
    if ($('headerAcctName')) $('headerAcctName').textContent = shortName;
    if ($('headerAvatarSlot')) {
      $('headerAvatarSlot').innerHTML = renderAvatarHtml(currentAccount.displayName, currentAccount.avatarUrl, 'sm');
    }
    if ($('popDisplayName')) $('popDisplayName').textContent = currentAccount.displayName;
    if ($('popAvatarWrap')) {
      $('popAvatarWrap').innerHTML = renderAvatarHtml(currentAccount.displayName, currentAccount.avatarUrl, '');
    }
    if ($('popHostLink')) $('popHostLink').classList.toggle('hidden', !hostAllowed);
    updateAccountTabHostDot();
  }

  function applyAuthPayload(data) {
    const nextAcctId = data?.authenticated && data.account ? String(data.account.id || '') : '';
    const authIdentityChanged = nextAcctId !== currentSseAccountId;
    if (data?.discordEnabled !== undefined) discordEnabled = Boolean(data.discordEnabled);
    if (data?.hostAllowed !== undefined) hostAllowed = Boolean(data.hostAllowed);
    if (Array.isArray(data?.linkRequests)) linkRequests = data.linkRequests;

    const dlBox = $('discordLoginBox');
    if (dlBox) dlBox.classList.toggle('hidden', !discordEnabled);

    if (!data?.authenticated || !data.account) {
      currentAccount = null;
      accountStats = null;
      accountRecentScores = [];
      accountPersonalBests = [];
      draftPrefs = null;
      linkRequests = [];
      $('accountAuthBox').classList.remove('hidden');
      $('accountProfileBox').classList.add('hidden');
      syncHeaderAccountUI();
      syncPresenceHeartbeatLoop();
      if (authIdentityChanged) {
        currentSseAccountId = '';
        connectEventSource();
      }
      if (latestState?.yarg) renderYargState(latestState.yarg);
      return;
    }

    currentAccount = data.account;
    accountStats = data.stats || null;
    accountRecentScores = data.recentScores || [];
    accountPersonalBests = data.personalBests || [];
    draftPrefs = canonicalizePrefs(data.account.prefs || {});

    $('accountAuthBox').classList.add('hidden');
    $('accountProfileBox').classList.remove('hidden');
    $('acctDisplayName').textContent = currentAccount.displayName;
    $('acctAvatarWrap').innerHTML = renderAvatarHtml(currentAccount.displayName, currentAccount.avatarUrl, 'lg');

    const isDiscord = Boolean(currentAccount.discordId);
    const authBadge = $('acctAuthBadge');
    authBadge.textContent = isDiscord ? 'Discord' : 'Local';
    authBadge.className = isDiscord ? 'badge discord' : 'badge';

    $('acctHostLink').classList.toggle('hidden', !hostAllowed);
    $('discordAccountControls').classList.toggle('hidden', !isDiscord);
    $('discordSnipePingsToggle').checked = currentAccount.discordSnipePings !== false;
    $('editPasswordFields').classList.toggle('hidden', !currentAccount.hasPassword);
    $('editProfileSummary').textContent = currentAccount.hasPassword ? 'Change Name / Password' : 'Change Display Name';

    if (isDiscord) {
      renderLinkRequestsStatus();
    }

    $('editUsername').value = currentAccount.displayName;

    renderAccountStats();
    renderPrefsForm();
    renderAccountScores();
    syncHeaderAccountUI();
    syncPresenceHeartbeatLoop();
    if (authIdentityChanged) {
      currentSseAccountId = nextAcctId;
      connectEventSource();
    }
    if (latestState?.yarg) renderYargState(latestState.yarg);
  }

  function renderAccountStats() {
    const s = accountStats || { songsPlayed: 0, totalScore: 0, fcCount: 0, avgPercent: 0, favoriteInstrument: '' };
    $('statSongsPlayed').textContent = String(s.songsPlayed || 0);
    $('statFcCount').textContent = String(s.fcCount || 0);
    $('statAvgPct').textContent = `${Number(s.avgPercent || 0).toFixed(1)}%`;
    if (s.favoriteInstrument) {
      const label = INST_LABELS[s.favoriteInstrument] || s.favoriteInstrument;
      const iconUrl = getInstIconUrl(s.favoriteInstrument);
      $('statFavInst').innerHTML = iconUrl
        ? `<span class="stat-value-icon"><img src="${iconUrl}" alt=""><span>${esc(label)}</span></span>`
        : esc(label);
    } else {
      $('statFavInst').textContent = '—';
    }
    $('statTotalScore').textContent = `Total Score: ${Number(s.totalScore || 0).toLocaleString()}`;
  }

  function captureCurrentFamilyPrefs() {
    if (!draftPrefs || !draftPrefs[activePrefFamily]) return;
    const f = draftPrefs[activePrefFamily];
    f.preferredInstrument = $('prefInstrument').value;
    const activeDiffBtn = document.querySelector('#prefDifficultyPicker .diff-btn.active');
    f.difficulty = normalizeDifficultyValue(activeDiffBtn?.dataset?.diff || f.difficulty || 'Medium');
    f.leftyFlip = $('prefLeftyFlip').checked;
    f.starPowerActivation = normalizeSpActivationValue($('prefSpActivation').value);
    f.openLaneDisplay = $('prefOpenLane').value;
    f.rangeEnabled = $('prefRangeEnabled').checked;
    f.proKeysChordNames = $('prefProKeysChordNames').checked;
    f.useCymbalModels = $('prefUseCymbalModels').checked;
    f.splitProTomsAndCymbals = $('prefSplitProToms').checked;
    f.swapSnareAndHiHat = $('prefSwapSnareHiHat').checked;
    f.swapCrashAndRide = $('prefSwapCrashRide').checked;
    f.modifiers = Array.from(document.querySelectorAll('#prefModifiers .mod-chip.active')).map((el) => el.dataset.mod);
    updatePrefsDirtyUi();
  }

  function fmtNoteSpeed(val) {
    return Number(val ?? 5.0).toFixed(2).replace(/\.00$/, '.0').replace(/(\.\d)0$/, '$1');
  }

  function fmtHighwayLen(val) {
    return `${Number(val ?? 1.0).toFixed(2)}×`;
  }

  function fmtCalibrationMs(val) {
    const cal = Math.round(Number(val ?? 0));
    return `${cal > 0 ? '+' : ''}${cal} ms`;
  }

  function updateStepperDisplays(p) {
    const speed = Number(p.noteSpeed ?? 5.0);
    $('prefNoteSpeedVal').textContent = fmtNoteSpeed(speed);
    $('prefNoteSpeedDec').disabled = speed <= 1.0;
    $('prefNoteSpeedInc').disabled = speed >= 15.0;
    $('prefNoteSpeedReset').classList.toggle('hidden', Math.abs(speed - 5.0) < 0.001);

    const hLen = Number(p.highwayLength ?? 1.0);
    $('prefHighwayLengthVal').textContent = fmtHighwayLen(hLen);
    $('prefHighwayLengthDec').disabled = hLen <= 0.5;
    $('prefHighwayLengthInc').disabled = hLen >= 2.0;
    $('prefHighwayLengthReset').classList.toggle('hidden', Math.abs(hLen - 1.0) < 0.001);

    const cal = Math.round(Number(p.inputCalibrationMs ?? 0));
    $('prefCalibrationMsVal').textContent = fmtCalibrationMs(cal);
    $('prefCalibrationMsDec').disabled = cal <= -200;
    $('prefCalibrationMsInc').disabled = cal >= 200;
    $('prefCalibrationMsReset').classList.toggle('hidden', cal === 0);
  }

  function renderPrefsForm() {
    if (!draftPrefs) return;
    document.querySelectorAll('#prefFamilyTabs .pref-family-btn').forEach((btn) => {
      const active = btn.dataset.family === activePrefFamily;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
      if (active) {
        try { btn.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
      }
    });

    const p = draftPrefs[activePrefFamily];
    if (!p) return;

    const instOptions = FAMILY_INSTRUMENTS[activePrefFamily] || [];
    $('prefInstrument').innerHTML = instOptions
      .map(([val, label]) => `<option value="${esc(val)}">${esc(label)}</option>`)
      .join('');
    $('prefInstrument').value = p.preferredInstrument || instOptions[0]?.[0] || '';

    const normalizedDiff = normalizeDifficultyValue(p.difficulty || 'Medium');
    p.difficulty = normalizedDiff;
    document.querySelectorAll('#prefDifficultyPicker .diff-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.diff === normalizedDiff);
    });

    // Context-aware visibility matching YARG v0.16 GameModeExtensions.PossibleProfileSettings
    const isGuitar = activePrefFamily === 'guitar' || activePrefFamily === 'sixFret';
    const isFiveFret = activePrefFamily === 'guitar';
    const isDrums = activePrefFamily === 'drums';
    const isVocals = activePrefFamily === 'vocals';
    const isKeys = activePrefFamily === 'keys';

    $('prefNoteSpeedGroup').classList.toggle('hidden', isVocals);
    $('prefLeftyFlipRow').classList.toggle('hidden', isVocals || isKeys);
    $('prefHighwayLengthGroup').classList.toggle('hidden', isVocals);
    $('prefRangeEnabledRow').classList.toggle('hidden', !(isGuitar || isKeys));
    $('prefOpenLaneGroup').classList.toggle('hidden', !(isFiveFret || isKeys));
    $('prefProKeysChordNamesRow').classList.toggle('hidden', !isKeys);
    $('prefSpActivationGroup').classList.toggle('hidden', !isDrums);
    $('drumAdvancedSection').classList.toggle('hidden', !isDrums);

    $('prefLeftyFlip').checked = Boolean(p.leftyFlip);
    $('prefSpActivation').value = normalizeSpActivationValue(p.starPowerActivation);
    $('prefOpenLane').value = p.openLaneDisplay || 'IfChartContainsOpens';
    $('prefRangeEnabled').checked = p.rangeEnabled !== false;
    $('prefProKeysChordNames').checked = Boolean(p.proKeysChordNames);
    $('prefUseCymbalModels').checked = p.useCymbalModels !== false;
    $('prefSplitProToms').checked = Boolean(p.splitProTomsAndCymbals);
    $('prefSwapSnareHiHat').checked = Boolean(p.swapSnareAndHiHat);
    $('prefSwapCrashRide').checked = Boolean(p.swapCrashAndRide);

    const famLabel = { guitar: 'Guitar', sixFret: '6-Fret', drums: 'Drums', vocals: 'Vocals', keys: 'Keys' }[activePrefFamily] || 'Family';
    $('resetFamilyPrefsBtn').textContent = `Reset ${famLabel} to Defaults`;

    updateStepperDisplays(p);

    const activeMods = new Set(Array.isArray(p.modifiers) ? p.modifiers : []);
    const mods = FAMILY_MODIFIERS[activePrefFamily] || [];
    $('prefModifiers').innerHTML = mods
      .map(([val, label]) => {
        const iconHtml = MODIFIER_ICONS.has(val)
          ? `<img src="/assets/yarg/modifiers/${esc(val)}.png" alt="">`
          : '';
        return `<button type="button" class="mod-chip ${activeMods.has(val) ? 'active' : ''}" data-mod="${esc(val)}">${iconHtml}<span>${esc(label)}</span></button>`;
      })
      .join('');

    const activeCount = mods.filter(([val]) => activeMods.has(val)).length;
    const modsBadge = $('modsActiveCount');
    modsBadge.textContent = `${activeCount} active`;
    modsBadge.classList.toggle('hidden', activeCount === 0);

    updatePrefsDirtyUi();
  }

  function renderAccountScores() {
    $('scoresTabRecent').classList.toggle('active', scoresViewMode === 'recent');
    $('scoresTabBests').classList.toggle('active', scoresViewMode === 'bests');
    const list = scoresViewMode === 'recent' ? accountRecentScores : accountPersonalBests;
    if (!list.length) {
      $('accountScoresList').innerHTML = '<div class="empty" style="padding:14px;">No songs played yet under this account.</div>';
      return;
    }

    $('accountScoresList').innerHTML = list.map((s) => {
      const inst = INST_LABELS[s.instrument] || s.instrument;
      const instIcon = getInstIconUrl(s.instrument);
      const diff = normalizeDifficultyValue(s.difficulty);
      const pct = Number(s.percent || 0).toFixed(1);
      const when = fmtRelativeTime(s.played_at);
      return `
        <div class="score-row">
          <div class="song-meta">
            <div class="song-title">${esc(s.song_name)}</div>
            <div class="song-sub">${esc([s.song_artist, when].filter(Boolean).join(' • '))}</div>
            <div class="badges">
              <span class="badge inst icon-badge" title="${esc(inst)}">${instIcon ? `<img src="${instIcon}" alt="">` : ''}<span>${esc(inst)}</span></span>
              <span class="badge icon-badge" title="${esc(diff)}"><img src="/assets/yarg/difficulties/${esc(diff)}.png" alt=""><span>${esc(diff)}</span></span>
              ${s.isFc ? '<span class="badge ok">FC</span>' : ''}
              ${s.isRanked === false ? renderUnrankedBadge(s.unrankedReason) : ''}
              ${s.song_hash ? `<button type="button" class="reset-link open-song-lb-btn" data-hash="${esc(s.song_hash)}" data-title="${esc(s.song_name)}" data-artist="${esc(s.song_artist || '')}" style="font-size:11px;padding:0;">Scores</button>` : ''}
            </div>
          </div>
          <div class="score-right">
            <div class="score-num">${Number(s.score || 0).toLocaleString()}</div>
            <div class="score-stars">${renderStarsHtml(s.stars)}</div>
            <div style="font-size:11px;color:var(--muted);">${pct}%</div>
          </div>
        </div>`;
    }).join('');
  }

  async function refreshAccountSession() {
    try {
      const data = await apiFetch('/api/auth/me');
      applyAuthPayload(data);
    } catch {}
  }

  async function refreshAccountScores() {
    if (!currentAccount) return;
    try {
      const data = await apiFetch('/api/account/scores');
      accountStats = data.stats || accountStats;
      accountRecentScores = data.recentScores || [];
      accountPersonalBests = data.personalBests || [];
      renderAccountStats();
      renderAccountScores();
    } catch {}
  }

  $('authModeLoginBtn').addEventListener('click', () => setAuthMode('login'));
  $('authModeRegisterBtn').addEventListener('click', () => setAuthMode('register'));

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('loginError');
    errEl.classList.add('hidden');
    $('loginSubmitBtn').disabled = true;
    try {
      const data = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: $('loginUsername').value.trim(),
          password: $('loginPassword').value,
        }),
      });
      applyAuthPayload(data);
      $('loginPassword').value = '';
      showToast(`Signed in as ${data.account.displayName}!`);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      $('loginSubmitBtn').disabled = false;
    }
  });

  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('regError');
    errEl.classList.add('hidden');
    $('regSubmitBtn').disabled = true;
    try {
      const data = await apiFetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: $('regUsername').value.trim(),
          password: $('regPassword').value,
        }),
      });
      applyAuthPayload(data);
      $('regPassword').value = '';
      showToast(`Welcome, ${data.account.displayName}!`);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      $('regSubmitBtn').disabled = false;
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {}
    applyAuthPayload({ authenticated: false });
    showToast('Signed out');
  });

  $('editProfileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('editProfileError');
    errEl.classList.add('hidden');
    try {
      const payload = { displayName: $('editUsername').value.trim() };
      const newPw = $('editNewPassword').value;
      if (newPw) {
        payload.currentPassword = $('editCurrentPassword').value;
        payload.newPassword = newPw;
      }
      const data = await apiFetch('/api/account/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      currentAccount = data.account;
      $('editCurrentPassword').value = '';
      $('editNewPassword').value = '';
      $('acctDisplayName').textContent = currentAccount.displayName;
      syncHeaderAccountUI();
      $('editProfileDetails').open = false;
      showToast('Account info updated!');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  $('prefFamilyTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.pref-family-btn');
    if (!btn) return;
    captureCurrentFamilyPrefs();
    activePrefFamily = btn.dataset.family;
    renderPrefsForm();
  });

  $('prefDifficultyPicker').addEventListener('click', (e) => {
    const btn = e.target.closest('.diff-btn');
    if (!btn || !draftPrefs?.[activePrefFamily]) return;
    document.querySelectorAll('#prefDifficultyPicker .diff-btn').forEach((b) => b.classList.toggle('active', b === btn));
    draftPrefs[activePrefFamily].difficulty = normalizeDifficultyValue(btn.dataset.diff);
    updatePrefsDirtyUi();
  });

  ['prefInstrument', 'prefLeftyFlip', 'prefSpActivation', 'prefOpenLane', 'prefRangeEnabled', 'prefProKeysChordNames', 'prefUseCymbalModels', 'prefSplitProToms', 'prefSwapSnareHiHat', 'prefSwapCrashRide'].forEach((id) => {
    $(id).addEventListener('change', () => captureCurrentFamilyPrefs());
  });

  $('prefModifiers').addEventListener('click', (e) => {
    const chip = e.target.closest('.mod-chip');
    if (!chip) return;
    chip.classList.toggle('active');
    captureCurrentFamilyPrefs();
    const activeCount = document.querySelectorAll('#prefModifiers .mod-chip.active').length;
    const modsBadge = $('modsActiveCount');
    modsBadge.textContent = `${activeCount} active`;
    modsBadge.classList.toggle('hidden', activeCount === 0);
  });

  function adjustPrefStepper(field, delta, min, max, roundFactor = 100) {
    if (!draftPrefs?.[activePrefFamily]) return;
    const p = draftPrefs[activePrefFamily];
    const cur = Number(p[field] ?? 0);
    const next = Math.max(min, Math.min(max, Math.round((cur + delta) * roundFactor) / roundFactor));
    p[field] = next;
    updateStepperDisplays(p);
    updatePrefsDirtyUi();
  }

  $('prefNoteSpeedDec').addEventListener('click', () => adjustPrefStepper('noteSpeed', -0.25, 1.0, 15.0, 100));
  $('prefNoteSpeedInc').addEventListener('click', () => adjustPrefStepper('noteSpeed', 0.25, 1.0, 15.0, 100));
  $('prefNoteSpeedReset').addEventListener('click', () => {
    if (!draftPrefs?.[activePrefFamily]) return;
    draftPrefs[activePrefFamily].noteSpeed = 5.0;
    updateStepperDisplays(draftPrefs[activePrefFamily]);
    updatePrefsDirtyUi();
  });

  $('prefHighwayLengthDec').addEventListener('click', () => adjustPrefStepper('highwayLength', -0.05, 0.5, 2.0, 100));
  $('prefHighwayLengthInc').addEventListener('click', () => adjustPrefStepper('highwayLength', 0.05, 0.5, 2.0, 100));
  $('prefHighwayLengthReset').addEventListener('click', () => {
    if (!draftPrefs?.[activePrefFamily]) return;
    draftPrefs[activePrefFamily].highwayLength = 1.0;
    updateStepperDisplays(draftPrefs[activePrefFamily]);
    updatePrefsDirtyUi();
  });

  $('prefCalibrationMsDec').addEventListener('click', () => adjustPrefStepper('inputCalibrationMs', -5, -200, 200, 1));
  $('prefCalibrationMsInc').addEventListener('click', () => adjustPrefStepper('inputCalibrationMs', 5, -200, 200, 1));
  $('prefCalibrationMsReset').addEventListener('click', () => {
    if (!draftPrefs?.[activePrefFamily]) return;
    draftPrefs[activePrefFamily].inputCalibrationMs = 0;
    updateStepperDisplays(draftPrefs[activePrefFamily]);
    updatePrefsDirtyUi();
  });

  $('resetFamilyPrefsBtn').addEventListener('click', () => {
    if (!draftPrefs?.[activePrefFamily]) return;
    draftPrefs[activePrefFamily] = defaultFamilyPrefs(activePrefFamily);
    renderPrefsForm();
    showToast('Reset to defaults — tap Save Preferences to apply');
  });

  $('savePrefsBtn').addEventListener('click', async () => {
    if (!currentAccount || !draftPrefs) return;
    captureCurrentFamilyPrefs();
    const btn = $('savePrefsBtn');
    btn.disabled = true;
    btn.dataset.saving = '1';
    btn.textContent = 'Saving...';
    try {
      const data = await apiFetch('/api/account/prefs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefs: draftPrefs }),
      });
      currentAccount = data.account;
      draftPrefs = canonicalizePrefs(data.account.prefs);
      renderPrefsForm();
      showToast('Preferences saved & synced to YARG!');
    } catch (err) {
      showToast(err.message);
    } finally {
      delete btn.dataset.saving;
      btn.disabled = false;
      updatePrefsDirtyUi();
    }
  });

  $('scoresTabRecent').addEventListener('click', () => {
    scoresViewMode = 'recent';
    renderAccountScores();
  });
  $('scoresTabBests').addEventListener('click', () => {
    scoresViewMode = 'bests';
    renderAccountScores();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      sendPresenceHeartbeat();
    }
  });
  window.addEventListener('pagehide', () => {
    if (currentAccount && navigator.sendBeacon) {
      try { navigator.sendBeacon('/api/auth/away'); } catch {}
    }
  });

  refreshAccountSession();

  // Immediate HTTP fetch + SSE with polling fallback (Cloudflare Quick Tunnel can buffer EventSource)
  let lastSseAt = 0;
  async function refreshStatus() {
    try {
      const data = await fetch('/api/status', { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.json());
      if (data && typeof data === 'object') {
        renderState(data);
      }
    } catch {}
  }

  function connectEventSource() {
    if (activeEventSource) {
      try { activeEventSource.close(); } catch {}
      activeEventSource = null;
    }
    const es = new EventSource('/api/events');
    activeEventSource = es;
    es.addEventListener('state', (ev) => {
      lastSseAt = Date.now();
      try {
        renderState(JSON.parse(ev.data));
      } catch {}
    });
    es.addEventListener('leaderboard', () => {
      if (!$('tab-boards').classList.contains('hidden')) {
        refreshActiveLeaderboardTab();
      }
      if (!$('songLbModal').classList.contains('hidden') && modalSongHash) {
        loadSongLeaderboardModal();
      }
    });
  }

  // ================= DISCORD ACCOUNT LINKING & SNIPE PINGS =================
  function renderLinkRequestsStatus() {
    const box = $('linkRequestsStatus');
    if (!box) return;
    if (!linkRequests.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = linkRequests.map((r) => {
      const cls = r.status === 'pending' ? 'warn' : (r.status === 'approved' ? 'ok' : 'err');
      return `<div style="font-size:12px;display:flex;justify-content:space-between;align-items:center;padding:6px 8px;background:var(--bg);border:1px solid var(--border);border-radius:8px;">
        <span>Link to <strong>${esc(r.local_display_name || 'Local Profile')}</strong></span>
        <span class="badge ${cls}">${esc(r.status)}</span>
      </div>`;
    }).join('');
  }

  $('discordSnipePingsToggle').addEventListener('change', async () => {
    if (!currentAccount) return;
    try {
      const data = await apiFetch('/api/account/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ discordSnipePings: $('discordSnipePingsToggle').checked }),
      });
      currentAccount = data.account;
      showToast(currentAccount.discordSnipePings ? 'Discord snipe pings enabled' : 'Discord snipe pings muted');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('linkLocalDetails').addEventListener('toggle', async () => {
    if (!$('linkLocalDetails').open || !currentAccount?.discordId) return;
    try {
      const data = await apiFetch('/api/account/link-candidates');
      linkRequests = data.requests || [];
      renderLinkRequestsStatus();
      const sel = $('linkLocalSelect');
      const opts = (data.candidates || []).map(
        (c) => `<option value="${esc(c.id)}">${esc(c.display_name)} (${c.score_count || 0} scores)</option>`
      ).join('');
      sel.innerHTML = `<option value="">Select a local profile...</option>${opts}`;
    } catch {}
  });

  $('requestLinkBtn').addEventListener('click', async () => {
    const localAccountId = $('linkLocalSelect').value;
    if (!localAccountId) {
      showToast('Pick a local profile first.');
      return;
    }
    try {
      const data = await apiFetch('/api/account/link-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localAccountId }),
      });
      linkRequests = data.requests || [];
      renderLinkRequestsStatus();
      showToast('Link request sent! Ask the host to approve it on /host.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // ================= LEADERBOARDS TAB & SONG MODAL =================
  function populateEventDropdown(selectEl, selectedVal) {
    if (!selectEl) return;
    const opts = ['<option value="">All-Time</option>'];
    for (const ev of eventsList) {
      const suffix = ev.isActive ? ' (Active)' : '';
      opts.push(`<option value="${esc(ev.id)}">${esc(ev.name + suffix)}</option>`);
    }
    selectEl.innerHTML = opts.join('');
    selectEl.value = selectedVal || '';
  }

  async function loadEventsList() {
    try {
      const data = await apiFetch('/api/events/list');
      activeEvent = data.activeEvent || null;
      eventsList = data.events || [];
      if (!lbEventInitialized) {
        lbEventId = activeEvent ? activeEvent.id : '';
        lbEventInitialized = true;
      }
      populateEventDropdown($('lbEventSelect'), lbEventId);
      const activeLabel = lbEventId
        ? (eventsList.find((e) => e.id === lbEventId)?.name || 'Selected Event')
        : 'All-Time scores';
      $('lbActiveEventNote').textContent = `Showing ${activeLabel}`;
    } catch {}
  }

  function refreshActiveLeaderboardTab() {
    if (lbSubTab === 'overall') loadOverallLeaderboard();
    else if (lbSubTab === 'songs') loadSongsLeaderboard();
    else loadLiveFeed();
  }

  async function loadOverallLeaderboard() {
    const inst = $('lbOverallInst').value;
    const diff = $('lbOverallDiff').value;
    const box = $('lbOverallList');
    try {
      const qs = new URLSearchParams({ instrument: inst, difficulty: diff });
      if (lbEventId) qs.set('eventId', lbEventId);
      const data = await apiFetch(`/api/leaderboards/overall?${qs.toString()}`);

      const renderRow = (p) => `
        <div class="lb-row">
          <div class="lb-rank ${p.rank ? `rank-${p.rank}` : ''}">${p.rank ? `#${p.rank}` : '—'}</div>
          ${renderAvatarHtml(p.displayName, p.avatarUrl, 'sm')}
          <div class="lb-main">
            <div class="lb-name">${esc(p.displayName)}</div>
            <div class="lb-sub">
              <span>${p.uniqueSongs} song${p.uniqueSongs === 1 ? '' : 's'}</span>
              <span>• ${Number(p.avgPercent || 0).toFixed(1)}% avg</span>
              ${p.fcCount ? `<span>• ${p.fcCount} FC</span>` : ''}
            </div>
          </div>
          <div class="lb-right">
            <div class="lb-score">${Number(p.indexScore || 0).toFixed(1)}</div>
            <div class="lb-meta">idx</div>
          </div>
        </div>`;

      const rankedHtml = (data.ranked || []).map(renderRow).join('');
      const provHtml = (data.provisional || []).length
        ? `<div class="section-title" style="margin-top:12px;"><span>Provisional (&lt; ${data.minSongs} unique songs)</span></div>${data.provisional.map(renderRow).join('')}`
        : '';

      box.innerHTML = (rankedHtml || provHtml)
        ? `${rankedHtml}${provHtml}`
        : '<div class="empty" style="padding:16px;">No ranked runs for this instrument &amp; difficulty yet.</div>';
    } catch (err) {
      box.innerHTML = `<div class="empty" style="padding:16px;">${esc(err.message)}</div>`;
    }
  }

  async function loadSongsLeaderboard() {
    const q = $('lbSongSearch').value.trim();
    const box = $('lbSongsList');
    try {
      const qs = new URLSearchParams();
      if (lbEventId) qs.set('eventId', lbEventId);
      if (q) qs.set('q', q);
      const data = await apiFetch(`/api/leaderboards/songs?${qs.toString()}`);
      const songs = data.songs || [];
      if (!songs.length) {
        box.innerHTML = '<div class="empty" style="padding:16px;">No scored songs found.</div>';
        return;
      }
      box.innerHTML = songs.map((s) => {
        const top = s.topEntry;
        const instBadges = (s.instruments || []).slice(0, 4).map((i) => {
          const url = getInstIconUrl(i);
          return url ? `<span class="badge inst icon-badge"><img src="${url}" alt="${esc(i)}"></span>` : '';
        }).join('');
        return `
          <div class="card open-song-lb-btn" data-hash="${esc(s.songHash)}" data-title="${esc(s.songName)}" data-artist="${esc(s.songArtist || '')}" style="cursor:pointer;">
            <div class="song-row">
              <div class="song-meta">
                <div class="song-title">${esc(s.songName)}</div>
                <div class="song-sub">${esc([s.songArtist, `${s.rankedCount} ranked / ${s.runCount} total`].filter(Boolean).join(' • '))}</div>
                <div class="badges">${instBadges}</div>
              </div>
              <div class="lb-right">
                ${top ? `
                  <div class="lb-score">${Number(top.score).toLocaleString()}</div>
                  <div class="lb-meta">#1 ${esc(top.displayName)}</div>
                ` : '<div class="lb-meta">Unranked only</div>'}
              </div>
            </div>
          </div>`;
      }).join('');
    } catch (err) {
      box.innerHTML = `<div class="empty" style="padding:16px;">${esc(err.message)}</div>`;
    }
  }

  async function loadLiveFeed() {
    const box = $('lbFeedList');
    try {
      const qs = new URLSearchParams({ limit: '40' });
      if (lbEventId) qs.set('eventId', lbEventId);
      const data = await apiFetch(`/api/leaderboards/feed?${qs.toString()}`);
      const items = data.items || [];
      if (!items.length) {
        box.innerHTML = '<div class="empty" style="padding:16px;">No #1 snipes or face-offs yet.</div>';
        return;
      }
      box.innerHTML = items.map((item) => {
        const when = fmtRelativeTime(item.timestamp);
        if (item.type === 'snipe') {
          const instLabel = INST_LABELS[item.instrument] || item.instrument;
          return `
            <div class="feed-card snipe">
              <div class="feed-header">
                <span class="badge snipe">#1 Snipe</span>
                <span style="font-size:11px;color:var(--muted);">${esc(when)}</span>
              </div>
              <div style="font-weight:800;font-size:15px;">${esc(item.songName)}</div>
              <div style="font-size:12px;color:var(--muted);">${esc([item.songArtist, instLabel, item.difficulty].filter(Boolean).join(' • '))}</div>
              <div class="feed-participants">
                <div class="feed-player-row winner">
                  <div style="display:flex;align-items:center;gap:8px;">
                    ${renderAvatarHtml(item.newPlayer.displayName, item.newPlayer.avatarUrl, 'sm')}
                    <strong>${esc(item.newPlayer.displayName)}</strong>
                    ${item.newPlayer.isFc ? '<span class="badge ok">FC</span>' : ''}
                  </div>
                  <div style="text-align:right;">
                    <div style="font-weight:800;font-size:14px;">${Number(item.newPlayer.score).toLocaleString()}</div>
                    <div style="font-size:11px;color:var(--ok);">+${Number(item.delta || 0).toLocaleString()}</div>
                  </div>
                </div>
                ${item.prevPlayer ? `
                  <div class="feed-player-row">
                    <div style="display:flex;align-items:center;gap:8px;color:var(--muted);">
                      ${renderAvatarHtml(item.prevPlayer.displayName, item.prevPlayer.avatarUrl, 'sm')}
                      <span>${esc(item.prevPlayer.displayName)}</span>
                    </div>
                    <div style="font-size:13px;color:var(--muted);">${Number(item.prevPlayer.score).toLocaleString()}</div>
                  </div>
                ` : ''}
              </div>
            </div>`;
        }

        const isH2H = item.cardType === 'head_to_head';
        return `
          <div class="feed-card ${esc(item.cardType)}">
            <div class="feed-header">
              <span class="badge ${isH2H ? 'faceoff' : ''}">${isH2H ? 'Head-to-Head' : 'Band Run'}</span>
              <span style="font-size:11px;color:var(--muted);">${esc(when)}</span>
            </div>
            <div style="font-weight:800;font-size:15px;">${esc(item.songName)}</div>
            <div style="font-size:12px;color:var(--muted);">${esc([item.songArtist, item.bandScore ? `Band: ${Number(item.bandScore).toLocaleString()}` : ''].filter(Boolean).join(' • '))}</div>
            <div class="feed-participants">
              ${(item.participants || []).map((p) => {
                const isWinner = isH2H && item.winnerAccountId && p.accountId === item.winnerAccountId;
                const instLabel = INST_LABELS[p.instrument] || p.instrument;
                return `
                  <div class="feed-player-row ${isWinner ? 'winner' : ''}">
                    <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                      ${renderAvatarHtml(p.displayName, p.avatarUrl, 'sm')}
                      <div style="min-width:0;">
                        <div style="font-weight:700;font-size:13px;">${isWinner ? '👑 ' : ''}${esc(p.displayName)}</div>
                        <div style="font-size:11px;color:var(--muted);">${esc(instLabel)} • ${esc(p.difficulty)}</div>
                      </div>
                    </div>
                    <div style="text-align:right;">
                      <div style="font-weight:800;font-size:13px;">${Number(p.score).toLocaleString()}</div>
                      <div style="font-size:11px;color:var(--muted);">${Number(p.percent || 0).toFixed(1)}%${p.isFc ? ' FC' : ''}</div>
                    </div>
                  </div>`;
              }).join('')}
            </div>
          </div>`;
      }).join('');
    } catch (err) {
      box.innerHTML = `<div class="empty" style="padding:16px;">${esc(err.message)}</div>`;
    }
  }

  document.querySelectorAll('.lb-subtabs [data-lbsub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      lbSubTab = btn.dataset.lbsub;
      document.querySelectorAll('.lb-subtabs [data-lbsub]').forEach((b) => {
        const selected = b === btn;
        b.classList.toggle('active', selected);
        b.setAttribute('aria-selected', String(selected));
      });
      $('lbSubOverall').classList.toggle('hidden', lbSubTab !== 'overall');
      $('lbSubSongs').classList.toggle('hidden', lbSubTab !== 'songs');
      $('lbSubFeed').classList.toggle('hidden', lbSubTab !== 'feed');
      refreshActiveLeaderboardTab();
    });
  });

  $('lbEventSelect').addEventListener('change', () => {
    lbEventId = $('lbEventSelect').value;
    const activeLabel = lbEventId
      ? (eventsList.find((e) => e.id === lbEventId)?.name || 'Selected Event')
      : 'All-Time scores';
    $('lbActiveEventNote').textContent = `Showing ${activeLabel}`;
    refreshActiveLeaderboardTab();
  });
  $('lbOverallInst').addEventListener('change', loadOverallLeaderboard);
  $('lbOverallDiff').addEventListener('change', loadOverallLeaderboard);
  $('lbSongRefreshBtn').addEventListener('click', loadSongsLeaderboard);
  $('lbSongSearch').addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(loadSongsLeaderboard, 250);
  });

  async function openSongLeaderboardModal(hash, title = '', artist = '') {
    modalSongHash = hash;
    modalSongTitle = title || 'Song Leaderboard';
    modalSongArtist = artist || '';
    modalInst = '';
    modalDiff = '';
    if (!eventsList.length) await loadEventsList();
    modalEventId = lbEventId;
    populateEventDropdown($('songLbEventSelect'), modalEventId);
    $('songLbTitle').textContent = modalSongTitle;
    $('songLbSub').textContent = modalSongArtist;
    $('songLbIncludeUnranked').checked = false;
    $('songLbModal').classList.remove('hidden');
    await loadSongLeaderboardModal();
  }

  async function loadSongLeaderboardModal() {
    if (!modalSongHash) return;
    const box = $('songLbEntries');
    try {
      const qs = new URLSearchParams({ songHash: modalSongHash });
      if (modalInst) qs.set('instrument', modalInst);
      if (modalDiff) qs.set('difficulty', modalDiff);
      if (modalEventId) qs.set('eventId', modalEventId);
      if ($('songLbIncludeUnranked').checked) qs.set('includeUnranked', 'true');
      const data = await apiFetch(`/api/leaderboards/song?${qs.toString()}`);

      if (data.songName) $('songLbTitle').textContent = data.songName;
      if (data.songArtist) $('songLbSub').textContent = data.songArtist;
      modalInst = data.instrument || '';
      modalDiff = data.difficulty || '';

      const buckets = data.buckets || [];
      $('songLbBuckets').innerHTML = buckets.map((b) => {
        const active = b.instrument === modalInst && b.difficulty === modalDiff;
        const lbl = `${INST_LABELS[b.instrument] || b.instrument} • ${b.difficulty}`;
        return `<button type="button" class="filter-pill ${active ? 'active' : ''}" data-inst="${esc(b.instrument)}" data-diff="${esc(b.difficulty)}">${esc(lbl)}</button>`;
      }).join('');

      const entries = data.entries || [];
      if (!entries.length) {
        box.innerHTML = '<div class="empty" style="padding:16px;">No scores recorded for this chart &amp; filter yet.</div>';
        return;
      }
      box.innerHTML = entries.map((e) => `
        <div class="lb-row ${e.isRanked ? '' : 'is-unranked'}">
          <div class="lb-rank ${e.rank ? `rank-${e.rank}` : ''}">${e.rank ? `#${e.rank}` : '—'}</div>
          ${renderAvatarHtml(e.displayName, e.avatarUrl, 'sm')}
          <div class="lb-main">
            <div class="lb-name">${esc(e.displayName)}</div>
            <div class="lb-sub">
              <span>${Number(e.percent || 0).toFixed(1)}%</span>
              <span>${renderStarsHtml(e.stars)}</span>
              ${e.isFc ? '<span class="badge ok">FC</span>' : ''}
              ${!e.isRanked ? renderUnrankedBadge(e.unrankedReason) : ''}
            </div>
          </div>
          <div class="lb-right">
            <div class="lb-score">${Number(e.score || 0).toLocaleString()}</div>
            <div class="lb-meta">${esc(fmtRelativeTime(e.playedAt))}</div>
          </div>
        </div>`).join('');
    } catch (err) {
      box.innerHTML = `<div class="empty" style="padding:16px;">${esc(err.message)}</div>`;
    }
  }

  $('songLbCloseBtn').addEventListener('click', () => $('songLbModal').classList.add('hidden'));
  $('songLbModal').addEventListener('click', (e) => {
    if (e.target === $('songLbModal')) $('songLbModal').classList.add('hidden');
  });
  $('songLbEventSelect').addEventListener('change', () => {
    modalEventId = $('songLbEventSelect').value;
    loadSongLeaderboardModal();
  });
  $('songLbIncludeUnranked').addEventListener('change', loadSongLeaderboardModal);
  $('songLbBuckets').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-inst]');
    if (!btn) return;
    modalInst = btn.dataset.inst;
    modalDiff = btn.dataset.diff;
    loadSongLeaderboardModal();
  });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.open-song-lb-btn');
    if (!btn) return;
    const hash = btn.dataset.hash;
    if (!hash) return;
    openSongLeaderboardModal(hash, btn.dataset.title || '', btn.dataset.artist || '');
  });

  // Handle OAuth redirect params (?tab=account or ?authError=...)
  const urlParams = new URLSearchParams(window.location.search);
  const authErr = urlParams.get('authError');
  if (authErr) {
    showToast(authErr);
    switchToTab('account');
    window.history.replaceState({}, '', window.location.pathname);
  } else if (urlParams.get('tab') === 'account') {
    switchToTab('account');
    window.history.replaceState({}, '', window.location.pathname);
  }

  refreshStatus();
  setInterval(() => {
    if (Date.now() - lastSseAt > 4000) {
      refreshStatus();
    }
  }, 3000);
  connectEventSource();
})();
