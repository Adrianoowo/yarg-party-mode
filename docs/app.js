(() => {
  const host = window.location.hostname;
  const pathParts = window.location.pathname.split('/').filter(Boolean);

  let owner = '';
  let repo = '';
  if (host.endsWith('.github.io') && pathParts.length >= 1) {
    owner = host.replace(/\.github\.io$/i, '');
    repo = pathParts[0];
  }

  if (!owner || !repo) {
    return;
  }

  const repoUrl = `https://github.com/${owner}/${repo}`;
  const releasesUrl = `${repoUrl}/releases/latest`;
  const actionsUrl = `${repoUrl}/actions`;
  const colabUrl = `https://colab.research.google.com/github/${owner}/${repo}/blob/main/colab/yarg_room_worker.ipynb`;

  const setHref = (id, url) => {
    const el = document.getElementById(id);
    if (el) el.href = url;
  };

  setHref('navRepoLink', repoUrl);
  setHref('viewSourceBtn', repoUrl);
  setHref('downloadLatestBtn', releasesUrl);
  setHref('openColabBtn', colabUrl);
  setHref('actionsRunsLink', actionsUrl);
  setHref('securityDocLink', `${repoUrl}/blob/main/SECURITY.md`);
  setHref('vtChecksumsLink', releasesUrl);

  fetch(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json' },
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((rel) => {
      if (!rel || !rel.tag_name) return;
      const badge = document.getElementById('releaseBadge');
      if (badge) badge.textContent = `Latest Release: ${rel.tag_name} • MIT • Open Source`;
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const zipAsset = assets.find((a) => a.name.endsWith('.zip'));
      const sumsAsset = assets.find((a) => a.name === 'SHA256SUMS.txt');
      if (zipAsset?.browser_download_url) {
        const dlBtn = document.getElementById('downloadLatestBtn');
        if (dlBtn) {
          dlBtn.href = zipAsset.browser_download_url;
          dlBtn.textContent = `Download ${rel.tag_name} (.zip)`;
        }
      }
      if (sumsAsset?.browser_download_url) {
        setHref('vtChecksumsLink', sumsAsset.browser_download_url);
      }
    })
    .catch(() => {});
})();

(() => {
  const lightbox = document.getElementById('screenshotLightbox');
  const lightboxImg = document.getElementById('lightboxImg');
  const lightboxTitle = document.getElementById('lightboxTitle');
  const lightboxCaption = document.getElementById('lightboxCaption');

  if (!lightbox || !lightboxImg || typeof lightbox.showModal !== 'function') {
    return;
  }

  for (const btn of document.querySelectorAll('[data-lightbox-src]')) {
    btn.addEventListener('click', () => {
      const src = btn.getAttribute('data-lightbox-src') || '';
      const title = btn.getAttribute('data-lightbox-title') || 'Screenshot Preview';
      const caption = btn.getAttribute('data-lightbox-caption') || '';
      const thumbImg = btn.querySelector('img');

      lightboxImg.src = src;
      lightboxImg.alt = thumbImg?.alt || title;
      if (lightboxTitle) lightboxTitle.textContent = title;
      if (lightboxCaption) lightboxCaption.textContent = caption;
      lightbox.showModal();
    });
  }

  lightbox.addEventListener('close', () => {
    lightbox.returnValue = '';
  });

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    lightbox.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e, lightbox);
    });
    lightbox.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, lightbox)) {
        lightbox.close();
      }
    });
  }
})();
