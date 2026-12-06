/* GIF Tools — resize, speed, reverse and compress for a single GIF,
 * 100% in the browser. Parsing uses gifuct-js and encoding uses gifenc,
 * both from the same jsDelivr CDN the SnipGIF and Video to GIF pages use.
 * No uploads: the file is decoded, transformed and re-encoded locally. */
"use strict";

var GIFUCT_URL = "https://cdn.jsdelivr.net/npm/gifuct-js@2.1.2/+esm";
var GIFENC_URL = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/+esm";
var MIN_DELAY_MS = 20;

var dropzone = document.getElementById("gt-drop");
var fileInput = document.getElementById("gt-file-input");
var fileInfo = document.getElementById("gt-fileinfo");
var errorBox = document.getElementById("gt-error");
var workspace = document.getElementById("gt-workspace");
var applyBtn = document.getElementById("gt-apply");
var progressWrap = document.getElementById("gt-progress-wrap");
var progressText = document.getElementById("gt-progress-text");
var progressBar = document.getElementById("gt-progress-bar");
var stepLog = document.getElementById("gt-steplog");
var beforeLabel = document.getElementById("gt-before-label");
var beforeImg = document.getElementById("gt-before-img");
var afterWrap = document.getElementById("gt-after-wrap");
var afterLabel = document.getElementById("gt-after-label");
var afterImg = document.getElementById("gt-after-img");
var downloadBtn = document.getElementById("gt-download");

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

function gtChain(btnId, key, url, label) {
  var btn = document.getElementById(btnId);
  if (!btn) return;
  btn.addEventListener("click", async function () {
    if (!state.resultBlob) return;
    var st = document.getElementById("gt-chain-status");
    if (st) st.textContent = "Sending to " + label + "...";
    try {
      await chainHandoff(state.resultBlob, state.resultName, key);
      window.location.href = url;
    } catch (e) {
      if (st) st.textContent = "Handoff failed — download the GIF and drop it into " + label + " instead.";
    }
  });
}
gtChain("gt-chain-mm", "meme-maker-incoming", "/meme-maker/", "Meme Maker");
gtChain("gt-chain-sg", "snipgif-incoming", "/snipgif/", "SnipGIF");

var resizeResult = document.getElementById("gt-resize-result");
var resizeSlider = document.getElementById("gt-scale");
var resizeVal = document.getElementById("gt-scale-val");
var speedResult = document.getElementById("gt-speed-result");
var reverseResult = document.getElementById("gt-reverse-result");
var compressResult = document.getElementById("gt-compress-result");
var customMbInput = document.getElementById("gt-custom-mb");

var state = {
  fileName: "",
  baseName: "image",
  fileSize: 0,
  fileUrl: "",
  frames: null,          // [{ imageData, delayMs }] full-frame, composited
  width: 0,
  height: 0,
  hasTransparency: false,
  tab: "resize",
  resizeWidth: 0,        // 0 = original
  speedFactor: 2,
  reverseMode: "reverse",
  compressTarget: 512 * 1024,
  compressTargetLabel: "≤ 512 KB",
  busy: false,
  resultBlob: null,
  resultUrl: "",
  resultName: ""
};

function showError(msg) {
  errorBox.hidden = !msg;
  errorBox.textContent = msg || "";
}

function fmtSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return bytes + " B";
}

function fmtDur(ms) {
  return (ms / 1000).toFixed(1) + "s";
}

function totalDuration(frames) {
  var t = 0;
  frames.forEach(function (f) { t += f.delayMs; });
  return t;
}

function yieldToUI() {
  return new Promise(function (r) { setTimeout(r, 0); });
}

/* ---------------- File loading ---------------- */

dropzone.addEventListener("click", function () { fileInput.click(); });
dropzone.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
["dragenter", "dragover"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add("gt-dragging"); });
});
["dragleave", "drop"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.remove("gt-dragging"); });
});
dropzone.addEventListener("drop", function (e) {
  var files = e.dataTransfer && e.dataTransfer.files;
  if (files && files.length) loadFile(files[0]);
});
fileInput.addEventListener("change", function () {
  if (fileInput.files && fileInput.files.length) loadFile(fileInput.files[0]);
  fileInput.value = "";
});

function looksLikeGif(buf, file) {
  var b = new Uint8Array(buf.slice(0, 4));
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return true; // GIF8
  return (file.type === "image/gif") || /\.gif$/i.test(file.name || "");
}

async function loadFile(file) {
  if (state.busy) return;
  showError("");
  var buf;
  try {
    buf = await file.arrayBuffer();
  } catch (e) {
    showError("That file could not be read: " + (e && e.message ? e.message : e));
    return;
  }
  if (!looksLikeGif(buf, file)) {
    showError("That does not look like a GIF. These tools work on one animated (or still) GIF — for images and video, SnipGIF and Video to GIF are up top.");
    return;
  }
  state.fileName = file.name;
  state.fileBlob = file;
  state.baseName = (file.name.replace(/\.[^.]+$/, "") || "image").replace(/[^a-z0-9-_]+/gi, "-");
  state.fileSize = file.size;
  fileInfo.hidden = false;
  fileInfo.textContent = file.name + " — reading frames...";
  workspace.hidden = true;
  try {
    var frames = await extractGif(buf);
    state.frames = frames;
    state.width = frames[0].imageData.width;
    state.height = frames[0].imageData.height;
    state.hasTransparency = detectTransparency(frames);
    state.resultBlob = null;
    if (state.resultUrl) { URL.revokeObjectURL(state.resultUrl); state.resultUrl = ""; }
    if (state.fileUrl) URL.revokeObjectURL(state.fileUrl);
    state.fileUrl = URL.createObjectURL(file);
    beforeImg.src = state.fileUrl;
    beforeLabel.textContent = "BEFORE — " + state.width + "×" + state.height + " · " +
      frames.length + (frames.length === 1 ? " FRAME" : " FRAMES") + " · " + fmtSize(state.fileSize);
    fileInfo.textContent = file.name + " — " + state.width + "×" + state.height + " · " +
      frames.length + (frames.length === 1 ? " frame" : " frames") + " · " +
      fmtDur(totalDuration(frames)) + " · " + fmtSize(state.fileSize);
    afterWrap.hidden = true;
    downloadBtn.hidden = true;
    stepLog.hidden = true;
    stepLog.textContent = "";
    progressWrap.hidden = true;
    workspace.hidden = false;
    initResizeControls();
    updateSpeedResult();
    updateReverseResult();
    updateCompressResult();
  } catch (e) {
    fileInfo.hidden = true;
    showError("That GIF could not be decoded in this browser: " + (e && e.message ? e.message : e));
  }
}

/* Frame extraction: same compositing walk as SnipGIF — GIF frames can be
 * partial patches with disposal modes, so each frame is drawn onto a
 * full-size canvas and snapshotted. Delays are clamped to 20 ms, the same
 * floor SnipGIF uses. */
async function extractGif(buf) {
  var mod = await import(GIFUCT_URL);
  var gif = mod.parseGIF(buf);
  var raw = mod.decompressFrames(gif, true);
  if (!raw.length) throw new Error("No frames found in this GIF.");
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
      delayMs: Math.max(MIN_DELAY_MS, f.delay || 100)
    });
    if (f.disposalType === 2) {
      ctx.clearRect(f.dims.left, f.dims.top, f.dims.width, f.dims.height);
    } else if (f.disposalType === 3 && snapshot) {
      ctx.putImageData(snapshot, 0, 0);
    }
    if (i % 12 === 11) await yieldToUI();
  }
  return frames;
}

function detectTransparency(frames) {
  for (var i = 0; i < frames.length; i++) {
    var d = frames[i].imageData.data;
    for (var p = 3; p < d.length; p += 4) {
      if (d[p] < 255) return true;
    }
  }
  return false;
}

/* ---------------- Encoding ---------------- */

/* Re-encode composited frames with gifenc. When the source has
 * transparency, alpha is snapped at 128 first (GIF alpha is 1-bit) and
 * the palette is built in rgba4444, exactly like SnipGIF's GIF export;
 * opaque GIFs quantize in rgb888. `colors` caps the palette size. */
async function encodeFrames(frames, w, h, colors, statusPrefix) {
  var mod = await import(GIFENC_URL);
  var gif = mod.GIFEncoder();
  var fmt = state.hasTransparency ? "rgba4444" : "rgb888";
  for (var i = 0; i < frames.length; i++) {
    var src = frames[i].imageData.data;
    var rgba = src;
    if (state.hasTransparency) {
      rgba = new Uint8Array(src.length);
      for (var p = 0; p < src.length; p += 4) {
        if (src[p + 3] >= 128) {
          rgba[p] = src[p]; rgba[p + 1] = src[p + 1]; rgba[p + 2] = src[p + 2]; rgba[p + 3] = 255;
        }
      }
    }
    var palette = mod.quantize(rgba, colors, { format: fmt });
    var index = mod.applyPalette(rgba, palette, fmt);
    gif.writeFrame(index, w, h, {
      palette: palette,
      delay: frames[i].delayMs,
      transparent: state.hasTransparency,
      repeat: i === 0 ? 0 : undefined,
      first: i === 0
    });
    if (i % 4 === 3 || i === frames.length - 1) {
      progressText.textContent = statusPrefix + " frame " + (i + 1) + " / " + frames.length;
      progressBar.style.width = Math.round(((i + 1) / frames.length) * 100) + "%";
      await yieldToUI();
    }
  }
  gif.finish();
  return new Blob([gif.bytes()], { type: "image/gif" });
}

/* ---------------- Frame transforms ---------------- */

async function scaleFrames(frames, outW, outH) {
  var src = document.createElement("canvas");
  var sctx = src.getContext("2d");
  var dst = document.createElement("canvas");
  dst.width = outW; dst.height = outH;
  var dctx = dst.getContext("2d", { willReadFrequently: true });
  var out = [];
  for (var i = 0; i < frames.length; i++) {
    src.width = frames[i].imageData.width;
    src.height = frames[i].imageData.height;
    sctx.putImageData(frames[i].imageData, 0, 0);
    dctx.clearRect(0, 0, outW, outH);
    dctx.drawImage(src, 0, 0, outW, outH);
    out.push({ imageData: dctx.getImageData(0, 0, outW, outH), delayMs: frames[i].delayMs });
    if (i % 12 === 11) await yieldToUI();
  }
  return out;
}

function dropEverySecond(frames) {
  var out = [];
  for (var i = 0; i < frames.length; i += 2) {
    var d = frames[i].delayMs + (frames[i + 1] ? frames[i + 1].delayMs : 0);
    out.push({ imageData: frames[i].imageData, delayMs: d });
  }
  return out;
}

function speedFrames(frames, factor) {
  if (factor < 1) {
    return frames.map(function (f) {
      return {
        imageData: f.imageData,
        delayMs: Math.min(655350, Math.max(MIN_DELAY_MS, Math.round(f.delayMs / factor)))
      };
    });
  }
  var out = [];
  var acc = 0, delayAcc = 0;
  frames.forEach(function (f) {
    acc += 1;
    delayAcc += f.delayMs;
    if (acc >= factor) {
      out.push({
        imageData: f.imageData,
        delayMs: Math.max(MIN_DELAY_MS, Math.round(delayAcc / factor))
      });
      acc = 0;
      delayAcc = 0;
    }
  });
  if (delayAcc > 0) {
    var tail = Math.round(delayAcc / factor);
    if (out.length) out[out.length - 1].delayMs += tail;
    else out.push({ imageData: frames[frames.length - 1].imageData, delayMs: Math.max(MIN_DELAY_MS, tail) });
  }
  return out;
}

function reverseFrames(frames, mode) {
  var rev = frames.slice().reverse();
  if (mode === "boomerang" && frames.length > 2) {
    return frames.concat(rev.slice(1, rev.length - 1));
  }
  return rev;
}

/* ---------------- Tabs ---------------- */

var TAB_META = {
  resize: { apply: "APPLY — RESIZE", panel: "gt-panel-resize" },
  speed: { apply: "APPLY — SPEED", panel: "gt-panel-speed" },
  reverse: { apply: "APPLY — REVERSE", panel: "gt-panel-reverse" },
  compress: { apply: "APPLY — COMPRESS", panel: "gt-panel-compress" }
};
var tabBtns = Array.prototype.slice.call(document.querySelectorAll(".gt-tab"));

function setTab(tab) {
  state.tab = tab;
  tabBtns.forEach(function (b) {
    var on = b.getAttribute("data-tab") === tab;
    b.classList.toggle("gt-tab-on", on);
    b.setAttribute("aria-selected", String(on));
  });
  Object.keys(TAB_META).forEach(function (k) {
    document.getElementById(TAB_META[k].panel).hidden = k !== tab;
  });
  applyBtn.textContent = TAB_META[tab].apply;
  if (tab !== "compress") { stepLog.hidden = true; }
  else if (stepLog.textContent) { stepLog.hidden = false; }
}
tabBtns.forEach(function (b) {
  b.addEventListener("click", function () { setTab(b.getAttribute("data-tab")); });
});

/* ---------------- Chip groups ---------------- */

function wireChips(selector, fn) {
  var chips = Array.prototype.slice.call(document.querySelectorAll(selector));
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      if (chip.disabled) return;
      chips.forEach(function (c) {
        c.classList.toggle("gt-chip-on", c === chip);
        c.setAttribute("aria-checked", String(c === chip));
      });
      fn(chip);
    });
  });
  return chips;
}

/* RESIZE */
var resizeChips = wireChips(".gt-rw", function (chip) {
  var v = chip.getAttribute("data-w");
  setResizeWidth(v === "orig" ? state.width : Number(v), chip);
});
function setResizeWidth(w, fromChip) {
  state.resizeWidth = Math.max(1, Math.min(w, state.width));
  var pct = Math.round((state.resizeWidth / state.width) * 100);
  resizeSlider.value = String(Math.max(10, pct));
  resizeVal.textContent = pct + "%";
  if (!fromChip) {
    resizeChips.forEach(function (c) {
      var v = c.getAttribute("data-w");
      var cw = v === "orig" ? state.width : Number(v);
      var on = cw === state.resizeWidth;
      c.classList.toggle("gt-chip-on", on);
      c.setAttribute("aria-checked", String(on));
    });
  }
  updateResizeResult();
}
function resizeOutDims() {
  var w = state.resizeWidth || state.width;
  var h = Math.max(1, Math.round(state.height * (w / state.width)));
  return { w: w, h: h };
}
function updateResizeResult() {
  if (!state.frames) return;
  var d = resizeOutDims();
  /* Estimate from the encoder's real behaviour, not the source file:
   * gifenc writes full frames (~0.25 bytes/pixel/frame on photographic
   * content), while source GIFs usually store delta frames — scaling the
   * source size by pixel ratio under-predicts several-fold. A range is
   * shown because motion decides where inside it a GIF lands. */
  var mid = state.frames.length * d.w * d.h * 0.25;
  resizeResult.textContent = d.w + "×" + d.h + " · SAME " + state.frames.length +
    (state.frames.length === 1 ? " FRAME" : " FRAMES") + " · EST. ~" +
    fmtSize(mid * 0.7) + "–" + fmtSize(mid * 1.5);
}
function initResizeControls() {
  resizeChips.forEach(function (c) {
    var v = c.getAttribute("data-w");
    c.disabled = v !== "orig" && Number(v) >= state.width;
    var on = v === "orig";
    c.classList.toggle("gt-chip-on", on);
    c.setAttribute("aria-checked", String(on));
  });
  state.resizeWidth = state.width;
  resizeSlider.value = "100";
  resizeVal.textContent = "100%";
  updateResizeResult();
}
resizeSlider.addEventListener("input", function () {
  if (!state.frames) return;
  var pct = Number(resizeSlider.value) || 100;
  setResizeWidth(Math.round(state.width * pct / 100), null);
});

/* SPEED */
wireChips(".gt-sp", function (chip) {
  state.speedFactor = parseFloat(chip.getAttribute("data-f")) || 2;
  updateSpeedResult();
});
function updateSpeedResult() {
  if (!state.frames) return;
  var out = speedFrames(state.frames, state.speedFactor);
  speedResult.textContent = fmtDur(totalDuration(state.frames)) + " → " + fmtDur(totalDuration(out)) +
    " · " + out.length + (out.length === 1 ? " FRAME" : " FRAMES");
}

/* REVERSE */
wireChips(".gt-rv", function (chip) {
  state.reverseMode = chip.getAttribute("data-mode");
  updateReverseResult();
});
function updateReverseResult() {
  if (!state.frames) return;
  var out = reverseFrames(state.frames, state.reverseMode);
  reverseResult.textContent = out.length + (out.length === 1 ? " FRAME" : " FRAMES") +
    (state.reverseMode === "boomerang" && state.frames.length > 2
      ? " (" + state.frames.length + " FORWARD + " + (state.frames.length - 2) + " BACK)"
      : " · SAME " + state.frames.length + ", BACKWARDS");
}

/* COMPRESS */
var TARGETS = {
  discord: { bytes: 10 * 1048576, label: "≤ 10 MB" },
  telegram: { bytes: 512 * 1024, label: "≤ 512 KB" },
  email: { bytes: 2 * 1048576, label: "≤ 2 MB" }
};
wireChips(".gt-ct", function (chip) {
  var k = chip.getAttribute("data-t");
  if (k === "custom") {
    var mb = parseFloat(customMbInput.value);
    state.compressTarget = isFinite(mb) && mb > 0 ? Math.round(mb * 1048576) : 1048576;
    state.compressTargetLabel = "≤ " + fmtSize(state.compressTarget);
  } else {
    state.compressTarget = TARGETS[k].bytes;
    state.compressTargetLabel = TARGETS[k].label;
  }
  updateCompressResult();
});
customMbInput.addEventListener("change", function () {
  var chip = document.querySelector('.gt-ct[data-t="custom"]');
  if (chip.classList.contains("gt-chip-on")) chip.click();
});
function updateCompressResult() {
  if (!state.frames) return;
  compressResult.textContent = "TARGET: " + state.compressTargetLabel + " · ORIGINAL: " + fmtSize(state.fileSize);
}

/* ---------------- Apply ---------------- */

function setResult(blob, suffix, afterText) {
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultBlob = blob;
  state.resultUrl = URL.createObjectURL(blob);
  state.resultName = state.baseName + suffix + ".gif";
  afterImg.src = state.resultUrl;
  afterLabel.textContent = afterText;
  afterWrap.hidden = false;
  downloadBtn.hidden = false;
  var cb = document.getElementById("gt-chainbar");
  if (cb) cb.hidden = false;
}

function beginWork(label) {
  state.busy = true;
  applyBtn.disabled = true;
  progressWrap.hidden = false;
  progressBar.style.width = "0%";
  progressText.textContent = label;
  afterWrap.hidden = true;
  downloadBtn.hidden = true;
}

function endWork() {
  state.busy = false;
  applyBtn.disabled = false;
}

applyBtn.addEventListener("click", async function () {
  if (state.busy || !state.frames) return;
  showError("");
  try {
    if (state.tab === "resize") await applyResize();
    else if (state.tab === "speed") await applySpeed();
    else if (state.tab === "reverse") await applyReverse();
    else if (state.tab === "compress") await applyCompress();
  } catch (e) {
    progressWrap.hidden = true;
    showError("That did not work: " + (e && e.message ? e.message : e));
  }
  endWork();
});

async function applyResize() {
  var d = resizeOutDims();
  beginWork("Resizing... frame 0 / " + state.frames.length);
  var frames = state.frames;
  if (d.w !== state.width || d.h !== state.height) {
    frames = await scaleFrames(state.frames, d.w, d.h);
  }
  var blob = await encodeFrames(frames, d.w, d.h, 256, "Encoding...");
  progressText.textContent = "Done — " + frames.length + " frames.";
  downloadBtn.textContent = "DOWNLOAD RESIZED GIF";
  setResult(blob, "-resized", "AFTER — " + d.w + "×" + d.h + " · " + frames.length +
    (frames.length === 1 ? " FRAME" : " FRAMES") + " · " + fmtSize(blob.size));
}

async function applySpeed() {
  var out = speedFrames(state.frames, state.speedFactor);
  beginWork("Rewriting timing... frame 0 / " + out.length);
  var blob = await encodeFrames(out, state.width, state.height, 256, "Encoding...");
  progressText.textContent = "Done — " + fmtDur(totalDuration(out)) + " (was " + fmtDur(totalDuration(state.frames)) + ").";
  downloadBtn.textContent = state.speedFactor > 1 ? "DOWNLOAD SPED-UP GIF" : "DOWNLOAD SLOWED-DOWN GIF";
  setResult(blob, "-speed-" + String(state.speedFactor).replace(".", "_") + "x",
    "AFTER — " + state.width + "×" + state.height + " · " + out.length +
    (out.length === 1 ? " FRAME" : " FRAMES") + " · " + fmtDur(totalDuration(out)) + " · " + fmtSize(blob.size));
}

async function applyReverse() {
  var out = reverseFrames(state.frames, state.reverseMode);
  beginWork("Reversing... frame 0 / " + out.length);
  var blob = await encodeFrames(out, state.width, state.height, 256, "Encoding...");
  progressText.textContent = "Done — " + out.length + " frames.";
  downloadBtn.textContent = state.reverseMode === "boomerang" ? "DOWNLOAD BOOMERANG GIF" : "DOWNLOAD REVERSED GIF";
  setResult(blob, state.reverseMode === "boomerang" ? "-boomerang" : "-reversed",
    "AFTER — " + state.width + "×" + state.height + " · " + out.length +
    (out.length === 1 ? " FRAME" : " FRAMES") + " · " + fmtSize(blob.size));
}

/* Compress ladder: least visual harm first. Palette cuts, then frame
 * dropping, then scaling — combined progressively. Every step is encoded
 * and measured; the walk stops the moment a step fits the target. */
var COMPRESS_STEPS = [
  { colors: 128, drop: false, scale: 1, desc: "128 colours" },
  { colors: 64, drop: false, scale: 1, desc: "64 colours" },
  { colors: 128, drop: true, scale: 1, desc: "128 colours + every 2nd frame" },
  { colors: 64, drop: true, scale: 1, desc: "64 colours + every 2nd frame" },
  { colors: 128, drop: true, scale: 0.85, desc: "128 colours + every 2nd frame + 85% size" },
  { colors: 64, drop: true, scale: 0.7, desc: "64 colours + every 2nd frame + 70% size" },
  { colors: 64, drop: true, scale: 0.55, desc: "64 colours + every 2nd frame + 55% size" },
  { colors: 64, drop: true, scale: 0.4, desc: "64 colours + every 2nd frame + 40% size" }
];

async function applyCompress() {
  var target = state.compressTarget;
  stepLog.hidden = false;
  stepLog.innerHTML = "";
  var lines = [];
  function log(text, cls) {
    lines.push(cls ? '<span class="' + cls + '">' + text + "</span>" : text);
    stepLog.innerHTML = lines.join("\n");
  }
  log("Original: " + fmtSize(state.fileSize) + " — target " + state.compressTargetLabel + ".");
  if (state.fileSize <= target) {
    log("It already fits — no compression needed. The download below is your original file, untouched.", "gt-log-fit");
    beginWork("Done.");
    progressText.textContent = "Already under the target — nothing to compress.";
    progressBar.style.width = "100%";
    downloadBtn.textContent = "DOWNLOAD COMPRESSED GIF";
    setResult(state.fileBlob, "-compressed", "AFTER — " + state.width + "×" + state.height + " · " +
      state.frames.length + " FRAMES · " + fmtSize(state.fileBlob.size) + " (ORIGINAL, ALREADY FITS)");
    return;
  }
  beginWork("Compressing...");
  var best = null;
  for (var s = 0; s < COMPRESS_STEPS.length; s++) {
    var step = COMPRESS_STEPS[s];
    progressText.textContent = "Compress step " + (s + 1) + " / " + COMPRESS_STEPS.length + " — " + step.desc;
    var frames = state.frames;
    if (step.drop) frames = dropEverySecond(frames);
    var w = state.width, h = state.height;
    if (step.scale < 1) {
      w = Math.max(1, Math.round(state.width * step.scale));
      h = Math.max(1, Math.round(state.height * step.scale));
      frames = await scaleFrames(frames, w, h);
    }
    var blob = await encodeFrames(frames, w, h, step.colors,
      "Step " + (s + 1) + " — encoding");
    log("Step " + (s + 1) + ": " + step.desc + " → " + fmtSize(blob.size) +
      (blob.size <= target ? " — fits ✓" : ""));
    if (!best || blob.size < best.blob.size) best = { blob: blob, w: w, h: h, frames: frames.length };
    if (blob.size <= target) {
      progressText.textContent = "Done — fits at step " + (s + 1) + " (" + fmtSize(blob.size) + ").";
      downloadBtn.textContent = "DOWNLOAD COMPRESSED GIF";
      setResult(blob, "-compressed", "AFTER — " + w + "×" + h + " · " + frames.length +
        " FRAMES · " + fmtSize(blob.size));
      return;
    }
  }
  log("Even the strongest step could not reach " + state.compressTargetLabel +
    " — the smallest version (" + fmtSize(best.blob.size) + ") is below, as close as this GIF gets.", "gt-log-miss");
  progressText.textContent = "Target not reached — smallest version kept (" + fmtSize(best.blob.size) + ").";
  downloadBtn.textContent = "DOWNLOAD COMPRESSED GIF";
  setResult(best.blob, "-compressed", "AFTER — " + best.w + "×" + best.h + " · " + best.frames +
    " FRAMES · " + fmtSize(best.blob.size) + " (SMALLEST REACHED)");
}

/* ---------------- Download ---------------- */

downloadBtn.addEventListener("click", function () {
  if (!state.resultUrl) return;
  var a = document.createElement("a");
  a.href = state.resultUrl;
  a.download = state.resultName || "image.gif";
  document.body.appendChild(a);
  a.click();
  a.remove();
});

setTab("resize");

/* ---------------- Incoming handoff (from the homepage Universal Drop) ----------------
 * The homepage stores a dropped file in IndexedDB ("blob-tools" /
 * "handoff" / "snipgif-incoming") and navigates here. If a fresh entry
 * (under 10 minutes old) is waiting, clear it and feed the blob into the
 * normal loadFile flow like any dropped GIF. Same mechanism SnipGIF uses.
 * Best-effort: any failure is silent and changes nothing else. */
(function () {
  try {
    var req = indexedDB.open("blob-tools", 1);
    req.onupgradeneeded = function () {
      if (!req.result.objectStoreNames.contains("handoff")) {
        req.result.createObjectStore("handoff");
      }
    };
    req.onerror = function () {};
    req.onsuccess = function () {
      var db = req.result;
      if (!db.objectStoreNames.contains("handoff")) { db.close(); return; }
      var tx = db.transaction("handoff", "readwrite");
      var store = tx.objectStore("handoff");
      var getReq = store.get("gif-tools-incoming");
      getReq.onsuccess = function () {
        var entry = getReq.result;
        store.delete("gif-tools-incoming");
        tx.oncomplete = function () { db.close(); };
        if (!entry || !entry.blob || !entry.ts) return;
        if (Date.now() - entry.ts > 10 * 60 * 1000) return;
        var file = new File([entry.blob], entry.name || "routed.gif", {
          type: entry.blob.type || "image/gif"
        });
        loadFile(file);
      };
      getReq.onerror = function () { try { db.close(); } catch (e) {} };
    };
  } catch (e) { /* handoff is best-effort */ }
})();
