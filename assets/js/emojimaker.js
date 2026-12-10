/* Discord Emoji Maker — fit a GIF or image into Discord's emoji and
 * sticker presets (128x128 / <=256 KiB, 320x320 / <=512 KiB, <=5 s),
 * 100% in the browser. Parsing uses gifuct-js and encoding uses gifenc,
 * the same libraries as GIF Tools. No uploads. */
"use strict";

var GIFUCT_URL = "https://cdn.jsdelivr.net/npm/gifuct-js@2.1.2/+esm";
var GIFENC_URL = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/+esm";
var MIN_DELAY_MS = 20;

var PRESETS = {
  emoji:   { size: 128, cap: 256 * 1024, label: "EMOJI", capLabel: "256 KiB", maxDurMs: 0 },
  sticker: { size: 320, cap: 512 * 1024, label: "STICKER", capLabel: "512 KiB", maxDurMs: 5000 }
};

var state = {
  busy: false, frames: null, width: 0, height: 0, hasTransparency: false,
  fileName: "", baseName: "discord", fileSize: 0, fileUrl: "",
  preset: "emoji", resultBlob: null, resultUrl: "", resultName: ""
};

var dropzone = document.getElementById("em-drop");
var fileInput = document.getElementById("em-file-input");
var fileInfo = document.getElementById("em-fileinfo");
var errorBox = document.getElementById("em-error");
var workspace = document.getElementById("em-workspace");
var applyBtn = document.getElementById("em-apply");
var progressWrap = document.getElementById("em-progress-wrap");
var progressText = document.getElementById("em-progress-text");
var progressBar = document.getElementById("em-progress-bar");
var stepLog = document.getElementById("em-steplog");
var verdict = document.getElementById("em-verdict");
var beforeLabel = document.getElementById("em-before-label");
var beforeImg = document.getElementById("em-before-img");
var afterWrap = document.getElementById("em-after-wrap");
var afterLabel = document.getElementById("em-after-label");
var afterImg = document.getElementById("em-after-img");
var downloadBtn = document.getElementById("em-download");
var presetNote = document.getElementById("em-preset-note");

function showError(msg) {
  errorBox.hidden = !msg;
  errorBox.textContent = msg || "";
}
function fmtSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(2) + " MB";
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + " KB";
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

/* ---------------- Loading ---------------- */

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
  var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) loadFile(f);
});
fileInput.addEventListener("change", function () {
  if (fileInput.files && fileInput.files[0]) loadFile(fileInput.files[0]);
  fileInput.value = "";
});

function looksLikeGif(buf, file) {
  var b = new Uint8Array(buf.slice(0, 4));
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return true;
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
  state.fileName = file.name;
  state.baseName = (file.name.replace(/\.[^.]+$/, "") || "discord").replace(/[^a-z0-9-_]+/gi, "-");
  state.fileSize = file.size;
  fileInfo.hidden = false;
  fileInfo.textContent = file.name + " — reading...";
  workspace.hidden = true;
  try {
    var frames;
    if (looksLikeGif(buf, file)) {
      frames = await extractGif(buf);
    } else if (/^image\//.test(file.type || "")) {
      frames = [await imageToFrame(file)];
    } else {
      throw new Error("That is not a GIF or an image file.");
    }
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
    verdict.hidden = true;
    stepLog.hidden = true;
    stepLog.textContent = "";
    progressWrap.hidden = true;
    workspace.hidden = false;
    updatePresetNote();
  } catch (e) {
    fileInfo.hidden = true;
    showError("That file could not be decoded in this browser: " + (e && e.message ? e.message : e));
  }
}

async function imageToFrame(file) {
  var bmp = await createImageBitmap(file);
  var canvas = document.createElement("canvas");
  canvas.width = bmp.width; canvas.height = bmp.height;
  var ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return { imageData: ctx.getImageData(0, 0, bmp.width, bmp.height), delayMs: 1000 };
}

/* Frame extraction: same compositing walk as GIF Tools — GIF frames can be
 * partial patches with disposal modes, so each frame is drawn onto a
 * full-size canvas and snapshotted. Delays are clamped to 20 ms. */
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

/* ---------------- Transforms ---------------- */

/* Cover-fit every frame onto a square S×S canvas: scale so the frame fills
 * the square, centre-crop the overflow. Discord's emoji and sticker slots
 * are square, so this is the shape Discord expects. */
async function coverFrames(frames, S) {
  var src = document.createElement("canvas");
  var sctx = src.getContext("2d");
  var dst = document.createElement("canvas");
  dst.width = S; dst.height = S;
  var dctx = dst.getContext("2d", { willReadFrequently: true });
  var out = [];
  for (var i = 0; i < frames.length; i++) {
    var iw = frames[i].imageData.width, ih = frames[i].imageData.height;
    src.width = iw; src.height = ih;
    sctx.putImageData(frames[i].imageData, 0, 0);
    var scale = Math.max(S / iw, S / ih);
    var dw = iw * scale, dh = ih * scale;
    dctx.clearRect(0, 0, S, S);
    dctx.drawImage(src, (S - dw) / 2, (S - dh) / 2, dw, dh);
    out.push({ imageData: dctx.getImageData(0, 0, S, S), delayMs: frames[i].delayMs });
    if (i % 12 === 11) await yieldToUI();
  }
  return out;
}

function keepEvery(frames, n) {
  if (n <= 1) return frames;
  var out = [];
  for (var i = 0; i < frames.length; i += n) {
    var d = 0;
    for (var j = i; j < Math.min(i + n, frames.length); j++) d += frames[j].delayMs;
    out.push({ imageData: frames[i].imageData, delayMs: d });
  }
  return out;
}

function trimToDuration(frames, maxMs) {
  var out = [], t = 0;
  for (var i = 0; i < frames.length; i++) {
    if (t + frames[i].delayMs > maxMs && out.length) break;
    out.push(frames[i]);
    t += frames[i].delayMs;
    if (t >= maxMs) break;
  }
  return out.length ? out : frames.slice(0, 1);
}

/* ---------------- Encoding ---------------- */

async function encodeFrames(frames, S, colors, statusPrefix) {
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
    gif.writeFrame(index, S, S, {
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

/* ---------------- Presets + apply ---------------- */

var presetBtns = document.querySelectorAll(".em-preset");
presetBtns.forEach(function (b) {
  b.addEventListener("click", function () {
    presetBtns.forEach(function (x) {
      x.classList.remove("gt-chip-on");
      x.setAttribute("aria-checked", "false");
    });
    b.classList.add("gt-chip-on");
    b.setAttribute("aria-checked", "true");
    state.preset = b.getAttribute("data-preset");
    applyBtn.textContent = "MAKE MY " + PRESETS[state.preset].label;
    updatePresetNote();
  });
});

function updatePresetNote() {
  var P = PRESETS[state.preset];
  var msg = "Target: exactly " + P.size + " × " + P.size + " px and at most " + P.capLabel + " (" + P.cap.toLocaleString("en-US") + " bytes).";
  if (state.preset === "sticker") msg += " Animated stickers are capped at 5 seconds — a longer GIF is trimmed to its first 5 seconds.";
  if (state.frames && state.frames.length === 1 && state.fileSize) msg += " A still image becomes a single-frame GIF, which Discord accepts for both slots.";
  presetNote.textContent = msg;
}

applyBtn.addEventListener("click", async function () {
  if (state.busy || !state.frames) return;
  var P = PRESETS[state.preset];
  state.busy = true;
  applyBtn.disabled = true;
  showError("");
  progressWrap.hidden = false;
  stepLog.hidden = false;
  stepLog.textContent = "";
  verdict.hidden = true;
  downloadBtn.hidden = true;
  afterWrap.hidden = true;
  try {
    var frames = state.frames;
    var notes = [];
    if (P.maxDurMs && totalDuration(frames) > P.maxDurMs) {
      frames = trimToDuration(frames, P.maxDurMs);
      notes.push("Trimmed to the first " + fmtDur(P.maxDurMs) + " — Discord caps animated stickers at 5 seconds.");
    }
    var square = await coverFrames(frames, P.size);
    var ladder = [
      { colors: 256, keep: 1 },
      { colors: 128, keep: 1 },
      { colors: 64, keep: 1 },
      { colors: 128, keep: 2 },
      { colors: 64, keep: 2 },
      { colors: 32, keep: 2 },
      { colors: 64, keep: 4 },
      { colors: 32, keep: 4 }
    ];
    var best = null, usedStep = null;
    for (var s = 0; s < ladder.length; s++) {
      var step = ladder[s];
      var attempt = keepEvery(square, step.keep);
      var blob = await encodeFrames(attempt, P.size, step.colors,
        "Step " + (s + 1) + " (" + step.colors + " colours" + (step.keep > 1 ? ", every " + step.keep + "th frame" : "") + ") — encoding");
      var line = "Step " + (s + 1) + ": " + step.colors + " colours" +
        (step.keep > 1 ? ", every " + step.keep + "th frame (" + attempt.length + " frames)" : "") +
        " → " + fmtSize(blob.size);
      stepLog.textContent += (stepLog.textContent ? "\n" : "") + line;
      if (!best || blob.size < best.size) { best = blob; usedStep = step; }
      if (blob.size <= P.cap) { best = blob; usedStep = step; break; }
    }
    var fits = best.size <= P.cap;
    state.resultBlob = best;
    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
    state.resultUrl = URL.createObjectURL(best);
    state.resultName = state.baseName + "-" + state.preset + ".gif";
    afterImg.src = state.resultUrl;
    afterLabel.textContent = "AFTER — " + P.size + "×" + P.size + " · " + fmtSize(best.size) +
      " · " + usedStep.colors + " colours";
    afterWrap.hidden = false;
    downloadBtn.hidden = false;
    downloadBtn.textContent = "DOWNLOAD " + P.label + " GIF (" + fmtSize(best.size) + ")";
    var v = [];
    v.push((fits ? "✓" : "✗") + " Size: " + fmtSize(best.size) + " of " + P.capLabel + " allowed" + (fits ? "" : " — even the strongest step could not get under the cap; the smallest version is above, and Discord will refuse it. A shorter or calmer clip is the fix."));
    v.push("✓ Dimensions: exactly " + P.size + " × " + P.size + " px (cover-fit, centre-cropped)");
    if (P.maxDurMs) v.push("✓ Duration: " + fmtDur(totalDuration(keepEvery(square, usedStep.keep))) + " of 5.0s allowed");
    notes.forEach(function (n) { v.push("· " + n); });
    verdict.textContent = v.join("\n");
    verdict.hidden = false;
    progressText.textContent = "Done.";
    progressBar.style.width = "100%";
  } catch (e) {
    showError("Something failed while encoding: " + (e && e.message ? e.message : e));
  } finally {
    state.busy = false;
    applyBtn.disabled = false;
  }
});

downloadBtn.addEventListener("click", function () {
  if (!state.resultUrl) return;
  var a = document.createElement("a");
  a.href = state.resultUrl;
  a.download = state.resultName;
  document.body.appendChild(a);
  a.click();
  a.remove();
});
