/* GIF to Animated WebP — GIF → animated WebP, 100% in the browser.
 * Pipeline (no ffmpeg.wasm — its ~31 MB core is over Cloudflare Pages'
 * 25 MiB single-file limit): gifuct-js decodes the GIF, the browser's own
 * canvas encoder writes each frame as a static WebP, and a small muxer
 * (this file) joins them into one animated WebP per Google's container
 * spec (RIFF/WEBP + VP8X + ANIM + one ANMF per frame). Safari cannot
 * encode WebP through canvas — it silently returns a PNG — so on Safari
 * frames are encoded with @jsquash/webp (libwebp WASM, ~350 KB, Apache-2.0).
 * No uploads: the file is decoded, re-encoded and muxed locally. */
"use strict";

var GIFUCT_URL = "https://cdn.jsdelivr.net/npm/gifuct-js@2.1.2/+esm";
var JSQUASH_WEBP_URL = "https://cdn.jsdelivr.net/npm/@jsquash/webp@1.5.0/+esm";

var MAX_FILE_BYTES = 10 * 1024 * 1024;   // 10 MB input cap
var MAX_FRAMES = 300;                    // frame cap
var WHATSAPP_MAX_BYTES = 512000;         // 500 KB (WhatsApp counts 1 KB = 1024)
var WHATSAPP_MAX_MS = 10000;             // 10 seconds
var WHATSAPP_SIZE = 512;                 // exactly 512x512
var MIN_DELAY_MS = 20;                   // same floor SnipGIF uses

/* Target-size ladder for the WhatsApp preset: least harm first.
 * Each step is one full encode; the walk stops at the first step that
 * fits under 512000 bytes. Differencing is tried last — it usually
 * saves the most, but only helps when the background is mostly still. */
var LADDER = [
  { fps: 15, q: 75, diff: false },
  { fps: 15, q: 60, diff: false },
  { fps: 15, q: 50, diff: false },
  { fps: 15, q: 40, diff: false },
  { fps: 15, q: 30, diff: false },
  { fps: 12, q: 55, diff: false },
  { fps: 12, q: 40, diff: false },
  { fps: 12, q: 30, diff: false },
  { fps: 10, q: 40, diff: false },
  { fps: 10, q: 30, diff: false },
  { fps: 8,  q: 30, diff: false },
  { fps: 12, q: 60, diff: true },
  { fps: 10, q: 50, diff: true },
  { fps: 8,  q: 40, diff: true },
  { fps: 8,  q: 30, diff: true }
];

var $ = function (id) { return document.getElementById(id); };
var dropzone = $("gw-drop"), fileInput = $("gw-file-input"),
  fileInfo = $("gw-fileinfo"), errorBox = $("gw-error"),
  workspace = $("gw-workspace"), convertBtn = $("gw-convert"),
  progressWrap = $("gw-progress-wrap"), progressText = $("gw-progress-text"),
  progressBar = $("gw-progress-bar"), stepLog = $("gw-steplog"),
  beforeImg = $("gw-before-img"), beforeLabel = $("gw-before-label"),
  afterWrap = $("gw-after-wrap"), afterImg = $("gw-after-img"),
  afterLabel = $("gw-after-label"), saveLine = $("gw-save-line"),
  statusLine = $("gw-status"), firstWarn = $("gw-firstwarn"),
  firstSelect = $("gw-firstframe"), firstThumb = $("gw-firstthumb"),
  downloadBtn = $("gw-download"), againBtn = $("gw-again"),
  trimNote = $("gw-trim-note");

var state = {
  fileName: "", baseName: "sticker", fileSize: 0, fileUrl: "",
  frames: null,          // [{ imageData, delayMs }] full-frame, composited
  width: 0, height: 0, hasAlpha: false, trimmed: false,
  preset: "whatsapp",    // "whatsapp" | "free"
  freeQuality: 75,
  firstFrame: 0,         // index of the frame that plays first
  busy: false,
  resultBytes: null,     // Uint8Array of the output .webp
  resultBlob: null, resultUrl: "", resultName: "",
  resultMeta: null       // { frames, size, fps, quality, differencing, fitted }
};
/* Test hook: the headless test driver reads the result through this. */
window.__giftowebp = { state: state };

function showError(msg) {
  errorBox.hidden = !msg;
  errorBox.textContent = msg || "";
}
function fmtSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return bytes + " B";
}
function fmtDur(ms) { return (ms / 1000).toFixed(1) + "s"; }
function totalDuration(frames) {
  var t = 0; frames.forEach(function (f) { t += f.delayMs; }); return t;
}
function yieldToUI() { return new Promise(function (r) { setTimeout(r, 0); }); }
function logStep(text, cls) {
  stepLog.hidden = false;
  var line = document.createElement("div");
  if (cls) line.className = cls;
  line.textContent = text;
  stepLog.appendChild(line);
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
  var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) loadFile(f);
});
fileInput.addEventListener("change", function () {
  if (fileInput.files && fileInput.files[0]) loadFile(fileInput.files[0]);
});

async function loadFile(file) {
  if (state.busy) return;
  showError("");
  state.resultBytes = null; state.resultBlob = null;
  if (state.resultUrl) { URL.revokeObjectURL(state.resultUrl); state.resultUrl = ""; }
  afterWrap.hidden = true; downloadBtn.hidden = true; stepLog.hidden = true;
  stepLog.innerHTML = ""; statusLine.hidden = true; firstWarn.hidden = true;
  trimNote.hidden = true;

  var isGif = file.type === "image/gif" || /\.gif$/i.test(file.name);
  if (!isGif) { showError("That is not a GIF — drop a .gif file."); return; }
  if (file.size > MAX_FILE_BYTES) {
    showError("This file is " + fmtSize(file.size) + " — the limit is 10 MB. " +
      "Shrink it first (GIF Tools → COMPRESS) and drop the smaller file here.");
    return;
  }
  fileInfo.hidden = false;
  fileInfo.textContent = "Reading " + file.name + " (" + fmtSize(file.size) + ")…";
  try {
    var buf = await file.arrayBuffer();
    var head = new Uint8Array(buf, 0, 6);
    var magic = String.fromCharCode.apply(null, head);
    if (magic !== "GIF89a" && magic !== "GIF87a") {
      showError("This file is named .gif but is not a real GIF — its first bytes say otherwise.");
      return;
    }
    var frames = await extractGif(buf);
    if (frames.length > MAX_FRAMES) {
      showError("This GIF has " + frames.length + " frames — the limit is 300. " +
        "Cut it shorter (fewer frames) and try again.");
      return;
    }
    state.fileName = file.name;
    state.baseName = file.name.replace(/\.gif$/i, "").replace(/[^\w\-]+/g, "-") || "sticker";
    state.fileSize = file.size;
    if (state.fileUrl) URL.revokeObjectURL(state.fileUrl);
    state.fileUrl = URL.createObjectURL(file);
    state.frames = frames;
    state.width = frames[0].imageData.width;
    state.height = frames[0].imageData.height;
    state.hasAlpha = detectTransparency(frames);
    state.firstFrame = 0;
    state.trimmed = false;

    var dur = totalDuration(frames);
    fileInfo.textContent = file.name + " — " + state.width + "×" + state.height +
      " · " + frames.length + " frames · " + fmtDur(dur) + " · " + fmtSize(file.size);
    beforeImg.src = state.fileUrl;
    beforeLabel.textContent = "BEFORE — GIF · " + state.width + "×" + state.height +
      " · " + frames.length + " frames · " + fmtSize(file.size);
    fillFirstFrameSelect();
    updateFirstFrameWarning();
    workspace.hidden = false;
    updatePresetUI();
  } catch (e) {
    showError("That GIF could not be decoded in this browser: " + (e && e.message ? e.message : e));
  }
}

/* Frame extraction: same compositing walk as SnipGIF/GIF Tools — GIF frames
 * can be partial patches with disposal modes, so each frame is drawn onto
 * a full-size canvas and snapshotted. Delays are floored at 20 ms. */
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
    if (f.disposalType === 3) snapshot = ctx.getImageData(0, 0, w, h);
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
    for (var p = 3; p < d.length; p += 4) if (d[p] < 255) return true;
  }
  return false;
}

/* ---------------- Presets ---------------- */

$("gw-preset-wa").addEventListener("click", function () { setPreset("whatsapp"); });
$("gw-preset-free").addEventListener("click", function () { setPreset("free"); });
var qualitySlider = $("gw-quality"), qualityVal = $("gw-quality-val");
qualitySlider.addEventListener("input", function () {
  state.freeQuality = parseInt(qualitySlider.value, 10);
  qualityVal.textContent = state.freeQuality;
  updateConvertLabel();
});

function setPreset(p) {
  state.preset = p;
  updatePresetUI();
}
function updatePresetUI() {
  $("gw-preset-wa").classList.toggle("gw-preset-on", state.preset === "whatsapp");
  $("gw-preset-wa").setAttribute("aria-checked", state.preset === "whatsapp" ? "true" : "false");
  $("gw-preset-free").classList.toggle("gw-preset-on", state.preset === "free");
  $("gw-preset-free").setAttribute("aria-checked", state.preset === "free" ? "true" : "false");
  $("gw-quality-row").hidden = state.preset !== "free";
  updateConvertLabel();
}
function updateConvertLabel() {
  convertBtn.textContent = state.preset === "whatsapp"
    ? "CONVERT — WHATSAPP STICKER"
    : "CONVERT — WEBP (QUALITY " + state.freeQuality + ")";
}

/* ---------------- First frame ---------------- */

function fillFirstFrameSelect() {
  firstSelect.innerHTML = "";
  var t = 0;
  state.frames.forEach(function (f, i) {
    var o = document.createElement("option");
    o.value = i;
    o.textContent = "Frame " + (i + 1) + " · " + (t / 1000).toFixed(1) + "s";
    firstSelect.appendChild(o);
    t += f.delayMs;
  });
  firstSelect.value = "0";
}
firstSelect.addEventListener("change", function () {
  state.firstFrame = parseInt(firstSelect.value, 10) || 0;
  updateFirstFrameWarning();
  if (state.resultBytes) convert(); // re-run with the new first frame
});

function opaqueRatio(imageData) {
  var d = imageData.data, opaque = 0, total = d.length / 4;
  for (var p = 3; p < d.length; p += 16) if (d[p] > 10) opaque++;
  return opaque / Math.ceil(total / 4);
}
function updateFirstFrameWarning() {
  if (!state.frames) return;
  var f = state.frames[state.firstFrame];
  var ratio = opaqueRatio(f.imageData);
  var thumb = firstThumb.getContext("2d");
  firstThumb.width = f.imageData.width; firstThumb.height = f.imageData.height;
  thumb.putImageData(f.imageData, 0, 0);
  firstWarn.hidden = ratio >= 0.05;
  if (ratio < 0.05) {
    firstWarn.querySelector(".gw-warn-text").textContent =
      "Frame " + (state.firstFrame + 1) + " is almost empty — WhatsApp freezes your " +
      "sticker on its first frame when the loop ends, so a blank first frame " +
      "looks like a broken sticker. Pick a frame that shows the whole picture.";
  }
}

/* ---------------- Frame prep: rotate, resample, resize ---------------- */

/* Rotate so the chosen frame plays first; delays rotate with the frames. */
function rotateFrames(frames, start) {
  if (!start) return frames.slice();
  return frames.slice(start).concat(frames.slice(0, start));
}

/* Resample to a target fps: pick the frame active at each output tick,
 * so the total duration stays the same and motion stays smooth. */
function resampleFps(frames, targetFps) {
  var total = totalDuration(frames);
  var interval = 1000 / targetFps;
  var count = Math.max(1, Math.round(total / interval));
  if (count >= frames.length) return frames.slice(); // already at or under target fps
  var starts = [], t = 0;
  frames.forEach(function (f) { starts.push(t); t += f.delayMs; });
  var out = [];
  for (var i = 0; i < count; i++) {
    var at = i * interval, idx = 0;
    for (var j = 0; j < starts.length; j++) if (starts[j] <= at) idx = j; else break;
    var delay = (i === count - 1) ? Math.max(MIN_DELAY_MS, total - i * interval) : interval;
    out.push({ imageData: frames[idx].imageData, delayMs: Math.round(delay) });
  }
  return out;
}

/* Draw one composited frame onto a canvas at the target size.
 * Square target (WhatsApp): scale to cover, then centre-crop the excess.
 * Free preset: exact original size. Returns the canvas. */
function resizeFrame(imageData, targetW, targetH, square) {
  var src = document.createElement("canvas");
  src.width = imageData.width; src.height = imageData.height;
  src.getContext("2d").putImageData(imageData, 0, 0);
  var c = document.createElement("canvas");
  c.width = targetW; c.height = targetH;
  var ctx = c.getContext("2d");
  if (square) {
    var s = Math.max(targetW / imageData.width, targetH / imageData.height);
    var dw = imageData.width * s, dh = imageData.height * s;
    ctx.drawImage(src, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
  } else {
    ctx.drawImage(src, 0, 0, targetW, targetH);
  }
  return c;
}

/* ---------------- WebP encoding ---------------- */

/* Encode one frame (an ImageData or a canvas) as a static WebP.
 * Safari asks for WebP and silently hands back a PNG, so the blob type
 * is checked every time; on Safari the frame goes through @jsquash/webp
 * (libwebp WASM) instead. Returns the raw static-WebP bytes. */
var jsquashMod = null;
async function encodeStatic(imageData, quality) {
  var c = document.createElement("canvas");
  c.width = imageData.width; c.height = imageData.height;
  c.getContext("2d").putImageData(imageData, 0, 0);
  var blob = await new Promise(function (resolve) {
    c.toBlob(function (b) { resolve(b); }, "image/webp", quality);
  });
  if (blob && blob.type === "image/webp") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  /* Safari path: canvas cannot encode WebP. */
  if (!jsquashMod) jsquashMod = await import(JSQUASH_WEBP_URL);
  var buf = await jsquashMod.encode(imageData, { quality: Math.round(quality * 100) });
  var bytes = new Uint8Array(buf);
  if (bytes[0] !== 0x52 || bytes[1] !== 0x49) throw new Error("Safari WebP fallback did not return a WebP file.");
  return bytes;
}

/* --- Animated WebP muxer (Google container spec) --- */

function ascii(s) {
  var a = new Uint8Array(4);
  for (var i = 0; i < 4; i++) a[i] = s.charCodeAt(i);
  return a;
}
function u32(n) {
  var b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}
function u24(n) {
  return new Uint8Array([n & 255, (n >> 8) & 255, (n >> 16) & 255]);
}
function concatBytes(parts) {
  var total = 0;
  parts.forEach(function (p) { total += p.length; });
  var out = new Uint8Array(total), off = 0;
  parts.forEach(function (p) { out.set(p, off); off += p.length; });
  return out;
}
function riffChunk(type, data) {
  return concatBytes([ascii(type), u32(data.length), data,
    data.length % 2 ? new Uint8Array([0]) : new Uint8Array(0)]);
}

/* Pull the inner bitstream chunk(s) out of a static WebP file:
 * the VP8 (lossy) or VP8L (lossless) chunk, plus the ALPH chunk when the
 * frame has transparency (Chrome emits VP8X + ALPH + VP8 for lossy
 * frames with alpha). Returns the chunk bytes, ALPH first. */
function staticWebpInnerChunks(bytes) {
  if (bytes.length < 12 || String.fromCharCode.apply(null, bytes.subarray(0, 4)) !== "RIFF" ||
      String.fromCharCode.apply(null, bytes.subarray(8, 12)) !== "WEBP") {
    throw new Error("Encoder returned a file that is not a WebP.");
  }
  var out = [], off = 12, alph = null, main = null;
  while (off + 8 <= bytes.length) {
    var type = String.fromCharCode.apply(null, bytes.subarray(off, off + 4));
    var size = new DataView(bytes.buffer, bytes.byteOffset + off + 4, 4).getUint32(0, true);
    /* The trailing pad byte of an odd-sized chunk travels WITH the chunk:
     * without it, the next inner chunk inside the ANMF payload is
     * misaligned by one byte and decoders cannot find the image data
     * (caught 26/12: alpha files failed to load in Chrome, naturalWidth 0,
     * whenever the ALPH chunk had an odd size). */
    var chunkBytes = bytes.subarray(off, off + 8 + size + (size % 2));
    if (type === "ALPH") alph = chunkBytes;
    else if (type === "VP8 " || type === "VP8L") main = chunkBytes;
    off += 8 + size + (size % 2);
  }
  if (!main) throw new Error("Encoder returned a WebP with no VP8/VP8L frame inside.");
  if (alph) out.push(alph);
  out.push(main);
  return out;
}

/* Build one animated WebP from encoded static-WebP frames.
 * frames: [{ bytes, delayMs, x, y, w, h }] — x/y/w/h describe the
 * rectangle this frame covers on the canvas (full frame, or a
 * differenced patch). */
function muxAnimatedWebp(frames, canvasW, canvasH, hasAlpha) {
  var vp8x = new Uint8Array(10);
  vp8x[0] = 0x02 | (hasAlpha ? 0x10 : 0x00); // bit 1 = animation, bit 4 = alpha
  vp8x.set(u24(canvasW - 1), 4);
  vp8x.set(u24(canvasH - 1), 7);
  var animData = concatBytes([new Uint8Array([0, 0, 0, 0]), u32(0).subarray(0, 2)]); // bg transparent, loop forever
  var parts = [ascii("WEBP"), riffChunk("VP8X", vp8x), riffChunk("ANIM", animData)];
  frames.forEach(function (fr) {
    var inner = staticWebpInnerChunks(fr.bytes);
    var payload = concatBytes([
      u24(fr.x), u24(fr.y), u24(fr.w - 1), u24(fr.h - 1),
      u24(Math.max(8, Math.round(fr.delayMs))), new Uint8Array([0])
    ].concat(inner));
    parts.push(riffChunk("ANMF", payload));
  });
  var body = concatBytes(parts);
  /* RIFF size = file size minus 8: "WEBP" (4) + all chunks. */
  return concatBytes([ascii("RIFF"), u32(body.length), body]);
}

/* Read an animated WebP back: is the ANIM chunk there, how many ANMF
 * frames, total duration? This is the check that runs before the file
 * is handed to the user — a WebP with no ANIM chunk is a still image
 * wearing a .webp name. */
function verifyAnimatedWebp(bytes) {
  if (bytes.length < 12 || String.fromCharCode.apply(null, bytes.subarray(0, 4)) !== "RIFF" ||
      String.fromCharCode.apply(null, bytes.subarray(8, 12)) !== "WEBP") {
    return { ok: false, reason: "not a WebP file" };
  }
  var off = 12, anim = false, anmf = 0, dur = 0;
  while (off + 8 <= bytes.length) {
    var type = String.fromCharCode.apply(null, bytes.subarray(off, off + 4));
    var size = new DataView(bytes.buffer, bytes.byteOffset + off + 4, 4).getUint32(0, true);
    if (type === "ANIM") anim = true;
    if (type === "ANMF") {
      anmf++;
      if (off + 8 + 16 <= bytes.length) {
        dur += bytes[off + 8 + 12] | (bytes[off + 8 + 13] << 8) | (bytes[off + 8 + 14] << 16);
      }
    }
    off += 8 + size + (size % 2);
  }
  if (!anim) return { ok: false, reason: "no ANIM chunk — this is a still image, not an animation" };
  if (!anmf) return { ok: false, reason: "no ANMF frames" };
  return { ok: true, frames: anmf, durationMs: dur };
}

/* Bounding box of the pixels that changed between two frames.
 * Returns null when the frames are (near-)identical. */
function diffBBox(prev, curr, threshold) {
  var pd = prev.data, cd = curr.data, w = curr.width, h = curr.height;
  var minX = w, minY = h, maxX = -1, maxY = -1;
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var i = (y * w + x) * 4;
      if (Math.abs(pd[i] - cd[i]) > threshold || Math.abs(pd[i + 1] - cd[i + 1]) > threshold ||
          Math.abs(pd[i + 2] - cd[i + 2]) > threshold || Math.abs(pd[i + 3] - cd[i + 3]) > threshold) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: Math.max(0, minX - 1), y: Math.max(0, minY - 1),
    w: Math.min(w, maxX - minX + 3), h: Math.min(h, maxY - minY + 3) };
}

/* One encode attempt: resample, resize, encode every frame, mux.
 * Returns { bytes, frames, size }. `onFrame` reports progress. */
async function encodeAttempt(frames, opts, onFrame) {
  var rotated = rotateFrames(frames, state.firstFrame);
  var sampled = resampleFps(rotated, opts.fps);
  var targetW = opts.square ? WHATSAPP_SIZE : state.width;
  var targetH = opts.square ? WHATSAPP_SIZE : state.height;
  var encoded = [];
  var prevFull = null;
  for (var i = 0; i < sampled.length; i++) {
    var canvas = resizeFrame(sampled[i].imageData, targetW, targetH, opts.square);
    var ctx = canvas.getContext("2d");
    var full = ctx.getImageData(0, 0, targetW, targetH);
    var x = 0, y = 0, w = targetW, h = targetH, data = full;
    if (opts.diff && prevFull) {
      var box = diffBBox(prevFull, full, 12);
      if (!box) {
        /* Identical to the previous frame — fold its delay in. */
        encoded[encoded.length - 1].delayMs += sampled[i].delayMs;
        onFrame(i + 1, sampled.length);
        continue;
      }
      if (box.w * box.h < targetW * targetH * 0.7) {
        x = box.x; y = box.y; w = box.w; h = box.h;
        data = ctx.getImageData(x, y, w, h);
      }
    }
    var bytes = await encodeStatic(data, opts.q / 100);
    encoded.push({ bytes: bytes, delayMs: sampled[i].delayMs, x: x, y: y, w: w, h: h });
    prevFull = full;
    onFrame(i + 1, sampled.length);
    if (i % 8 === 7) await yieldToUI();
  }
  var out = muxAnimatedWebp(encoded, targetW, targetH, state.hasAlpha);
  return { bytes: out, frames: encoded.length, size: out.length };
}

/* ---------------- Convert ---------------- */

convertBtn.addEventListener("click", function () { convert(); });

async function convert() {
  if (!state.frames || state.busy) return;
  state.busy = true;
  convertBtn.disabled = true;
  showError("");
  stepLog.innerHTML = ""; stepLog.hidden = true;
  afterWrap.hidden = true; downloadBtn.hidden = true; statusLine.hidden = true;
  progressWrap.hidden = false;
  progressBar.style.width = "0%";

  var frames = state.frames;
  state.trimmed = false;
  var note = "";
  if (state.preset === "whatsapp" && totalDuration(frames) > WHATSAPP_MAX_MS) {
    /* WhatsApp stickers cap at 10 seconds — keep the first 10s. */
    var kept = [], t = 0;
    for (var i = 0; i < frames.length; i++) {
      if (t >= WHATSAPP_MAX_MS) break;
      kept.push(frames[i]); t += frames[i].delayMs;
    }
    frames = kept;
    state.trimmed = true;
    note = "Trimmed from " + fmtDur(totalDuration(state.frames)) + " to " +
      fmtDur(totalDuration(frames)) + " — WhatsApp stickers cap at 10 seconds.";
    trimNote.hidden = false;
    trimNote.textContent = note;
  }

  try {
    if (state.preset === "free") {
      var q = state.freeQuality / 100;
      progressText.textContent = "Encoding " + frames.length + " frames at quality " + state.freeQuality + "…";
      var single = await encodeAttempt(frames, { fps: 60, q: state.freeQuality, diff: false, square: false },
        function (done, total) {
          progressBar.style.width = Math.round(done / total * 100) + "%";
          progressText.textContent = "Encoding frame " + done + " / " + total + "…";
        });
      finishConvert(single, { fps: "original", quality: state.freeQuality, differencing: false, fitted: true, note: note });
    } else {
      var best = null, bestMeta = null;
      for (var s = 0; s < LADDER.length; s++) {
        var step = LADDER[s];
        progressText.textContent = "Trying " + step.fps + " fps, quality " + step.q +
          (step.diff ? ", differencing…" : "…");
        var attempt = await encodeAttempt(frames,
          { fps: step.fps, q: step.q, diff: step.diff, square: true },
          function (done, total) {
            progressBar.style.width = Math.round((s + done / total) / LADDER.length * 100) + "%";
          });
        logStep("Step " + (s + 1) + ": " + step.fps + " fps · quality " + step.q +
          (step.diff ? " · frame differencing" : "") + " → " + fmtSize(attempt.size) +
          (attempt.size <= WHATSAPP_MAX_BYTES ? " — fits ✓" : " — over 500 KB"),
          attempt.size <= WHATSAPP_MAX_BYTES ? "gt-log-fit" : "gt-log-miss");
        if (!best || attempt.size < best.size) { best = attempt; bestMeta = step; }
        if (attempt.size <= WHATSAPP_MAX_BYTES) break;
        await yieldToUI();
      }
      var fitted = best.size <= WHATSAPP_MAX_BYTES;
      finishConvert(best, { fps: bestMeta.fps, quality: bestMeta.q,
        differencing: bestMeta.diff, fitted: fitted, note: note });
      if (!fitted) {
        showError("Even the smallest version is " + fmtSize(best.size) + " — over WhatsApp's 500 KB. " +
          "Try a shorter GIF (fewer seconds) or a simpler one (less motion, less noise) and convert again. " +
          "The smallest version is still below if you want it.");
      }
    }
  } catch (e) {
    showError("Conversion failed: " + (e && e.message ? e.message : e));
  } finally {
    state.busy = false;
    convertBtn.disabled = false;
    progressWrap.hidden = true;
  }
}

function finishConvert(result, meta) {
  var check = verifyAnimatedWebp(result.bytes);
  if (!check.ok) {
    showError("The output failed its own check (" + check.reason + ") — nothing was offered for download.");
    return;
  }
  if (check.frames !== result.frames) {
    showError("The output has " + check.frames + " animation frames but " + result.frames +
      " were encoded — something is off, so nothing was offered for download.");
    return;
  }
  state.resultBytes = result.bytes;
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultBlob = new Blob([result.bytes], { type: "image/webp" });
  state.resultUrl = URL.createObjectURL(state.resultBlob);
  state.resultName = state.baseName + ".webp";
  state.resultMeta = meta;

  afterImg.src = state.resultUrl;
  afterWrap.hidden = false;
  var targetW = state.preset === "whatsapp" ? WHATSAPP_SIZE : state.width;
  var targetH = state.preset === "whatsapp" ? WHATSAPP_SIZE : state.height;
  afterLabel.textContent = "AFTER — WebP · " + targetW + "×" + targetH +
    " · " + result.frames + " frames · " + fmtSize(result.size);
  var saved = Math.round((1 - result.size / state.fileSize) * 100);
  saveLine.textContent = (saved >= 0 ? "↓ " + saved + "% — " : "↑ " + Math.abs(saved) + "% — ") +
    fmtSize(state.fileSize) + " → " + fmtSize(result.size) +
    (state.preset === "whatsapp"
      ? (meta.fitted ? " — fits WhatsApp ✓" : " — still over WhatsApp's 500 KB")
      : "");
  statusLine.hidden = false;
  statusLine.textContent = "✓ Animated WebP verified — " + check.frames +
    " animation frames inside, not just the first frame. " +
    (state.preset === "whatsapp"
      ? (meta.fitted ? "512×512, under 500 KB — ready for WhatsApp." : "Ready to download, but over WhatsApp's 500 KB — see the note above.")
      : "Ready to download.");
  downloadBtn.hidden = false;
  downloadBtn.textContent = "DOWNLOAD " + state.resultName.toUpperCase() + " (" + fmtSize(result.size) + ")";
}

downloadBtn.addEventListener("click", function () {
  if (!state.resultBlob) return;
  var a = document.createElement("a");
  a.href = state.resultUrl;
  a.download = state.resultName;
  document.body.appendChild(a);
  a.click();
  a.remove();
});
againBtn.addEventListener("click", function () {
  fileInput.value = "";
  state.frames = null;
  if (state.fileUrl) { URL.revokeObjectURL(state.fileUrl); state.fileUrl = ""; }
  if (state.resultUrl) { URL.revokeObjectURL(state.resultUrl); state.resultUrl = ""; }
  state.resultBytes = null; state.resultBlob = null;
  fileInfo.hidden = true;
  workspace.hidden = true;
  showError("");
  dropzone.focus();
});

updatePresetUI();
