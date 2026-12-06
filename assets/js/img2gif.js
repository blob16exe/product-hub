/* Images to GIF — everything runs in the browser. Images are drawn to
 * canvas in order and encoded with gifenc (MIT) from CDN. No uploads. */
"use strict";

var GIFENC_URL = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/+esm";
var FADE_STEPS = 4;

var dropzone = document.getElementById("ig-drop");
var fileInput = document.getElementById("ig-file-input");
var errorBox = document.getElementById("ig-error");
var workspace = document.getElementById("ig-workspace");
var grid = document.getElementById("ig-grid");
var countEl = document.getElementById("ig-count");
var delayRange = document.getElementById("ig-delay-range");
var delayNum = document.getElementById("ig-delay-num");
var pvNote = document.getElementById("ig-pv-note");
var pvCanvas = document.getElementById("ig-pv-canvas");
var pvPos = document.getElementById("ig-pv-pos");
var strip = document.getElementById("ig-strip");
var progressWrap = document.getElementById("ig-progress-wrap");
var progressText = document.getElementById("ig-progress-text");
var progressBar = document.getElementById("ig-progress-bar");
var createBtn = document.getElementById("ig-create");
var estimateEl = document.getElementById("ig-estimate");
var resultWrap = document.getElementById("ig-result");
var resultLabel = document.getElementById("ig-result-label");
var resultImg = document.getElementById("ig-result-img");
var downloadBtn = document.getElementById("ig-download");

function chainHandoff(blob, name, key) {
  return new Promise(function (resolve, reject) {
    var req = indexedDB.open("blob-tools", 1);
    req.onupgradeneeded = function () {
      if (!req.result.objectStoreNames.contains("handoff")) {
        req.result.createObjectStore("handoff");
      }
    };
    req.onerror = function () { reject(req.error || new Error("IndexedDB unavailable")); };
    req.onsuccess = function () {
      var db = req.result;
      try {
        var tx = db.transaction("handoff", "readwrite");
        tx.objectStore("handoff").put({ blob: blob, name: name, ts: Date.now() }, key);
        tx.oncomplete = function () { db.close(); resolve(); };
        tx.onerror = function () { db.close(); reject(tx.error); };
      } catch (e) { db.close(); reject(e); }
    };
  });
}

function igChain(btnId, key, url, label) {
  var btn = document.getElementById(btnId);
  if (!btn) return;
  btn.addEventListener("click", async function () {
    if (!resultBlob) return;
    var st = document.getElementById("ig-chain-status");
    if (st) st.textContent = "Sending to " + label + "...";
    try {
      await chainHandoff(resultBlob, "images-to-gif.gif", key);
      window.location.href = url;
    } catch (e) {
      if (st) st.textContent = "Handoff failed — download the GIF and drop it into " + label + " instead.";
    }
  });
}
igChain("ig-chain-sg", "snipgif-incoming", "/snipgif/", "SnipGIF");
igChain("ig-chain-gt", "gif-tools-incoming", "/gif-tools/", "GIF Tools");

var images = [];
var delayMs = 500;
var widthChoice = "480";
var transition = "none";
var loopMode = "forever";
var creating = false;
var resultUrl = "";
var resultBlob = null;
var dragIndex = null;

var pvTimer = null;
var pvSchedule = [];
var pvDims = null;
var pvIndex = 0;

function showError(msg) {
  errorBox.hidden = !msg;
  errorBox.textContent = msg || "";
}

function fmtSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return bytes + " B";
}

function fmtSeconds(ms) {
  var s = ms / 1000;
  var str = (Math.round(s * 10) / 10).toFixed(1);
  if (str.slice(-2) === ".0") str = str.slice(0, -2);
  return str;
}

function yieldToUI() {
  return new Promise(function (r) { setTimeout(r, 0); });
}

/* ---------------- Geometry & schedule ---------------- */

function computeDims() {
  if (!images.length) return { outW: 480, outH: 270, per: [] };
  var outW, outH, per = [];
  var i, im, dw, dh;
  if (widthChoice !== "orig") {
    outW = Number(widthChoice) || 480;
    outH = 1;
    for (i = 0; i < images.length; i++) {
      im = images[i];
      dw = outW;
      dh = Math.max(1, Math.round(im.h * outW / im.w));
      per.push({ dw: dw, dh: dh });
      if (dh > outH) outH = dh;
    }
  } else {
    outW = 1; outH = 1;
    for (i = 0; i < images.length; i++) {
      im = images[i];
      per.push({ dw: im.w, dh: im.h });
      if (im.w > outW) outW = im.w;
      if (im.h > outH) outH = im.h;
    }
  }
  return { outW: outW, outH: outH, per: per };
}

function drawFitted(ctx, imgItem, dims, index) {
  var p = dims.per[index];
  if (!p) return;
  var dx = (dims.outW - p.dw) / 2;
  var dy = (dims.outH - p.dh) / 2;
  ctx.drawImage(imgItem.img, dx, dy, p.dw, p.dh);
}

function drawEntry(ctx, entry, dims) {
  ctx.clearRect(0, 0, dims.outW, dims.outH);
  ctx.globalAlpha = 1;
  if (entry.kind === "still") {
    drawFitted(ctx, images[entry.idx], dims, entry.idx);
  } else if (entry.kind === "fade") {
    drawFitted(ctx, images[entry.from], dims, entry.from);
    ctx.globalAlpha = entry.t;
    drawFitted(ctx, images[entry.to], dims, entry.to);
    ctx.globalAlpha = 1;
  }
}

function buildSchedule() {
  var entries = [];
  var n = images.length;
  if (!n) return entries;
  var i, s, next;
  for (i = 0; i < n; i++) {
    entries.push({ kind: "still", idx: i, delay: delayMs });
    if (transition === "fade" && n > 1) {
      var isLast = i === n - 1;
      if (!isLast || loopMode === "forever") {
        next = (i + 1) % n;
        for (s = 1; s <= FADE_STEPS; s++) {
          entries.push({
            kind: "fade", from: i, to: next,
            t: s / (FADE_STEPS + 1),
            delay: delayMs / (FADE_STEPS + 1)
          });
        }
      }
    }
  }
  var ideal = 0, emitted = 0;
  for (i = 0; i < entries.length; i++) {
    ideal += entries[i].delay;
    var cs = Math.max(2, Math.round((ideal - emitted) / 10));
    emitted += cs * 10;
    entries[i].delayCs = cs;
  }
  entries.totalMs = emitted;
  return entries;
}

/* ---------------- Preview ---------------- */

function stopPreview() {
  if (pvTimer) { clearTimeout(pvTimer); pvTimer = null; }
}

function setActiveThumb(idx) {
  var thumbs = strip.querySelectorAll(".ig-thumb");
  thumbs.forEach(function (th, i) {
    th.classList.toggle("ig-thumb-on", i === idx);
  });
}

function scheduleNext() {
  if (!pvSchedule.length) return;
  var entry = pvSchedule[pvIndex];
  var wait = entry ? entry.delay : delayMs;
  pvTimer = setTimeout(function () {
    pvTimer = null;
    var nextIdx = pvIndex + 1;
    if (nextIdx >= pvSchedule.length) {
      if (loopMode === "once") {
        return;
      }
      nextIdx = 0;
    }
    pvIndex = nextIdx;
    drawCurrent();
    scheduleNext();
  }, wait);
}

function drawCurrent() {
  if (!pvSchedule.length || !pvDims) return;
  var entry = pvSchedule[pvIndex];
  if (!entry) return;
  var ctx = pvCanvas.getContext("2d");
  drawEntry(ctx, entry, pvDims);
  var showIdx = entry.kind === "still" ? entry.idx : entry.to;
  pvPos.textContent = (showIdx + 1) + " / " + images.length;
  setActiveThumb(showIdx);
}

function restartPreview(startIdx) {
  stopPreview();
  if (!images.length) { pvSchedule = []; return; }
  pvDims = computeDims();
  pvCanvas.width = pvDims.outW;
  pvCanvas.height = pvDims.outH;
  pvSchedule = buildSchedule();
  pvIndex = 0;
  if (typeof startIdx === "number") {
    for (var i = 0; i < pvSchedule.length; i++) {
      if (pvSchedule[i].kind === "still" && pvSchedule[i].idx === startIdx) { pvIndex = i; break; }
    }
  }
  updatePvNote();
  drawCurrent();
  if (pvSchedule.length > 1) scheduleNext();
  else if (loopMode !== "once" && pvSchedule.length === 1) scheduleNext();
}

function updatePvNote() {
  if (!images.length) { pvNote.textContent = "—"; return; }
  var sched = buildSchedule();
  var total = sched.totalMs || 0;
  pvNote.textContent = images.length + " images · " + delayMs + " ms each · " +
    fmtSeconds(total) + " s loop · " + (loopMode === "forever" ? "loops forever" : "plays once");
}

/* ---------------- Estimate ---------------- */

function updateEstimate() {
  if (images.length < 2) {
    estimateEl.textContent = "Add at least 2 images to make a GIF.";
    createBtn.disabled = true;
    createBtn.title = "Add at least 2 images";
    return;
  }
  createBtn.disabled = false;
  createBtn.title = "";
  var dims = computeDims();
  var sched = buildSchedule();
  var totalMs = sched.totalMs || 0;
  estimateEl.innerHTML = "";
  var text = document.createTextNode("Estimated output: " + dims.outW + " px wide · " + sched.length + " frames · ~" + fmtSeconds(totalMs) + " s loop · ");
  estimateEl.appendChild(text);
  var b = document.createElement("b");
  b.textContent = "Runs 100% in your browser — nothing is uploaded.";
  estimateEl.appendChild(b);
}

/* ---------------- Queue rendering ---------------- */

function renderQueue() {
  countEl.textContent = images.length + " loaded — the GIF plays them in this order";
  grid.innerHTML = "";
  images.forEach(function (item, idx) {
    var cell = document.createElement("div");
    cell.className = "ig-cell";
    cell.setAttribute("data-index", String(idx));

    var wrap = document.createElement("div");
    wrap.className = "ig-imgwrap";
    wrap.draggable = true;
    wrap.setAttribute("data-index", String(idx));

    var img = document.createElement("img");
    img.src = item.url;
    img.alt = "Image " + (idx + 1) + " — " + item.name;
    wrap.appendChild(img);

    var num = document.createElement("span");
    num.className = "ig-num";
    num.textContent = String(idx + 1);
    wrap.appendChild(num);

    var del = document.createElement("button");
    del.type = "button";
    del.className = "ig-del";
    del.textContent = "×";
    del.setAttribute("aria-label", "Remove image " + (idx + 1));
    del.addEventListener("click", function (e) {
      e.stopPropagation();
      removeImage(idx);
    });
    wrap.appendChild(del);

    wrap.addEventListener("dragstart", function (e) {
      dragIndex = idx;
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", String(idx)); } catch (err) {}
      }
    });
    wrap.addEventListener("dragend", function () {
      dragIndex = null;
      grid.querySelectorAll(".ig-dragover").forEach(function (el) { el.classList.remove("ig-dragover"); });
    });

    cell.appendChild(wrap);

    var meta = document.createElement("div");
    meta.className = "ig-meta";
    var name = document.createElement("span");
    name.className = "ig-name";
    name.textContent = item.name;
    var dim = document.createElement("span");
    dim.className = "ig-dim";
    dim.textContent = item.w + " × " + item.h;
    meta.appendChild(name);
    meta.appendChild(dim);
    cell.appendChild(meta);

    cell.addEventListener("dragover", function (e) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      cell.classList.add("ig-dragover");
    });
    cell.addEventListener("dragleave", function () { cell.classList.remove("ig-dragover"); });
    cell.addEventListener("drop", function (e) {
      e.preventDefault();
      cell.classList.remove("ig-dragover");
      if (dragIndex === null || dragIndex === idx) return;
      var moved = images.splice(dragIndex, 1)[0];
      images.splice(idx, 0, moved);
      dragIndex = null;
      renderQueue();
      restartPreview();
      updateEstimate();
    });

    grid.appendChild(cell);
  });

  var add = document.createElement("div");
  add.className = "ig-add";
  add.setAttribute("role", "button");
  add.setAttribute("tabindex", "0");
  add.setAttribute("aria-label", "Add more images");
  var plus = document.createElement("span");
  plus.className = "ig-plus";
  plus.textContent = "+";
  var addLabel = document.createElement("span");
  addLabel.textContent = "ADD MORE";
  add.appendChild(plus);
  add.appendChild(addLabel);
  add.addEventListener("click", function () { fileInput.click(); });
  add.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
  });
  add.addEventListener("dragover", function (e) {
    e.preventDefault();
    add.classList.add("ig-dragover");
  });
  add.addEventListener("dragleave", function () { add.classList.remove("ig-dragover"); });
  add.addEventListener("drop", function (e) {
    e.preventDefault();
    add.classList.remove("ig-dragover");
    if (dragIndex === null) return;
    var moved = images.splice(dragIndex, 1)[0];
    images.push(moved);
    dragIndex = null;
    renderQueue();
    restartPreview();
    updateEstimate();
  });
  grid.appendChild(add);

  strip.innerHTML = "";
  images.forEach(function (item, idx) {
    var th = document.createElement("button");
    th.type = "button";
    th.className = "ig-thumb";
    var timg = document.createElement("img");
    timg.src = item.url;
    timg.alt = "Slideshow frame " + (idx + 1);
    th.appendChild(timg);
    var tn = document.createElement("span");
    tn.className = "ig-tn";
    tn.textContent = String(idx + 1);
    th.appendChild(tn);
    th.addEventListener("click", function () { restartPreview(idx); });
    strip.appendChild(th);
  });
}

function removeImage(idx) {
  var item = images[idx];
  if (item && item.url) URL.revokeObjectURL(item.url);
  images.splice(idx, 1);
  if (!images.length) {
    workspace.hidden = true;
    stopPreview();
  } else {
    renderQueue();
    restartPreview();
  }
  updateEstimate();
}

/* ---------------- Loading ---------------- */

function isSupported(file) {
  var t = (file.type || "").toLowerCase();
  if (t === "image/png" || t === "image/jpeg" || t === "image/webp") return true;
  return /\.(png|jpe?g|webp)$/i.test(file.name || "");
}

function loadOne(file) {
  return new Promise(function (resolve) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      resolve({ file: file, name: file.name || "image", url: url, img: img, w: img.naturalWidth || img.width, h: img.naturalHeight || img.height });
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

async function addFiles(fileList) {
  showError("");
  var files = Array.prototype.slice.call(fileList || []);
  if (!files.length) return;
  var supported = files.filter(isSupported);
  var skipped = files.length - supported.length;
  var loaded = 0;
  for (var i = 0; i < supported.length; i++) {
    var item = await loadOne(supported[i]);
    if (item) { images.push(item); loaded++; }
    else skipped++;
  }
  if (skipped > 0) {
    showError(skipped + " file" + (skipped === 1 ? " was" : "s were") + " skipped — only PNG, JPG or WebP images that your browser can read are added.");
  }
  if (!loaded && !images.length) return;
  if (images.length) {
    workspace.hidden = false;
    renderQueue();
    restartPreview();
    updateEstimate();
  }
}

dropzone.addEventListener("click", function () { fileInput.click(); });
dropzone.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
["dragenter", "dragover"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add("ig-dragging"); });
});
["dragleave", "drop"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.remove("ig-dragging"); });
});
dropzone.addEventListener("drop", function (e) {
  var files = e.dataTransfer && e.dataTransfer.files;
  if (files && files.length) addFiles(files);
});
fileInput.addEventListener("change", function () {
  if (fileInput.files && fileInput.files.length) addFiles(fileInput.files);
  fileInput.value = "";
});

/* ---------------- Delay controls ---------------- */

function syncDelayChips() {
  document.querySelectorAll(".ig-delay-chip").forEach(function (chip) {
    var on = Number(chip.getAttribute("data-ms")) === delayMs;
    chip.classList.toggle("ig-chip-on", on);
  });
}

function setDelay(ms, source) {
  delayMs = ms;
  if (source !== "range") delayRange.value = String(Math.min(3000, Math.max(100, ms)));
  if (source !== "num") delayNum.value = String(ms);
  syncDelayChips();
  updateEstimate();
  restartPreview();
}

delayRange.addEventListener("input", function () {
  setDelay(Number(delayRange.value) || 500, "range");
});
delayNum.addEventListener("change", function () {
  var v = Number(delayNum.value);
  if (isNaN(v)) { delayNum.value = String(delayMs); return; }
  v = Math.max(100, Math.min(10000, v));
  delayNum.value = String(v);
  delayRange.value = String(Math.min(3000, v));
  delayMs = v;
  syncDelayChips();
  updateEstimate();
  restartPreview();
});
document.querySelectorAll(".ig-delay-chip").forEach(function (chip) {
  chip.addEventListener("click", function () {
    setDelay(Number(chip.getAttribute("data-ms")) || 500);
  });
});

/* ---------------- Chips ---------------- */

function wireChips(selector, fn) {
  var chips = Array.prototype.slice.call(document.querySelectorAll(selector));
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      chips.forEach(function (c) {
        c.classList.toggle("ig-chip-on", c === chip);
        c.setAttribute("aria-checked", String(c === chip));
      });
      fn(chip);
    });
  });
}
wireChips(".ig-w", function (chip) { widthChoice = chip.getAttribute("data-w"); updateEstimate(); restartPreview(); });
wireChips(".ig-tr", function (chip) { transition = chip.getAttribute("data-tr"); updateEstimate(); restartPreview(); });
wireChips(".ig-loop", function (chip) { loopMode = chip.getAttribute("data-loop"); updateEstimate(); restartPreview(); });

/* ---------------- Create GIF ---------------- */

createBtn.addEventListener("click", async function () {
  if (creating || images.length < 2) return;
  showError("");
  creating = true;
  createBtn.disabled = true;
  resultWrap.hidden = true;
  progressWrap.hidden = false;
  progressBar.style.width = "0%";

  var dims = computeDims();
  var schedule = buildSchedule();
  var totalMs = schedule.totalMs || 0;

  var canvas = document.createElement("canvas");
  canvas.width = dims.outW;
  canvas.height = dims.outH;
  var ctx = canvas.getContext("2d", { willReadFrequently: true });

  try {
    var mod = await import(GIFENC_URL);
    var gif = mod.GIFEncoder();
    progressText.textContent = "Stitching frame 0 / " + schedule.length;
    for (var k = 0; k < schedule.length; k++) {
      var entry = schedule[k];
      drawEntry(ctx, entry, dims);
      var imageData = ctx.getImageData(0, 0, dims.outW, dims.outH);
      var data = imageData.data;
      var hasTransparency = false;
      for (var p = 3; p < data.length; p += 4) {
        if (data[p] < 255) { hasTransparency = true; break; }
      }
      var palette, index, opts;
      if (hasTransparency) {
        palette = mod.quantize(data, 256, { format: "rgba4444", oneBitAlpha: true });
        index = mod.applyPalette(data, palette, "rgba4444");
        var tIdx = -1;
        for (var ci = 0; ci < palette.length; ci++) {
          var c = palette[ci];
          if (c && c.length > 3 && c[3] === 0) { tIdx = ci; break; }
        }
        opts = {
          palette: palette,
          delay: entry.delayCs * 10,
          first: k === 0,
          repeat: k === 0 ? (loopMode === "forever" ? 0 : 1) : undefined,
          transparent: tIdx >= 0,
          transparentIndex: Math.max(0, tIdx),
          dispose: 2
        };
      } else {
        palette = mod.quantize(data, 256, { format: "rgb565" });
        index = mod.applyPalette(data, palette, "rgb565");
        opts = {
          palette: palette,
          delay: entry.delayCs * 10,
          first: k === 0,
          repeat: k === 0 ? (loopMode === "forever" ? 0 : 1) : undefined
        };
      }
      gif.writeFrame(index, dims.outW, dims.outH, opts);
      progressText.textContent = "Stitching frame " + (k + 1) + " / " + schedule.length;
      progressBar.style.width = Math.round(((k + 1) / schedule.length) * 100) + "%";
      if (k % 4 === 3) await yieldToUI();
    }
    gif.finish();
    var blob = new Blob([gif.bytes()], { type: "image/gif" });
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultBlob = blob;
    resultUrl = URL.createObjectURL(blob);
    resultLabel.textContent = "YOUR GIF — " + dims.outW + "×" + dims.outH + " · " + schedule.length + " frames · " + fmtSeconds(totalMs) + "s · " + fmtSize(blob.size);
    resultImg.src = resultUrl;
    resultWrap.hidden = false;
    progressText.textContent = "Done — " + schedule.length + " frames.";
  } catch (e) {
    progressWrap.hidden = true;
    showError("Making the GIF failed: " + (e && e.message ? e.message : e) + " Try fewer or smaller images.");
  }
  creating = false;
  createBtn.disabled = images.length < 2;
});

downloadBtn.addEventListener("click", function () {
  if (!resultUrl) return;
  var a = document.createElement("a");
  a.href = resultUrl;
  a.download = "images-to-gif.gif";
  document.body.appendChild(a);
  a.click();
  a.remove();
});

/* Init */
updateEstimate();
syncDelayChips();
