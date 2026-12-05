/* Screen Recorder — everything runs in the browser. The screen is
 * captured with getDisplayMedia, optionally mixed with microphone audio
 * through Web Audio, and recorded with MediaRecorder as WebM.
 * No uploads: the recording never leaves the machine. */
"use strict";

var stage = document.getElementById("sr-stage");
var fakewin = document.getElementById("sr-fakewin");
var liveVideo = document.getElementById("sr-live");
var recTime = document.getElementById("sr-rec-time");
var qChip = document.getElementById("sr-q-chip");
var recBtn = document.getElementById("sr-rec-btn");
var recLabel = document.getElementById("sr-rec-label");
var errorBox = document.getElementById("sr-error");
var micToggle = document.getElementById("sr-mic-toggle");
var micState = document.getElementById("sr-mic-state");
var sysToggle = document.getElementById("sr-sys-toggle");
var sysState = document.getElementById("sr-sys-state");
var afterSection = document.getElementById("sr-after");
var player = document.getElementById("sr-player");
var downloadBtn = document.getElementById("sr-download");
var sendBtn = document.getElementById("sr-send");
var fileInfo = document.getElementById("sr-file-info");
var sendStatus = document.getElementById("sr-send-status");
var qChips = Array.prototype.slice.call(document.querySelectorAll(".sr-q"));

var mode = "idle";
var quality = "1080";
var micOn = true;
var sysOn = false;
var recCount = 0;
var recBlob = null;
var recUrl = "";
var recName = "";
var recDuration = 0;
var recWidth = 0;
var recHeight = 0;

var displayStream = null;
var micStream = null;
var audioCtx = null;
var mixedDest = null;
var recorder = null;
var chunks = [];
var startTs = 0;
var timerInt = null;
var trackSettings = { width: 0, height: 0 };

function showError(msg) {
  errorBox.hidden = !msg;
  errorBox.textContent = msg || "";
}

function fmtClock(s) {
  if (!isFinite(s) || s < 0) s = 0;
  var m = Math.floor(s / 60);
  var sec = Math.floor(s % 60);
  return String(m).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
}

function fmtSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return bytes + " B";
}

function fmtDur(s) {
  var total = Math.round(s);
  if (total >= 60) {
    var m = Math.floor(total / 60);
    var sec = total % 60;
    return m + ":" + (sec < 10 ? "0" : "") + sec;
  }
  return total + " s";
}

function setControlsDisabled(disabled) {
  micToggle.disabled = disabled;
  sysToggle.disabled = disabled;
  qChips.forEach(function (chip) { chip.disabled = disabled; });
}

/* ---------------- Toggles + quality ---------------- */

micToggle.addEventListener("click", function () {
  if (mode === "recording") return;
  micOn = !micOn;
  micToggle.classList.toggle("on", micOn);
  micToggle.setAttribute("aria-checked", String(micOn));
  if (micOn) micState.innerHTML = "<b>ON</b>";
  else micState.textContent = "OFF";
});

sysToggle.addEventListener("click", function () {
  if (mode === "recording") return;
  sysOn = !sysOn;
  sysToggle.classList.toggle("on", sysOn);
  sysToggle.setAttribute("aria-checked", String(sysOn));
  sysState.textContent = sysOn ? "ON" : "OFF";
});

qChips.forEach(function (chip) {
  chip.addEventListener("click", function () {
    if (mode === "recording") return;
    quality = chip.getAttribute("data-q") || "1080";
    qChips.forEach(function (c) { c.classList.toggle("sr-chip-on", c === chip); });
    qChip.textContent = quality + "P";
  });
});

/* ---------------- Recording ---------------- */

recBtn.addEventListener("click", function () {
  if (mode === "recording") stopRecording();
  else startRecording();
});

function stopStreamTracks(stream) {
  if (!stream) return;
  stream.getTracks().forEach(function (t) {
    try { t.stop(); } catch (e) { /* already ended */ }
  });
}

async function startRecording() {
  if (mode === "recording") { stopRecording(); return; }
  showError("");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia || typeof MediaRecorder === "undefined") {
    showError("This browser does not offer screen capture. Desktop Chrome or Edge is the safe bet — phones and some browsers cannot share a screen at all.");
    return;
  }

  var videoConstraints = quality === "720"
    ? { width: { max: 1280 }, height: { max: 720 }, frameRate: { ideal: 30 } }
    : { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 30 } };

  try {
    displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: videoConstraints,
      audio: sysOn
    });
  } catch (e) {
    displayStream = null;
    if (e && e.name === "NotAllowedError") {
      showError("Sharing was cancelled — nothing was recorded. Hit Start Recording when you are ready and pick a screen, window or tab.");
    } else {
      showError("Screen capture failed: " + (e && e.message ? e.message : e));
    }
    return;
  }

  if (micOn) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      stopStreamTracks(displayStream);
      displayStream = null;
      micStream = null;
      showError("The microphone could not be opened — permission was denied or no mic was found. Turn MICROPHONE off to record without narration, or allow mic access and try again.");
      return;
    }
  } else {
    micStream = null;
  }

  trackSettings = { width: 0, height: 0 };
  var vt = displayStream.getVideoTracks()[0];
  if (vt) {
    try {
      var s = vt.getSettings();
      trackSettings = { width: s.width || 0, height: s.height || 0 };
    } catch (e) { /* settings are best-effort */ }
    vt.addEventListener("ended", function () {
      if (recorder && recorder.state !== "inactive") stopRecording();
    });
  }

  /* Audio assembly: pass a single source through untouched; mix two
   * sources (system + mic) through Web Audio when both are present. */
  var sources = [];
  if (displayStream.getAudioTracks().length) sources.push(displayStream);
  if (micStream && micStream.getAudioTracks().length) sources.push(micStream);
  var audioTrack = null;
  if (sources.length === 1) {
    audioTrack = sources[0].getAudioTracks()[0];
  } else if (sources.length > 1) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC();
      mixedDest = audioCtx.createMediaStreamDestination();
      sources.forEach(function (src) {
        audioCtx.createMediaStreamSource(src).connect(mixedDest);
      });
      audioTrack = mixedDest.stream.getAudioTracks()[0] || null;
    } catch (e) {
      audioCtx = null;
      mixedDest = null;
      audioTrack = sources[0].getAudioTracks()[0] || null;
    }
  }

  var finalStream = new MediaStream();
  displayStream.getVideoTracks().forEach(function (t) { finalStream.addTrack(t); });
  if (audioTrack) finalStream.addTrack(audioTrack);

  var candidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm"
  ];
  var mimeType = "";
  for (var i = 0; i < candidates.length; i++) {
    if (MediaRecorder.isTypeSupported(candidates[i])) { mimeType = candidates[i]; break; }
  }
  try {
    recorder = mimeType
      ? new MediaRecorder(finalStream, { mimeType: mimeType, videoBitsPerSecond: quality === "1080" ? 8000000 : 5000000 })
      : new MediaRecorder(finalStream);
  } catch (e) {
    stopStreamTracks(displayStream);
    stopStreamTracks(micStream);
    displayStream = null;
    micStream = null;
    showError("Screen capture failed: " + (e && e.message ? e.message : e));
    return;
  }

  chunks = [];
  recorder.ondataavailable = function (e) {
    if (e.data && e.data.size) chunks.push(e.data);
  };
  recorder.onstop = finalizeRecording;
  recorder.start(250);

  mode = "recording";
  recLabel.textContent = "STOP RECORDING";
  recBtn.classList.add("sr-recording");
  stage.classList.add("sr-recording");
  fakewin.hidden = true;
  liveVideo.srcObject = finalStream;
  liveVideo.hidden = false;
  startTs = Date.now();
  recTime.textContent = "REC " + fmtClock(0);
  timerInt = setInterval(function () {
    recTime.textContent = "REC " + fmtClock((Date.now() - startTs) / 1000);
  }, 250);
  setControlsDisabled(true);
}

function stopRecording() {
  if (recorder && recorder.state !== "inactive") {
    recorder.stop();
  }
}

function renderFileInfo() {
  if (!recBlob) return;
  var dims = (recWidth && recHeight) ? recWidth + " × " + recHeight : "— × —";
  fileInfo.innerHTML = recName + " · " + fmtDur(recDuration) + " · " + dims + " · " +
    fmtSize(recBlob.size) +
    " — or hand the same file to <b>Video to GIF</b> and turn the best seconds into a looping GIF, no re-recording.";
}

function finalizeRecording() {
  var type = (recorder && recorder.mimeType) || "video/webm";
  recBlob = new Blob(chunks, { type: type });
  recCount++;
  recName = "screen-recording-" + String(recCount).padStart(3, "0") + ".webm";
  recDuration = (Date.now() - startTs) / 1000;
  recWidth = trackSettings.width || 0;
  recHeight = trackSettings.height || 0;
  if (recUrl) URL.revokeObjectURL(recUrl);
  recUrl = URL.createObjectURL(recBlob);
  player.src = recUrl;
  renderFileInfo();
  if (!recWidth || !recHeight) {
    player.addEventListener("loadedmetadata", function onMeta() {
      player.removeEventListener("loadedmetadata", onMeta);
      if (player.videoWidth) recWidth = player.videoWidth;
      if (player.videoHeight) recHeight = player.videoHeight;
      renderFileInfo();
    });
  }
  sendStatus.textContent = "";
  afterSection.hidden = false;

  /* Cleanup streams and UI. */
  stopStreamTracks(displayStream);
  stopStreamTracks(micStream);
  displayStream = null;
  micStream = null;
  if (audioCtx) {
    try { audioCtx.close(); } catch (e) { /* already closed */ }
    audioCtx = null;
    mixedDest = null;
  }
  recorder = null;
  chunks = [];
  if (timerInt) { clearInterval(timerInt); timerInt = null; }
  liveVideo.srcObject = null;
  liveVideo.hidden = true;
  fakewin.hidden = false;
  recTime.textContent = "REC 00:00";
  stage.classList.remove("sr-recording");
  recBtn.classList.remove("sr-recording");
  recLabel.textContent = "START RECORDING";
  mode = "idle";
  setControlsDisabled(false);
}

/* ---------------- Download + Video-to-GIF handoff ---------------- */

downloadBtn.addEventListener("click", function () {
  if (!recUrl) return;
  var a = document.createElement("a");
  a.href = recUrl;
  a.download = recName || "screen-recording.webm";
  document.body.appendChild(a);
  a.click();
  a.remove();
});

function localHandoffPut(blob, name, key) {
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
          key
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

sendBtn.addEventListener("click", async function () {
  if (!recBlob) return;
  sendStatus.textContent = "Sending to Video to GIF...";
  try {
    await localHandoffPut(recBlob, recName, "video-to-gif-incoming");
    location.href = "/video-to-gif/";
  } catch (e) {
    sendStatus.textContent = "Could not hand the clip over (" + (e && e.message ? e.message : e) +
      "). Download it instead and drop it into Video to GIF manually — same result.";
  }
});
