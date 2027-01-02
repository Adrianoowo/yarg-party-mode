(() => {
  const $ = (id) => document.getElementById(id);
  const setupHeaders = { 'Content-Type': 'application/json', 'X-Yarg-Setup': '1' };
  let currentStep = 1;
  let statusData = null;
  let installPollTimer = null;
  let lastAnnounced = '';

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
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function announce(msg) {
    if (!msg || msg === lastAnnounced) return;
    lastAnnounced = msg;
    const live = $('setupLiveStatus');
    live.textContent = '';
    setTimeout(() => { live.textContent = msg; }, 50);
  }

  async function apiGet(url) {
    const res = await fetch(url, { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function apiPost(url, payload = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: setupHeaders,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Sync ARIA invalid & aria-describedby with :user-invalid
  function linkError(el, shown) {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  }

  const flagged = new WeakSet();
  function syncAria(el, forceFallback = false) {
    if (!el || !el.matches?.('input, select, textarea')) return;
    let invalid = false;
    try {
      invalid = el.matches(':user-invalid');
    } catch {
      invalid = !el.validity.valid;
    }
    if (forceFallback && !el.validity.valid) {
      invalid = true;
      el.classList.add('user-invalid-fallback');
    } else if (el.validity.valid) {
      el.classList.remove('user-invalid-fallback');
    }
    if (invalid) {
      el.setAttribute('aria-invalid', 'true');
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      flagged.delete(el);
    }
  }

  document.addEventListener('blur', (e) => syncAria(e.target), true);
  document.addEventListener('input', (e) => {
    if (e.target.hasAttribute?.('aria-invalid')) syncAria(e.target);
  });
  document.addEventListener('invalid', (e) => syncAria(e.target, true), true);

  function goToStep(stepNum) {
    currentStep = Math.max(1, Math.min(4, stepNum));
    document.querySelectorAll('[data-wizard-step]').forEach((sec) => {
      const s = Number(sec.dataset.wizardStep);
      sec.classList.toggle('hidden', s !== currentStep);
      sec.hidden = s !== currentStep;
    });
    document.querySelectorAll('[data-step-ind]').forEach((li) => {
      const s = Number(li.dataset.stepInd);
      li.classList.toggle('done', s < currentStep);
      if (s === currentStep) li.setAttribute('aria-current', 'step');
      else li.removeAttribute('aria-current');
    });
    const activeHeading = document.querySelector(`[data-wizard-step="${currentStep}"] h2`);
    if (activeHeading) activeHeading.focus();
  }

  function updateModeVisibility() {
    const mode = document.querySelector('input[name="yargMode"]:checked')?.value || 'clone';
    $('sourceDirField').classList.toggle('hidden', mode === 'download');
    $('targetDirField').classList.toggle('hidden', mode === 'patch');
    if (mode === 'patch') {
      $('sourceDirHint').textContent = 'BepInEx and YargRoomBridge.dll will be installed into this folder.';
    } else {
      $('sourceDirHint').textContent = 'Auto-filled if detected above. Official install stays untouched when cloning.';
    }
  }

  function updateTunnelVisibility() {
    const mode = document.querySelector('input[name="tunnelMode"]:checked')?.value || 'quick';
    $('namedTunnelFields').classList.toggle('hidden', mode !== 'named');
  }

  function renderPreflight(env) {
    const pill = (ok, label, sub = '') =>
      `<div class="preflight-pill"><span class="dot ${ok ? 'ok' : 'busy'}"></span><div><strong>${esc(label)}</strong>${sub ? `<div style="font-size:0.75rem;color:var(--muted);">${esc(sub)}</div>` : ''}</div></div>`;

    $('officialYargVer').textContent = env.yargVersion || 'v0.16.0.1';
    $('preflightGrid').innerHTML = [
      pill(env.nodeOk, `Node ${env.nodeVersion}`, env.nodeOk ? 'Supported' : 'Needs >= 22.5'),
      pill(
        env.canInstallPlugin,
        env.hasPrebuiltPlugin ? 'Plugin DLL ready' : env.dotnetAvailable ? `.NET ${env.dotnetVersion}` : 'Plugin missing',
        env.hasPrebuiltPlugin ? 'Bundled prebuilt' : env.dotnetAvailable ? 'Will build from source' : 'Need release zip or .NET 8'
      ),
      pill(env.cloudflaredAvailable, 'cloudflared', env.cloudflaredAvailable ? env.cloudflaredSource : 'Auto-downloads on run'),
      pill(env.yargSavesExist, 'YARG Saves', env.yargSavesExist ? 'Found (can back up)' : 'Fresh profile'),
    ].join('');
  }

  function updateVerifyBadge(info) {
    const badge = $('yargVerifyBadge');
    if (!info || !info.valid) {
      badge.className = 'badge warn';
      badge.textContent = 'Not installed yet';
    } else if (info.hasBepInEx && info.hasBridgePlugin) {
      badge.className = 'badge ok';
      badge.textContent = 'Ready (YARG + BepInEx + Bridge)';
    } else if (info.hasBepInEx) {
      badge.className = 'badge warn';
      badge.textContent = 'Needs YargRoomBridge.dll';
    } else {
      badge.className = 'badge warn';
      badge.textContent = 'Needs BepInEx + Bridge';
    }
  }

  function renderDetectedInstalls(installs) {
    if (!installs || !installs.length) {
      $('detectedInstallsWrap').classList.add('hidden');
      return;
    }
    $('detectedInstallsWrap').classList.remove('hidden');
    $('detectedInstallsList').innerHTML = installs.map((inst) => {
      const status = inst.hasBepInEx && inst.hasBridgePlugin
        ? '<span class="badge ok">Patched</span>'
        : '<span class="badge">Vanilla</span>';
      return `
        <div class="install-item">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;">
              <strong>${esc(inst.sourceLabel)}</strong> ${status}
            </div>
            <code>${esc(inst.path)}</code>
          </div>
          <button type="button" class="btn btn-ghost btn-sm use-install-btn" data-path="${esc(inst.path)}">Use</button>
        </div>`;
    }).join('');
  }

  function renderInstallJob(job) {
    if (!job || job.status === 'idle') {
      $('installProgressBox').classList.add('hidden');
      return;
    }
    $('installProgressBox').classList.remove('hidden');
    $('installStepLabel').textContent = job.step || job.status;
    $('installPctLabel').textContent = `${job.percent || 0}%`;
    $('installProgressFill').style.width = `${Math.max(2, job.percent || 0)}%`;
    $('installLogs').textContent = (job.logs || []).join('\n');
    $('installLogs').scrollTop = $('installLogs').scrollHeight;

    if (job.status === 'running') {
      $('installYargBtn').disabled = true;
      startInstallPolling();
    } else {
      stopInstallPolling();
      $('installYargBtn').disabled = false;
      if (job.status === 'done' && job.result) {
        updateVerifyBadge(job.result.inspection);
        $('targetYargDir').value = job.result.yargDir || $('targetYargDir').value;
        $('sourceYargDir').value = job.result.yargDir || $('sourceYargDir').value;
        showToast('YARG Party Mode is ready!');
        announce('YARG Party Mode installation complete.');
      } else if (job.status === 'error') {
        showToast(`Install failed: ${job.error}`);
        announce(`Installation failed: ${job.error}`);
      }
    }
  }

  function stopInstallPolling() {
    if (installPollTimer) {
      clearInterval(installPollTimer);
      installPollTimer = null;
    }
  }

  function startInstallPolling() {
    if (installPollTimer) return;
    installPollTimer = setInterval(async () => {
      try {
        const job = await apiGet('/api/setup/install-status');
        renderInstallJob(job);
      } catch {}
    }, 1000);
  }

  async function init() {
    try {
      statusData = await apiGet('/api/setup/status');
    } catch (err) {
      if (err.status === 403) {
        $('setupRemoteBlock').classList.remove('hidden');
        return;
      }
      showToast(`Failed to load setup status: ${err.message}`);
      return;
    }

    $('setupApp').classList.remove('hidden');
    if (statusData.setupCompleted) {
      $('setupHeaderSub').textContent = 'Reconfigure your existing YARG Party Mode setup';
    }

    renderPreflight(statusData.environment);
    renderDetectedInstalls(statusData.installs);

    const cur = statusData.current;
    updateVerifyBadge(cur.yargInspection);

    const preferredSource = cur.yargDir || (statusData.installs[0]?.path || '');
    $('sourceYargDir').value = preferredSource;
    $('targetYargDir').value = cur.yargDir || '';

    if (cur.yargInspection?.valid && cur.yargInspection.hasBepInEx && cur.yargInspection.hasBridgePlugin) {
      $('modePatch').checked = true;
    } else if (!statusData.installs.length) {
      $('modeDownload').checked = true;
    }
    updateModeVisibility();

    $('chartsDir').value = cur.chartsDir || '';
    $('extraChartDirs').value = (cur.extraChartDirs || []).join('\n');
    $('maxActiveAiPerDevice').value = String(cur.maxActiveAiPerDevice || 2);

    if (cur.disableTunnel) {
      $('tunnelLan').checked = true;
    } else if (cur.hasCloudflareTunnelToken || cur.publicUrlOverride) {
      $('tunnelNamed').checked = true;
    } else {
      $('tunnelQuick').checked = true;
    }
    if (cur.hasCloudflareTunnelToken) {
      $('cfTokenHint').textContent = 'A tunnel token is already saved. Leave blank to keep it.';
    }
    $('publicUrlOverride').value = cur.publicUrlOverride || '';
    $('openDisplay').checked = cur.openDisplay !== false;
    updateTunnelVisibility();

    $('discordClientId').value = cur.discordClientId || '';
    if (cur.hasDiscordClientSecret) {
      $('dcSecretHint').textContent = 'A Discord client secret is already saved. Leave blank to keep it.';
    }
    if (cur.hasDiscordWebhookUrl) {
      $('dcWhHint').textContent = 'A Discord webhook URL is already saved. Leave blank to keep it.';
    }
    $('hostDiscordIds').value = (cur.hostDiscordIds || []).join(', ');

    const colabUrl = cur.effectiveUrl || window.location.origin;
    $('colabCredsBox').textContent = `server_url = "${colabUrl}"\nworker_token = "${cur.workerToken}"`;

    renderInstallJob(statusData.installJob);
    goToStep(1);
  }

  // Event wiring
  document.querySelectorAll('input[name="yargMode"]').forEach((r) => r.addEventListener('change', updateModeVisibility));
  document.querySelectorAll('input[name="tunnelMode"]').forEach((r) => r.addEventListener('change', updateTunnelVisibility));

  $('detectedInstallsList').addEventListener('click', (e) => {
    const btn = e.target.closest('.use-install-btn');
    if (!btn) return;
    $('sourceYargDir').value = btn.dataset.path;
    showToast('Selected detected YARG folder.');
  });

  document.querySelectorAll('[data-next]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = Number(btn.dataset.next);
      // Validate inputs inside current step before advancing
      const stepEl = document.querySelector(`[data-wizard-step="${currentStep}"]`);
      const fields = Array.from(stepEl.querySelectorAll('input, textarea, select')).filter((el) => !el.closest('.hidden'));
      const firstInvalid = fields.find((el) => !el.checkValidity());
      if (firstInvalid) {
        syncAria(firstInvalid, true);
        firstInvalid.focus();
        announce('Please fix the highlighted field before continuing.');
        return;
      }
      goToStep(target);
    });
  });

  document.querySelectorAll('[data-prev]').forEach((btn) => {
    btn.addEventListener('click', () => goToStep(Number(btn.dataset.prev)));
  });

  document.querySelectorAll('.toggle-secret').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = $(btn.dataset.target);
      const isPassword = target.type === 'password';
      target.type = isPassword ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(isPassword));
      btn.textContent = isPassword ? 'Hide' : 'Show';
    });
  });

  $('installYargBtn').addEventListener('click', async () => {
    const mode = document.querySelector('input[name="yargMode"]:checked')?.value || 'clone';
    const sourceYargDir = $('sourceYargDir').value.trim();
    const targetYargDir = $('targetYargDir').value.trim();
    const backupSaves = $('backupSaves').checked;
    try {
      const res = await apiPost('/api/setup/install-yarg', {
        mode,
        sourceYargDir,
        targetYargDir,
        backupSaves,
      });
      renderInstallJob(res.job);
    } catch (err) {
      showToast(err.message);
      announce(err.message);
    }
  });

  $('copyColabCredsBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('colabCredsBox').textContent);
      showToast('Copied Colab credentials!');
    } catch {
      showToast('Could not access clipboard — copy manually above.');
    }
  });

  $('setupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('setupSubmitError');
    errBox.classList.add('hidden');

    const fields = Array.from($('setupForm').querySelectorAll('input, textarea, select')).filter((el) => !el.closest('.hidden'));
    const firstInvalid = fields.find((el) => !el.checkValidity());
    if (firstInvalid) {
      const parentStep = firstInvalid.closest('[data-wizard-step]');
      if (parentStep) goToStep(Number(parentStep.dataset.wizardStep));
      syncAria(firstInvalid, true);
      firstInvalid.focus();
      return;
    }

    const mode = document.querySelector('input[name="yargMode"]:checked')?.value || 'clone';
    const chosenYargDir = (mode === 'patch' ? $('sourceYargDir').value : $('targetYargDir').value).trim()
      || statusData?.current?.yargDir
      || '';

    const payload = {
      yargDir: chosenYargDir,
      chartsDir: $('chartsDir').value.trim(),
      extraChartDirs: $('extraChartDirs').value.trim(),
      maxActiveAiPerDevice: Number($('maxActiveAiPerDevice').value.trim()),
      tunnelMode: document.querySelector('input[name="tunnelMode"]:checked')?.value || 'quick',
      cloudflareTunnelToken: $('cloudflareTunnelToken').value.trim(),
      publicUrlOverride: $('publicUrlOverride').value.trim(),
      openDisplay: $('openDisplay').checked,
      discordClientId: $('discordClientId').value.trim(),
      discordClientSecret: $('discordClientSecret').value.trim(),
      discordWebhookUrl: $('discordWebhookUrl').value.trim(),
      hostDiscordIds: $('hostDiscordIds').value.trim(),
    };

    const btn = $('saveSetupBtn');
    btn.disabled = true;
    try {
      const result = await apiPost('/api/setup/config', payload);
      $('setupForm').classList.add('hidden');
      $('setupDoneCard').classList.remove('hidden');
      $('setupDoneSummary').textContent = `Configuration saved! Indexed ${result.libraryCount || 0} chart(s) from your library.`;
      $('restartNotice').classList.toggle('hidden', !result.restartRequired);
      $('doneHeading').focus();
      showToast('Setup saved!');
      announce('Setup complete. Configuration saved.');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
      announce(`Error saving setup: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  $('launchYargNowBtn').addEventListener('click', async () => {
    const btn = $('launchYargNowBtn');
    btn.disabled = true;
    try {
      await apiPost('/api/setup/launch-yarg', {});
      showToast('Launching YARG...');
    } catch (err) {
      showToast(err.message);
      btn.disabled = false;
    }
  });

  init();
})();
