/* OG Preview Checker — runs 100% in the browser.
   Option A tries to fetch a page's Open Graph tags (usually blocked by CORS
   — the page says so honestly and falls back to manual entry). Option B is
   manual entry + image upload, with live simulated previews for X, Facebook,
   LinkedIn and Slack/Discord, plus honest size/length warnings. */
(function () {
  'use strict';

  var TITLE_MAX = 60;
  var DESC_MAX = 160;
  var OG_W = 1200, OG_H = 630, OG_RATIO = 1200 / 630;

  var urlInput = document.getElementById('oc-url');
  var fetchBtn = document.getElementById('oc-fetch-btn');
  var fetchStatus = document.getElementById('oc-fetch-status');
  var titleInput = document.getElementById('oc-title');
  var descInput = document.getElementById('oc-desc');
  var imageUrlInput = document.getElementById('oc-image-url');
  var cardSelect = document.getElementById('oc-card');
  var imageBrowseBtn = document.getElementById('oc-image-browse');
  var imageInput = document.getElementById('oc-image-input');
  var imageInfo = document.getElementById('oc-image-info');
  var titleCount = document.getElementById('oc-title-count');
  var descCount = document.getElementById('oc-desc-count');
  var errorBox = document.getElementById('oc-error');
  var warningsBox = document.getElementById('oc-warnings');
  var workspace = document.getElementById('oc-workspace');
  var snippetBox = document.getElementById('oc-snippet');
  var copyBtn = document.getElementById('oc-copy');
  var copyStatus = document.getElementById('oc-copy-status');

  var previewImgs = {
    x: document.getElementById('oc-x-img'),
    fb: document.getElementById('oc-fb-img'),
    li: document.getElementById('oc-li-img'),
    slack: document.getElementById('oc-slack-img')
  };
  var state = { imageSrc: '', imageW: 0, imageH: 0, imageFromUpload: false };

  function showError(msg) { errorBox.textContent = msg; errorBox.hidden = false; }
  function clearError() { errorBox.hidden = true; errorBox.textContent = ''; }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function domainOf(u) {
    try { return new URL(u).hostname.replace(/^www\./, ''); }
    catch (e) { return ''; }
  }

  function setText(id, value) {
    var el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  function render() {
    var title = titleInput.value.trim();
    var desc = descInput.value.trim();
    var domain = domainOf(urlInput.value.trim()) || 'example.com';

    setText('oc-x-title', title || 'Your title will show here');
    setText('oc-fb-title', title || 'Your title will show here');
    setText('oc-li-title', title || 'Your title will show here');
    setText('oc-slack-title', title || 'Your title will show here');
    setText('oc-x-desc', desc || 'Your description will show here');
    setText('oc-fb-desc', desc || 'Your description will show here');
    setText('oc-slack-desc', desc || 'Your description will show here');
    setText('oc-x-domain', domain);
    setText('oc-fb-domain', domain);
    setText('oc-li-domain', domain);
    setText('oc-slack-domain', domain);

    titleCount.textContent = titleInput.value.length + ' / ' + TITLE_MAX;
    titleCount.classList.toggle('oc-over', titleInput.value.length > TITLE_MAX);
    descCount.textContent = descInput.value.length + ' / ' + DESC_MAX;
    descCount.classList.toggle('oc-over', descInput.value.length > DESC_MAX);

    // X small summary card hides the big image area; keep the preview honest.
    var xCard = document.querySelector('.oc-x');
    if (xCard) xCard.classList.toggle('oc-x-summary', cardSelect.value === 'summary');

    buildWarnings(title, desc);
    buildSnippet(title, desc, domain);
    workspace.hidden = !(title || desc || state.imageSrc);
  }

  function buildWarnings(title, desc) {
    var warns = [];
    var oks = [];
    if (title.length > TITLE_MAX) {
      warns.push('Title is ' + title.length + ' characters — over the ~' + TITLE_MAX +
        ' most platforms show. The end will be cut off with "…".');
    } else if (title) {
      oks.push('Title length OK (' + title.length + ' / ' + TITLE_MAX + ').');
    }
    if (desc.length > DESC_MAX) {
      warns.push('Description is ' + desc.length + ' characters — over the ~' + DESC_MAX +
        ' most platforms show. The end will be cut off.');
    } else if (desc) {
      oks.push('Description length OK (' + desc.length + ' / ' + DESC_MAX + ').');
    }
    if (state.imageW && state.imageH) {
      if (state.imageW !== OG_W || state.imageH !== OG_H) {
        var ratio = state.imageW / state.imageH;
        var msg = 'Image is ' + state.imageW + ' × ' + state.imageH + ', not the ideal ' +
          OG_W + ' × ' + OG_H + '.';
        if (Math.abs(ratio - OG_RATIO) / OG_RATIO > 0.02) {
          msg += ' Ratio is ' + ratio.toFixed(2) + ':1 instead of 1.91:1, so platforms will crop it.';
        } else {
          msg += ' Ratio is right (1.91:1), so it will scale cleanly — just a little softer or sharper than ideal.';
        }
        warns.push(msg);
      } else {
        oks.push('Image is exactly 1200 × 630 — the size every platform wants.');
      }
    }
    if (!warns.length && !oks.length) { warningsBox.hidden = true; warningsBox.innerHTML = ''; return; }
    var html = '';
    warns.forEach(function (w) { html += '<p>WARNING — ' + esc(w) + '</p>'; });
    oks.forEach(function (o) { html += '<p class="oc-warn-ok">OK — ' + esc(o) + '</p>'; });
    warningsBox.innerHTML = html;
    warningsBox.hidden = false;
  }

  function buildSnippet(title, desc, domain) {
    var pageUrl = urlInput.value.trim();
    var imgUrl = state.imageFromUpload ? '' : imageUrlInput.value.trim();
    var lines = [];
    if (title) lines.push('<meta property="og:title" content="' + esc(title) + '">');
    if (desc) lines.push('<meta property="og:description" content="' + esc(desc) + '">');
    lines.push('<meta property="og:type" content="website">');
    if (pageUrl) lines.push('<meta property="og:url" content="' + esc(pageUrl) + '">');
    if (imgUrl) lines.push('<meta property="og:image" content="' + esc(imgUrl) + '">');
    if (imgUrl) lines.push('<meta property="og:image:width" content="1200">');
    if (imgUrl) lines.push('<meta property="og:image:height" content="630">');
    lines.push('<meta name="twitter:card" content="' + esc(cardSelect.value) + '">');
    if (title) lines.push('<meta name="twitter:title" content="' + esc(title) + '">');
    if (desc) lines.push('<meta name="twitter:description" content="' + esc(desc) + '">');
    if (imgUrl) lines.push('<meta name="twitter:image" content="' + esc(imgUrl) + '">');
    if (state.imageFromUpload) {
      lines.push('<!-- NOTE: the image above was uploaded from your computer, so it has no URL yet. Host it (e.g. in your site\'s /assets/img/ folder) and put its real URL in og:image / twitter:image. -->');
    }
    snippetBox.value = lines.join('\n');
  }

  function setImage(src, w, h, fromUpload) {
    state.imageSrc = src;
    state.imageW = w || 0;
    state.imageH = h || 0;
    state.imageFromUpload = !!fromUpload;
    Object.keys(previewImgs).forEach(function (k) { previewImgs[k].src = src; });
    if (w && h) {
      imageInfo.textContent = 'Image: ' + w + ' × ' + h + ' px' +
        ((w === OG_W && h === OG_H) ? ' — exactly right.' : ' — see warnings below.');
      imageInfo.className = 'oc-image-info ' + ((w === OG_W && h === OG_H) ? 'oc-ok' : 'oc-bad');
    } else {
      imageInfo.textContent = 'Image loaded, but its size could not be measured.';
      imageInfo.className = 'oc-image-info';
    }
    render();
  }

  function measureImageUrl(src, fromUpload) {
    var img = new Image();
    img.onload = function () { setImage(src, img.naturalWidth, img.naturalHeight, fromUpload); };
    img.onerror = function () {
      showError('That image URL could not be loaded. Check the link, or upload the file instead.');
      render();
    };
    img.src = src;
  }

  /* --- Option A: fetch tags from a live URL --- */
  async function fetchTags() {
    clearError();
    var url = urlInput.value.trim();
    if (!url) { showError('Paste a page URL first.'); return; }
    var withScheme = /^https?:\/\//i.test(url) ? url : 'https://' + url;
    fetchBtn.disabled = true;
    fetchStatus.hidden = false;
    fetchStatus.className = 'oc-status';
    fetchStatus.textContent = 'Fetching ' + withScheme + ' …';
    try {
      var res = await fetch(withScheme, { mode: 'cors' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var html = await res.text();
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var meta = function (prop) {
        var el = doc.querySelector('meta[property="' + prop + '"], meta[name="' + prop + '"]');
        return el ? (el.getAttribute('content') || '') : '';
      };
      var title = meta('og:title') || meta('twitter:title') || (doc.querySelector('title') || {}).textContent || '';
      var desc = meta('og:description') || meta('twitter:description') ||
        (doc.querySelector('meta[name="description"]') || {}).getAttribute?.('content') || '';
      var image = meta('og:image') || meta('twitter:image') || '';
      var card = meta('twitter:card') || '';
      if (!title && !desc && !image) {
        throw new Error('no Open Graph tags found on that page');
      }
      titleInput.value = title;
      descInput.value = desc;
      if (card === 'summary' || card === 'summary_large_image') cardSelect.value = card;
      fetchStatus.textContent = 'Tags found — filled in below. Check them against the previews.';
      if (image) {
        imageUrlInput.value = image;
        measureImageUrl(image, false);
      } else {
        render();
      }
    } catch (e) {
      fetchStatus.className = 'oc-status oc-warn';
      fetchStatus.textContent = 'Could not fetch that page (' + (e && e.message ? e.message : 'blocked') +
        '). Most sites block cross-origin reads — that is normal. Fill in Option B by hand below; the previews update as you type.';
      render();
    } finally {
      fetchBtn.disabled = false;
    }
  }

  /* --- Option B wiring --- */
  [titleInput, descInput, cardSelect].forEach(function (el) {
    el.addEventListener('input', render);
    el.addEventListener('change', render);
  });
  imageUrlInput.addEventListener('change', function () {
    clearError();
    var u = imageUrlInput.value.trim();
    if (!u) { state.imageSrc = ''; state.imageW = 0; state.imageH = 0; state.imageFromUpload = false;
      Object.keys(previewImgs).forEach(function (k) { previewImgs[k].removeAttribute('src'); });
      imageInfo.textContent = 'No image yet — previews use a placeholder.';
      imageInfo.className = 'oc-image-info';
      render(); return; }
    measureImageUrl(u, false);
  });

  imageBrowseBtn.addEventListener('click', function () { imageInput.click(); });
  imageInput.addEventListener('change', function () {
    var file = imageInput.files && imageInput.files[0];
    imageInput.value = '';
    if (!file) return;
    clearError();
    if (!/^image\/(png|jpeg)$/.test(file.type)) {
      showError('That file is not a PNG or JPG image.');
      return;
    }
    var url = URL.createObjectURL(file);
    imageUrlInput.value = '';
    measureImageUrl(url, true);
  });

  fetchBtn.addEventListener('click', fetchTags);
  urlInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); fetchTags(); }
  });

  copyBtn.addEventListener('click', async function () {
    var text = snippetBox.value;
    if (!text.trim()) { copyStatus.textContent = 'Nothing to copy yet — fill in a title or description first.'; return; }
    try {
      await navigator.clipboard.writeText(text);
      copyStatus.textContent = 'Copied — paste it into your <head>.';
    } catch (e) {
      snippetBox.focus();
      snippetBox.select();
      try {
        document.execCommand('copy');
        copyStatus.textContent = 'Copied — paste it into your <head>.';
      } catch (e2) {
        copyStatus.textContent = 'Copy did not work in this browser — select the text above and copy it by hand.';
      }
    }
  });

  render();
})();
