/* Thumbnail Checker — everything runs locally: the image is decoded from an
   object URL, previews are plain <img> + YouTube-style card chrome, and the
   checks are simple pixel heuristics computed on a downscaled canvas copy
   (edge density, brightness stats). Nothing is uploaded. */
(function () {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  var dropEl = $('#tc-drop');
  var fileInput = $('#tc-file-input');
  var dropImg = $('#tc-drop-img');
  var dropCta = $('#tc-drop-cta');
  var fileInfo = $('#tc-fileinfo');
  var errorEl = $('#tc-error');
  var titleInput = $('#tc-title-input');
  var titleCount = $('#tc-title-count');
  var channelInput = $('#tc-channel-input');
  var durationInput = $('#tc-duration-input');
  var viewsInput = $('#tc-views-input');
  var ageInput = $('#tc-age-input');
  var zoneToggle = $('#tc-zone-toggle');
  var badgeZone = $('#tc-badgezone');
  var checksEl = $('#tc-checks');
  var scoreEl = $('#tc-score');

  var state = {
    url: null, img: null, name: '', w: 0, h: 0, bytes: 0, format: '',
    metrics: null
  };

  /* ---------- file loading ---------- */

  function showError(msg) {
    errorEl.textContent = msg;
    errorEl.hidden = !msg;
  }

  function fmtBytes(b) {
    if (b >= 1048576) return (b / 1048576).toFixed(2) + ' MB';
    if (b >= 1024) return Math.round(b / 1024) + ' KB';
    return b + ' B';
  }

  function loadFile(file) {
    showError('');
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) && !/\.(png|jpe?g|webp)$/i.test(file.name)) {
      showError('That file is not a PNG, JPG or WebP image — thumbnails only, please.');
      return;
    }
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      if (state.url) URL.revokeObjectURL(state.url);
      state.url = url;
      state.img = img;
      state.name = file.name;
      state.w = img.naturalWidth;
      state.h = img.naturalHeight;
      state.bytes = file.size;
      state.format = (file.type.split('/')[1] || 'image').toUpperCase().replace('JPEG', 'JPG');
      dropImg.src = url;
      dropImg.hidden = false;
      dropCta.hidden = true;
      dropEl.classList.remove('tc-drop-empty');
      fileInfo.textContent = file.name + ' · ' + state.w + ' × ' + state.h + ' · ' + fmtBytes(state.bytes);
      fileInfo.hidden = false;
      $$('.tc-pv-img').forEach(function (el) { el.src = url; el.hidden = false; });
      $$('.tc-pv-placeholder').forEach(function (el) { el.style.display = 'none'; });
      badgeZone.hidden = !zoneToggle.checked;
      state.metrics = computeMetrics(img);
      renderChecks();
      renderStress();
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      showError('That image could not be decoded — try a different PNG, JPG or WebP file.');
    };
    img.src = url;
  }

  dropEl.addEventListener('click', function () { fileInput.click(); });
  dropEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  fileInput.addEventListener('change', function () {
    if (fileInput.files && fileInput.files[0]) loadFile(fileInput.files[0]);
    fileInput.value = '';
  });
  ['dragenter', 'dragover'].forEach(function (ev) {
    dropEl.addEventListener(ev, function (e) { e.preventDefault(); dropEl.classList.add('tc-dragging'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    dropEl.addEventListener(ev, function (e) { e.preventDefault(); dropEl.classList.remove('tc-dragging'); });
  });
  dropEl.addEventListener('drop', function (e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });

  /* ---------- preview text ---------- */

  function updateTexts() {
    var title = titleInput.value;
    var channel = channelInput.value.trim() || 'Channel';
    titleCount.textContent = title.length;
    $$('.tc-pv-title').forEach(function (el) { el.textContent = title || 'Your title here'; });
    $$('.tc-pv-channel').forEach(function (el) { el.textContent = channel; });
    $$('.tc-pv-avatar').forEach(function (el) { el.textContent = (channel[0] || '?').toUpperCase(); });
    $$('.tc-pv-badge').forEach(function (el) { el.textContent = durationInput.value.trim() || '0:00'; });
    $$('.tc-pv-views').forEach(function (el) { el.textContent = viewsInput.value.trim() || '0 views'; });
    $$('.tc-pv-age').forEach(function (el) { el.textContent = ageInput.value.trim() || 'just now'; });
  }

  [titleInput, channelInput, durationInput, viewsInput, ageInput].forEach(function (el) {
    el.addEventListener('input', function () {
      updateTexts();
      if (el === titleInput && state.metrics) renderChecks();
    });
  });

  zoneToggle.addEventListener('change', function () {
    badgeZone.hidden = !zoneToggle.checked || !state.img;
  });

  $('#tc-check-btn').addEventListener('click', function () {
    if (state.metrics) renderChecks();
    $('#tc-checks-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  /* ---------- pixel metrics ---------- */

  function computeMetrics(img) {
    var MAXW = 640;
    var scale = Math.min(1, MAXW / img.naturalWidth);
    var w = Math.max(2, Math.round(img.naturalWidth * scale));
    var h = Math.max(2, Math.round(img.naturalHeight * scale));
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    var data;
    try {
      data = ctx.getImageData(0, 0, w, h).data;
    } catch (e) {
      return null;
    }
    var n = w * h;
    var lum = new Float32Array(n);
    var sat = new Float32Array(n);
    var hue = new Float32Array(n);
    var val = new Float32Array(n);
    var lumSum = 0;
    for (var i = 0; i < n; i++) {
      var r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      var L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      lum[i] = L; lumSum += L;
      var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      val[i] = mx / 255;
      sat[i] = mx === 0 ? 0 : (mx - mn) / mx;
      var hh = 0;
      if (mx !== mn) {
        if (mx === r) hh = (60 * ((g - b) / (mx - mn)) + 360) % 360;
        else if (mx === g) hh = 60 * ((b - r) / (mx - mn)) + 120;
        else hh = 60 * ((r - g) / (mx - mn)) + 240;
      }
      hue[i] = hh;
    }
    var edge = new Float32Array(n);
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var j = y * w + x;
        edge[j] = Math.abs(lum[j + 1] - lum[j - 1]) + Math.abs(lum[j + w] - lum[j - w]);
      }
    }
    // Local contrast: how far each pixel sits from a heavily blurred version
    // of itself. Small text and faces score high; smooth backgrounds and
    // gradients score ~zero — this is the "is there writing here?" signal.
    var blurLum = new Float32Array(n);
    (function () {
      var bw = Math.max(2, Math.round(w / 6)), bh = Math.max(2, Math.round(h / 6));
      var small = document.createElement('canvas');
      small.width = bw; small.height = bh;
      small.getContext('2d').drawImage(c, 0, 0, bw, bh);
      var big = document.createElement('canvas');
      big.width = w; big.height = h;
      var bctx = big.getContext('2d', { willReadFrequently: true });
      bctx.imageSmoothingEnabled = true;
      bctx.drawImage(small, 0, 0, w, h);
      var bd = bctx.getImageData(0, 0, w, h).data;
      for (var i = 0; i < n; i++) {
        blurLum[i] = (0.2126 * bd[i * 4] + 0.7152 * bd[i * 4 + 1] + 0.0722 * bd[i * 4 + 2]) / 255;
      }
    })();
    // brightness percentiles from a sample
    var sample = [];
    for (var s = 0; s < n; s += 7) sample.push(lum[s]);
    sample.sort();
    var p5 = sample[Math.floor(sample.length * 0.05)];
    var p95 = sample[Math.floor(sample.length * 0.95)];

    function regionStats(fx0, fy0, fx1, fy1) {
      var x0 = Math.floor(fx0 * w), x1 = Math.min(w, Math.ceil(fx1 * w));
      var y0 = Math.floor(fy0 * h), y1 = Math.min(h, Math.ceil(fy1 * h));
      var cnt = 0, edgeSum = 0, dense = 0, localDense = 0;
      var bins = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (var yy = y0; yy < y1; yy++) {
        for (var xx = x0; xx < x1; xx++) {
          var k = yy * w + xx;
          cnt++;
          edgeSum += edge[k];
          if (edge[k] > 0.35) dense++;
          if (Math.abs(lum[k] - blurLum[k]) > 0.15) localDense++;
          if (val[k] > 0.5 && sat[k] > 0.35) bins[Math.floor(hue[k] / 30) % 12]++;
        }
      }
      var groups = 0;
      for (var bi = 0; bi < 12; bi++) if (bins[bi] / cnt >= 0.03) groups++;
      return { meanEdge: edgeSum / cnt, edgeDensity: dense / cnt, localDensity: localDense / cnt, colourGroups: groups };
    }

    // badge zone: at a 360px-wide render the badge box + margins occupy
    // roughly the right/bottom 19% — measure the corner at 20% to be safe.
    var badge = regionStats(0.80, 0.80, 1, 1);

    // safe edges: outer 5% band vs centre 60%
    var bandSum = 0, bandN = 0, cenSum = 0, cenN = 0;
    for (var yy2 = 0; yy2 < h; yy2++) {
      for (var xx2 = 0; xx2 < w; xx2++) {
        var fx = xx2 / w, fy = yy2 / h, k2 = yy2 * w + xx2;
        if (fx < 0.05 || fx > 0.95 || fy < 0.05 || fy > 0.95) { bandSum += edge[k2]; bandN++; }
        else if (fx > 0.2 && fx < 0.8 && fy > 0.2 && fy < 0.8) { cenSum += edge[k2]; cenN++; }
      }
    }

    // tiny-size proxy: 120 x 68 render, its own contrast + edge energy
    var tc = document.createElement('canvas');
    tc.width = 120; tc.height = 68;
    var tctx = tc.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(img, 0, 0, 120, 68);
    var td = tctx.getImageData(0, 0, 120, 68).data;
    var tlum = new Float32Array(120 * 68);
    var tSum = 0;
    for (var ti = 0; ti < tlum.length; ti++) {
      tlum[ti] = (0.2126 * td[ti * 4] + 0.7152 * td[ti * 4 + 1] + 0.0722 * td[ti * 4 + 2]) / 255;
      tSum += tlum[ti];
    }
    var tMean = tSum / tlum.length, tVar = 0, tEdge = 0, tEdgeN = 0;
    for (var ty = 0; ty < 68; ty++) {
      for (var tx = 0; tx < 120; tx++) {
        var tk = ty * 120 + tx;
        var dv = tlum[tk] - tMean;
        tVar += dv * dv;
        if (tx > 0 && tx < 119 && ty > 0 && ty < 67) {
          tEdge += Math.abs(tlum[tk + 1] - tlum[tk - 1]) + Math.abs(tlum[tk + 120] - tlum[tk - 120]);
          tEdgeN++;
        }
      }
    }

    return {
      meanLum: lumSum / n,
      p5: p5, p95: p95,
      badge: badge,
      bandMean: bandN ? bandSum / bandN : 0,
      cenMean: cenN ? cenSum / cenN : 0,
      tiny: { meanEdge: tEdge / tEdgeN, std: Math.sqrt(tVar / tlum.length) }
    };
  }

  /* ---------- checks ---------- */

  function checkRow(status, name, detail) {
    var row = document.createElement('div');
    row.className = 'tc-check';
    var chip = document.createElement('span');
    chip.className = 'tc-chip ' + (status === 'pass' ? 'tc-pass' : 'tc-warn');
    chip.textContent = status === 'pass' ? 'PASS' : 'WARN';
    var body = document.createElement('div');
    var nm = document.createElement('p');
    nm.className = 'tc-check-name';
    nm.textContent = name;
    var dt = document.createElement('p');
    dt.className = 'tc-check-detail';
    dt.textContent = detail;
    body.appendChild(nm);
    body.appendChild(dt);
    row.appendChild(chip);
    row.appendChild(body);
    return row;
  }

  function buildChecks() {
    var m = state.metrics;
    var checks = [];

    // a) FILE SPECS
    (function () {
      var ratio = state.w / state.h;
      var ratioOk = Math.abs(ratio - 16 / 9) < 0.02;
      var sizeOk = state.w >= 1280 && ratioOk;
      var fileOk = state.bytes <= 2 * 1048576;
      var head = state.w + ' × ' + state.h + ', ' + state.format + ', ' + fmtBytes(state.bytes) + '. ';
      if (sizeOk && fileOk) {
        checks.push({ status: 'pass', name: 'FILE SPECS', detail: head + 'Exactly what YouTube asks for — 1280 wide or more, 16:9, under 2 MB. No resizing surprises after upload.' });
      } else {
        var bits = [];
        if (!ratioOk) bits.push('the aspect ratio is ' + ratio.toFixed(2) + ':1, not 16:9, so YouTube will crop or pad it');
        else if (!sizeOk) bits.push('it is under 1280px wide, so YouTube will upscale it and soften the detail');
        if (!fileOk) bits.push('the file is over YouTube\u2019s 2 MB thumbnail limit');
        checks.push({ status: 'warn', name: 'FILE SPECS', detail: head + 'Worth fixing: ' + bits.join('; ') + '.' });
      }
    })();

    // b) TITLE LENGTH
    (function () {
      var len = titleInput.value.length;
      if (len === 0) {
        checks.push({ status: 'warn', name: 'TITLE LENGTH', detail: 'No title yet — the previews are showing placeholder text. Type the real one; it is half of what a viewer judges.' });
      } else if (len <= 50) {
        checks.push({ status: 'pass', name: 'TITLE LENGTH', detail: len + ' / 100 characters. Short enough to survive every surface in Step 2 without truncation.' });
      } else if (len <= 100) {
        checks.push({ status: 'warn', name: 'TITLE LENGTH', detail: len + ' / 100 characters. Inside the limit, but past ~50 characters the sidebar and mobile clamp the title to two lines — front-load the hook, because the tail may never be seen.' });
      } else {
        checks.push({ status: 'warn', name: 'TITLE LENGTH', detail: len + ' / 100 characters — over YouTube\u2019s 100-character title limit. It will be cut off wherever it is shown; shorten it.' });
      }
    })();

    // c) BADGE ZONE
    (function () {
      var b = m.badge;
      var dens = Math.round(b.edgeDensity * 100);
      var local = Math.round(b.localDensity * 100);
      // Busy = text-like local contrast (letters/faces fighting their own
      // background), or a lot of hard edges, or many strong colours + edges.
      // Tuned on real thumbnails: a corner holding small white text measures
      // ~17% local contrast; a smooth gradient corner measures ~0%.
      var busy = b.localDensity >= 0.08 || b.edgeDensity >= 0.15 || (b.colourGroups >= 3 && b.edgeDensity >= 0.07);
      var head = 'Measured on the bottom-right corner the badge covers: ' + local + '% of its pixels fight their own background (text-like local contrast), ' + dens + '% hard edges, ' + b.colourGroups + ' strong colour group' + (b.colourGroups === 1 ? '' : 's') + '. ';
      if (busy) {
        checks.push({ status: 'warn', name: 'DURATION BADGE ZONE', detail: head + 'That is text-or-face territory — the duration badge lands on exactly this corner on every surface (see the dashed corner in Step 2) and will sit on top of it. Move anything important out of that corner.' });
      } else {
        checks.push({ status: 'pass', name: 'DURATION BADGE ZONE', detail: head + 'Calm enough — the duration badge will cover plain background there, not content.' });
      }
    })();

    // d) SMALL-SIZE LEGIBILITY (proxy)
    (function () {
      var t = m.tiny;
      var ok = t.meanEdge >= 0.09 && t.std >= 0.13;
      var head = 'Shrunk to 120 × 68, the image keeps an edge energy of ' + t.meanEdge.toFixed(2) + ' and a brightness spread of ' + t.std.toFixed(2) + '. ';
      if (ok) {
        checks.push({ status: 'pass', name: 'READABLE AT 120 PX', detail: head + 'Bold shapes survive the shrink — and shapes are all a fast-scrolling viewer ever sees. Check the 10% tile in Step 4 to confirm with your own eyes.' });
      } else {
        checks.push({ status: 'warn', name: 'READABLE AT 120 PX', detail: head + 'Fine detail melts at this size. Fewer, larger shapes — and fewer, larger words — survive; small text will not. See the 10% tile in Step 4.' });
      }
    })();

    // e) BRIGHTNESS / CONTRAST
    (function () {
      var meanPct = Math.round(m.meanLum * 100);
      var range = m.p95 - m.p5;
      var rangePts = Math.round(range * 100);
      if (m.meanLum < 0.10) {
        checks.push({ status: 'warn', name: 'BRIGHTNESS', detail: 'Average brightness is ' + meanPct + '% — very dark overall. On a bright phone screen in daylight, a near-black thumbnail reads as a hole in the feed.' });
      } else if (m.meanLum > 0.90) {
        checks.push({ status: 'warn', name: 'BRIGHTNESS', detail: 'Average brightness is ' + meanPct + '% — washed out overall. With almost no dark anchor, shapes lose their edges against the white light-mode feed.' });
      } else if (range < 0.30) {
        checks.push({ status: 'warn', name: 'BRIGHTNESS', detail: 'Average brightness is ' + meanPct + '%, but the spread between the darkest and brightest areas is only ' + rangePts + ' points — a flat image gives a scrolling eye nothing to grab.' });
      } else {
        checks.push({ status: 'pass', name: 'BRIGHTNESS', detail: 'Average brightness ' + meanPct + '%, with a ' + rangePts + '-point spread between shadows and highlights — enough separation for shapes to read at a glance.' });
      }
    })();

    // f) SAFE EDGES
    (function () {
      var hot = m.bandMean > m.cenMean * 1.5 && m.bandMean > 0.07;
      var head = 'Edge detail in the outer 5% band measures ' + m.bandMean.toFixed(2) + ', versus ' + m.cenMean.toFixed(2) + ' in the centre. ';
      if (hot) {
        checks.push({ status: 'warn', name: 'SAFE EDGES', detail: head + 'The edges carry the detail here — and rounded corners plus feed crops clip exactly that band. Pull key content inward.' });
      } else {
        checks.push({ status: 'pass', name: 'SAFE EDGES', detail: head + 'The detail lives in the centre, so corner rounding and crops have nothing important to bite.' });
      }
    })();

    return checks;
  }

  function renderChecks() {
    if (!state.metrics) return;
    var checks = buildChecks();
    checksEl.innerHTML = '';
    var pass = 0;
    checks.forEach(function (ch) {
      if (ch.status === 'pass') pass++;
      checksEl.appendChild(checkRow(ch.status, ch.name, ch.detail));
    });
    scoreEl.innerHTML = 'SCORE: <b>' + pass + ' PASS</b> · <i>' + (checks.length - pass) + ' WARN</i>';
  }

  /* ---------- stress tiles ---------- */

  function drawCover(ctx, img, W, H, filter) {
    ctx.save();
    if (filter) ctx.filter = filter;
    var s = Math.max(W / img.naturalWidth, H / img.naturalHeight);
    var dw = img.naturalWidth * s, dh = img.naturalHeight * s;
    ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.restore();
  }

  function renderStress() {
    var img = state.img;
    if (!img) return;
    var blur = $('#tc-tile-blur').getContext('2d');
    drawCover(blur, img, 320, 180, 'blur(5px)');
    var gray = $('#tc-tile-gray').getContext('2d');
    drawCover(gray, img, 320, 180, 'grayscale(1)');
    var tinyCanvas = document.createElement('canvas');
    tinyCanvas.width = 128; tinyCanvas.height = 72;
    drawCover(tinyCanvas.getContext('2d'), img, 128, 72, null);
    var tinyCtx = $('#tc-tile-tiny').getContext('2d');
    tinyCtx.imageSmoothingEnabled = false;
    tinyCtx.clearRect(0, 0, 320, 180);
    tinyCtx.drawImage(tinyCanvas, 0, 0, 320, 180);

    var legible = state.metrics && state.metrics.tiny.meanEdge >= 0.09 && state.metrics.tiny.std >= 0.13;
    $('#tc-note-blur').textContent = legible ? 'bold shapes survive the squint' : 'little survives the squint — go bolder, simpler';
    $('#tc-note-tiny').textContent = legible ? 'bold shapes still pop at favicon size' : 'mostly mush at 128px — simplify the shapes';
  }

  updateTexts();
})();
