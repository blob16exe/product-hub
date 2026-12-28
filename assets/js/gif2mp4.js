/* GIF to MP4 / WebM Converter — 100% in the browser.
 * Decoding reuses the same compositing walk as GIF Tools (gifuct-js):
 * GIF frames can be partial patches with disposal modes, so each frame
 * is drawn onto a full-size canvas and snapshotted. Encoding replays
 * those frames onto a canvas at their real delays and records the
 * canvas with MediaRecorder — no uploads, no server.
 * WebM is always offered. MP4 is offered only when this browser's
 * MediaRecorder really supports it; the page says so honestly when
 * it does not. */
"use strict";

var GIFUCT_URL = "https://cdn.jsdelivr.net/npm/gifuct-js@2.1.2/+esm";
var MIN_DELAY_MS = 20;

var dropzone = document.getElementById("g2m-drop");
var fileInput = document.getElementById("g2m-file-input");
var fileInfo = document.getElementById("g2m-fileinfo");
var errorBox = document.getElementById("g2m-error");
var workspace = document.getElementById("g2m-workspace");
var convertBtn = document.getElementById("g2m-convert");
var progressWrap = document.getElementById("g2m-progress-wrap");
var progressText = document.getElementById("g2m-progress-text");
var progressBar = document.getElementById("g2m-progress-bar");
var beforeLabel = document.getElementById("g2m-before-label");
var beforeImg = document.getElementById("g2m-before-img");
var afterWrap = document.getElementById("g2m-after-wrap");
var afterLabel = document.getElementById("g2m-after-label");
var afterVideo = document.getElementById("g2m-after-video");
var downloadBtn = document.getElementById("g2m-download");
var resultLine = document.getElementById("g2m-result");
var mp4Chip = document.getElementById("g2m-mp4-chip");
var mp4Note = document.getElementById("g2m-mp4-note");
var sizeCards = document.getElementById("g2m-sizecards");
var sizeBefore = document.getElementById("g2m-size-before");
var sizeBeforeSub = document.getElementById("g2m-size-before-sub");
var sizeAfter = document.getElementById("g2m-size-after");
var sizeAfterSub = document.getElementById("g2m-size-after-sub");
var sizeNote = document.getElementById("g2m-size-note");

var MP4_MIMES = [
  'video/mp4;codecs="avc1.42E01E,mp4a.40.2"',
  'video/mp4;codecs="avc1.42E01E"',
  "video/mp4"
];
var WEBM_MIMES = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm"
];

var state = {
  fileName: "",
  baseName: "image",
  fileSize: 0,
  fileUrl: "",
  frames: null,          // [{ imageData, delayMs }] full-frame, composited
  width: 0,
  height: 0,
  format: "webm",
  bitrate: 5000000,
  mp4Supported: false,
  mp4Mime: "",
  webmMime: "",
  busy: false,
  resultBlob: null,
  resultUrl: "",
  resultName: "",
  resultExt: "webm"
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

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

function pickMime(list) {
  if (typeof MediaRecorder === "undefined") return "";
  for (var i = 0; i < list.length; i++) {
    try {
      if (MediaRecorder.isTypeSupported(list[i])) return list[i];
    } catch (e) { /* ignore and try the next one */ }
  }
  return "";
}

function detectSupport() {
  state.mp4Mime = pickMime(MP4_MIMES);
  state.mp4Supported = !!state.mp4Mime;
  state.webmMime = pickMime(WEBM_MIMES);
  if (!state.mp4Supported) {
    mp4Chip.disabled = true;
    mp4Note.hidden = false;
    mp4Note.textContent = "MP4 not supported in this browser — WebM works everywhere.";
  }
}
detectSupport();

/* ---------------- File loading ---------------- */

dropzone.addEventListener("click", function () { fileInput.click(); });
dropzone.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
["dragenter", "dragover"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add("g2m-dragging"); });
});
["dragleave", "drop"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.remove("g2m-dragging"); });
});
dropzone.addEventListener("drop", function (e) {
  var files = e.dataTransfer && e.dataTransfer.files;
  if (files && files.length) loadFile(files[0]);
});
fileInput.addEventListener("change", function () {
  if (fileInput.files && fileInput.files.length) loadFile(fileInput.files[0]);
  fileInput.value = "";
});
/* Paste a GIF straight from the clipboard (Ctrl+V). */
document.addEventListener("paste", function (e) {
  var files = e.clipboardData && e.clipboardData.files;
  if (!files || !files.length) return;
  for (var i = 0; i < files.length; i++) {
    if (files[i].type === "image/gif" || /\.gif$/i.test(files[i].name || "")) {
      loadFile(files[i]);
      return;
    }
  }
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
    showError("That does not look like a GIF. This converter works on one GIF — for images and video, SnipGIF and Video to GIF are up top.");
    return;
  }
  state.fileName = file.name;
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
    progressWrap.hidden = true;
    sizeCards.hidden = true;
    sizeNote.hidden = true;
    workspace.hidden = false;
    updateResult();
  } catch (e) {
    fileInfo.hidden = true;
    showError("That GIF could not be decoded in this browser: " + (e && e.message ? e.message : e));
  }
}

/* Frame extraction: same compositing walk as GIF Tools — GIF frames can be
 * partial patches with disposal modes, so each frame is drawn onto a
 * full-size canvas and snapshotted. Delays are clamped to 20 ms, the same
 * floor GIF Tools uses. */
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

/* ---------------- Options ---------------- */

function wireChips(selector, fn) {
  var chips = Array.prototype.slice.call(document.querySelectorAll(selector));
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      if (chip.disabled) return;
      chips.forEach(function (c) {
        c.classList.toggle("g2m-chip-on", c === chip);
        c.setAttribute("aria-checked", String(c === chip));
      });
      /* A manual format/quality change clears any preset highlight. */
      Array.prototype.forEach.call(document.querySelectorAll(".g2m-preset"), function (p) {
        p.classList.remove("g2m-chip-on");
        p.setAttribute("aria-checked", "false");
      });
      fn(chip);
    });
  });
}

wireChips(".g2m-fmt", function (chip) {
  state.format = chip.getAttribute("data-fmt");
  updateResult();
});
wireChips(".g2m-bit", function (chip) {
  state.bitrate = parseInt(chip.getAttribute("data-bit"), 10) || 5000000;
  updateResult();
});

function updateResult() {
  if (!state.frames) return;
  var dur = totalDuration(state.frames);
  var estBytes = Math.round((state.bitrate / 8) * (dur / 1000));
  resultLine.textContent = state.width + "×" + state.height + " · " + state.frames.length +
    (state.frames.length === 1 ? " FRAME" : " FRAMES") + " · " + fmtDur(dur) + " · " +
    state.format.toUpperCase() + " · EST. ~" + fmtSize(estBytes);
  convertBtn.textContent = "CONVERT TO " + state.format.toUpperCase();
}

/* ---------------- Presets ---------------- */
/* Presets only pick format + bitrate, then reuse the same chip state and
 * result line. MP4 falls back to WebM where the browser can't record it. */
function syncChipGroup(selector, attr, value) {
  document.querySelectorAll(selector).forEach(function (c) {
    var on = c.getAttribute(attr) === value;
    c.classList.toggle("g2m-chip-on", on);
    c.setAttribute("aria-checked", String(on));
  });
}
function applyPreset(name) {
  var fmt = "webm", bit = 5000000;
  if (name === "x") { fmt = "mp4"; bit = 5000000; }
  if (name === "readme") { fmt = "webm"; bit = 2000000; }
  if (name === "landing") { fmt = "mp4"; bit = 10000000; }
  if (fmt === "mp4" && !state.mp4Supported) fmt = "webm";
  state.format = fmt;
  state.bitrate = bit;
  syncChipGroup(".g2m-fmt", "data-fmt", fmt);
  syncChipGroup(".g2m-bit", "data-bit", String(bit));
  updateResult();
}
Array.prototype.forEach.call(document.querySelectorAll(".g2m-preset"), function (chip) {
  chip.addEventListener("click", function () {
    document.querySelectorAll(".g2m-preset").forEach(function (c) {
      c.classList.toggle("g2m-chip-on", c === chip);
      c.setAttribute("aria-checked", String(c === chip));
    });
    applyPreset(chip.getAttribute("data-preset"));
  });
});

/* ---------------- Convert ---------------- */

function beginWork(label) {
  state.busy = true;
  convertBtn.disabled = true;
  progressWrap.hidden = false;
  progressBar.style.width = "0%";
  progressText.textContent = label;
  afterWrap.hidden = true;
  downloadBtn.hidden = true;
}

function endWork() {
  state.busy = false;
  convertBtn.disabled = false;
}

convertBtn.addEventListener("click", async function () {
  if (state.busy || !state.frames) return;
  showError("");
  try {
    await convert();
  } catch (e) {
    progressWrap.hidden = true;
    showError("That did not work: " + (e && e.message ? e.message : e));
  }
  endWork();
});

async function convert() {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("This browser cannot record video (MediaRecorder is missing). Try a current desktop Chrome, Edge or Firefox.");
  }
  var mime = state.format === "mp4" ? state.mp4Mime : state.webmMime;
  if (!mime) {
    throw new Error(state.format === "mp4"
      ? "MP4 recording is not supported in this browser — switch to WebM, which works everywhere."
      : "WebM recording is not supported in this browser.");
  }
  var ext = state.format === "mp4" ? "mp4" : "webm";
  var type = state.format === "mp4" ? "video/mp4" : "video/webm";

  var canvas = document.createElement("canvas");
  canvas.width = state.width;
  canvas.height = state.height;
  var ctx = canvas.getContext("2d", { willReadFrequently: true });
  /* Video has no GIF-style transparency: composite each frame over
   * black so see-through pixels do not come out as garbage. */
  var src = document.createElement("canvas");
  src.width = state.width; src.height = state.height;
  var sctx = src.getContext("2d", { willReadFrequently: true });

  var stream = canvas.captureStream(0);
  /* requestFrame lives on the capture track, not on the stream:
   * it pushes exactly one frame per call, so the video keeps the
   * GIF's true per-frame timing instead of a fixed frame rate. */
  var track = stream.getVideoTracks()[0];
  function pushFrame() {
    if (track && typeof track.requestFrame === "function") track.requestFrame();
  }
  var recorder;
  try {
    recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: state.bitrate });
  } catch (e) {
    throw new Error("This browser refused to start the " + ext.toUpperCase() + " recorder (" + (e && e.message ? e.message : e) + "). WebM is the safe fallback.");
  }
  var chunks = [];
  recorder.ondataavailable = function (e) {
    if (e.data && e.data.size) chunks.push(e.data);
  };
  var stopped = new Promise(function (resolve, reject) {
    recorder.onstop = resolve;
    recorder.onerror = function () { reject(new Error("The recorder failed mid-way.")); };
  });

  var frames = state.frames;
  var total = totalDuration(frames);
  beginWork("Recording... frame 0 / " + frames.length);
  recorder.start(250);
  var elapsed = 0;
  for (var i = 0; i < frames.length; i++) {
    var f = frames[i];
    /* A still GIF has one frame: hold it for a full second so the
     * result is a watchable clip, not a 0.1-second flash. */
    var hold = frames.length === 1 ? 1000 : f.delayMs;
    sctx.putImageData(f.imageData, 0, 0);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, state.width, state.height);
    ctx.drawImage(src, 0, 0);
    pushFrame();
    elapsed += hold;
    progressText.textContent = "Recording... frame " + (i + 1) + " / " + frames.length;
    progressBar.style.width = Math.round(((i + 1) / frames.length) * 100) + "%";
    await sleep(hold);
  }
  recorder.stop();
  await stopped;
  /* Give the encoder a beat to flush the last chunk. */
  await sleep(150);
  var blob = new Blob(chunks, { type: type });
  if (!blob.size) throw new Error("The recorder produced an empty file. Try WebM, or a different browser.");
  progressText.textContent = "Done — " + fmtDur(total) + " of video, " + fmtSize(blob.size) + ".";
  progressBar.style.width = "100%";
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultBlob = blob;
  state.resultUrl = URL.createObjectURL(blob);
  state.resultExt = ext;
  state.resultName = state.baseName + "." + ext;
  afterVideo.src = state.resultUrl;
  afterLabel.textContent = "AFTER — " + state.width + "×" + state.height + " · " +
    state.format.toUpperCase() + " · " + fmtDur(total) + " · " + fmtSize(blob.size);
  afterWrap.hidden = false;
  downloadBtn.hidden = false;
  downloadBtn.textContent = "DOWNLOAD " + ext.toUpperCase() + " — " + fmtSize(blob.size);
  /* Before / after size cards: same frames, measured file sizes. */
  var pct = state.fileSize ? Math.max(0, Math.round((1 - blob.size / state.fileSize) * 100)) : 0;
  sizeBefore.textContent = "GIF — " + fmtSize(state.fileSize);
  sizeBeforeSub.textContent = frames.length + (frames.length === 1 ? " frame" : " frames") + " · " + fmtDur(total) + " · stutters on scroll";
  sizeAfter.textContent = ext.toUpperCase() + " — " + fmtSize(blob.size) + " ↓ " + pct + "%";
  sizeAfterSub.textContent = "same " + frames.length + (frames.length === 1 ? " frame" : " frames") + " · loops forever · plays inline";
  sizeCards.hidden = false;
  sizeNote.hidden = false;
}

/* ---------------- Download ---------------- */

downloadBtn.addEventListener("click", function () {
  if (!state.resultUrl) return;
  var a = document.createElement("a");
  a.href = state.resultUrl;
  a.download = state.resultName || ("video." + state.resultExt);
  document.body.appendChild(a);
  a.click();
  a.remove();
});

updateResult();
