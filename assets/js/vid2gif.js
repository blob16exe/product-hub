/* Video to GIF — everything runs in the browser. Frames are captured by
 * seeking a <video> element and drawing to canvas, then encoded with
 * gifenc (MIT) from the same CDN the SnipGIF page uses. No uploads. */
"use strict";

var MAX_SELECTION_S = 30;
var MAX_FRAMES = 600;
var GIFENC_URL = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/+esm";

var dropzone = document.getElementById("vg-drop");
var fileInput = document.getElementById("vg-file-input");
var fileInfo = document.getElementById("vg-fileinfo");
var errorBox = document.getElementById("vg-error");
var workspace = document.getElementById("vg-workspace");
var video = document.getElementById("vg-video");
var playBtn = document.getElementById("vg-playbtn");
var curTimeEl = document.getElementById("vg-curtime");
var durTimeEl = document.getElementById("vg-durtime");
var track = document.getElementById("vg-track");
var trackSel = document.getElementById("vg-track-sel");
var playhead = document.getElementById("vg-playhead");
var handleStart = document.getElementById("vg-handle-start");
var handleEnd = document.getElementById("vg-handle-end");
var startInput = document.getElementById("vg-start");
var endInput = document.getElementById("vg-end");
var selDurEl = document.getElementById("vg-seldur");
var loopChip = document.getElementById("vg-loop");
var clampNote = document.getElementById("vg-clamp-note");
var estimateEl = document.getElementById("vg-estimate");
var convertBtn = document.getElementById("vg-convert");
var progressWrap = document.getElementById("vg-progress-wrap");
var progressText = document.getElementById("vg-progress-text");
var progressBar = document.getElementById("vg-progress-bar");
var cancelBtn = document.getElementById("vg-cancel");
var resultWrap = document.getElementById("vg-result");
var resultLabel = document.getElementById("vg-result-label");
var resultImg = document.getElementById("vg-result-img");
var downloadBtn = document.getElementById("vg-download");
var sendBtn = document.getElementById("vg-send");
var sendStatus = document.getElementById("vg-send-status");

var state = {
  fileName: "",
  baseName: "video",
  objectUrl: "",
  duration: 0,
  vWidth: 0,
  vHeight: 0,
  start: 0,
  end: 0,
  widthChoice: "720",
  fps: 15,
  loop: false,
  converting: false,
  cancelRequested: false,
  resultBlob: null,
  resultUrl: "",
  resultName: ""
};

function showError(msg) {
  errorBox.hidden = !msg;
  errorBox.textContent = msg || "";
}

function fmtClock(s) {
  if (!isFinite(s) || s < 0) s = 0;
  var m = Math.floor(s / 60);
  var sec = Math.floor(s % 60);
  return m + ":" + (sec < 10 ? "0" : "") + sec;
}

function fmtSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return bytes + " B";
}

function round1(n) { return Math.round(n * 10) / 10; }

/* ---------------- File loading ---------------- */

dropzone.addEventListener("click", function () { fileInput.click(); });
dropzone.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
["dragenter", "dragover"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add("vg-dragging"); });
});
["dragleave", "drop"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.remove("vg-dragging"); });
});
dropzone.addEventListener("drop", function (e) {
  var files = e.dataTransfer && e.dataTransfer.files;
  if (files && files.length) loadFile(files[0]);
});
fileInput.addEventListener("change", function () {
  if (fileInput.files && fileInput.files.length) loadFile(fileInput.files[0]);
  fileInput.value = "";
});

function loadFile(file) {
  showError("");
  var looksVideo = (file.type && file.type.indexOf("video/") === 0) ||
    /\.(mp4|webm|mov|m4v)$/i.test(file.name || "");
  if (!looksVideo) {
    showError("That does not look like a video file. Drop an MP4, WebM or MOV your browser can play.");
    return;
  }
  state.fileName = file.name;
  state.baseName = (file.name.replace(/\.[^.]+$/, "") || "video").replace(/[^a-z0-9-_]+/gi, "-");
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = URL.createObjectURL(file);
  resultWrap.hidden = true;
  sendStatus.textContent = "";
  video.src = state.objectUrl;
  video.load();
  fileInfo.hidden = false;
  fileInfo.textContent = file.name + " — loading...";
  state.fileSize = file.size;
}

var metaResolved = false;

video.addEventListener("loadedmetadata", function () {
  state.vWidth = video.videoWidth || 0;
  state.vHeight = video.videoHeight || 0;
  metaResolved = false;
  if (video.duration && isFinite(video.duration)) {
    finishMeta(video.duration);
    return;
  }
  /* MediaRecorder WebM files (e.g. clips sent from Screen Recorder)
   * carry no duration metadata, so the browser reports Infinity.
   * Seeking far past the end once forces it to compute the real
   * duration, which then arrives via durationchange. */
  var srcAtTime = state.objectUrl;
  var onDur = function () {
    if (video.duration && isFinite(video.duration)) {
      video.removeEventListener("durationchange", onDur);
      finishMeta(video.duration);
    }
  };
  video.addEventListener("durationchange", onDur);
  try { video.currentTime = Number.MAX_SAFE_INTEGER; } catch (e) {}
  setTimeout(function () {
    video.removeEventListener("durationchange", onDur);
    if (!metaResolved && state.objectUrl === srcAtTime) {
      showError("This browser could not read that video's length. It may use a codec the browser cannot play — re-export it as MP4 and try again.");
      fileInfo.hidden = true;
      workspace.hidden = true;
    }
  }, 5000);
});

function finishMeta(dur) {
  metaResolved = true;
  state.duration = dur;
  state.start = 0;
  state.end = state.duration;
  var clamped = false;
  if (state.end - state.start > MAX_SELECTION_S) {
    state.end = state.start + MAX_SELECTION_S;
    clamped = true;
  }
  fileInfo.textContent = state.fileName + " — " + fmtClock(state.duration) + " long · " +
    state.vWidth + "×" + state.vHeight + " · " + fmtSize(state.fileSize || 0);
  durTimeEl.textContent = fmtClock(state.duration);
  workspace.hidden = false;
  setSelection(state.start, state.end, clamped);
  video.currentTime = state.start;
}

video.addEventListener("error", function () {
  if (!video.src) return;
  showError("That video would not load in this browser. MP4 and WebM work everywhere modern; an exotic codec in a .mov wrapper may not — re-export it as MP4 and try again.");
  fileInfo.hidden = true;
  workspace.hidden = true;
});

/* ---------------- Selection / trim ---------------- */

function pct(t) {
  return state.duration ? (t / state.duration) * 100 : 0;
}

function setSelection(start, end, clamped) {
  state.start = round1(Math.max(0, Math.min(start, state.duration)));
  state.end = round1(Math.max(0, Math.min(end, state.duration)));
  if (state.end < state.start + 0.2) state.end = round1(Math.min(state.duration, state.start + 0.2));
  startInput.value = state.start.toFixed(1);
  endInput.value = state.end.toFixed(1);
  trackSel.style.left = pct(state.start) + "%";
  trackSel.style.width = Math.max(0, pct(state.end) - pct(state.start)) + "%";
  handleStart.style.left = pct(state.start) + "%";
  handleEnd.style.left = pct(state.end) + "%";
  clampNote.hidden = !clamped;
  selDurEl.textContent = "= " + (state.end - state.start).toFixed(1) + " SECONDS";
  updateEstimate();
}

/* Apply a proposed selection, enforcing the 30 s cap by pulling in the
 * endpoint that was NOT being edited (or the end, for typed input). */
function applySelection(newStart, newEnd, edited) {
  var clamped = false;
  newStart = Math.max(0, Math.min(newStart, state.duration));
  newEnd = Math.max(0, Math.min(newEnd, state.duration));
  if (newEnd - newStart > MAX_SELECTION_S) {
    clamped = true;
    if (edited === "start") newStart = newEnd - MAX_SELECTION_S;
    else newEnd = newStart + MAX_SELECTION_S;
  }
  if (newEnd - newStart < 0.2) {
    if (edited === "start") newStart = newEnd - 0.2;
    else newEnd = newStart + 0.2;
  }
  setSelection(newStart, newEnd, clamped);
}

function trackTimeFromEvent(e) {
  var rect = track.getBoundingClientRect();
  var ratio = (e.clientX - rect.left) / rect.width;
  ratio = Math.max(0, Math.min(1, ratio));
  return ratio * state.duration;
}

function startDrag(which, e) {
  e.preventDefault();
  var handle = which === "start" ? handleStart : handleEnd;
  handle.classList.add("vg-active");
  function move(ev) {
    var t = trackTimeFromEvent(ev);
    if (which === "start") applySelection(t, state.end, "start");
    else applySelection(state.start, t, "end");
  }
  function up() {
    handle.classList.remove("vg-active");
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  }
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  move(e);
}
handleStart.addEventListener("pointerdown", function (e) { startDrag("start", e); });
handleEnd.addEventListener("pointerdown", function (e) { startDrag("end", e); });
track.addEventListener("pointerdown", function (e) {
  if (e.target === handleStart || e.target === handleEnd) return;
  var t = trackTimeFromEvent(e);
  video.currentTime = t;
});

startInput.addEventListener("change", function () {
  var v = parseFloat(startInput.value);
  if (isNaN(v)) { setSelection(state.start, state.end, false); return; }
  applySelection(v, state.end, "start");
});
endInput.addEventListener("change", function () {
  var v = parseFloat(endInput.value);
  if (isNaN(v)) { setSelection(state.start, state.end, false); return; }
  applySelection(state.start, v, "end");
});

/* ---------------- Playback ---------------- */

playBtn.addEventListener("click", function () {
  if (video.paused) {
    if (video.currentTime >= state.end - 0.05 || video.currentTime < state.start) {
      video.currentTime = state.start;
    }
    video.play();
  } else {
    video.pause();
  }
});
video.addEventListener("click", function () { playBtn.click(); });
video.addEventListener("play", function () { playBtn.innerHTML = "&#10073;&#10073;"; });
video.addEventListener("pause", function () { playBtn.innerHTML = "&#9654;"; });
video.addEventListener("timeupdate", function () {
  var t = video.currentTime || 0;
  curTimeEl.textContent = fmtClock(t);
  playhead.style.left = pct(t) + "%";
  if (state.loop && !video.paused && t >= state.end) {
    video.currentTime = state.start;
    video.play();
  }
});

loopChip.addEventListener("click", function () {
  state.loop = !state.loop;
  loopChip.classList.toggle("vg-chip-on", state.loop);
  loopChip.setAttribute("aria-pressed", String(state.loop));
  if (state.loop && (video.currentTime < state.start || video.currentTime >= state.end)) {
    video.currentTime = state.start;
  }
});

/* ---------------- Width / FPS / estimate ---------------- */

function wireChips(selector, fn) {
  var chips = Array.prototype.slice.call(document.querySelectorAll(selector));
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      chips.forEach(function (c) {
        c.classList.toggle("vg-chip-on", c === chip);
        c.setAttribute("aria-checked", String(c === chip));
      });
      fn(chip);
    });
  });
}
wireChips(".vg-w", function (chip) { state.widthChoice = chip.getAttribute("data-w"); updateEstimate(); });
wireChips(".vg-f", function (chip) { state.fps = Number(chip.getAttribute("data-fps")) || 15; updateEstimate(); });

function outDims() {
  var w = state.widthChoice === "orig" ? state.vWidth : Math.min(Number(state.widthChoice) || state.vWidth, state.vWidth);
  w = Math.max(2, w - (w % 2));
  var h = Math.round(state.vHeight * (w / state.vWidth));
  h = Math.max(2, h - (h % 2));
  return { w: w, h: h };
}

function frameCount() {
  return Math.round((state.end - state.start) * state.fps);
}

function updateEstimate() {
  if (!state.duration) { estimateEl.textContent = "ESTIMATE: —"; return; }
  var frames = frameCount();
  var dims = outDims();
  var px = dims.w * dims.h;
  var lo = frames * px * 0.35;
  var hi = frames * px * 0.6;
  estimateEl.textContent = "ESTIMATE: " + frames + " FRAMES · " + dims.w + "×" + dims.h +
    " · GIF ROUGHLY " + fmtSize(lo) + "–" + fmtSize(hi);
  var over = frames > MAX_FRAMES;
  estimateEl.classList.toggle("vg-est-warn", over);
  if (over) {
    estimateEl.textContent += " — OVER THE " + MAX_FRAMES + "-FRAME CAP: shorten the range or lower the FPS";
  }
}

/* ---------------- Conversion ---------------- */

function seekTo(t) {
  return new Promise(function (resolve) {
    if (Math.abs(video.currentTime - t) < 0.001 && video.readyState >= 2) { resolve(); return; }
    var done = false;
    function on() {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", on);
      resolve();
    }
    video.addEventListener("seeked", on);
    video.currentTime = t;
    /* Safety net: never hang forever on a seek. */
    setTimeout(on, 1500);
  });
}

function yieldToUI() {
  return new Promise(function (r) { setTimeout(r, 0); });
}

convertBtn.addEventListener("click", async function () {
  if (state.converting || !state.duration) return;
  showError("");
  var frames = frameCount();
  if (frames < 1) {
    showError("The selected range is too short to make a single frame. Widen the trim a little.");
    return;
  }
  if (frames > MAX_FRAMES) {
    showError("That selection is " + frames + " frames — over the " + MAX_FRAMES +
      "-frame cap. Shorten the range or lower the FPS, then convert again.");
    return;
  }
  var dims = outDims();
  var delayMs = Math.round(1000 / state.fps);

  state.converting = true;
  state.cancelRequested = false;
  convertBtn.disabled = true;
  resultWrap.hidden = true;
  progressWrap.hidden = false;
  progressBar.style.width = "0%";
  progressText.textContent = "Converting... frame 0 / " + frames;
  video.pause();

  var canvas = document.createElement("canvas");
  canvas.width = dims.w;
  canvas.height = dims.h;
  var ctx = canvas.getContext("2d");

  try {
    var mod = await import(GIFENC_URL);
    var gif = mod.GIFEncoder();
    for (var i = 0; i < frames; i++) {
      if (state.cancelRequested) throw new Error("__cancelled__");
      var t = state.start + i / state.fps;
      if (state.duration - t < 0.05) t = Math.max(state.start, state.duration - 0.05);
      await seekTo(t);
      if (state.cancelRequested) throw new Error("__cancelled__");
      ctx.drawImage(video, 0, 0, dims.w, dims.h);
      var imageData = ctx.getImageData(0, 0, dims.w, dims.h);
      var palette = mod.quantize(imageData.data, 256, { format: "rgb565" });
      var index = mod.applyPalette(imageData.data, palette, "rgb565");
      gif.writeFrame(index, dims.w, dims.h, {
        palette: palette,
        delay: delayMs,
        first: i === 0,
        repeat: i === 0 ? 0 : undefined
      });
      progressText.textContent = "Converting... frame " + (i + 1) + " / " + frames;
      progressBar.style.width = Math.round(((i + 1) / frames) * 100) + "%";
      if (i % 4 === 3) await yieldToUI();
    }
    gif.finish();
    var blob = new Blob([gif.bytes()], { type: "image/gif" });
    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
    state.resultBlob = blob;
    state.resultUrl = URL.createObjectURL(blob);
    state.resultName = state.baseName + ".gif";
    resultLabel.textContent = "YOUR GIF — " + dims.w + "×" + dims.h + " · " +
      (frames / state.fps).toFixed(1) + "s · " + fmtSize(blob.size);
    resultImg.src = state.resultUrl;
    resultWrap.hidden = false;
    sendStatus.textContent = "";
    progressText.textContent = "Done — " + frames + " frames.";
  } catch (e) {
    if (e && e.message === "__cancelled__") {
      progressText.textContent = "Conversion cancelled — no GIF was made.";
      progressBar.style.width = "0%";
    } else {
      progressWrap.hidden = true;
      showError("Conversion failed: " + (e && e.message ? e.message : e) +
        " Try a shorter range or a smaller width.");
    }
  }
  state.converting = false;
  convertBtn.disabled = false;
  video.currentTime = state.start;
});

cancelBtn.addEventListener("click", function () {
  if (state.converting) state.cancelRequested = true;
});

/* ---------------- Download + SnipGIF handoff ---------------- */

downloadBtn.addEventListener("click", function () {
  if (!state.resultUrl) return;
  var a = document.createElement("a");
  a.href = state.resultUrl;
  a.download = state.resultName || "video.gif";
  document.body.appendChild(a);
  a.click();
  a.remove();
});

function handoffPut(blob, name, key) {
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
        tx.objectStore("handoff").put(
          { blob: blob, name: name, ts: Date.now() },
          key || "snipgif-incoming"
        );
        tx.oncomplete = function () { db.close(); resolve(); };
        tx.onerror = function () { db.close(); reject(tx.error); };
      } catch (e) {
        db.close();
        reject(e);
      }
    };
  });
}

function chainSend(btnId, key, url, label) {
  var btn = document.getElementById(btnId);
  if (!btn) return;
  btn.addEventListener("click", async function () {
    if (!state.resultBlob) return;
    sendStatus.textContent = "Sending to " + label + "...";
    try {
      await handoffPut(state.resultBlob, state.resultName, key);
      window.location.href = url;
    } catch (e) {
      sendStatus.textContent = "Could not hand the GIF over — download it and drop it into " + label + " manually, same result.";
    }
  });
}
chainSend("vg-chain-gt", "gif-tools-incoming", "/gif-tools/", "GIF Tools");
chainSend("vg-chain-mm", "meme-maker-incoming", "/meme-maker/", "Meme Maker");

sendBtn.addEventListener("click", async function () {
  if (!state.resultBlob) return;
  sendStatus.textContent = "Sending to SnipGIF...";
  try {
    await handoffPut(state.resultBlob, state.resultName);
    window.location.href = "/snipgif/";
  } catch (e) {
    sendStatus.textContent = "Could not hand the GIF over (" + (e && e.message ? e.message : e) +
      "). Download it instead and drop it into SnipGIF manually — same result.";
  }
});

/* ---------------- Incoming handoff (homepage Universal Drop + Screen Recorder) ----------------
 * Two senders stash a file in IndexedDB ("blob-tools" / "handoff") and
 * navigate here: the homepage Universal Drop under "snipgif-incoming",
 * and the Screen Recorder page under "video-to-gif-incoming" (its
 * SEND TO VIDEO-TO-GIF button). If a fresh entry (under 10 minutes old)
 * is waiting under either key, clear it and feed the blob into the
 * normal loadFile flow like any dropped video. The Screen Recorder key
 * is checked first so an explicit send wins over an older routed drop.
 * Best-effort: any failure is silent and changes nothing else. */
(function () {
  var KEYS = ["video-to-gif-incoming"];
  function takeNext(db, i) {
    if (i >= KEYS.length) { db.close(); return; }
    var key = KEYS[i];
    var tx = db.transaction("handoff", "readwrite");
    var store = tx.objectStore("handoff");
    var getReq = store.get(key);
    getReq.onsuccess = function () {
      var entry = getReq.result;
      var fresh = entry && entry.blob && entry.ts &&
        (Date.now() - entry.ts <= 10 * 60 * 1000);
      if (!entry) { takeNext(db, i + 1); return; }
      store.delete(key);
      tx.oncomplete = function () { db.close(); };
      if (!fresh) return;
      var file = new File([entry.blob], entry.name || "routed.mp4", {
        type: entry.blob.type || "video/mp4"
      });
      loadFile(file);
    };
    getReq.onerror = function () { try { db.close(); } catch (e) {} };
  }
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
      takeNext(db, 0);
    };
  } catch (e) { /* handoff is best-effort */ }
})();
