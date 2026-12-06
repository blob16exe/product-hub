/* Video Frame Grabber — capture stills from a video at full resolution,
 * 100% in the browser, plus a "Suggest 3 best frames" scanner.
 *
 * Suggest scoring (measurement, not AI): the video is sampled at 24–40
 * evenly spaced moments; each sample is drawn small (160 px wide) and
 * scored by (a) sharpness = variance of the Laplacian of the grayscale
 * image, (b) mean brightness — samples darker than 25 or brighter than
 * 230 are penalised to 2% of their score, (c) near-duplicates of the
 * previous sample (mean absolute difference < 3) are penalised to 10%.
 * The top 3 win, with a minimum separation of 10% of the duration.
 * Every seek waits for the 'seeked' event (with a timeout fallback) so
 * a frame is never captured mid-seek. */
"use strict";

var dropzone = document.getElementById("vg-drop");
var fileInput = document.getElementById("vg-file-input");
var errorBox = document.getElementById("vg-error");
var workspace = document.getElementById("vg-workspace");
var video = document.getElementById("vg-video");
var playBtn = document.getElementById("vg-playbtn");
var ptimeEl = document.getElementById("vg-ptime");
var pframeEl = document.getElementById("vg-pframe");
var fileInfo = document.getElementById("vg-fileinfo");
var seekBar = document.getElementById("vg-seek");
var stimeEl = document.getElementById("vg-stime");
var stepBackBtn = document.getElementById("vg-step-back");
var stepFwdBtn = document.getElementById("vg-step-fwd");
var captureBtn = document.getElementById("vg-capture");
var suggestBtn = document.getElementById("vg-suggest");
var noteExtra = document.getElementById("vg-capture-note-extra");
var scanWrap = document.getElementById("vg-suggest-progress-wrap");
var scanText = document.getElementById("vg-suggest-progress-text");
var scanBar = document.getElementById("vg-suggest-progress-bar");
var scanCancelBtn = document.getElementById("vg-suggest-cancel");
var suggestWrap = document.getElementById("vg-suggest-wrap");
var sgrid = document.getElementById("vg-sgrid");
var capsWrap = document.getElementById("vg-caps-wrap");
var capsNote = document.getElementById("vg-caps-note");
var cgrid = document.getElementById("vg-cgrid");
var downloadAllBtn = document.getElementById("vg-download-all");

var DEFAULT_FPS = 30;

var state = {
  fileName: "",
  baseName: "video",
  objectUrl: "",
  duration: 0,
  vw: 0,
  vh: 0,
  fps: DEFAULT_FPS,     // refined live via requestVideoFrameCallback
  fpsSamples: [],
  captures: [],         // [{ blob, url, time, frame, name }]
  scanning: false,
  cancelScan: false,
  busy: false
};

function yieldToUI() { return new Promise(function (r) { setTimeout(r, 0); }); }

function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  var m = Math.floor(s / 60);
  var sec = s - m * 60;
  var mm = (m < 10 ? "0" : "") + m;
  var ss = (sec < 10 ? "0" : "") + sec.toFixed(2);
  return mm + ":" + ss;
}

function frameOf(t) { return Math.round(t * state.fps); }
function totalFrames() { return Math.round(state.duration * state.fps); }

function showError(msg) {
  errorBox.hidden = !msg;
  errorBox.textContent = msg || "";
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

/* ---------------- loading ---------------- */

function handleFile(file) {
  if (!file || state.scanning) return;
  if (!/^video\//.test(file.type) && !/\.(mp4|webm|mov|m4v)$/i.test(file.name)) {
    showError("That file does not look like a video. Drop an MP4, WebM or MOV.");
    return;
  }
  showError("");
  // Reset previous session.
  state.captures.forEach(function (c) { URL.revokeObjectURL(c.url); });
  state.captures = [];
  cgrid.innerHTML = "";
  capsWrap.hidden = true;
  sgrid.innerHTML = "";
  suggestWrap.hidden = true;
  state.fps = DEFAULT_FPS;
  state.fpsSamples = [];
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.fileName = file.name;
  state.baseName = file.name.replace(/\.[^.]+$/, "") || "video";
  state.objectUrl = URL.createObjectURL(file);
  video.src = state.objectUrl;
  video.load();
}

video.addEventListener("loadedmetadata", function () {
  state.duration = video.duration || 0;
  state.vw = video.videoWidth || 0;
  state.vh = video.videoHeight || 0;
  if (!state.vw || !state.vh) {
    showError("The browser could not read this video's picture. Try an MP4 (H.264) or WebM file.");
    return;
  }
  fileInfo.innerHTML = "";
  var b = document.createElement("b");
  b.textContent = state.fileName;
  fileInfo.appendChild(b);
  fileInfo.appendChild(document.createTextNode(
    " · " + state.vw + " × " + state.vh + " · " + state.duration.toFixed(1) + " s · " +
    "stepping at " + state.fps + " fps"));
  workspace.hidden = false;
  noteExtra.hidden = false;
  video.currentTime = 0;
  updateTimeUI();
});

video.addEventListener("error", function () {
  if (video.error) {
    showError("This video could not be played in the browser (codec not supported). MP4/H.264 and WebM work everywhere.");
  }
});

/* Refine the fps estimate while playing: requestVideoFrameCallback
 * reports the mediaTime of each presented frame; the median delta
 * between consecutive frames is a solid estimate. */
function armFpsMeter() {
  if (typeof video.requestVideoFrameCallback !== "function") return;
  var last = null;
  function tick(now, meta) {
    if (meta && typeof meta.mediaTime === "number") {
      if (last != null) {
        var d = meta.mediaTime - last;
        if (d > 0.001 && d < 0.5) {
          state.fpsSamples.push(d);
          if (state.fpsSamples.length > 40) state.fpsSamples.shift();
          if (state.fpsSamples.length >= 10) {
            var sorted = state.fpsSamples.slice().sort(function (a, b) { return a - b; });
            var median = sorted[Math.floor(sorted.length / 2)];
            var est = Math.round(1 / median);
            if (est >= 5 && est <= 240 && est !== state.fps) {
              state.fps = est;
              fileInfo.childNodes[fileInfo.childNodes.length - 1].textContent =
                " · " + state.vw + " × " + state.vh + " · " + state.duration.toFixed(1) +
                " s · stepping at ~" + state.fps + " fps (measured)";
              updateTimeUI();
            }
          }
        }
      }
      last = meta.mediaTime;
    }
    if (!video.paused && !video.ended) video.requestVideoFrameCallback(tick);
  }
  video.requestVideoFrameCallback(tick);
}
video.addEventListener("play", armFpsMeter);

/* ---------------- player UI ---------------- */

function updateTimeUI() {
  var t = video.currentTime || 0;
  ptimeEl.textContent = fmtTime(t) + " / " + fmtTime(state.duration);
  pframeEl.textContent = "FRAME " + frameOf(t) + " OF " + totalFrames();
  stimeEl.textContent = fmtTime(t);
  if (state.duration > 0 && document.activeElement !== seekBar) {
    seekBar.value = String(Math.round(1000 * t / state.duration));
  }
  seekBar.style.background = state.duration > 0
    ? "linear-gradient(to right, #f0b35e 0%, #f0b35e " + (100 * t / state.duration) + "%, #2c2c36 " + (100 * t / state.duration) + "%, #2c2c36 100%)"
    : "#2c2c36";
}
video.addEventListener("timeupdate", updateTimeUI);
video.addEventListener("seeked", updateTimeUI);
video.addEventListener("play", function () { playBtn.classList.add("vg-playing"); });
video.addEventListener("pause", function () { playBtn.classList.remove("vg-playing"); });
video.addEventListener("ended", function () { playBtn.classList.remove("vg-playing"); });

function togglePlay() {
  if (video.paused || video.ended) { video.play(); } else { video.pause(); }
}
playBtn.addEventListener("click", togglePlay);
video.addEventListener("click", togglePlay);

seekBar.addEventListener("input", function () {
  if (!state.duration) return;
  video.pause();
  video.currentTime = state.duration * (parseInt(seekBar.value, 10) / 1000);
  updateTimeUI();
});

function stepFrames(dir) {
  if (!state.duration) return;
  video.pause();
  var t = (video.currentTime || 0) + dir * (1 / state.fps);
  video.currentTime = Math.min(state.duration, Math.max(0, t));
}
stepBackBtn.addEventListener("click", function () { stepFrames(-1); });
stepFwdBtn.addEventListener("click", function () { stepFrames(1); });

/* Seek and wait until the frame at the target time is actually
 * presented ('seeked'), with a timeout fallback so a scan can never
 * hang forever on a stubborn file. */
function seekTo(t) {
  return new Promise(function (resolve) {
    if (Math.abs((video.currentTime || 0) - t) < 0.001 && video.readyState >= 2) {
      resolve();
      return;
    }
    var done = false;
    function fin() {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", fin);
      resolve();
    }
    video.addEventListener("seeked", fin);
    video.currentTime = t;
    setTimeout(fin, 1500);
  });
}

/* ---------------- capture ---------------- */

function captureBlob() {
  var c = document.createElement("canvas");
  c.width = state.vw;
  c.height = state.vh;
  c.getContext("2d").drawImage(video, 0, 0);
  return new Promise(function (resolve, reject) {
    c.toBlob(function (b) { b ? resolve(b) : reject(new Error("PNG encode failed")); }, "image/png");
  });
}

function captureName(frame) {
  var name = state.baseName + "-frame-" + frame + ".png";
  var n = 2;
  var taken = {};
  state.captures.forEach(function (c) { taken[c.name] = true; });
  while (taken[name]) {
    name = state.baseName + "-frame-" + frame + "-" + n + ".png";
    n++;
  }
  return name;
}

async function doCapture() {
  if (state.busy || state.scanning || !state.vw) return;
  state.busy = true;
  try {
    var t = video.currentTime || 0;
    var frame = frameOf(t);
    var blob = await captureBlob();
    var cap = { blob: blob, url: URL.createObjectURL(blob), time: t, frame: frame, name: captureName(frame) };
    state.captures.push(cap);
    renderCapture(cap);
    capsWrap.hidden = false;
    capsNote.textContent = state.captures.length + (state.captures.length === 1 ? " still" : " stills") + " from this video";
  } catch (e) {
    showError("The frame could not be captured: " + (e && e.message ? e.message : e));
  } finally {
    state.busy = false;
  }
}
captureBtn.addEventListener("click", doCapture);

function renderCapture(cap) {
  var cell = document.createElement("div");
  cell.className = "vg-ccell";
  var img = document.createElement("img");
  img.src = cap.url;
  img.alt = "Captured still at " + fmtTime(cap.time);
  cell.appendChild(img);
  var meta = document.createElement("div");
  meta.className = "vg-cmeta";
  var ct = document.createElement("span");
  ct.className = "vg-ctime";
  ct.textContent = fmtTime(cap.time);
  var cf = document.createElement("span");
  cf.className = "vg-cframe";
  cf.textContent = "FRAME " + cap.frame;
  var dl = document.createElement("button");
  dl.type = "button";
  dl.className = "vg-cdl";
  dl.textContent = "↓ PNG";
  dl.addEventListener("click", function () { saveBlob(cap.blob, cap.name); });
  meta.appendChild(ct);
  meta.appendChild(cf);
  meta.appendChild(dl);
  cell.appendChild(meta);
  cgrid.appendChild(cell);
}

downloadAllBtn.addEventListener("click", async function () {
  if (!state.captures.length) return;
  if (!window.JSZip) {
    showError("The ZIP library did not load (network hiccup) — reload the page and try again. Single stills still download fine.");
    return;
  }
  var zip = new JSZip();
  state.captures.forEach(function (c) { zip.file(c.name, c.blob); });
  var out = await zip.generateAsync({ type: "blob" });
  saveBlob(out, state.baseName + "-frames.zip");
});

/* ---------------- suggest: sharpest frames ---------------- */

function grayArray(data) {
  var n = data.length / 4;
  var g = new Float32Array(n);
  for (var i = 0; i < n; i++) {
    g[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
  }
  return g;
}

function meanOf(arr) {
  var s = 0;
  for (var i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

function laplacianVariance(g, w, h) {
  var count = 0, sum = 0, sumSq = 0;
  for (var y = 1; y < h - 1; y++) {
    for (var x = 1; x < w - 1; x++) {
      var i = y * w + x;
      var lap = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (!count) return 0;
  var mean = sum / count;
  return sumSq / count - mean * mean;
}

function meanAbsDiff(a, b) {
  var s = 0;
  for (var i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

async function runSuggest() {
  if (state.scanning || state.busy || !state.vw) return;
  if (!isFinite(state.duration) || state.duration <= 0) {
    showError("This video's duration could not be read, so it cannot be scanned. Capturing by hand still works.");
    return;
  }
  state.scanning = true;
  state.cancelScan = false;
  suggestBtn.disabled = true;
  captureBtn.disabled = true;
  scanWrap.hidden = false;
  suggestWrap.hidden = true;
  sgrid.innerHTML = "";
  var restoreTime = video.currentTime || 0;
  video.pause();
  try {
    var N = Math.round(Math.min(40, Math.max(24, state.duration * 4)));
    var sw = 160;
    var sh = Math.max(1, Math.round(sw * state.vh / state.vw));
    var scanCanvas = document.createElement("canvas");
    scanCanvas.width = sw;
    scanCanvas.height = sh;
    var sctx = scanCanvas.getContext("2d", { willReadFrequently: true });
    var results = [];
    var prevGray = null;
    for (var i = 0; i < N; i++) {
      if (state.cancelScan) break;
      var t = state.duration * (i + 0.5) / N;
      await seekTo(t);
      if (state.cancelScan) break;
      sctx.drawImage(video, 0, 0, sw, sh);
      var data = sctx.getImageData(0, 0, sw, sh).data;
      var gray = grayArray(data);
      var bright = meanOf(gray);
      var sharp = laplacianVariance(gray, sw, sh);
      var score = sharp;
      if (bright < 25 || bright > 230) score *= 0.02;   // too dark / blown out
      if (prevGray) {
        var diff = meanAbsDiff(gray, prevGray);
        if (diff < 3) score *= 0.1;                      // near-duplicate of previous sample
      }
      results.push({ t: t, score: score, sharp: sharp, bright: bright });
      prevGray = gray;
      scanText.textContent = "Scanning… sample " + (i + 1) + " / " + N;
      scanBar.style.width = Math.round(100 * (i + 1) / N) + "%";
      await yieldToUI();
    }
    if (!state.cancelScan && results.length) {
      // Greedy top 3 with a minimum separation of 10% of the duration.
      var sorted = results.slice().sort(function (a, b) { return b.score - a.score; });
      var minGap = state.duration * 0.10;
      var picked = [];
      for (var k = 0; k < sorted.length && picked.length < 3; k++) {
        var cand = sorted[k];
        var ok = true;
        for (var j = 0; j < picked.length; j++) {
          if (Math.abs(picked[j].t - cand.t) < minGap) { ok = false; break; }
        }
        if (ok) picked.push(cand);
      }
      // Capture each winner at full resolution.
      for (var m = 0; m < picked.length; m++) {
        await seekTo(picked[m].t);
        picked[m].blob = await captureBlob();
        picked[m].url = URL.createObjectURL(picked[m].blob);
        picked[m].frame = frameOf(picked[m].t);
      }
      renderSuggestions(picked);
      suggestWrap.hidden = false;
    }
  } catch (e) {
    showError("The scan could not finish: " + (e && e.message ? e.message : e));
  } finally {
    state.scanning = false;
    suggestBtn.disabled = false;
    captureBtn.disabled = false;
    scanWrap.hidden = true;
    await seekTo(restoreTime);
    updateTimeUI();
  }
}

function renderSuggestions(picked) {
  sgrid.innerHTML = "";
  picked.forEach(function (p, rank) {
    var cell = document.createElement("div");
    cell.className = "vg-scell";
    var img = document.createElement("img");
    img.src = p.url;
    img.alt = "Suggested frame at " + fmtTime(p.t);
    cell.appendChild(img);
    var meta = document.createElement("div");
    meta.className = "vg-smeta";
    var line = document.createElement("span");
    line.innerHTML = "";
    var r = document.createElement("span");
    r.className = "vg-srank";
    r.textContent = "#" + (rank + 1) + " SHARPEST · ";
    var tm = document.createElement("span");
    tm.className = "vg-stime";
    tm.textContent = fmtTime(p.t) + " · FRAME " + p.frame;
    line.appendChild(r);
    line.appendChild(tm);
    var sc = document.createElement("span");
    sc.className = "vg-sscore";
    sc.textContent = "sharpness " + Math.round(p.sharp) + " · brightness " + Math.round(p.bright) + " / 255";
    meta.appendChild(line);
    meta.appendChild(sc);
    cell.appendChild(meta);
    var btns = document.createElement("div");
    btns.className = "vg-sbtns";
    var dl = document.createElement("button");
    dl.type = "button";
    dl.className = "vg-chip";
    dl.textContent = "↓ PNG (full size)";
    dl.addEventListener("click", function () {
      saveBlob(p.blob, state.baseName + "-suggested-" + (rank + 1) + "-frame-" + p.frame + ".png");
    });
    var jump = document.createElement("button");
    jump.type = "button";
    jump.className = "vg-chip";
    jump.textContent = "Jump to this moment";
    jump.addEventListener("click", async function () {
      video.pause();
      await seekTo(p.t);
      updateTimeUI();
      video.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    btns.appendChild(dl);
    btns.appendChild(jump);
    cell.appendChild(btns);
    sgrid.appendChild(cell);
  });
}
suggestBtn.addEventListener("click", runSuggest);
scanCancelBtn.addEventListener("click", function () { state.cancelScan = true; });

/* ---------------- wiring ---------------- */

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
    dropzone.classList.add("vg-dragging");
  });
});
["dragleave", "drop"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) {
    e.preventDefault();
    dropzone.classList.remove("vg-dragging");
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

function vgChain(btnId, key, url, label) {
  var btn = document.getElementById(btnId);
  if (!btn) return;
  btn.addEventListener("click", async function () {
    if (!state.captures.length) return;
    var cap = state.captures[state.captures.length - 1];
    var st = document.getElementById("vg-chain-status");
    if (st) st.textContent = "Sending latest still to " + label + "...";
    try {
      await chainHandoff(cap.blob, cap.name, key);
      window.location.href = url;
    } catch (e) {
      if (st) st.textContent = "Handoff failed — download the still and drop it into " + label + " instead.";
    }
  });
}
vgChain("vg2-chain-sg", "snipgif-incoming", "/snipgif/", "SnipGIF");
vgChain("vg2-chain-mm", "meme-maker-incoming", "/meme-maker/", "Meme Maker");
