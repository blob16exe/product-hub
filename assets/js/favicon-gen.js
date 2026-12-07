/* Favicon Generator — runs 100% in the browser.
   One image in -> 6 PNG favicons + a real favicon.ico (16/32/48, BMP-format
   ICO written by hand, no library) + a copy-paste HTML snippet.
   ZIP packing uses JSZip from the jsDelivr CDN; single-file downloads
   always work even if that library fails to load. */
(function () {
  'use strict';

  var SIZES = [
    { size: 16,  file: 'favicon-16x16.png',         label: '16 × 16',  use: 'Browser tab — the one people actually see' },
    { size: 32,  file: 'favicon-32x32.png',         label: '32 × 32',  use: 'Browser tab (retina) + taskbar' },
    { size: 48,  file: 'favicon-48x48.png',         label: '48 × 48',  use: 'Windows taskbar + shortcuts' },
    { size: 180, file: 'apple-touch-icon.png',      label: '180 × 180', use: 'Apple touch icon — iPhone / iPad home screen' },
    { size: 192, file: 'android-chrome-192x192.png', label: '192 × 192', use: 'Android home screen + web app manifest' },
    { size: 512, file: 'android-chrome-512x512.png', label: '512 × 512', use: 'Android splash screen + PWA install' }
  ];
  var ICO_SIZES = [16, 32, 48];

  var drop = document.getElementById('fg-drop');
  var fileInput = document.getElementById('fg-file-input');
  var fileinfo = document.getElementById('fg-fileinfo');
  var errorBox = document.getElementById('fg-error');
  var workspace = document.getElementById('fg-workspace');
  var grid = document.getElementById('fg-grid');
  var srcNote = document.getElementById('fg-src-note');
  var downloadAllBtn = document.getElementById('fg-download-all');
  var zipError = document.getElementById('fg-zip-error');
  var snippetBox = document.getElementById('fg-snippet');
  var copyBtn = document.getElementById('fg-copy');
  var copyStatus = document.getElementById('fg-copy-status');

  var state = { img: null, name: '', pngs: {}, ico: null, busy: false };

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.hidden = false;
  }
  function clearError() { errorBox.hidden = true; errorBox.textContent = ''; }

  function saveBlob(blob, filename) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }

  /* --- image prep: centre-crop the source to a square --- */
  function squareCanvas(img) {
    var side = Math.min(img.naturalWidth, img.naturalHeight);
    var sx = Math.floor((img.naturalWidth - side) / 2);
    var sy = Math.floor((img.naturalHeight - side) / 2);
    var c = document.createElement('canvas');
    c.width = side; c.height = side;
    c.getContext('2d').drawImage(img, sx, sy, side, side, 0, 0, side, side);
    return c;
  }

  function renderSize(srcCanvas, size) {
    var c = document.createElement('canvas');
    c.width = size; c.height = size;
    var ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(srcCanvas, 0, 0, size, size);
    return c;
  }

  function canvasToBlob(canvas) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (b) {
        if (b) resolve(b); else reject(new Error('PNG encode failed'));
      }, 'image/png');
    });
  }

  /* --- ICO encoder (BMP-based ICO, the format every browser reads) ---
     ICONDIR (6 bytes) + one 16-byte ICONDIRENTRY per size, then per size:
     BITMAPINFOHEADER (40 bytes, height = size * 2) + BGRA pixels bottom-up
     + 1-bit AND mask (all zeros = fully opaque), rows padded to 32 bits. */
  function encodeICO(srcCanvas) {
    var parts = [];
    var headerSize = 6 + ICO_SIZES.length * 16;
    var offset = headerSize;
    var dir = new DataView(new ArrayBuffer(6));
    dir.setUint16(0, 0, true);            // reserved
    dir.setUint16(2, 1, true);            // type: icon
    dir.setUint16(4, ICO_SIZES.length, true);
    parts.push(dir.buffer);

    var entries = [];
    var images = [];
    ICO_SIZES.forEach(function (size) {
      var cv = renderSize(srcCanvas, size);
      var ctx = cv.getContext('2d');
      var px = ctx.getImageData(0, 0, size, size).data;
      var maskRowBytes = Math.ceil(size / 32) * 4;
      var imgBytes = 40 + size * size * 4 + maskRowBytes * size;
      var entry = new DataView(new ArrayBuffer(16));
      entry.setUint8(0, size === 256 ? 0 : size); // width (0 = 256)
      entry.setUint8(1, size === 256 ? 0 : size); // height
      entry.setUint8(2, 0);                        // colour count
      entry.setUint8(3, 0);                        // reserved
      entry.setUint16(4, 1, true);                 // planes
      entry.setUint16(6, 32, true);                // bits per pixel
      entry.setUint32(8, imgBytes, true);
      entry.setUint32(12, offset, true);
      entries.push(entry.buffer);
      offset += imgBytes;

      var buf = new ArrayBuffer(imgBytes);
      var dv = new DataView(buf);
      dv.setUint32(0, 40, true);                   // BITMAPINFOHEADER size
      dv.setInt32(4, size, true);                  // width
      dv.setInt32(8, size * 2, true);              // height (XOR + AND)
      dv.setUint16(12, 1, true);                   // planes
      dv.setUint16(14, 32, true);                  // bits per pixel
      dv.setUint32(16, 0, true);                   // compression: BI_RGB
      dv.setUint32(20, size * size * 4 + maskRowBytes * size, true);
      var p = 40;
      for (var y = size - 1; y >= 0; y--) {        // bottom-up rows
        for (var x = 0; x < size; x++) {
          var i = (y * size + x) * 4;
          dv.setUint8(p++, px[i + 2]);             // B
          dv.setUint8(p++, px[i + 1]);             // G
          dv.setUint8(p++, px[i]);                 // R
          dv.setUint8(p++, px[i + 3]);             // A
        }
      }
      // AND mask: all zeros (opaque). Buffer is zero-filled already.
      p = 40 + size * size * 4 + maskRowBytes * size;
      images.push(buf);
    });

    parts = parts.concat(entries, images);
    return new Blob(parts, { type: 'image/x-icon' });
  }

  function buildSnippet() {
    return [
      '<link rel="icon" type="image/x-icon" href="/favicon.ico">',
      '<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">',
      '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">',
      '<link rel="icon" type="image/png" sizes="48x48" href="/favicon-48x48.png">',
      '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">',
      '<link rel="icon" type="image/png" sizes="192x192" href="/android-chrome-192x192.png">',
      '<link rel="icon" type="image/png" sizes="512x512" href="/android-chrome-512x512.png">'
    ].join('\n');
  }

  function kb(n) { return (n / 1024).toFixed(n >= 102400 ? 0 : 1) + ' KB'; }

  function makeCell(opts) {
    var cell = document.createElement('div');
    cell.className = 'fg-cell' + (opts.ico ? ' fg-ico' : '');
    var stage = document.createElement('div');
    stage.className = 'fg-stage';
    var img = document.createElement('img');
    img.src = opts.url;
    img.alt = opts.label + ' favicon preview';
    img.width = opts.disp;
    img.height = opts.disp;
    if (opts.size <= 48) img.style.imageRendering = 'pixelated';
    stage.appendChild(img);
    var name = document.createElement('p');
    name.className = 'fg-name';
    name.textContent = opts.label + (opts.ico ? ' · favicon.ico' : '');
    var meta = document.createElement('p');
    meta.className = 'fg-meta';
    meta.textContent = opts.use + ' — ' + kb(opts.bytes);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fg-dl';
    btn.textContent = 'DOWNLOAD ' + opts.file.toUpperCase();
    btn.addEventListener('click', function () { saveBlob(opts.blob, opts.file); });
    cell.appendChild(stage);
    cell.appendChild(name);
    cell.appendChild(meta);
    cell.appendChild(btn);
    return cell;
  }

  async function generate() {
    if (!state.img) return;
    var src = squareCanvas(state.img);
    grid.innerHTML = '';
    state.pngs = {};

    var jobs = SIZES.map(async function (s) {
      var cv = renderSize(src, s.size);
      var blob = await canvasToBlob(cv);
      state.pngs[s.file] = blob;
      var url = URL.createObjectURL(blob);
      grid.appendChild(makeCell({
        url: url, label: s.label, use: s.use, file: s.file, blob: blob,
        bytes: blob.size, size: s.size, disp: Math.min(s.size, 160)
      }));
    });
    await Promise.all(jobs);

    state.ico = encodeICO(src);
    var icoUrl = URL.createObjectURL(state.pngs['favicon-32x32.png']);
    grid.insertBefore(makeCell({
      url: icoUrl, label: '16 / 32 / 48', use: 'favicon.ico — one file, three sizes inside',
      file: 'favicon.ico', blob: state.ico, bytes: state.ico.size, size: 32, disp: 32, ico: true
    }), grid.firstChild);

    var w = state.img.naturalWidth, h = state.img.naturalHeight;
    var note = 'source ' + w + ' × ' + h;
    if (w !== h) note += ' — centre-cropped to square';
    if (Math.min(w, h) < 512) note += ' — under 512 px, so the big files are soft upscales';
    srcNote.textContent = note;

    snippetBox.value = buildSnippet();
    workspace.hidden = false;
  }

  function loadFile(file) {
    clearError();
    zipError.hidden = true;
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type) && !/\.(png|jpe?g)$/i.test(file.name)) {
      showError('That file is not a PNG or JPG image. Try an image file instead.');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        state.img = img;
        state.name = file.name.replace(/\.[^.]+$/, '') || 'favicon';
        fileinfo.textContent = file.name + ' — ' + img.naturalWidth + ' × ' + img.naturalHeight + ' px, ' + kb(file.size);
        fileinfo.hidden = false;
        generate().catch(function (e) {
          showError('Could not generate the favicons: ' + (e && e.message ? e.message : e));
        });
      };
      img.onerror = function () { showError('That image could not be read. Try a different PNG or JPG.'); };
      img.src = reader.result;
    };
    reader.onerror = function () { showError('That file could not be read.'); };
    reader.readAsDataURL(file);
  }

  async function downloadAll() {
    if (state.busy || !state.img) return;
    if (!window.JSZip) {
      zipError.textContent = 'The ZIP library (JSZip) did not load — check your connection and reload the page. Every single-file download above still works.';
      zipError.hidden = false;
      return;
    }
    zipError.hidden = true;
    state.busy = true;
    downloadAllBtn.disabled = true;
    try {
      var zip = new JSZip();
      SIZES.forEach(function (s) { zip.file(s.file, state.pngs[s.file]); });
      zip.file('favicon.ico', state.ico);
      var out = await zip.generateAsync({ type: 'blob' });
      saveBlob(out, state.name + '-favicons.zip');
    } catch (e) {
      zipError.textContent = 'The ZIP could not be built: ' + (e && e.message ? e.message : e);
      zipError.hidden = false;
    } finally {
      state.busy = false;
      downloadAllBtn.disabled = false;
    }
  }

  async function copySnippet() {
    var text = snippetBox.value;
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
  }

  drop.addEventListener('click', function () { fileInput.click(); });
  drop.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('gt-dragging'); });
  drop.addEventListener('dragleave', function () { drop.classList.remove('gt-dragging'); });
  drop.addEventListener('drop', function (e) {
    e.preventDefault();
    drop.classList.remove('gt-dragging');
    if (e.dataTransfer && e.dataTransfer.files.length) loadFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', function () {
    if (fileInput.files.length) loadFile(fileInput.files[0]);
    fileInput.value = '';
  });
  downloadAllBtn.addEventListener('click', downloadAll);
  copyBtn.addEventListener('click', copySnippet);
})();
