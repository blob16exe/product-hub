/* Whisper Transcribe — page logic.
 * Privacy contract: the audio file is decoded in this page and handed to a
 * local Web Worker. The only network fetches this tool makes are the
 * Transformers.js library (jsDelivr CDN) and the Whisper model weights
 * (Hugging Face), once, after the consent panel — then the browser cache
 * serves them. No audio, transcript or file name is ever sent anywhere. */
import { cleanSegments, toSRT, toVTT, toTXT, clockLabel } from "/assets/js/whisper-format.js";

var $ = function (id) { return document.getElementById(id); };

/* Measured ONNX file sizes (encoder + merged decoder), Hugging Face API,
 * 12 Dec 2026. WASM path = q8 files; WebGPU path = fp32 encoder + q4 decoder.
 * Tokenizer/config add a few MB on top; sizes shown are rounded up. */
var MODELS = {
  tiny:  { label: "TINY — fastest, roughest", wasmMB: 41,  gpuMB: 120 },
  base:  { label: "BASE — balanced (default)", wasmMB: 77,  gpuMB: 207 },
  small: { label: "SMALL — best accuracy, heavy", wasmMB: 250, gpuMB: 587 }
};
var MAX_MINUTES = 30;

var state = {
  file: null,
  audio: null,        /* Float32Array 16 kHz mono */
  duration: 0,
  worker: null,
  modelLoaded: null,  /* model key currently loaded in worker */
  device: null,
  segments: [],
  busy: false,
  consentGiven: {}    /* model key -> true, this visit */
};

function setStatus(text) { $("wt-status").textContent = text; }
function setError(text) {
  var el = $("wt-error");
  el.textContent = text || "";
  el.hidden = !text;
}
function fmtMB(bytes) { return (bytes / 1048576).toFixed(0) + " MB"; }

function selectedModel() { return $("wt-model").value; }
function selectedLanguage() {
  var v = $("wt-language").value;
  return v === "auto" ? null : v;
}

function updateModelNote() {
  var m = MODELS[selectedModel()];
  $("wt-model-note").textContent =
    "One-time download: about " + m.wasmMB + " MB on CPU (WASM) or about " + m.gpuMB +
    " MB with WebGPU, then cached in your browser. Multilingual — Vietnamese and English included.";
}

/* ---------- audio intake ---------- */
async function decodeFile(file) {
  setError("");
  setStatus("Decoding audio in your browser…");
  var buf = await file.arrayBuffer();
  var ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
  try {
    var decoded = await ctx.decodeAudioData(buf);
    var n = decoded.length;
    var mono = new Float32Array(n);
    var ch = decoded.numberOfChannels;
    for (var c = 0; c < ch; c++) {
      var data = decoded.getChannelData(c);
      for (var i = 0; i < n; i++) mono[i] += data[i] / ch;
    }
    var duration = n / 16000;
    if (duration > MAX_MINUTES * 60) {
      throw new Error("That file is " + clockLabel(duration) + " long. This tool caps at " +
        MAX_MINUTES + " minutes so the page does not run out of memory — trim it and try again.");
    }
    if (duration < 0.5) throw new Error("That file decoded to under half a second of audio. Wrong file?");
    state.audio = mono;
    state.duration = duration;
    state.file = file;
    $("wt-file-info").textContent = file.name + " · " + clockLabel(duration) +
      " of audio · decoded locally, nothing uploaded";
    $("wt-run").disabled = false;
    setStatus("Ready. Pick a model and hit TRANSCRIBE.");
  } finally {
    ctx.close().catch(function () {});
  }
}

function handleFile(file) {
  if (!file) return;
  decodeFile(file).catch(function (err) {
    setError("Could not decode that file (" + (err.message || err) +
      "). Try MP3, WAV, M4A, OGG, FLAC, or an MP4/WebM video.");
    setStatus("");
  });
}

/* ---------- microphone ---------- */
var recorder = null, recChunks = [], recStarted = 0, recTimer = null;
async function toggleRecord() {
  if (recorder && recorder.state === "recording") { recorder.stop(); return; }
  setError("");
  try {
    var stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recChunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = function (e) { if (e.data.size) recChunks.push(e.data); };
    recorder.onstop = function () {
      stream.getTracks().forEach(function (t) { t.stop(); });
      clearInterval(recTimer);
      $("wt-rec-label").textContent = "RECORD FROM MICROPHONE";
      var blob = new Blob(recChunks, { type: recorder.mimeType || "audio/webm" });
      handleFile(new File([blob], "microphone-recording.webm", { type: blob.type }));
    };
    recorder.start();
    recStarted = Date.now();
    $("wt-rec-label").textContent = "STOP RECORDING · 0:00";
    recTimer = setInterval(function () {
      $("wt-rec-label").textContent = "STOP RECORDING · " +
        clockLabel((Date.now() - recStarted) / 1000);
    }, 500);
  } catch (err) {
    setError("Microphone unavailable (" + (err.message || err) + "). You can still drop a file.");
  }
}

/* ---------- worker lifecycle ---------- */
function spawnWorker() {
  if (state.worker) state.worker.terminate();
  state.worker = new Worker("/assets/js/whisper-worker.js", { type: "module" });
  state.modelLoaded = null;
  state.device = null;
  return state.worker;
}

function askConsent(modelKey) {
  return new Promise(function (resolve) {
    if (state.consentGiven[modelKey] || state.modelLoaded === modelKey) return resolve(true);
    var m = MODELS[modelKey];
    var panel = $("wt-consent");
    $("wt-consent-text").innerHTML =
      "First use downloads the <b>" + modelKey + "</b> Whisper model — about <b>" + m.wasmMB +
      " MB</b> on CPU or about <b>" + m.gpuMB + " MB</b> with WebGPU — plus the Transformers.js " +
      "library from a CDN. The model is cached in your browser afterwards and works offline. " +
      "Your audio is <b>not</b> part of this download and never leaves this device. Wi-Fi recommended.";
    panel.hidden = false;
    $("wt-consent-yes").onclick = function () {
      panel.hidden = true;
      state.consentGiven[modelKey] = true;
      resolve(true);
    };
    $("wt-consent-no").onclick = function () {
      panel.hidden = true;
      resolve(false);
    };
  });
}

function showProgress(frac, label) {
  var wrap = $("wt-progress-wrap");
  wrap.hidden = false;
  $("wt-progress-bar").style.width = Math.max(0, Math.min(100, frac * 100)) + "%";
  $("wt-progress-label").textContent = label;
}
function hideProgress() { $("wt-progress-wrap").hidden = true; }

function renderSegments() {
  var box = $("wt-output");
  box.innerHTML = "";
  state.segments.forEach(function (s) {
    var row = document.createElement("div");
    row.className = "wt-seg";
    var t = document.createElement("span");
    t.className = "wt-seg-time";
    t.textContent = clockLabel(s.start);
    var p = document.createElement("p");
    p.textContent = s.text;
    row.appendChild(t); row.appendChild(p);
    box.appendChild(row);
  });
  var has = state.segments.length > 0;
  $("wt-result").hidden = !has;
  if (has) {
    $("wt-result-meta").textContent = state.segments.length + " segments · " +
      clockLabel(state.duration) + " of audio · model: " + (state.modelLoaded || selectedModel()) +
      (state.device ? " · " + (state.device === "webgpu" ? "WebGPU" : "CPU/WASM") : "");
  }
}

async function run() {
  if (!state.audio || state.busy) return;
  var modelKey = selectedModel();
  setError("");
  if (!(await askConsent(modelKey))) { setStatus("Download cancelled — nothing was fetched."); return; }

  state.busy = true;
  $("wt-run").disabled = true;
  $("wt-cancel").hidden = false;
  state.segments = [];
  renderSegments();

  var worker = (state.worker && state.modelLoaded === modelKey) ? state.worker : spawnWorker();
  var needLoad = state.modelLoaded !== modelKey;

  var finish = function () {
    state.busy = false;
    $("wt-run").disabled = false;
    $("wt-cancel").hidden = true;
    hideProgress();
  };

  worker.onmessage = function (e) {
    var msg = e.data || {};
    if (msg.type === "download-progress") {
      var frac = msg.total ? msg.loaded / msg.total : 0;
      showProgress(frac, "Downloading model… " + fmtMB(msg.loaded) + " / " + fmtMB(msg.total));
    } else if (msg.type === "loaded") {
      state.modelLoaded = modelKey;
      state.device = msg.device;
      setStatus("Model ready (" + (msg.device === "webgpu" ? "WebGPU" : "CPU/WASM") + "). Transcribing…");
      showProgress(0, "Transcribing…");
      worker.postMessage({
        type: "transcribe", model: modelKey,
        language: selectedLanguage(), audio: state.audio
      });
    } else if (msg.type === "block-done") {
      showProgress(msg.block / msg.totalBlocks,
        "Transcribing… block " + msg.block + " of " + msg.totalBlocks);
      state.segments = cleanSegments(msg.chunks, state.duration);
      renderSegments();
    } else if (msg.type === "done") {
      state.segments = cleanSegments(msg.chunks, state.duration);
      renderSegments();
      setStatus(state.segments.length
        ? "Done — transcript below. Copy it or download TXT / SRT / VTT."
        : "Done, but no speech was detected. Try the small model or check the audio.");
      finish();
    } else if (msg.type === "error") {
      setError("Transcription failed: " + msg.message +
        " — if this is a memory error, try the tiny/base model or a shorter file.");
      setStatus("");
      state.modelLoaded = null;
      finish();
    }
  };
  worker.onerror = function (err) {
    setError("Worker error: " + (err.message || "could not load the library/model") +
      ". Check your connection for the first download, then retry.");
    setStatus("");
    finish();
  };

  if (needLoad) {
    setStatus("Loading model (first time downloads it, then it is cached)…");
    showProgress(0, "Preparing download…");
    worker.postMessage({ type: "load", model: modelKey });
  } else {
    setStatus("Transcribing…");
    showProgress(0, "Transcribing…");
    worker.postMessage({
      type: "transcribe", model: modelKey,
      language: selectedLanguage(), audio: state.audio
    });
  }
}

function cancel() {
  if (state.worker) state.worker.terminate();
  state.worker = null;
  state.modelLoaded = null;
  state.busy = false;
  $("wt-run").disabled = !state.audio;
  $("wt-cancel").hidden = true;
  hideProgress();
  setStatus("Cancelled. The worker was stopped; a partly downloaded model may resume from cache next time.");
}

/* ---------- export ---------- */
function download(name, text, type) {
  var a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: type }));
  a.download = name;
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
}
function baseName() {
  var n = state.file ? state.file.name.replace(/\.[^.]+$/, "") : "transcript";
  return n || "transcript";
}

/* ---------- wire up ---------- */
/* Remembered on this device only (localStorage): the model + language
 * picked last time, so a repeat visit continues where it left off.
 * No audio, transcript or file is ever stored. */
var WT_SETTINGS_KEY = "blob-whisper-settings-v1";
function saveWtSettings() {
  try {
    localStorage.setItem(WT_SETTINGS_KEY, JSON.stringify({
      model: $("wt-model") ? $("wt-model").value : undefined,
      language: $("wt-language") ? $("wt-language").value : undefined
    }));
  } catch (e) {}
}
function restoreWtSettings() {
  var raw = null;
  try { raw = localStorage.getItem(WT_SETTINGS_KEY); } catch (e) {}
  if (!raw) return;
  var cfg = null;
  try { cfg = JSON.parse(raw); } catch (e) { return; }
  if (!cfg) return;
  if (cfg.model && $("wt-model")) {
    var hasModel = false;
    for (var i = 0; i < $("wt-model").options.length; i++) {
      if ($("wt-model").options[i].value === cfg.model) { hasModel = true; break; }
    }
    if (hasModel) $("wt-model").value = cfg.model;
  }
  if (cfg.language && $("wt-language")) {
    var hasLang = false;
    for (var j = 0; j < $("wt-language").options.length; j++) {
      if ($("wt-language").options[j].value === cfg.language) { hasLang = true; break; }
    }
    if (hasLang) $("wt-language").value = cfg.language;
  }
}
function init() {
  restoreWtSettings();
  updateModelNote();
  $("wt-model").addEventListener("change", updateModelNote);
  $("wt-model").addEventListener("change", saveWtSettings);
  $("wt-language").addEventListener("change", saveWtSettings);
  $("wt-file").addEventListener("change", function (e) { handleFile(e.target.files[0]); });
  var drop = $("wt-drop");
  drop.addEventListener("click", function () { $("wt-file").click(); });
  ["dragover", "dragenter"].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("wt-drop-on"); });
  });
  ["dragleave", "drop"].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("wt-drop-on"); });
  });
  drop.addEventListener("drop", function (e) {
    handleFile(e.dataTransfer.files && e.dataTransfer.files[0]);
  });
  $("wt-rec").addEventListener("click", toggleRecord);
  $("wt-run").addEventListener("click", run);
  $("wt-cancel").addEventListener("click", cancel);
  $("wt-copy").addEventListener("click", function () {
    var text = toTXT(state.segments, $("wt-copy-ts").checked);
    navigator.clipboard.writeText(text).then(function () {
      setStatus("Transcript copied to clipboard.");
    }).catch(function () { setError("Clipboard blocked by the browser — use a download instead."); });
  });
  $("wt-dl-txt").addEventListener("click", function () {
    download(baseName() + ".txt", toTXT(state.segments, $("wt-copy-ts").checked), "text/plain");
  });
  $("wt-dl-srt").addEventListener("click", function () {
    download(baseName() + ".srt", toSRT(state.segments), "text/plain");
  });
  $("wt-dl-vtt").addEventListener("click", function () {
    download(baseName() + ".vtt", toVTT(state.segments), "text/vtt");
  });
}
init();
