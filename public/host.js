(() => {
  let hostInfo = null;
  let lastState = null;
  let toastTimer = null;
  let activeSection = 'live';
  let activeUserSub = 'accounts';
  let runSearchDebounce = null;
  const SUPPORTS_POPOVER = Object.hasOwn(HTMLElement.prototype, 'popover');

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function fmtTime(ts) {
    const n = Number(ts || 0);
    if (!n) return '';
    return new Date(n).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function renderAvatar(name, url) {
    const ch = String(name || '?').trim().charAt(0).toUpperCase() || '?';
    if (url) {
      return `<img class="avatar-circle sm" src="${esc(url)}" alt="${esc(ch)}" onerror="this.outerHTML='<span class=&quot;avatar-circle sm&quot;>${esc(ch)}</span>'">`;
    }
    return `<span class="avatar-circle sm">${esc(ch)}</span>`;
  }

  async function hostFetch(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(opts.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // Popover fallback for older browsers
  if (!SUPPORTS_POPOVER) {
    const trigger = $('hostMenuBtn');
    const pop = $('hostPopover');
    if (trigger && pop) {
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
  }

  // Primary navigation & Users sub-tabs
  function setUserSubTab(sub) {
    activeUserSub = sub === 'links' ? 'links' : 'accounts';
    document.querySelectorAll('.user-subtabs [data-usersub]').forEach((b) => {
      const selected = b.dataset.usersub === activeUserSub;
      b.classList.toggle('active', selected);
      b.setAttribute('aria-selected', String(selected));
    });
    $('userSubAccounts').classList.toggle('hidden', activeUserSub !== 'accounts');
    $('userSubLinks').classList.toggle('hidden', activeUserSub !== 'links');
    if (activeUserSub === 'links') loadLinkRequests();
    else { loadWhitelist(); loadAccounts(); }
  }

  function setHostNav(sec, { scrollTop = false } = {}) {
    activeSection = sec;
    document.querySelectorAll('#hostNav [data-hnav]').forEach((b) => {
      if (b.dataset.hnav === activeSection) {
        b.setAttribute('aria-current', 'page');
      } else {
        b.removeAttribute('aria-current');
      }
    });
    ['live', 'events', 'users', 'runs'].forEach((s) => {
      $(`hsec-${s}`).classList.toggle('hidden', s !== activeSection);
    });
    refreshSection(activeSection);
    if (scrollTop) window.scrollTo({ top: 0, behavior: 'auto' });
  }

  document.querySelectorAll('#hostNav [data-hnav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.hnav;
      setHostNav(target, { scrollTop: target !== activeSection });
    });
  });

  document.querySelectorAll('.user-subtabs [data-usersub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setUserSubTab(btn.dataset.usersub);
    });
  });

  function refreshSection(sec) {
    if (sec === 'events') loadEvents();
    else if (sec === 'users') {
      loadLinkRequests();
      loadWhitelist();
      loadAccounts();
    } else if (sec === 'runs') loadRuns();
  }

  async function initHostGate() {
    try {
      const access = await hostFetch('/api/host/access', { method: 'GET' });
      if (!access.allowed) {
        $('adminPanel').classList.add('hidden');
        $('hostNav')?.classList.add('hidden');
        $('hostAccessDot')?.classList.add('hidden');
        $('hostAccessBtnLabel').textContent = 'Menu';
        $('hostAccessLabel').textContent = 'Restricted';
        $('hostAuthGate').classList.remove('hidden');
        if (access.discordEnabled) {
          $('hostDiscordLoginBtn').classList.remove('hidden');
        }
        if (access.authenticated && access.isDiscord && access.discordId) {
          $('hostAuthMsg').textContent = `Signed in as ${access.displayName}, which is not on the remote host whitelist.`;
          $('hostAuthDiscordId').textContent = access.discordId;
          $('hostAuthDiscordIdBox').classList.remove('hidden');
        }
        return false;
      }

      $('hostAuthGate').classList.add('hidden');
      $('adminPanel').classList.remove('hidden');
      $('hostNav')?.classList.remove('hidden');
      $('hostAccessDot')?.classList.remove('hidden');
      const who = access.isLocal ? 'Localhost' : `${access.displayName || 'Discord Host'}`;
      $('hostAccessBtnLabel').textContent = who.length > 10 ? 'Host' : who;
      $('hostAccessLabel').textContent = `Authorized · ${who}`;
      return true;
    } catch {
      $('hostAuthGate').classList.remove('hidden');
      return false;
    }
  }

  async function loadHostInfo() {
    const info = await hostFetch('/api/host/verify', { method: 'POST', body: '{}' });
    hostInfo = info;
    updateSnippet();
    if (lastState) renderState(lastState);
    loadEvents();
    loadLinkRequests();
  }

  function updateSnippet() {
    if (!hostInfo) return;
    const url = lastState?.publicUrl || hostInfo.publicUrl || hostInfo.lanUrl;
    $('colabSnippet').textContent = `server_url = "${url}"\nworker_token = "${hostInfo.workerToken}"`;
  }

  // ================= LIVE / QUEUE =================
  $('copyColabBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('colabSnippet').textContent);
      showToast('Copied Colab config!');
    } catch {
      showToast('Select & copy the text above');
    }
  });

  $('pauseAiBtn').addEventListener('click', async () => {
    try {
      const next = !(lastState?.aiPaused);
      await hostFetch('/api/host/ai-pause', { method: 'POST', body: JSON.stringify({ paused: next }) });
      showToast(next ? 'AI generation paused' : 'AI generation resumed');
    } catch (err) { showToast(err.message); }
  });

  $('rescanBtn').addEventListener('click', async () => {
    try {
      const r = await hostFetch('/api/host/rescan', { method: 'POST', body: '{}' });
      showToast(`Rescanned: ${r.count} charts${r.yargRescanStarted ? ' (+ YARG rescan started)' : ''}`);
    } catch (err) { showToast(err.message); }
  });

  $('hostYargRescanBtn').addEventListener('click', async () => {
    try {
      await hostFetch('/api/yarg/rescan', { method: 'POST', body: JSON.stringify({ quick: false }) });
      showToast('YARG live rescan started!');
    } catch (err) { showToast(err.message); }
  });

  $('hostStartSetlistBtn').addEventListener('click', async () => {
    try {
      await hostFetch('/api/yarg/setlist/start', { method: 'POST', body: '{}' });
      showToast('Started setlist in YARG!');
    } catch (err) { showToast(err.message); }
  });

  $('hostClearSetlistBtn').addEventListener('click', async () => {
    try {
      await hostFetch('/api/yarg/setlist/clear', { method: 'POST', body: '{}' });
      showToast('Setlist cleared');
    } catch (err) { showToast(err.message); }
  });

  $('clearHistoryBtn').addEventListener('click', async () => {
    try {
      const r = await hostFetch('/api/host/jobs/clear', { method: 'POST', body: '{}' });
      showToast(`Cleared ${r.deleted} finished item(s)`);
    } catch (err) { showToast(err.message); }
  });

  $('hostQueueList').addEventListener('click', async (e) => {
    const cancelBtn = e.target.closest('.cancel-btn');
    if (cancelBtn) {
      cancelBtn.disabled = true;
      try {
        await hostFetch(`/api/host/jobs/${encodeURIComponent(cancelBtn.dataset.id)}/cancel`, { method: 'POST', body: '{}' });
        showToast('Job cancelled');
      } catch (err) { showToast(err.message); }
      return;
    }
    const retryBtn = e.target.closest('.retry-btn');
    if (retryBtn) {
      retryBtn.disabled = true;
      try {
        await hostFetch(`/api/host/jobs/${encodeURIComponent(retryBtn.dataset.id)}/retry`, { method: 'POST', body: '{}' });
        showToast('Job re-queued');
      } catch (err) { showToast(err.message); }
    }
  });

  function renderJob(j) {
    const canCancel = j.status === 'queued' || j.status === 'processing';
    const canRetry = j.status === 'failed' || j.status === 'cancelled';
    const btn = canCancel
      ? `<button class="btn btn-danger btn-sm cancel-btn" data-id="${esc(j.id)}">Cancel</button>`
      : canRetry
      ? `<button class="btn btn-ghost btn-sm retry-btn" data-id="${esc(j.id)}">Retry</button>`
      : '';

    return `
      <div class="card">
        <div class="song-row">
          <div class="song-meta">
            <div class="song-title">${esc(j.title)}</div>
            <div class="song-sub">${esc([j.artist, j.type.toUpperCase(), j.status, j.stage || j.error].filter(Boolean).join(' • '))}</div>
          </div>
          ${btn}
        </div>
      </div>`;
  }

  function renderState(state) {
    lastState = state;
    updateSnippet();

    const y = state.yarg || {};
    const demoActive = Boolean(y.demoMode && y.demoMode !== 'off');
    $('hostYargDot').className = 'dot ' + (y.connected ? (y.scene === 'Gameplay' || demoActive ? 'busy' : 'ok') : 'err');
    $('hostYargLabel').textContent = y.connected
      ? (demoActive ? `Demo (${y.demoMode})` : (y.scene || 'Connected'))
      : 'Offline';
    if (y.connected) {
      const parts = [
        `${y.libraryCount || 0} songs loaded`,
        `${y.playerCount || 0} player(s)`,
        `${(y.setlist || []).length} in setlist`,
        demoActive ? `Demo Mode (${y.demoMode})` : '',
        y.topMenu && y.scene === 'Menu' ? `Menu: ${y.topMenu}` : '',
        y.currentSong ? `Song: ${y.currentSong.artist} - ${y.currentSong.name}` : '',
      ].filter(Boolean);
      $('hostYargInfo').textContent = parts.join(' • ');
    } else {
      $('hostYargInfo').textContent = 'Launch YARG Party Mode (start-party-mode.bat) or open /setup to connect live setlist & song control.';
    }
    $('hostYargRescanBtn').disabled = !y.connected;
    $('hostStartSetlistBtn').disabled = !y.connected || !(y.setlist || []).length;
    $('hostClearSetlistBtn').disabled = !y.connected || !(y.setlist || []).length;

    const w = state.worker || {};
    $('hostWorkerDot').className = 'dot ' + (w.online ? (w.status === 'busy' ? 'busy' : 'ok') : 'err');
    $('hostWorkerLabel').textContent = w.online ? (w.status === 'busy' ? 'Busy' : 'Idle') : 'Offline';

    if (w.online) {
      const ram = w.ram_total_mb ? `${Math.round(w.ram_used_mb)} / ${Math.round(w.ram_total_mb)} MB RAM` : '';
      const vram = w.vram_total_mb ? `${Math.round(w.vram_used_mb)} / ${Math.round(w.vram_total_mb)} MB VRAM` : '';
      const disk = w.disk_free_gb ? `${Number(w.disk_free_gb).toFixed(1)} GB disk free` : '';
      $('workerMetrics').textContent = [w.gpu_name, ram, vram, disk, `${w.jobs_completed || 0} completed`]
        .filter(Boolean)
        .join(' • ');
    } else {
      $('workerMetrics').textContent = 'Colab worker offline — run Step 1 + Step 5 in yarg_room_worker.ipynb.';
    }

    $('pauseAiBtn').textContent = state.aiPaused ? 'Resume AI' : 'Pause AI';
    $('pauseAiBtn').className = state.aiPaused ? 'btn btn-ai' : 'btn btn-ghost';

    const all = [...(state.active || []), ...(state.queued || []), ...(state.recent || [])];
    $('hostQueueList').innerHTML = all.length
      ? all.map(renderJob).join('')
      : '<div class="empty">No jobs yet.</div>';
  }

  // ================= EVENTS & RECAP =================
  async function loadEvents() {
    try {
      const data = await hostFetch('/api/host/events', { method: 'GET' });
      const active = data.activeEvent;
      $('hostEventStatusBadge').textContent = active ? 'Active' : 'None';
      $('hostEventStatusBadge').className = active ? 'badge ok' : 'badge';
      $('hostActiveEventInfo').textContent = active
        ? `Running "${active.name}" since ${fmtTime(active.started_at)}.`
        : 'No active event. Scores are tagged to All-Time only until you start one.';
      $('endEventBtn').classList.toggle('hidden', !active);

      $('webhookConfigBadge').textContent = data.webhookConfigured ? 'Configured' : 'No Webhook URL';
      $('webhookConfigBadge').className = data.webhookConfigured ? 'badge ok' : 'badge warn';
      $('hostWebhookToggle').checked = Boolean(data.webhookEnabled);

      const events = data.events || [];
      $('hostEventsList').innerHTML = events.length
        ? events.map((ev) => `
          <div class="host-table-row">
            <div>
              <strong>${esc(ev.name)}</strong> ${ev.isActive ? '<span class="badge ok">Active</span>' : ''}
              <div style="font-size:11px;color:var(--muted);">Started ${esc(fmtTime(ev.started_at))}${ev.ended_at ? ` • Ended ${esc(fmtTime(ev.ended_at))}` : ''}</div>
            </div>
            <button type="button" class="btn btn-ghost btn-sm post-event-recap-btn" data-id="${esc(ev.id)}">Post Recap</button>
          </div>`).join('')
        : '<div class="empty">No events created yet.</div>';
    } catch (err) {
      showToast(err.message);
    }
  }

  $('startEventForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('newEventNameInput').value.trim();
    if (!name) return;
    try {
      await hostFetch('/api/host/events/start', { method: 'POST', body: JSON.stringify({ name }) });
      $('newEventNameInput').value = '';
      showToast(`Started event "${name}"`);
      loadEvents();
    } catch (err) { showToast(err.message); }
  });

  $('endEventBtn').addEventListener('click', async () => {
    try {
      await hostFetch('/api/host/events/end', { method: 'POST', body: '{}' });
      showToast('Active event ended.');
      loadEvents();
    } catch (err) { showToast(err.message); }
  });

  $('hostWebhookToggle').addEventListener('change', async () => {
    try {
      const r = await hostFetch('/api/host/discord-webhook-toggle', {
        method: 'POST',
        body: JSON.stringify({ enabled: $('hostWebhookToggle').checked }),
      });
      showToast(r.webhookEnabled ? 'Discord snipe alerts enabled' : 'Discord snipe alerts muted');
    } catch (err) { showToast(err.message); }
  });

  $('previewRecapBtn').addEventListener('click', async () => {
    try {
      const r = await hostFetch('/api/host/events/recap', { method: 'GET' });
      const box = $('hostRecapPreview');
      box.classList.remove('hidden');
      box.innerHTML = `
        <strong>${esc(r.event?.name || 'All-Time Recap')}</strong><br>
        ${r.totals.runs} ranked runs • ${r.totals.players} players • ${r.totals.songs} songs • ${r.totals.fcs} FCs • ${r.totals.snipes} snipes<br>
        ${(r.topByCategory || []).map((c) => `• ${esc(c.instrument)} (${esc(c.difficulty)}): <strong>${esc(c.leaderName)}</strong> (${c.leaderIndex} idx)`).join('<br>') || 'No leaders yet.'}
      `;
    } catch (err) { showToast(err.message); }
  });

  $('postRecapBtn').addEventListener('click', async () => {
    try {
      await hostFetch('/api/host/events/post-recap', { method: 'POST', body: '{}' });
      showToast('Recap posted to Discord!');
    } catch (err) { showToast(err.message); }
  });

  $('hostEventsList').addEventListener('click', async (e) => {
    const btn = e.target.closest('.post-event-recap-btn');
    if (!btn) return;
    btn.disabled = true;
    try {
      await hostFetch('/api/host/events/post-recap', { method: 'POST', body: JSON.stringify({ eventId: btn.dataset.id }) });
      showToast('Event recap posted to Discord!');
    } catch (err) { showToast(err.message); }
    finally { btn.disabled = false; }
  });

  // ================= LINK APPROVALS =================
  async function loadLinkRequests() {
    try {
      const data = await hostFetch('/api/host/link-requests', { method: 'GET' });
      const reqs = data.requests || [];
      ['hostLinksBadge', 'hostUsersBadge'].forEach((id) => {
        const badge = $(id);
        if (!badge) return;
        badge.textContent = String(reqs.length);
        badge.classList.toggle('hidden', reqs.length === 0);
      });

      $('hostLinkRequestsList').innerHTML = reqs.length
        ? reqs.map((r) => `
          <div class="host-table-row">
            <div style="display:flex;align-items:center;gap:10px;">
              ${renderAvatar(r.discord_display_name, r.discordAvatarUrl)}
              <div>
                <div><strong>${esc(r.discord_display_name)}</strong> <span class="badge discord">Discord</span> → <strong>${esc(r.local_display_name)}</strong> <span class="badge">Local</span></div>
                <div style="font-size:11px;color:var(--muted);">${r.discord_score_count || 0} Discord score(s) + ${r.local_score_count || 0} Local score(s)</div>
              </div>
            </div>
            <div class="btn-row">
              <button type="button" class="btn btn-primary btn-sm approve-link-btn" data-id="${esc(r.id)}">Approve &amp; Merge</button>
              <button type="button" class="btn btn-danger btn-sm reject-link-btn" data-id="${esc(r.id)}">Reject</button>
            </div>
          </div>`).join('')
        : '<div class="empty" style="padding:14px;">No pending link requests.</div>';
    } catch {}
  }

  $('hostLinkRequestsList').addEventListener('click', async (e) => {
    const appBtn = e.target.closest('.approve-link-btn');
    if (appBtn) {
      appBtn.disabled = true;
      try {
        await hostFetch(`/api/host/link-requests/${encodeURIComponent(appBtn.dataset.id)}/approve`, { method: 'POST', body: '{}' });
        showToast('Profiles merged under local GUID!');
        loadLinkRequests();
        loadAccounts();
      } catch (err) { showToast(err.message); appBtn.disabled = false; }
      return;
    }
    const rejBtn = e.target.closest('.reject-link-btn');
    if (rejBtn) {
      rejBtn.disabled = true;
      try {
        await hostFetch(`/api/host/link-requests/${encodeURIComponent(rejBtn.dataset.id)}/reject`, { method: 'POST', body: '{}' });
        showToast('Link request rejected.');
        loadLinkRequests();
      } catch (err) { showToast(err.message); rejBtn.disabled = false; }
    }
  });

  // ================= ACCOUNTS & WHITELIST =================
  async function loadWhitelist() {
    try {
      const data = await hostFetch('/api/host/whitelist', { method: 'GET' });
      const envIds = new Set(data.envIds || []);
      const allIds = data.allIds || [];
      $('hostWhitelistList').innerHTML = allIds.length
        ? allIds.map((id) => `
          <div class="host-table-row">
            <div><code>${esc(id)}</code> ${envIds.has(id) ? '<span class="badge">env</span>' : ''}</div>
            ${envIds.has(id) ? '' : `<button type="button" class="btn btn-danger btn-sm remove-wl-btn" data-id="${esc(id)}">Remove</button>`}
          </div>`).join('')
        : '<div style="font-size:12px;color:var(--muted);">No Discord IDs whitelisted yet (localhost only).</div>';
    } catch {}
  }

  $('whitelistAddForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const discordId = $('whitelistIdInput').value.trim();
    try {
      await hostFetch('/api/host/whitelist', { method: 'POST', body: JSON.stringify({ discordId }) });
      $('whitelistIdInput').value = '';
      showToast('Added Discord ID to host whitelist');
      loadWhitelist();
      loadAccounts();
    } catch (err) { showToast(err.message); }
  });

  $('hostWhitelistList').addEventListener('click', async (e) => {
    const btn = e.target.closest('.remove-wl-btn');
    if (!btn) return;
    try {
      await hostFetch(`/api/host/whitelist/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
      showToast('Removed from whitelist');
      loadWhitelist();
      loadAccounts();
    } catch (err) { showToast(err.message); }
  });

  async function loadAccounts() {
    try {
      const data = await hostFetch('/api/host/accounts', { method: 'GET' });
      const accounts = data.accounts || [];
      $('hostAccountsList').innerHTML = accounts.length
        ? accounts.map((a) => `
          <div class="host-table-row">
            <div style="display:flex;align-items:center;gap:10px;">
              ${renderAvatar(a.displayName, a.avatarUrl)}
              <div>
                <div>
                  <strong>${esc(a.displayName)}</strong>
                  <span class="badge ${a.discordId ? 'discord' : ''}">${a.discordId ? 'Discord' : 'Local'}</span>
                  ${a.isWhitelistedHost ? '<span class="badge ok">Host</span>' : ''}
                </div>
                <div style="font-size:11px;color:var(--muted);">${a.scoreCount || 0} score(s)${a.discordId ? ` • ID: ${esc(a.discordId)}` : ''}</div>
              </div>
            </div>
            <div class="btn-row">
              <button type="button" class="btn btn-ghost btn-sm rename-acct-btn" data-id="${esc(a.id)}" data-name="${esc(a.displayName)}">Rename</button>
              ${a.discordId && !a.isWhitelistedHost ? `<button type="button" class="btn btn-ghost btn-sm promote-wl-btn" data-discord-id="${esc(a.discordId)}">Make Host</button>` : ''}
              <button type="button" class="btn btn-danger btn-sm delete-acct-btn" data-id="${esc(a.id)}" data-name="${esc(a.displayName)}">Delete</button>
            </div>
          </div>`).join('')
        : '<div class="empty">No party accounts yet.</div>';
    } catch {}
  }

  $('hostAccountsList').addEventListener('click', async (e) => {
    const renBtn = e.target.closest('.rename-acct-btn');
    if (renBtn) {
      const next = prompt(`Rename "${renBtn.dataset.name}" to:`, renBtn.dataset.name);
      if (!next || next.trim() === renBtn.dataset.name) return;
      try {
        await hostFetch(`/api/host/accounts/${encodeURIComponent(renBtn.dataset.id)}/rename`, {
          method: 'PUT',
          body: JSON.stringify({ displayName: next.trim() }),
        });
        showToast('Account renamed');
        loadAccounts();
      } catch (err) { showToast(err.message); }
      return;
    }
    const wlBtn = e.target.closest('.promote-wl-btn');
    if (wlBtn) {
      try {
        await hostFetch('/api/host/whitelist', { method: 'POST', body: JSON.stringify({ discordId: wlBtn.dataset.discordId }) });
        showToast('Added to remote host whitelist');
        loadWhitelist();
        loadAccounts();
      } catch (err) { showToast(err.message); }
      return;
    }
    const delBtn = e.target.closest('.delete-acct-btn');
    if (delBtn) {
      if (!confirm(`Delete account "${delBtn.dataset.name}" and all its scores?`)) return;
      try {
        await hostFetch(`/api/host/accounts/${encodeURIComponent(delBtn.dataset.id)}`, { method: 'DELETE' });
        showToast('Account deleted');
        loadAccounts();
      } catch (err) { showToast(err.message); }
    }
  });

  // ================= RUN MODERATION =================
  async function loadRuns() {
    try {
      const q = $('hostRunSearch').value.trim();
      const qs = q ? `?q=${encodeURIComponent(q)}` : '';
      const data = await hostFetch(`/api/host/scores${qs}`, { method: 'GET' });
      const scores = data.scores || [];
      $('hostRunsList').innerHTML = scores.length
        ? scores.map((s) => `
          <div class="host-table-row">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
              ${renderAvatar(s.display_name, s.avatarUrl)}
              <div style="min-width:0;">
                <div style="font-size:13px;"><strong>${esc(s.display_name)}</strong> • ${esc(s.song_name)}</div>
                <div style="font-size:11px;color:var(--muted);">
                  ${esc(s.instrument)} • ${esc(s.difficulty)} • <strong>${Number(s.score || 0).toLocaleString()}</strong> (${Number(s.percent || 0).toFixed(1)}%)
                  ${s.isRanked ? '<span class="badge ok">Ranked</span>' : `<span class="badge unranked">${esc(s.unrankedReason || 'Unranked')}</span>`}
                </div>
              </div>
            </div>
            <div class="btn-row">
              <button type="button" class="btn btn-ghost btn-sm inv-run-btn" data-id="${esc(s.id)}" data-inv="${s.hostInvalidated ? '0' : '1'}">
                ${s.hostInvalidated ? 'Restore' : 'Invalidate'}
              </button>
              <button type="button" class="btn btn-danger btn-sm del-run-btn" data-id="${esc(s.id)}">Delete</button>
            </div>
          </div>`).join('')
        : '<div class="empty">No runs found.</div>';
    } catch {}
  }

  $('hostRunRefreshBtn').addEventListener('click', loadRuns);
  $('hostRunSearch').addEventListener('input', () => {
    clearTimeout(runSearchDebounce);
    runSearchDebounce = setTimeout(loadRuns, 250);
  });

  $('hostRunsList').addEventListener('click', async (e) => {
    const invBtn = e.target.closest('.inv-run-btn');
    if (invBtn) {
      const invalidated = invBtn.dataset.inv === '1';
      try {
        await hostFetch(`/api/host/scores/${encodeURIComponent(invBtn.dataset.id)}/invalidate`, {
          method: 'POST',
          body: JSON.stringify({ invalidated }),
        });
        showToast(invalidated ? 'Run marked unranked' : 'Run restored');
        loadRuns();
      } catch (err) { showToast(err.message); }
      return;
    }
    const delBtn = e.target.closest('.del-run-btn');
    if (delBtn) {
      if (!confirm('Permanently delete this run?')) return;
      try {
        await hostFetch(`/api/host/scores/${encodeURIComponent(delBtn.dataset.id)}`, { method: 'DELETE' });
        showToast('Run deleted');
        loadRuns();
      } catch (err) { showToast(err.message); }
    }
  });

  // Boot
  let lastSseAt = 0;
  async function refreshStatus() {
    try {
      const data = await fetch('/api/status', { cache: 'no-store' }).then((r) => r.json());
      if (data && typeof data === 'object') renderState(data);
    } catch {}
  }

  initHostGate().then((allowed) => {
    if (!allowed) return;
    refreshStatus();
    setInterval(() => {
      if (Date.now() - lastSseAt > 4000) refreshStatus();
    }, 3000);

    const es = new EventSource('/api/events');
    es.addEventListener('state', (ev) => {
      lastSseAt = Date.now();
      try { renderState(JSON.parse(ev.data)); } catch {}
    });

    loadHostInfo().catch(() => {});
  });
})();
