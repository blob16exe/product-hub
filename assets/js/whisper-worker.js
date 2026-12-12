/* Whisper Transcribe worker — Transformers.js Whisper, fully on-device.
 * The library is loaded from the jsDelivr CDN and the model weights from
 * Hugging Face, once, then cached by the browser (Cache API). Audio data
 * arrives from the page via postMessage and never leaves the device.
 * Cancelling = the page terminates this worker. */
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1";

env.allowLocalModels = false;
env.useBrowserCache = true;

var transcriber = null;
var loadedKey = null;

var MODELS = {
  tiny: "onnx-community/whisper-tiny",
  base: "onnx-community/whisper-base",
  small: "onnx-community/whisper-small"
};

async function load(modelKey) {
  var id = MODELS[modelKey] || MODELS.base;
  var key = id;
  if (transcriber && loadedKey === key) return { device: transcriber.__device || "wasm" };
  if (transcriber && transcriber.dispose) {
    try { await transcriber.dispose(); } catch (e) { /* already gone */ }
    transcriber = null; loadedKey = null;
  }
  var totals = {}; var loaded = {};
  function progress(p) {
    if (p && p.file && typeof p.total === "number" && p.total > 0) {
      totals[p.file] = p.total;
      loaded[p.file] = p.loaded || 0;
      var t = 0, l = 0;
      for (var k in totals) { t += totals[k]; l += Math.min(loaded[k] || 0, totals[k]); }
      self.postMessage({ type: "download-progress", loaded: l, total: t });
    }
  }
  var device = "wasm";
  var pipe = null;
  if (self.navigator && navigator.gpu) {
    try {
      var adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        pipe = await pipeline("automatic-speech-recognition", id, {
          device: "webgpu",
          dtype: { encoder_model: "fp32", decoder_model_merged: "q4" },
          progress_callback: progress
        });
        device = "webgpu";
      }
    } catch (e) { pipe = null; }
  }
  if (!pipe) {
    pipe = await pipeline("automatic-speech-recognition", id, {
      device: "wasm",
      dtype: "q8",
      progress_callback: progress
    });
    device = "wasm";
  }
  pipe.__device = device;
  transcriber = pipe;
  loadedKey = key;
  return { device: device };
}

self.onmessage = async function (e) {
  var msg = e.data || {};
  try {
    if (msg.type === "load") {
      var r = await load(msg.model);
      self.postMessage({ type: "loaded", device: r.device });
      return;
    }
    if (msg.type === "transcribe") {
      if (!transcriber) await load(msg.model);
      var audio = msg.audio; /* Float32Array, 16 kHz mono */
      var RATE = 16000;
      var BLOCK = 90 * RATE;
      var totalBlocks = Math.max(1, Math.ceil(audio.length / BLOCK));
      var allChunks = [];
      for (var b = 0; b < totalBlocks; b++) {
        var slice = audio.subarray(b * BLOCK, Math.min(audio.length, (b + 1) * BLOCK));
        var opts = {
          chunk_length_s: 30,
          stride_length_s: 5,
          return_timestamps: true,
          task: "transcribe"
        };
        if (msg.language) opts.language = msg.language;
        var out = await transcriber(slice, opts);
        var offset = (b * BLOCK) / RATE;
        var chunks = (out && out.chunks && out.chunks.length)
          ? out.chunks
          : [{ timestamp: [0, slice.length / RATE], text: (out && out.text) || "" }];
        chunks.forEach(function (c) {
          var ts = c.timestamp || [0, null];
          allChunks.push({
            timestamp: [
              (ts[0] || 0) + offset,
              (ts[1] === null || ts[1] === undefined) ? null : ts[1] + offset
            ],
            text: c.text || ""
          });
        });
        self.postMessage({
          type: "block-done",
          block: b + 1,
          totalBlocks: totalBlocks,
          chunks: allChunks
        });
      }
      self.postMessage({ type: "done", chunks: allChunks });
      return;
    }
  } catch (err) {
    self.postMessage({ type: "error", message: String((err && err.message) || err) });
  }
};
