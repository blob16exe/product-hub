/* GIF Frame Extractor — pull every frame out of a GIF as PNG/JPG,
 * 100% in the browser. Parsing uses gifuct-js from the same jsDelivr CDN
 * the SnipGIF and GIF Tools pages use; ZIP packing uses JSZip (global
 * script tag). No uploads: the file is decoded and re-encoded locally. */
"use strict";

var GIFUCT_URL = "https://cdn.jsdelivr.net/npm/gifuct-js@2.1.2/+esm";
var MAX_FRAMES = 600;      // safety cap: extract at most this many frames
var GRID_LIMIT = 60;       // grid previews at most this many selected frames

var dropzone = document.getElementById("gx-drop");
var fileInput = document.getElementById("gx-file-input");
var fileInfo = document.getElementById("gx-fileinfo");
var thumb = document.getElementById("gx-thumb");
var fnameEl = document.getElementById("gx-fname");
var fstatsEl = document.getElementById("gx-fstats");
var capNote = document.getElementById("gx-cap-note");
var changeBtn = document.getElementById("gx-change");
var errorBox = document.getElementById("gx-error");
var workspace = document.getElementById("gx-workspace");
var progressWrap = document.getElementById("gx-progress-wrap");
var progressText = document.getElementById("gx-progress-text");
var progressBar = document.getElementById("gx-progress-bar");
var grid = document.getElementById("gx-grid");
var framesNote = document.getElementById("gx-frames-note");
var downloadAllBtn = document.getElementById("gx-download-all");
var dlNote = document.getElementById("gx-dl-note");
var prefixInput = document.getElementById("gx-prefix");
var namepatEl = document.getElementById("gx-namepat");

var state = {
  fileName: "",
  baseName: "image",
  frames: null,        // [{ imageData, delayMs }] full-frame, composited
  totalInFile: 0,      // frames present in the file (before the cap)
  capped: false,
  width: 0,
  height: 0,
  format: "png",
  step: 1,
  busy: false
};

function yieldToUI() { return new Promise(function (r) { setTimeout(r, 0); }); }

function fmtSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function showError(msg) {
  errorBox.hidden = !msg;
  errorBox.textContent = msg || "";
}

function setProgress(text, pct) {
  if (text == null) { progressWrap.hidden = true; return; }
  progressWrap.hidden = false;
  progressText.textContent = text;
  progressBar.style.width = (pct || 0) + "%";
}

function padNum(n) {
  var digits = Math.max(3, String(state.frames ? state.frames.length : 0).length);
  var s = String(n);
  while (s.length < digits) s = "0" + s;
  return s;
}

function cleanPrefix() {
  var p = (prefixInput.value || "frame").trim().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-");
  return p || "frame";
}

function frameFileName(index) {
  return cleanPrefix() + "-" + padNum(index + 1) + "." + state.format;
}

function selectedIndices() {
  var out = [];
  if (!state.frames) return out;
  for (var i = 0; i < state.frames.length; i += state.step) out.push(i);
  return out;
}

/* ---------------- loading ---------------- */

async function handleFile(file) {
  if (state.busy) return;
  if (!file) return;
  if (!/\.gif$/i.test(file.name) && file.type !== "image/gif") {
    showError("That file is not a GIF. Drop an animated (or single-frame) GIF.");
    return;
  }
  showError("");
  state.busy = true;
  workspace.hidden = true;
  fileInfo.hidden = true;
  setProgress("Decoding " + file.name + "…", 5);
  try {
    var buf = await file.arrayBuffer();
    var frames = await extractGif(buf, function (done, total) {
      setProgress("Decoding… frame " + done + " / " + total, Math.round(5 + 85 * done / total));
    });
    state.fileName = file.name;
    state.baseName = file.name.replace(/\.gif$/i, "") || "image";
    state.frames = frames.list;
    state.totalInFile = frames.totalInFile;
    state.capped = frames.capped;
    state.width = frames.width;
    state.height = frames.height;

    // Info bar: thumbnail = first composited frame.
    var c = document.createElement("canvas");
    c.width = state.width; c.height = state.height;
    c.getContext("2d").putImageData(state.frames[0].imageData, 0, 0);
    thumb.src = c.toDataURL("image/png");
    fnameEl.textContent = file.name;
    var delays = state.frames.map(function (f) { return f.delayMs; });
    var avgDelay = Math.round(delays.reduce(function (a, b) { return a + b; }, 0) / delays.length);
    var totalSec = (delays.reduce(function (a, b) { return a + b; }, 0) / 1000).toFixed(1);
    fstatsEl.innerHTML = "";
    var b = document.createElement("b");
    b.textContent = state.frames.length + (state.frames.length === 1 ? " frame" : " frames");
    fstatsEl.appendChild(b);
    fstatsEl.appendChild(document.createTextNode(
      " · " + state.width + " × " + state.height + " · " + fmtSize(file.size) +
      " · " + avgDelay + " ms per frame · " + totalSec + " s total"));
    if (state.capped) {
      capNote.hidden = false;
      capNote.textContent = "This GIF has " + state.totalInFile + " frames — for safety only the first " +
        MAX_FRAMES + " were extracted.";
    } else {
      capNote.hidden = true;
      capNote.textContent = "";
    }
    fileInfo.hidden = false;
    workspace.hidden = false;
    setProgress(null);
    renderGrid();
  } catch (e) {
    setProgress(null);
    showError("That GIF could not be decoded in this browser: " + (e && e.message ? e.message : e));
  } finally {
    state.busy = false;
  }
}

/* Frame extraction: same compositing walk as GIF Tools / SnipGIF — GIF
 * frames can be partial patches with disposal modes, so each frame is
 * drawn onto a full-size canvas and snapshotted. Extraction stops at
 * MAX_FRAMES frames; the caller is told when the cap bit. */
async function extractGif(buf, onProgress) {
  var mod = await import(GIFUCT_URL);
  var gif = mod.parseGIF(buf);
  var raw = mod.decompressFrames(gif, true);
  if (!raw.length) throw new Error("No frames found in this GIF.");
  var totalInFile = raw.length;
  var capped = totalInFile > MAX_FRAMES;
  if (capped) raw = raw.slice(0, MAX_FRAMES);
  var w = 0, h = 0;
  raw.forEach(function (f) {
    w = Math.max(w, f.dims.left + f.dims.width);
    h = Math.max(h, f.dims.top + f.dims.height);
  });
  var canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  var ctx = canvas.getContext("2d", { willReadFrequently: true });
  var patch = document.createElement("canvas");
  var pctx = patch.getContext("2d", { willReadFrequently: true });
  var frames = [];
  var snapshot = null;
  for (var i = 0; i < raw.length; i++) {
    var f = raw[i];
    if (f.disposalType === 3) {
      snapshot = ctx.getImageData(0, 0, w, h);
    }
    patch.width = f.dims.width; patch.height = f.dims.height;
    var pd = pctx.createImageData(f.dims.width, f.dims.height);
    pd.data.set(f.patch);
    pctx.putImageData(pd, 0, 0);
    ctx.drawImage(patch, f.dims.left, f.dims.top);
    frames.push({
      imageData: ctx.getImageData(0, 0, w, h),
      delayMs: f.delay || 100
    });
    if (f.disposalType === 2) {
      ctx.clearRect(f.dims.left, f.dims.top, f.dims.width, f.dims.height);
    } else if (f.disposalType === 3 && snapshot) {
      ctx.putImageData(snapshot, 0, 0);
    }
    if (onProgress && i % 12 === 11) { onProgress(i + 1, raw.length); await yieldToUI(); }
  }
  if (onProgress) onProgress(raw.length, raw.length);
  return { list: frames, totalInFile: totalInFile, capped: capped, width: w, height: h };
}

/* ---------------- encoding / download ---------------- */

function encodeFrame(index) {
  var f = state.frames[index];
  var c = document.createElement("canvas");
  c.width = state.width; c.height = state.height;
  c.getContext("2d").putImageData(f.imageData, 0, 0);
  return new Promise(function (resolve, reject) {
    if (state.format === "jpg") {
      c.toBlob(function (b) { b ? resolve(b) : reject(new Error("JPG encode failed")); }, "image/jpeg", 0.92);
    } else {
      c.toBlob(function (b) { b ? resolve(b) : reject(new Error("PNG encode failed")); }, "image/png");
    }
  });
}

function saveBlob(blob, name) {
  var url = URL.createObjectURL(blob);
  var a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
}

async function downloadOne(index) {
  try {
    var blob = await encodeFrame(index);
    saveBlob(blob, frameFileName(index));
  } catch (e) {
    showError("That frame could not be encoded: " + (e && e.message ? e.message : e));
  }
}

async function downloadAll() {
  if (state.busy || !state.frames) return;
  if (!window.JSZip) {
    showError("The ZIP library did not load (network hiccup) — reload the page and try again. Single frames above still download fine.");
    return;
  }
  state.busy = true;
  downloadAllBtn.disabled = true;
  var idx = selectedIndices();
  try {
    var zip = new JSZip();
    for (var k = 0; k < idx.length; k++) {
      var blob = await encodeFrame(idx[k]);
      zip.file(frameFileName(idx[k]), blob);
      if (k % 6 === 5) {
        setProgress("Packing frames… " + (k + 1) + " / " + idx.length, Math.round(70 * (k + 1) / idx.length));
        await yieldToUI();
      }
    }
    setProgress("Zipping…", 80);
    var out = await zip.generateAsync({ type: "blob" }, function (meta) {
      setProgress("Zipping… " + Math.round(meta.percent) + "%", 70 + Math.round(0.3 * meta.percent));
    });
    setProgress(null);
    saveBlob(out, state.baseName + "-frames.zip");
  } catch (e) {
    setProgress(null);
    showError("The ZIP could not be built: " + (e && e.message ? e.message : e));
  } finally {
    state.busy = false;
    downloadAllBtn.disabled = false;
  }
}

/* ---------------- grid ---------------- */

function renderGrid() {
  var idx = selectedIndices();
  var shown = idx.slice(0, GRID_LIMIT);
  grid.innerHTML = "";
  shown.forEach(function (frameIndex) {
    var cell = document.createElement("div");
    cell.className = "gx-fcell";
    var c = document.createElement("canvas");
    c.width = state.width; c.height = state.height;
    c.getContext("2d").putImageData(state.frames[frameIndex].imageData, 0, 0);
    c.setAttribute("role", "img");
    c.setAttribute("aria-label", "Frame " + (frameIndex + 1));
    cell.appendChild(c);
    var meta = document.createElement("div");
    meta.className = "gx-fmeta";
    var no = document.createElement("span");
    no.className = "gx-fno";
    no.textContent = "FRAME " + padNum(frameIndex + 1);
    var dim = document.createElement("span");
    dim.className = "gx-fdim";
    dim.textContent = state.width + " × " + state.height;
    var dl = document.createElement("button");
    dl.type = "button";
    dl.className = "gx-fdl";
    dl.textContent = "↓ " + state.format.toUpperCase();
    dl.addEventListener("click", function () { downloadOne(frameIndex); });
    meta.appendChild(no);
    meta.appendChild(dim);
    meta.appendChild(dl);
    cell.appendChild(meta);
    grid.appendChild(cell);
  });
  framesNote.textContent = idx.length > shown.length
    ? "showing " + shown.length + " of " + idx.length + " selected — the ZIP below contains all " + idx.length
    : idx.length + (idx.length === 1 ? " frame" : " frames") + " selected — every one is in the ZIP below";
  downloadAllBtn.textContent = "Download all " + idx.length + " frames (ZIP)";
  dlNote.textContent = idx.length + " " + state.format.toUpperCase() + (idx.length === 1 ? "" : "s") +
    " at full " + state.width + " × " + state.height + " · zipped right here in your browser";
  namepatEl.textContent = frameFileName(0) + "…";
}

/* ---------------- wiring ---------------- */

function wireChips(selector, attr, apply) {
  var chips = Array.prototype.slice.call(document.querySelectorAll(selector));
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      chips.forEach(function (c) { c.classList.remove("gx-chip-on"); c.setAttribute("aria-checked", "false"); });
      chip.classList.add("gx-chip-on");
      chip.setAttribute("aria-checked", "true");
      apply(chip.getAttribute(attr));
      if (state.frames) renderGrid();
    });
  });
}
wireChips(".gx-fmt", "data-fmt", function (v) { state.format = v; });
wireChips(".gx-step", "data-step", function (v) { state.step = parseInt(v, 10) || 1; });
prefixInput.addEventListener("input", function () { if (state.frames) renderGrid(); });

downloadAllBtn.addEventListener("click", downloadAll);
changeBtn.addEventListener("click", function () { fileInput.click(); });

dropzone.addEventListener("click", function () { fileInput.click(); });
dropzone.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
fileInput.addEventListener("change", function () {
  if (fileInput.files && fileInput.files[0]) handleFile(fileInput.files[0]);
  fileInput.value = "";
});
["dragenter", "dragover"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) {
    e.preventDefault();
    dropzone.classList.add("gx-dragging");
  });
});
["dragleave", "drop"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) {
    e.preventDefault();
    dropzone.classList.remove("gx-dragging");
  });
});
dropzone.addEventListener("drop", function (e) {
  var files = e.dataTransfer && e.dataTransfer.files;
  if (files && files[0]) handleFile(files[0]);
});
document.addEventListener("dragover", function (e) { e.preventDefault(); });
document.addEventListener("drop", function (e) { e.preventDefault(); });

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

function gxChain(btnId, key, url, label) {
  var btn = document.getElementById(btnId);
  if (!btn) return;
  btn.addEventListener("click", async function () {
    if (!state.frames || !state.frames.length) return;
    var st = document.getElementById("gx-chain-status");
    if (st) st.textContent = "Sending frame 1 to " + label + "...";
    try {
      var blob = await encodeFrame(0);
      await chainHandoff(blob, frameFileName(0), key);
      window.location.href = url;
    } catch (e) {
      if (st) st.textContent = "Handoff failed — download frame 1 and drop it into " + label + " instead.";
    }
  });
}
gxChain("gx-chain-sg", "snipgif-incoming", "/snipgif/", "SnipGIF");
gxChain("gx-chain-mm", "meme-maker-incoming", "/meme-maker/", "Meme Maker");
