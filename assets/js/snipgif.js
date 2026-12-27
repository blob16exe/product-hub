/* SnipGIF — 100% client-side animated background removal.
 *
 * Pipeline: extract frames (GIF via gifuct-js, animated WebP via the
 * ImageDecoder API with a libwebp-WASM fallback, MP4 via <video>
 * seek-stepping) -> run an ONNX segmentation
 * model per frame with onnxruntime-web (WASM) -> composite the predicted mask
 * as the alpha channel -> preview + export (transparent GIF, PNG sequence
 * .zip, alpha WebM). Files can be queued as a batch (one model load for the
 * whole queue), an optional sticker effect (wobble / shake / bounce) is
 * baked into every export, and when the page is cross-origin isolated the
 * WASM runtime uses up to 4 threads instead of 1.
 *
 * Models (see MODELS below). DEFAULT: BiRefNet_lite (MIT, clevr-tools web
 * export of ZhengPeng7's weights) — 512x512 on WASM (~101 MB), 768x768 on
 * WebGPU (~104 MB). Plain /255 pixels + ImageNet mean/std; output is
 * logits, so the mask is a plain sigmoid — NO per-frame max rescaling and
 * NO min-max stretch (both would be wrong for it). Verified 2026-12-15 on
 * this VM (onnxruntime CPU, 1 thread): 512 loads ~7 s, ~4-5 s per
 * ~1024 px image; 768 loads ~7 s, ~10-12 s per image; masks eye-checked
 * good on 5/5 test images. Published quality (clevr.tools, 96 photos):
 * mean IoU 0.954 (512) / 0.966 (768) vs 0.874 for ISNet.
 * LEGACY (manual modes only): u2net and isnet-general-use — the same
 * open-source models the rembg project uses, with rembg's exact
 * preprocessing (see preprocess()):
 *   - u2net: 320x320 input, mean [.485,.456,.406], std [.229,.224,.225]
 *   - isnet: 1024x1024 input, mean [.5,.5,.5], std [1,1,1]
 *   both: pixels scaled by the frame's own max, mask min-max normalized.
 * Model files are self-hosted on this origin: each model is split into
 * ~20 MB chunks under /assets/models/ (Cloudflare Pages caps single files
 * at 25 MB), fetched part by part at runtime and reassembled in the
 * browser. The files are byte-identical to the official rembg GitHub
 * release (verified 2026-11-22: sizes 175,997,641 / 178,648,008 bytes and
 * MD5s 60024c5c889badc19c04ad937298a77b / fc16ebd8b0c10d971d3513d564d01e29
 * match rembg's published checksums; chunk reassembly re-verified by MD5
 * before deploy). Hugging Face mirrors are kept only as a last-resort
 * fallback if the same-origin chunks cannot be fetched.
 *
 * BiRefNet_lite chunk reassembly verified 2026-12-15 by MD5 against the
 * downloaded files (512: fa0f253bdfeb4bddfa09581314249993,
 * 768: e91f7bbb839236457f99f6ca4a08c63b); both files match clevr-tools'
 * published sizes byte-for-byte (101,066,931 / 104,329,641).
 *
 * MODE / AUTO heuristic: unless the user forces a model, use BiRefNet_lite
 * — the 768 build when the browser offers WebGPU, otherwise the 512 build
 * on WASM. The chosen model is always reported in the UI. The old rembg
 * models stay as manual options (PERSON + PROPS / DARK SCENE).
 *
 * WEBGPU: tried first for the 768 build only; any failure falls back to
 * the 512 build on WASM (the 768 build is too slow on a CPU to be worth
 * running there). The 768 model is fp32 arithmetic (fp16 weight storage,
 * cast back to fp32 on load), NOT int8 — the reported int8+WebGPU
 * silent-wrong-mask failure mode does not apply. WebGPU itself could not
 * be exercised on this VM (no GPU, no headless browser): provider
 * selection + fallback is code-reviewed, the WASM path is measured above,
 * and a real-browser check on a GPU machine is still owed.
 *
 * Limits (stated in the UI): animations (GIF / animated WebP) are capped
 * at ~15 seconds and 200 frames; still images (PNG / JPG / WebP) are cut
 * as a single frame and exported as one transparent PNG; video files
 * (MP4 / WebM) are capped at 60 seconds and 300 sampled frames, with
 * user-picked resolution (original / 720p / 480p) and sampling rate
 * (auto / 30 / 24 / 15 / 10 fps). Frames wider than 1280px are
 * downscaled, and very long animations are downscaled further to keep
 * browser memory sane. Processing can be cancelled between frames; a
 * cancelled file returns to the queue with its partial output discarded.
 *
 * Multi-frame clips are cut with clip-global mask statistics and
 * temporal mask smoothing (see processClip): per-frame normalization
 * used to re-gain every frame independently, and the GIF encoder's
 * 1-bit alpha snap turned that wobble into visible edge flicker.
 */

"use strict";

var ORT_VERSION = "1.20.1";
var ORT_DIST = "https://cdn.jsdelivr.net/npm/onnxruntime-web@" + ORT_VERSION + "/dist/";

var MODELS = {
  birefnet512: {
    label: "FAST (BiRefNet_lite 512)",
    kind: "birefnet",
    size: 512,
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    clip: false,
    bytes: 101066931,
    parts: 5,
    chunkBase: "/assets/models/birefnet512.part",
    urls: [
      "https://huggingface.co/clevr-tools/birefnet-lite-web/resolve/main/birefnet_lite_512_fp16w.onnx"
    ]
  },
  birefnet768: {
    label: "QUALITY (BiRefNet_lite 768)",
    kind: "birefnet",
    size: 768,
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    clip: false,
    bytes: 104329641,
    parts: 5,
    chunkBase: "/assets/models/birefnet768.part",
    urls: [
      "https://huggingface.co/clevr-tools/birefnet-lite-web/resolve/main/birefnet_lite_768_fp16w.onnx"
    ]
  },
  u2net: {
    label: "PERSON + PROPS (u2net)",
    kind: "rembg",
    size: 320,
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    clip: true,
    bytes: 175997641,
    parts: 9,
    chunkBase: "/assets/models/u2net.part",
    urls: [
      "https://huggingface.co/tomjackson2023/rembg/resolve/main/u2net.onnx",
      "https://huggingface.co/lucasfaesa/rembg-models/resolve/main/u2net.onnx"
    ]
  },
  isnet: {
    label: "DARK SCENE (ISNet)",
    kind: "rembg",
    size: 1024,
    mean: [0.5, 0.5, 0.5],
    std: [1.0, 1.0, 1.0],
    clip: false,
    bytes: 178648008,
    parts: 9,
    chunkBase: "/assets/models/isnet.part",
    urls: [
      "https://huggingface.co/tomjackson2023/rembg/resolve/main/isnet-general-use.onnx",
      "https://huggingface.co/lucasfaesa/rembg-models/resolve/main/isnet-general-use.onnx"
    ]
  }
};

var MAX_DURATION_MS = 15500;   // ~15 s cap for animations, small grace included
var MAX_FRAMES = 200;
var VIDEO_MAX_DURATION_MS = 60500; // 60 s cap for video files, small grace included
var VIDEO_MAX_FRAMES = 300;        // sampled-frame budget for video files
var MAX_WIDTH = 1280;
var MEMORY_BUDGET = 350 * 1024 * 1024; // bytes, both frame sets (before+after)

/* ---------------- DOM ---------------- */
function $(id) { return document.getElementById(id); }
var dropzone = $("dropzone"), fileInput = $("file-input"),
    fileInfo = $("file-info"), errorBox = $("error-box"),
    modeSelect = $("mode-select"), previewSelect = $("preview-select"),
    processBtn = $("process-btn"),
    progressWrap = $("progress-wrap"), progressText = $("progress-text"),
    progressBar = $("progress-bar"), modelStatus = $("model-status"),
    previewWrap = $("preview-wrap"), beforeCanvas = $("before-canvas"),
    afterCanvas = $("after-canvas"), afterBox = $("after-box"),
    playbackRow = $("playback-row"), playpauseBtn = $("playpause-btn"),
    frameReadout = $("frame-readout"),
    downloadRow = $("download-row"), downloadPngBtn = $("download-png"),
    downloadWebmBtn = $("download-webm"), webmNote = $("webm-note"),
    downloadStatus = $("download-status"),
    chipPng = $("chip-png"), chipWebm = $("chip-webm"), chipGif = $("chip-gif"),
    queueWrap = $("queue-wrap"), queueRows = $("queue-rows"),
    queueSummary = $("queue-summary"),
    downloadGifBtn = $("download-gif"), downloadAllBtn = $("download-all"),
    fxIntensity = $("fx-intensity"), fxIntensityVal = $("fx-intensity-val");
var cancelBtn = $("cancel-btn"), downloadPngSingleBtn = $("download-png-single"),
    vresSelect = $("vres-select"), vfpsSelect = $("vfps-select");
var capWarning = $("cap-warning"), exportDimsEl = $("export-dims");
var afterLabel = document.querySelector(".sg-label-after");
/* v1 upgrade (2026-12-27): trim + target size + share */
var trimWrap = $("trim-wrap"), trimStripWrap = $("trim-strip-wrap"),
    trimStrip = $("trim-strip"), trimKeepbox = $("trim-keepbox"),
    trimStartTime = $("trim-start-time"), trimEndTime = $("trim-end-time"),
    trimRead = $("trim-read"),
    sizeWrap = $("size-wrap"), sizeEst = $("size-est"),
    shareBtn = $("share-gif-btn"), copyLinkBtn = $("copy-link-btn"),
    shareBox = $("share-box"), shareNote = $("share-note"),
    shareStatus = $("share-status");
var fxChips = {
  none: $("fx-none"), wobble: $("fx-wobble"),
  shake: $("fx-shake"), bounce: $("fx-bounce")
};

/* ---------------- State ----------------
 * The queue holds one item per file:
 *   { id, name, baseName, status, error, progress,
 *     frames, firstFrame, delays, frameCount, width, height, totalMs,
 *     outputs, cumMs, totalOutMs, thumb }
 * status: reading -> queued -> processing -> done | error.
 * state.frames / state.outputs / state.width / state.height mirror the
 * ACTIVE item so the preview + download code has one obvious data source. */
var MAX_QUEUE = 5;
var state = {
  fileName: "snipgif",
  frames: [],          // [{ imageData, delayMs }] source frames (composited)
  width: 0, height: 0,
  outputs: [],         // [{ imageData, delayMs }] cutout frames
  sessions: {},        // modelKey -> ort.InferenceSession
  modelBuffers: {},    // modelKey -> ArrayBuffer
  busy: false,
  playing: false,
  playTimer: null,
  playIndex: 0,
  queue: [],
  activeId: 0,
  itemSeq: 0,
  outputFormat: "gif", // 'gif' | 'png' | 'webm' — the highlighted OUTPUT chip
  effect: "none",      // 'none' | 'wobble' | 'shake' | 'bounce'
  intensity: 5,        // 1..10
  fxCache: null,       // { item, effect, intensity, result } for export frames
  threads: 1,          // WASM threads actually in use (set in getSession)
  provider: "wasm",    // "webgpu" when the 768 session actually runs on the GPU (set in getSession)
  sessionKey: "",      // model key of the session actually created (getSession may fall back 768 -> 512)
  cancelRequested: false, // set by the CANCEL button; checked between frames
  videoRes: "orig",    // 'orig' | '720' | '480' — video extraction height cap
  videoFps: "auto",    // 'auto' | '30' | '24' | '15' | '10' — video sampling rate
  brushMode: "off",    // 'off' | 'erase' | 'restore' — manual mask brush
  brushSize: 40,       // brush diameter in image pixels
  shownIndex: 0,       // frame index currently on the preview
  targetSize: "10mb",  // '10mb' | '5mb' | '1mb' | 'orig' — GIF export target (v1)
  sizeEstimate: null,  // last estimate { bytes, rung, fits, outFrames } for the active item
  sizeEstimateKey: "", // cache key for sizeEstimate
  shareFilesOk: false  // navigator.canShare({ files }) for a GIF, checked in showResults
};

function activeItem() {
  for (var i = 0; i < state.queue.length; i++) {
    if (state.queue[i].id === state.activeId) return state.queue[i];
  }
  return null;
}

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.hidden = !msg;
}
function setProgress(frac, text) {
  progressBar.style.width = Math.round(frac * 100) + "%";
  if (text) progressText.textContent = text;
}
function yieldToUI() { return new Promise(function (r) { setTimeout(r, 0); }); }

/* Paint first, then run a long step: two animation frames give the
 * browser a chance to actually show the status text before the main
 * thread goes busy (ORT session creation can block it for seconds). */
function yieldToPaint() {
  return new Promise(function (resolve) {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(function () { requestAnimationFrame(function () { resolve(); }); });
    } else { setTimeout(resolve, 30); }
  });
}

/* Race a promise against a timeout. The loser keeps running in the
 * background — ORT has no cancel for session creation — so a late
 * rejection is swallowed here and never surfaces as an unhandled error. */
function withTimeout(promise, ms, label) {
  var timer = null;
  var timeout = new Promise(function (_, reject) {
    timer = setTimeout(function () { reject(new Error(label + " timed out after " + Math.round(ms / 1000) + " s")); }, ms);
  });
  return Promise.race([promise, timeout]).then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); promise.catch(function () {}); throw e; });
}

/* ---------------- File type sniffing ---------------- */
function sniffType(buf, name) {
  var b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "gif"; // GIF8
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return "png"; // PNG
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return "jpeg"; // JPEG SOI
  if (b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3) return "video"; // EBML (WebM)
  var s = "";
  for (var i = 4; i < 8; i++) s += String.fromCharCode(b[i]);
  if (s === "ftyp") return "video";
  var ext = (name.split(".").pop() || "").toLowerCase();
  if (ext === "gif" || ext === "webp" || ext === "png") return ext;
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "mp4" || ext === "webm" || ext === "mov") return "video";
  return null;
}

/* ---------------- Frame extraction ---------------- */
// A frame is { imageData, delayMs } — full-frame, already composited.

async function extractGif(buf) {
  var mod = await import("https://cdn.jsdelivr.net/npm/gifuct-js@2.1.2/+esm");
  var gif = mod.parseGIF(buf);
  var raw = mod.decompressFrames(gif, true);
  if (!raw.length) throw new Error("No frames found in this GIF.");
  // Canvas size = union of all frame rectangles (GIF patches can be partial).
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
      delayMs: Math.max(20, f.delay || 100)
    });
    if (f.disposalType === 2) {
      ctx.clearRect(f.dims.left, f.dims.top, f.dims.width, f.dims.height);
    } else if (f.disposalType === 3 && snapshot) {
      ctx.putImageData(snapshot, 0, 0);
    }
  }
  return frames;
}

async function extractWebp(file) {
  var buf = await file.arrayBuffer();
  var primaryError = null;
  if ("ImageDecoder" in window) {
    try {
      var frames = await extractWebpViaImageDecoder(buf);
      if (frames.length) return frames;
      primaryError = new Error("ImageDecoder returned no frames.");
    } catch (e) { primaryError = e; }
  } else {
    primaryError = new Error("This browser has no ImageDecoder API.");
  }
  // Fallback: libwebp itself, compiled to WASM (libwebp-wasm, pinned below).
  // It demuxes and composites animated WebP on its own — no ImageDecoder
  // involved. This covers browsers without WebCodecs image decoding
  // (Firefox/Safari) AND files that strict demuxers refuse to expose a
  // track for while libwebp accepts them (the short36 test file is one:
  // Chrome's ImageDecoder reports no image track for it and ffmpeg rejects
  // it outright, yet libwebp/PIL decode all 37 frames — verified bit-exact
  // against PIL in Node, see build log 2026-11-22).
  try {
    return await extractWebpViaLibwebp(buf);
  } catch (fallbackError) {
    throw new Error("Could not decode this WebP file. ImageDecoder said: " +
      (primaryError && primaryError.message) + " The built-in libwebp decoder said: " +
      ((fallbackError && fallbackError.message) || fallbackError));
  }
}

var LIBWEBP_WASM_URL = "https://cdn.jsdelivr.net/npm/libwebp-wasm@0.1.6/+esm";

async function extractWebpViaLibwebp(buf) {
  var mod = await import(LIBWEBP_WASM_URL);
  var decoded = await mod.decode(new Uint8Array(buf));
  if (!decoded || !decoded.frameList || !decoded.frameList.length) {
    throw new Error("No frames found in this WebP.");
  }
  var frames = [];
  var prevTs = 0;
  for (var i = 0; i < decoded.frameList.length; i++) {
    var item = decoded.frameList[i];
    // libwebp reports each frame's cumulative END timestamp (ms since the
    // animation start); a frame's duration is the delta from the previous
    // frame's timestamp. Verified against the ANMF headers of the test
    // file: deltas are exactly its 66/67 ms frame durations.
    var delayMs = Math.max(20, Math.round(item.timestamp - prevTs) || 100);
    prevTs = item.timestamp;
    frames.push({
      imageData: new ImageData(item.data, decoded.width, decoded.height),
      delayMs: delayMs
    });
  }
  return frames;
}

async function extractWebpViaImageDecoder(buf) {
  var decoder = new ImageDecoder({ data: buf, type: "image/webp", preferAnimation: true });
  try {
    await decoder.completed;
    if (decoder.tracks && decoder.tracks.ready) {
      try { await decoder.tracks.ready; } catch (e) { /* track list stays best-effort */ }
    }
    var track = decoder.tracks.selectedTrack;
    if (!track) {
      // Chrome does not always pre-select a track for animated WebP, even
      // after `completed` resolves. Scan the track list for the first
      // usable image track and select it explicitly before giving up.
      for (var i = 0; i < decoder.tracks.length; i++) {
        var candidate = decoder.tracks[i];
        if (candidate && candidate.frameCount > 0) {
          candidate.selected = true;
          track = candidate;
          break;
        }
      }
      if (!track && decoder.tracks.length) {
        decoder.tracks[0].selected = true;
        track = decoder.tracks[0];
      }
    }
    if (!track) throw new Error("No image track found in this WebP file.");
    var count = track.frameCount;
    if (!count) throw new Error("The image track in this WebP reports no frames.");
    var frames = [];
    for (var i = 0; i < count; i++) {
      var result = await decoder.decode({ frameIndex: i });
      var img = result.image;
      var canvas = document.createElement("canvas");
      canvas.width = img.displayWidth; canvas.height = img.displayHeight;
      var ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      var delayMs = img.duration ? Math.max(20, Math.round(img.duration / 1000)) : 100;
      frames.push({ imageData: ctx.getImageData(0, 0, canvas.width, canvas.height), delayMs: delayMs });
      img.close();
    }
    if (!frames.length) throw new Error("No frames found in this WebP.");
    return frames;
  } finally {
    decoder.close();
  }
}

/* Still image (PNG / JPG): decoded through an <img> element into a single
 * frame. Its cutout is exported as one transparent PNG (see Downloads). */
function extractImage(file) {
  return new Promise(function (resolve, reject) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    var done = false;
    var timer = setTimeout(function () { fail("Timed out reading this image — the file may be damaged."); }, 15000);
    function fail(msg) {
      if (done) return; done = true; clearTimeout(timer);
      URL.revokeObjectURL(url); reject(new Error(msg));
    }
    img.addEventListener("error", function () { fail("Could not read this image file."); });
    img.addEventListener("load", function () {
      if (done) return;
      try {
        clearTimeout(timer);
        var canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        if (!canvas.width || !canvas.height) { fail("This image has no readable size."); return; }
        var ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        var frames = [{ imageData: ctx.getImageData(0, 0, canvas.width, canvas.height), delayMs: 100 }];
        done = true;
        URL.revokeObjectURL(url);
        resolve(frames);
      } catch (e) { fail(e.message || "Image decoding failed."); }
    });
    img.src = url;
  });
}

/* Video (MP4 / WebM): seek-stepping at a user-picked sampling rate and
 * optional height cap. 60 s cap, 300 sampled frames max — the frame
 * budget is what keeps browser memory and processing time survivable. */
function extractMp4(file, opts) {
  opts = opts || {};
  var fps = opts.fps || 15;
  var maxH = opts.maxH || 0; // 0 = native height
  return new Promise(function (resolve, reject) {
    var url = URL.createObjectURL(file);
    var video = document.createElement("video");
    video.muted = true; video.playsInline = true; video.preload = "auto";
    video.src = url;
    var done = false;
    function fail(msg) { if (!done) { done = true; URL.revokeObjectURL(url); reject(new Error(msg)); } }
    video.addEventListener("error", function () { fail("Could not read this video file."); });
    // A damaged or half-downloaded file can leave the video element silent
    // forever — neither metadata nor an error event. Do not hang the UI.
    var metaTimer = setTimeout(function () { fail("Timed out waiting for this video's metadata — the file may be damaged."); }, 15000);
    video.addEventListener("loadedmetadata", async function () {
      clearTimeout(metaTimer);
      if (done) return;
      try {
        var duration = video.duration;
        if (!isFinite(duration) || duration <= 0) { fail("Could not read this video's duration."); return; }
        if (duration * 1000 > VIDEO_MAX_DURATION_MS) {
          fail("This video is " + duration.toFixed(1) + "s — SnipGIF caps video input at 60 seconds. Trim it and try again.");
          return;
        }
        var count = Math.min(VIDEO_MAX_FRAMES, Math.max(1, Math.round(duration * fps)));
        var step = duration / count;
        var vw = video.videoWidth, vh = video.videoHeight;
        if (maxH && vh > maxH) { vw = Math.max(2, Math.round(vw * maxH / vh)); vh = maxH; }
        var canvas = document.createElement("canvas");
        canvas.width = vw; canvas.height = vh;
        var ctx = canvas.getContext("2d", { willReadFrequently: true });
        var frames = [];
        for (var i = 0; i < count; i++) {
          await seekTo(video, Math.min(i * step, duration - 0.01));
          ctx.drawImage(video, 0, 0, vw, vh);
          frames.push({
            imageData: ctx.getImageData(0, 0, vw, vh),
            delayMs: Math.round(step * 1000)
          });
        }
        done = true;
        URL.revokeObjectURL(url);
        resolve(frames);
      } catch (e) { fail(e.message || "Video decoding failed."); }
    });
  });
}
function seekTo(video, t) {
  return new Promise(function (resolve, reject) {
    // Already parked on the target time with data decoded (notably t=0 on
    // the first frame): some browsers fire no 'seeked' event for a no-op
    // seek, which would otherwise stall until the timeout below.
    if (video.readyState >= 2 && Math.abs(video.currentTime - t) < 0.002) { resolve(); return; }
    var timer = setTimeout(function () { reject(new Error("Timed out while reading the video.")); }, 8000);
    function onSeeked() {
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      resolve();
    }
    video.addEventListener("seeked", onSeeked);
    video.currentTime = t;
  });
}

/* Downsample to the frame cap, folding skipped frames' delays into the
   previous kept frame so total duration is preserved. */
function capFrames(frames) {
  if (frames.length <= MAX_FRAMES) return frames;
  var out = [];
  var step = frames.length / MAX_FRAMES;
  for (var i = 0; i < MAX_FRAMES; i++) {
    var start = Math.floor(i * step);
    var end = Math.floor((i + 1) * step);
    var delay = 0;
    for (var j = start; j < end; j++) delay += frames[j].delayMs;
    var f = frames[start];
    out.push({ imageData: f.imageData, delayMs: delay });
  }
  return out;
}

function scaleFrames(frames, scale) {
  if (scale >= 1) return frames;
  return frames.map(function (f) {
    var w = Math.max(1, Math.round(f.imageData.width * scale));
    var h = Math.max(1, Math.round(f.imageData.height * scale));
    var src = document.createElement("canvas");
    src.width = f.imageData.width; src.height = f.imageData.height;
    src.getContext("2d").putImageData(f.imageData, 0, 0);
    var dst = document.createElement("canvas");
    dst.width = w; dst.height = h;
    var dctx = dst.getContext("2d", { willReadFrequently: true });
    dctx.imageSmoothingEnabled = true; dctx.imageSmoothingQuality = "high";
    dctx.drawImage(src, 0, 0, w, h);
    return { imageData: dctx.getImageData(0, 0, w, h), delayMs: f.delayMs };
  });
}

/* ---------------- Batch queue ---------------- */
/* Read + validate one file into a queue item. Throws Error with a
 * user-facing message on any problem; the caller records it on the item
 * and keeps going with the rest of the batch. */
async function readItemFrames(item, file) {
  var buf = await file.arrayBuffer();
  var type = sniffType(buf, file.name);
  if (!type) throw new Error("Not a GIF, image, animated WebP or video file.");
  item.type = type;
  var frames;
  if (type === "gif") frames = await extractGif(buf);
  else if (type === "webp") frames = await extractWebp(file);
  else if (type === "png" || type === "jpeg") frames = await extractImage(file);
  else {
    var fps = state.videoFps === "auto" ? 15 : Number(state.videoFps);
    var maxH = state.videoRes === "720" ? 720 : state.videoRes === "480" ? 480 : 0;
    frames = await extractMp4(file, { fps: fps, maxH: maxH });
  }
  // A still image (or a 1-frame WebP) is a picture, not an animation: it
  // exports as a single transparent PNG instead of an animation format.
  item.kind = (type === "png" || type === "jpeg" || (type === "webp" && frames.length === 1))
    ? "image" : (type === "video" ? "video" : "anim");

  var totalMs = frames.reduce(function (s, f) { return s + f.delayMs; }, 0);
  var capMs = type === "video" ? VIDEO_MAX_DURATION_MS : MAX_DURATION_MS;
  if (totalMs > capMs && item.kind !== "image") {
    throw new Error("Runs " + (totalMs / 1000).toFixed(1) + "s — over the " + (type === "video" ? "60s" : "~15s") + " cap.");
  }
  item.origFrameCount = frames.length;
  if (item.kind !== "video") frames = capFrames(frames);
  item.cappedTo = frames.length;

  // Memory/size guards: max width, then a total-memory budget.
  var w = frames[0].imageData.width, h = frames[0].imageData.height;
  var scale = Math.min(1, MAX_WIDTH / w);
  var estBytes = w * scale * (h * scale) * frames.length * 8;
  if (estBytes > MEMORY_BUDGET) scale *= Math.sqrt(MEMORY_BUDGET / estBytes);
  if (scale < 1) frames = scaleFrames(frames, scale);

  item.frames = frames;
  item.firstFrame = frames[0];
  item.delays = frames.map(function (f) { return f.delayMs; });
  item.frameCount = frames.length;
  item.width = frames[0].imageData.width;
  item.height = frames[0].imageData.height;
  item.totalMs = totalMs;
  item.thumb = makeThumb(frames[0].imageData);
}

function makeThumb(imageData) {
  try {
    var src = document.createElement("canvas");
    src.width = imageData.width; src.height = imageData.height;
    src.getContext("2d").putImageData(imageData, 0, 0);
    var c = document.createElement("canvas");
    c.width = 44; c.height = 44;
    var ctx = c.getContext("2d");
    var s = Math.max(44 / imageData.width, 44 / imageData.height);
    var dw = imageData.width * s, dh = imageData.height * s;
    ctx.drawImage(src, (44 - dw) / 2, (44 - dh) / 2, dw, dh);
    return c.toDataURL("image/png");
  } catch (e) { return ""; }
}

function queueCounts() {
  var c = { done: 0, processing: 0, queued: 0, error: 0, reading: 0, total: state.queue.length };
  state.queue.forEach(function (it) {
    if (it.status === "done") c.done++;
    else if (it.status === "processing") c.processing++;
    else if (it.status === "queued") c.queued++;
    else if (it.status === "error") c.error++;
    else if (it.status === "reading") c.reading++;
  });
  return c;
}

function renderQueue() {
  var c = queueCounts();
  queueWrap.hidden = state.queue.length === 0;
  var parts = [];
  if (c.done) parts.push(c.done + " done");
  if (c.processing) parts.push(c.processing + " processing");
  if (c.queued) parts.push(c.queued + " queued");
  if (c.error) parts.push(c.error + " error");
  if (c.reading) parts.push(c.reading + " reading");
  queueSummary.textContent = parts.join(" · ");

  queueRows.innerHTML = "";
  state.queue.forEach(function (it) {
    var row = document.createElement("div");
    row.className = "sg-qrow" + (it.id === state.activeId ? " sg-qrow-active" : "");
    var meta = "";
    if (it.status === "reading") meta = "reading...";
    else if (it.status === "error") meta = it.error || "Could not read this file.";
    else if (it.kind === "image") meta = "image · " + it.width + "×" + it.height;
    else meta = it.frameCount + " frames · " + it.width + "×" + it.height +
      (it.cappedTo && it.origFrameCount > it.cappedTo
        ? " · ⚠ merged down from " + it.origFrameCount + " frames (cap " + it.cappedTo + ")"
        : "");
    var statusHtml = "", statusCls = "sg-qstatus";
    if (it.status === "done") { statusHtml = "&#10003; DONE"; statusCls += " sg-done"; }
    else if (it.status === "processing") { statusHtml = "PROCESSING " + (it.progress || 0) + "%"; statusCls += " sg-proc"; }
    else if (it.status === "error") { statusHtml = "ERROR"; statusCls += " sg-err"; }
    else if (it.status === "reading") statusHtml = "READING";
    else statusHtml = "QUEUED";
    row.innerHTML =
      (it.thumb ? '<img class="sg-qthumb" alt="" src="' + it.thumb + '">' : '<span class="sg-qthumb"></span>') +
      '<span class="sg-qmain"><span class="sg-qname"></span><br><span class="sg-qmeta"></span>' +
      (it.status === "processing" ? '<span class="sg-qbar"><span style="width:' + (it.progress || 0) + '%"></span></span>' : "") +
      '</span>' +
      '<span class="' + statusCls + '">' + statusHtml + '</span>' +
      '<button type="button" class="sg-qremove" title="Remove from queue" aria-label="Remove ' +
      it.name.replace(/"/g, "&quot;") + '">&times;</button>';
    row.querySelector(".sg-qname").textContent = it.name;
    row.querySelector(".sg-qmeta").textContent = meta;
    row.querySelector(".sg-qremove").addEventListener("click", function (e) {
      e.stopPropagation();
      removeItem(it.id);
    });
    row.addEventListener("click", function () {
      if (it.status === "done" || it.status === "queued") setActive(it, true);
    });
    queueRows.appendChild(row);
  });
  updateDownloadAll();
  refreshStickerUseLast();
}

function updateDownloadAll() {
  var c = queueCounts();
  var show = c.done >= 2;
  downloadAllBtn.hidden = !show;
  if (show) downloadAllBtn.textContent = "DOWNLOAD ALL — " + c.done + " FILES (.ZIP)";
}

function updateProcessBtn() {
  var c = queueCounts();
  var pending = c.queued;
  processBtn.disabled = state.busy || pending === 0;
  processBtn.textContent = pending > 1 ? "REMOVE BACKGROUND — " + pending + " FILES" : "REMOVE BACKGROUND";
}

function updateFileInfo() {
  var c = queueCounts();
  // Frame-cap warning: shown as soon as a file is read, before the user
  // hits REMOVE BACKGROUND, whenever frames were merged down to the cap.
  if (capWarning) {
    var cappedItem = null;
    state.queue.forEach(function (it) {
      if (!cappedItem && it.cappedTo && it.origFrameCount > it.cappedTo) cappedItem = it;
    });
    capWarning.hidden = !cappedItem;
    if (cappedItem) {
      capWarning.textContent = "⚠ Heads-up: " + cappedItem.name + " has " + cappedItem.origFrameCount +
        " frames — over the " + MAX_FRAMES + "-frame processing cap, so frames were merged down to " +
        cappedItem.cappedTo + " before cutting. The total duration is kept; the motion just gets " +
        "fewer, longer steps.";
    }
  }
  if (!state.queue.length) { fileInfo.hidden = true; return; }
  fileInfo.hidden = false;
  if (state.queue.length === 1) {
    var it = state.queue[0];
    if (it.status === "queued" || it.status === "done") {
      fileInfo.textContent = it.kind === "image"
        ? it.name + " — image, " + it.width + "×" + it.height + ". Pick a mode and hit REMOVE BACKGROUND."
        : it.name + " — " + it.frameCount + " frames, " + it.width + "×" + it.height +
          ", " + (it.totalMs / 1000).toFixed(1) + "s. Pick a mode and hit REMOVE BACKGROUND.";
      return;
    }
    if (it.status === "reading") { fileInfo.textContent = "Reading " + it.name + " ..."; return; }
    if (it.status === "error") { fileInfo.hidden = true; return; }
  }
  var bits = [];
  if (c.queued) bits.push(c.queued + " waiting");
  if (c.done) bits.push(c.done + " done");
  if (c.error) bits.push(c.error + " could not be read (see the queue)");
  fileInfo.textContent = state.queue.length + " files in the queue — " + bits.join(", ") +
    ". Hit REMOVE BACKGROUND to cut them all; the model loads once for the whole batch.";
}

/* Mirror an item into state.* and (when asked) refresh the preview area. */
function hideNewSections() {
  if (trimWrap) trimWrap.hidden = true;
  if (sizeWrap) sizeWrap.hidden = true;
  if (shareBox) shareBox.hidden = true;
}
function setActive(item, show) {
  if (!item) return;
  state.activeId = item.id;
  state.frames = item.frames || [];
  state.outputs = item.outputs || [];
  state.width = item.width || 0;
  state.height = item.height || 0;
  state.fileName = item.baseName;
  state.fxCache = null;
  state.sizeEstimate = null;
  state.sizeEstimateKey = "";
  if (show) {
    if (item.outputs && item.outputs.length) showResults();
    else {
      stopPlayback();
      previewWrap.hidden = true; downloadRow.hidden = true; playbackRow.hidden = true;
      hideNewSections();
      syncBrushRow();
    }
  }
  renderQueue();
}

function removeItem(id) {
  if (state.busy) return;
  var idx = -1;
  state.queue.forEach(function (it, i) { if (it.id === id) idx = i; });
  if (idx < 0) return;
  var wasActive = state.activeId === id;
  state.queue.splice(idx, 1);
  if (wasActive) {
    state.activeId = 0;
    state.frames = []; state.outputs = []; state.fxCache = null;
    stopPlayback();
    previewWrap.hidden = true; downloadRow.hidden = true; playbackRow.hidden = true;
    hideNewSections();
    syncBrushRow();
    var next = state.queue.filter(function (it) { return it.status === "done"; })[0] ||
               state.queue.filter(function (it) { return it.status === "queued"; })[0];
    if (next) setActive(next, true);
  }
  renderQueue();
  updateProcessBtn();
  updateFileInfo();
}

async function addFiles(fileList) {
  var files = Array.prototype.slice.call(fileList || []);
  if (!files.length) return;
  showError("");
  progressWrap.hidden = true;
  var skipped = 0;
  for (var i = 0; i < files.length; i++) {
    if (state.queue.length >= MAX_QUEUE) { skipped = files.length - i; break; }
    var file = files[i];
    var item = {
      id: ++state.itemSeq,
      name: file.name,
      baseName: (file.name.replace(/\.[^.]+$/, "") || "snipgif").replace(/[^a-z0-9-_]+/gi, "-"),
      status: "reading", error: "", progress: 0,
      type: "", kind: "anim",
      frames: null, firstFrame: null, delays: [], frameCount: 0,
      origFrameCount: 0, cappedTo: 0,
      width: 0, height: 0, totalMs: 0, fileSize: file.size || 0,
      outputs: null, cumMs: null, totalOutMs: 0, thumb: "",
      trim: null          // { start, end } inclusive frame indices into outputs; null = keep all
    };
    state.queue.push(item);
    renderQueue();
    updateFileInfo();
    try {
      await readItemFrames(item, file);
      item.status = "queued";
    } catch (e) {
      item.status = "error";
      item.error = e.message || "Could not read that file.";
    }
    renderQueue();
    updateProcessBtn();
    updateFileInfo();
  }
  if (skipped > 0) {
    showError("The batch is capped at " + MAX_QUEUE + " files per round — " + skipped + " extra file(s) were skipped.");
  }
  if (!activeItem()) {
    var first = state.queue.filter(function (it) { return it.status === "done"; })[0] ||
                state.queue.filter(function (it) { return it.status === "queued"; })[0];
    if (first) setActive(first, false);
  }
}

/* ---------------- Model loading ---------------- */
/* Primary path: the model is self-hosted on this origin, split into
 * ~20 MB chunks (chunkBase + "00", "01", ...). Fetch the parts in order,
 * stream them into one buffer, and assert the reassembled length matches
 * the known model size before the buffer is trusted. */

/* ---------------- Model download UX: progress, cancel, cache ------------
 * No consent gate: hitting REMOVE BACKGROUND starts the one-time
 * ~101 MB (512) / ~104 MB (768) download straight away, with a progress
 * bar and a CANCEL button; a static one-line size note is shown instead
 * of a blocking dialog. The assembled model is stored in the Cache API
 * so repeat visits (and offline use) skip the download. */
var MODEL_CACHE = "blob-models-v1";
var modelDlAbort = null;
function modelUiEl(id, cls, html) {
  var el = document.getElementById(id);
  if (el) return el;
  el = document.createElement("div");
  el.id = id; el.className = cls;
  if (html) el.innerHTML = html;
  if (modelStatus && modelStatus.parentNode) modelStatus.parentNode.insertBefore(el, modelStatus.nextSibling);
  return el;
}
function modelProgress(frac) {
  var bar = modelUiEl("model-progress", "sg-model-progress", '<div class="sg-model-progress-fill"></div>');
  bar.style.display = frac === null ? "none" : "block";
  if (frac !== null) bar.firstChild.style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + "%";
}
async function modelCacheGet(key) {
  try {
    if (!window.caches) return null;
    var cache = await caches.open(MODEL_CACHE);
    var resp = await cache.match("/__model__/" + key);
    if (!resp) return null;
    var buf = await resp.arrayBuffer();
    return buf.byteLength === MODELS[key].bytes ? buf : null;
  } catch (e) { return null; }
}
async function modelCachePut(key, buf) {
  try {
    if (!window.caches) return;
    var cache = await caches.open(MODEL_CACHE);
    await cache.put("/__model__/" + key, new Response(buf.slice(0), {
      headers: { "Content-Type": "application/octet-stream" }
    }));
  } catch (e) { /* storage full/blocked: tool still works, just re-downloads */ }
}
/* Static one-line size note shown where the consent dialog used to be.
 * It never blocks: the download starts as soon as the user hits REMOVE
 * BACKGROUND. Created once per page load. Reuses the old consent
 * panel's bordered-box style (class sg-model-consent) so no CSS change
 * is needed; there are no buttons in it any more. */
function showModelSizeNote(key) {
  var note = modelUiEl("model-size-note", "sg-model-consent");
  if (note.dataset.done) return;
  note.dataset.done = "1";
  var mb = Math.round(MODELS[key].bytes / 1048576);
  note.innerHTML = "<strong>One-time download:</strong> the AI model is ~" + mb + " MB. " +
    "It downloads once, stays cached in your browser, and your files are never uploaded. " +
    "On a metered connection you may want Wi-Fi first.";
  note.style.display = "block";
}
function modelCancelBtn(show) {
  var btn = document.getElementById("model-cancel");
  if (!btn) {
    btn = document.createElement("button");
    btn.type = "button"; btn.id = "model-cancel"; btn.className = "btn btn-ghost";
    btn.textContent = "CANCEL DOWNLOAD";
    btn.addEventListener("click", function () { if (modelDlAbort) modelDlAbort.abort(); });
    if (modelStatus && modelStatus.parentNode) modelStatus.parentNode.insertBefore(btn, modelStatus.nextSibling);
  }
  btn.style.display = show ? "inline-block" : "none";
}

async function fetchModelChunks(key, signal) {
  var model = MODELS[key];
  var total = model.bytes;
  var buf = new Uint8Array(total);
  var received = 0;
  for (var p = 0; p < model.parts; p++) {
    var resp = await fetch(model.chunkBase + (p < 10 ? "0" : "") + p, { signal: signal });
    if (!resp.ok) throw new Error("HTTP " + resp.status + " on model part " + (p + 1) + " of " + model.parts);
    var reader = resp.body.getReader();
    while (true) {
      var part = await reader.read();
      if (part.done) break;
      if (received + part.value.length > total) throw new Error("model parts are larger than the expected " + total + " bytes");
      buf.set(part.value, received);
      received += part.value.length;
      modelStatus.textContent = "Downloading the " + key.toUpperCase() + " model (one-time, ~" +
        Math.round(total / 1048576) + " MB) — " + Math.round(received / total * 100) + "%" +
        " (part " + (p + 1) + " of " + model.parts + ")...";
      modelProgress(received / total);
      await yieldToUI();
    }
  }
  if (received !== total) throw new Error("model download incomplete (" + received + " of " + total + " bytes)");
  return buf.buffer;
}

/* Last-resort fallback: the Hugging Face mirrors (a third-party host, kept
 * only for the case where the same-origin chunks cannot be fetched). */
async function fetchModelFromUrls(key, signal) {
  var urls = MODELS[key].urls;
  var lastErr = null;
  for (var u = 0; u < urls.length; u++) {
    try {
      var resp = await fetch(urls[u], { signal: signal });
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      var total = Number(resp.headers.get("Content-Length")) || 0;
      var reader = resp.body.getReader();
      var chunks = [], received = 0;
      while (true) {
        var part = await reader.read();
        if (part.done) break;
        chunks.push(part.value);
        received += part.value.length;
        modelStatus.textContent = "Downloading the " + key.toUpperCase() + " model (one-time, ~" +
          Math.round((total || received) / 1048576) + " MB) — " +
          (total ? Math.round(received / total * 100) + "%" : (received / 1048576).toFixed(0) + " MB") + "...";
        if (total) modelProgress(received / total);
        await yieldToUI();
      }
      if (total && received !== total) throw new Error("mirror download incomplete (" + received + " of " + total + " bytes)");
      var buf = new Uint8Array(received);
      var off = 0;
      chunks.forEach(function (c) { buf.set(c, off); off += c.length; });
      return buf.buffer;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("no model source available");
}

async function fetchModel(key) {
  if (state.modelBuffers[key]) return state.modelBuffers[key];
  var cached = await modelCacheGet(key);
  if (cached) {
    modelStatus.textContent = "AI model loaded from your browser cache — no download needed.";
    state.modelBuffers[key] = cached;
    return cached;
  }
  showModelSizeNote(key);
  modelDlAbort = ("AbortController" in window) ? new AbortController() : null;
  var signal = modelDlAbort ? modelDlAbort.signal : undefined;
  modelCancelBtn(true);
  modelProgress(0);
  var buf = null, lastErr = null;
  try {
    try { buf = await fetchModelChunks(key, signal); } catch (e) { lastErr = e; }
    if (!buf && !(signal && signal.aborted)) {
      try { buf = await fetchModelFromUrls(key, signal); } catch (e) { lastErr = e; }
    }
  } finally {
    modelCancelBtn(false);
    modelProgress(null);
    modelDlAbort = null;
  }
  if (!buf) {
    if (lastErr && lastErr.name === "AbortError") {
      throw new Error("Model download cancelled — nothing was kept. Hit REMOVE BACKGROUND to try again when ready.");
    }
    throw new Error("Could not download the AI model (" + (lastErr && lastErr.message) + "). Check your connection and hit REMOVE BACKGROUND to retry.");
  }
  modelCachePut(key, buf);
  state.modelBuffers[key] = buf;
  return buf;
}

async function getSession(key) {
  if (state.sessions[key]) { state.sessionKey = key; return state.sessions[key]; }
  if (!window.ort) throw new Error("The ONNX runtime failed to load. Check your connection and reload the page.");
  ort.env.wasm.wasmPaths = ORT_DIST;
  // Multi-threaded WASM needs cross-origin isolation (SharedArrayBuffer).
  // The hub sends COOP/COEP headers for /snipgif/ only (see _headers in the
  // repo root), so where isolation is active we fan out to up to 4 threads;
  // everywhere else this stays at 1 — the previous reliable behaviour.
  var threads = 1;
  if (self.crossOriginIsolated && navigator.hardwareConcurrency) {
    threads = Math.min(4, navigator.hardwareConcurrency);
  }
  ort.env.wasm.numThreads = threads;
  state.threads = threads;
  var buf = await fetchModel(key);
  modelStatus.textContent = "Loading the " + key.toUpperCase() + " model into the browser...";
  // WebGPU first, for the 768 build only, when the browser offers a GPU:
  // on clevr.tools' measurement it runs the big model in 1.7-2.3 s per
  // 12 MP photo vs 5.5 s on WASM (M4 Mac). Anything that goes wrong there
  // (no adapter, driver limits, an older Chrome) falls back to the 512
  // build on WASM — the tool never dies on a WebGPU error, and the user
  // is told about the switch. The 768 build is too slow on a CPU to be
  // worth running there (~11 s/frame on a desktop CPU in our measurement).
  // NOTE (Dec 2026): a WebGPU session create that never settles used to
  // hang the whole tab — Chrome's "page unresponsive" dialog — because
  // the old code waited on the promise forever. The create is now raced
  // against a 25 s timeout, so a slow/hung GPU setup falls back to the
  // 512 CPU build instead of freezing the page. A WebGPU session that
  // finishes late is harmless: withTimeout swallows its late rejection.
  var provider = "wasm";
  var session = null;
  var webgpuNote = "";
  if (key === "birefnet768" && typeof navigator !== "undefined" && navigator.gpu) {
    modelStatus.textContent = "Starting the " + key.toUpperCase() + " model on your GPU — first run can take up to ~30 s; if it drags, the smaller CPU model takes over on its own...";
    await yieldToPaint();
    try {
      session = await withTimeout(
        ort.InferenceSession.create(buf, { executionProviders: ["webgpu"] }),
        25000, "WebGPU session setup");
      provider = "webgpu";
    } catch (e) {
      webgpuNote = "WebGPU setup was too slow or failed (" + (e && e.message ? e.message : "unknown error") + ")";
      session = null; // fall through to the WASM fallback below
    }
  }
  if (!session) {
    if (key === "birefnet768") {
      modelStatus.textContent = (webgpuNote || "WebGPU is not available here") + " — falling back to the smaller BiRefNet_lite model on CPU...";
      await yieldToPaint();
      return getSession("birefnet512");
    }
    modelStatus.textContent = "Loading the " + key.toUpperCase() + " model into the browser...";
    await yieldToPaint();
    session = await withTimeout(
      ort.InferenceSession.create(buf, { executionProviders: ["wasm"] }),
      60000, "CPU session setup");
  }
  state.provider = provider;
  state.sessionKey = key;
  state.sessions[key] = session;
  return session;
}

/* Raw model output -> 0..1 grayscale mask at model size.
 * rembg models (u2net/isnet): min-max stretch of the raw output within
 * the given range (their input is scaled by the frame's own max, so the
 * output has no absolute scale). BiRefNet_lite: the output is logits, so
 * a plain sigmoid gives absolute foreground probabilities — min-max
 * stretching them would be wrong (it would force every frame to contain
 * both pure foreground and pure background). Values are clamped to
 * [0,1] for the rembg path (the old code relied on the Uint8ClampedArray
 * doing the same clamp on assignment). */
function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }
function rawToGray(data, model, range) {
  var g = new Float32Array(data.length);
  if (model.kind === "birefnet") {
    for (var i = 0; i < data.length; i++) g[i] = sigmoid(data[i]);
    return g;
  }
  var lo = range ? range.lo : 0, hi = range ? range.hi : 1;
  var span = (hi - lo) || 1;
  for (var j = 0; j < data.length; j++) {
    var v = (data[j] - lo) / span;
    g[j] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return g;
}

/* ---------------- Inference (rembg-exact preprocessing) ---------------- */
function preprocess(imageData, model) {
  var S = model.size;
  var src = document.createElement("canvas");
  src.width = imageData.width; src.height = imageData.height;
  src.getContext("2d").putImageData(imageData, 0, 0);
  var small = document.createElement("canvas");
  small.width = S; small.height = S;
  var sctx = small.getContext("2d", { willReadFrequently: true });
  sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = "high";
  sctx.drawImage(src, 0, 0, S, S);
  var px = sctx.getImageData(0, 0, S, S).data;

  var max = 0;
  if (model.kind === "birefnet") {
    max = 255; // BiRefNet takes plain /255 pixels — no per-frame rescaling
  } else {
    for (var i = 0; i < px.length; i++) if (px[i] > max) max = px[i];
    if (max === 0) max = 1;
  }

  var input = new Float32Array(3 * S * S);
  for (var p = 0; p < S * S; p++) {
    for (var c = 0; c < 3; c++) {
      input[c * S * S + p] = (px[p * 4 + c] / max - model.mean[c]) / model.std[c];
    }
  }
  return input;
}

async function predictMask(session, imageData, model) {
  var S = model.size;
  var inputName = session.inputNames[0];
  var feeds = {};
  feeds[inputName] = new ort.Tensor("float32", preprocess(imageData, model), [1, 3, S, S]);
  var out = await session.run(feeds);
  var data = out[session.outputNames[0]].data;
  // rembg models need a per-frame min-max range; BiRefNet_lite's sigmoid
  // output is already absolute, so no range is passed for it.
  var range = null;
  if (model.kind !== "birefnet") {
    var min = Infinity, max = -Infinity;
    for (var i = 0; i < data.length; i++) {
      if (data[i] < min) min = data[i];
      if (data[i] > max) max = data[i];
    }
    range = { lo: min, hi: max };
  }
  // applyGrayMask is a hoisted function declaration (defined below in the
  // clip section): it resizes the model-size gray mask back to frame size
  // and composites it as the alpha channel.
  return applyGrayMask(imageData, rawToGray(data, model, range), model);
}

/* ---------------- Clip processing (multi-frame items) ----------------
 * predictMask above normalizes every frame on its own: the input is
 * scaled by that frame's own max and the mask is min-max stretched per
 * frame. On a clip that re-gains the mask slightly differently each
 * frame, and the GIF encoder then snaps alpha at 128 — pixels hovering
 * near the threshold blink on and off, which reads as jerky, flickering
 * edges (measured on soft-edged content at ~8-10x the shape deviation
 * of hard-edged content). Multi-frame items therefore go through
 * processClip instead:
 *   1. Up to CLIP_SAMPLE_MAX sampled frames are inferred first, to fix
 *      ONE input scale and ONE mask normalization range for the whole
 *      clip (histogram percentiles of the sampled raw outputs, so a
 *      single hot pixel cannot stretch the contrast).
 *   2. Each frame's grayscale mask is temporally smoothed against the
 *      previous frame's smoothed mask: the previous mask is resampled
 *      shifted by the subject's centroid motion (a moving subject is
 *      not smeared), and the blend weight collapses per pixel wherever
 *      the two aligned masks genuinely differ — real moving edges pass
 *      through untouched, stationary noise gets averaged away. A scene
 *      change (large mean difference after alignment) skips blending
 *      for that frame entirely.
 * Single-frame items keep the exact legacy predictMask path. */

var CLIP_SAMPLE_MAX = 6;
var SMOOTH_PREV_WEIGHT = 0.6; // max share of the previous smoothed mask
var SMOOTH_GATE_SIGMA = 0.18;  // mask difference scale at which trust in the previous frame fades
var SMOOTH_SCENE_MAD = 0.22;   // mean |diff| after alignment above which blending is skipped

/* The canvas half of preprocess(): the frame drawn at model size, plus
 * the max byte value (preprocess's input scale). */
function modelSizePixels(imageData, model) {
  var S = model.size;
  var src = document.createElement("canvas");
  src.width = imageData.width; src.height = imageData.height;
  src.getContext("2d").putImageData(imageData, 0, 0);
  var small = document.createElement("canvas");
  small.width = S; small.height = S;
  var sctx = small.getContext("2d", { willReadFrequently: true });
  sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = "high";
  sctx.drawImage(src, 0, 0, S, S);
  var px = sctx.getImageData(0, 0, S, S).data;
  var max = 0;
  for (var i = 0; i < px.length; i++) if (px[i] > max) max = px[i];
  return { data: px, max: max || 1 };
}

function tensorFromPixels(px, model, scaleMax) {
  var S = model.size;
  var input = new Float32Array(3 * S * S);
  for (var p = 0; p < S * S; p++) {
    for (var c = 0; c < 3; c++) {
      input[c * S * S + p] = (px[p * 4 + c] / scaleMax - model.mean[c]) / model.std[c];
    }
  }
  return input;
}

async function runRawMask(session, px, model, scaleMax) {
  var S = model.size;
  var feeds = {};
  feeds[session.inputNames[0]] = new ort.Tensor("float32", tensorFromPixels(px, model, scaleMax), [1, 3, S, S]);
  var out = await session.run(feeds);
  return out[session.outputNames[0]].data;
}

/* Clip-global normalization range from the sampled raw outputs:
 * 0.1% / 99.9% histogram percentiles — robust, and one range for every
 * frame, so frame-to-frame gain wobble disappears. */
function clipMaskRange(rawList) {
  var min = Infinity, max = -Infinity;
  rawList.forEach(function (raw) {
    for (var i = 0; i < raw.length; i++) {
      if (raw[i] < min) min = raw[i];
      if (raw[i] > max) max = raw[i];
    }
  });
  if (!(max > min)) return { lo: min || 0, hi: (min || 0) + 1 };
  var BINS = 1024;
  var hist = new Float64Array(BINS);
  var total = 0;
  rawList.forEach(function (raw) {
    for (var i = 0; i < raw.length; i++) {
      var b = Math.floor((raw[i] - min) / (max - min) * BINS);
      hist[Math.min(BINS - 1, Math.max(0, b))]++;
      total++;
    }
  });
  function pct(q) {
    var need = total * q, acc = 0;
    for (var b = 0; b < BINS; b++) {
      acc += hist[b];
      if (acc >= need) return min + (b + 0.5) / BINS * (max - min);
    }
    return max;
  }
  var lo = pct(0.001), hi = pct(0.999);
  if (!(hi > lo)) { lo = min; hi = max; }
  return { lo: lo, hi: hi };
}

/* grayFromRaw is kept for reference: the rembg clip path used to convert
 * raw outputs with a clip-global range; rawToGray now does that job for
 * both model kinds (see above). */
function grayFromRaw(raw, range) {
  var g = new Float32Array(raw.length);
  var span = (range.hi - range.lo) || 1;
  for (var i = 0; i < raw.length; i++) {
    var v = (raw[i] - range.lo) / span;
    g[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return g;
}

function maskCentroid(gray, S) {
  var sw = 0, sx = 0, sy = 0;
  for (var y = 0; y < S; y++) {
    for (var x = 0; x < S; x++) {
      var v = gray[y * S + x];
      if (v > 0.02) { sw += v; sx += v * x; sy += v * y; }
    }
  }
  if (sw <= 0) return null;
  return { x: sx / sw, y: sy / sw };
}

/* Bilinear sample of a grayscale mask at fractional coordinates;
 * null outside the mask (no previous-frame information there). */
function sampleGray(gray, S, x, y) {
  if (x < 0 || y < 0 || x > S - 1 || y > S - 1) return null;
  var x0 = Math.floor(x), y0 = Math.floor(y);
  var x1 = Math.min(S - 1, x0 + 1), y1 = Math.min(S - 1, y0 + 1);
  var fx = x - x0, fy = y - y0;
  var a = gray[y0 * S + x0], b = gray[y0 * S + x1];
  var c = gray[y1 * S + x0], d = gray[y1 * S + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

function smoothGrayMask(cur, prevGray, S) {
  if (!prevGray) return cur;
  var cc = maskCentroid(cur, S), pc = maskCentroid(prevGray, S);
  var dx = (cc && pc) ? cc.x - pc.x : 0;
  var dy = (cc && pc) ? cc.y - pc.y : 0;
  // Scene-change gate: mean absolute difference after alignment,
  // sampled on a half-resolution grid (plenty for a gate).
  var mad = 0, cnt = 0;
  for (var gy = 0; gy < S; gy += 2) {
    for (var gx = 0; gx < S; gx += 2) {
      var pv0 = sampleGray(prevGray, S, gx - dx, gy - dy);
      if (pv0 !== null) { mad += Math.abs(cur[gy * S + gx] - pv0); cnt++; }
    }
  }
  mad = cnt ? mad / cnt : 0;
  if (mad > SMOOTH_SCENE_MAD) return cur;
  var out = new Float32Array(cur.length);
  var inv = 1 / (SMOOTH_GATE_SIGMA * SMOOTH_GATE_SIGMA);
  for (var y = 0; y < S; y++) {
    for (var x = 0; x < S; x++) {
      var i = y * S + x;
      var p = sampleGray(prevGray, S, x - dx, y - dy);
      if (p === null) { out[i] = cur[i]; continue; }
      var d = cur[i] - p;
      var w = SMOOTH_PREV_WEIGHT * Math.exp(-d * d * inv);
      out[i] = cur[i] + w * (p - cur[i]);
    }
  }
  return out;
}

/* Render a 0..1 grayscale mask at model resolution onto a source frame
 * as its alpha channel — the same resize + composite predictMask does. */
function applyGrayMask(imageData, gray, model) {
  var S = model.size;
  var maskCanvas = document.createElement("canvas");
  maskCanvas.width = S; maskCanvas.height = S;
  var mctx = maskCanvas.getContext("2d", { willReadFrequently: true });
  var mid = mctx.createImageData(S, S);
  for (var j = 0; j < gray.length; j++) {
    var g = Math.round(gray[j] * 255);
    mid.data[j * 4] = g; mid.data[j * 4 + 1] = g; mid.data[j * 4 + 2] = g; mid.data[j * 4 + 3] = 255;
  }
  mctx.putImageData(mid, 0, 0);
  var w = imageData.width, h = imageData.height;
  var full = document.createElement("canvas");
  full.width = w; full.height = h;
  var fctx = full.getContext("2d", { willReadFrequently: true });
  fctx.imageSmoothingEnabled = true; fctx.imageSmoothingQuality = "high";
  fctx.drawImage(maskCanvas, 0, 0, w, h);
  var maskPx = fctx.getImageData(0, 0, w, h).data;
  var result = new ImageData(w, h);
  var srcPx = imageData.data;
  for (var k = 0; k < srcPx.length; k += 4) {
    result.data[k] = srcPx[k];
    result.data[k + 1] = srcPx[k + 1];
    result.data[k + 2] = srcPx[k + 2];
    result.data[k + 3] = maskPx[k];
  }
  return result;
}

/* Cut one queue item's frames the clip-consistent way. hooks.onFrame
 * reports progress; hooks.shouldStop is polled between inferences so
 * CANCEL keeps working. Resolves to the outputs array, or null when
 * stopped (the caller then returns the item to the queue untouched). */
async function processClip(session, item, model, hooks) {
  var frames = item.frames;
  var n = frames.length;
  if (n === 1) {
    hooks.onFrame(0, 1);
    var single = await predictMask(session, frames[0].imageData, model);
    return [{ imageData: single, delayMs: frames[0].delayMs }];
  }
  hooks.onFrame(0, n);
  // Sampled frames first: one input scale + one mask range per clip.
  var sampleIdx = [];
  if (n <= CLIP_SAMPLE_MAX) {
    for (var s0 = 0; s0 < n; s0++) sampleIdx.push(s0);
  } else {
    for (var s1 = 0; s1 < CLIP_SAMPLE_MAX; s1++) {
      var idx = Math.round(s1 * (n - 1) / (CLIP_SAMPLE_MAX - 1));
      if (sampleIdx.indexOf(idx) < 0) sampleIdx.push(idx);
    }
  }
  var rawCache = {}, pixCache = {}, inMax = model.kind === "birefnet" ? 255 : 1, rawList = [];
  for (var a = 0; a < sampleIdx.length; a++) {
    var mp = modelSizePixels(frames[sampleIdx[a]].imageData, model);
    pixCache[sampleIdx[a]] = mp;
    if (model.kind !== "birefnet" && mp.max > inMax) inMax = mp.max;
  }
  for (var b = 0; b < sampleIdx.length; b++) {
    var raw = await runRawMask(session, pixCache[sampleIdx[b]].data, model, inMax);
    delete pixCache[sampleIdx[b]];
    rawCache[sampleIdx[b]] = raw;
    rawList.push(raw);
    if (hooks.shouldStop()) return null;
  }
  // Clip-global mask range for rembg models only. BiRefNet_lite's output
  // is already absolute (sigmoid probabilities), so it needs no range —
  // rawToGray handles both cases.
  var range = model.kind === "birefnet" ? null : clipMaskRange(rawList);
  rawList = null;

  var outputs = [];
  var prevGray = null;
  for (var i = 0; i < n; i++) {
    hooks.onFrame(i, n);
    var rawF = rawCache[i];
    if (rawF) {
      delete rawCache[i];
    } else {
      var mpF = modelSizePixels(frames[i].imageData, model);
      rawF = await runRawMask(session, mpF.data, model, inMax);
    }
    var gray = smoothGrayMask(rawToGray(rawF, model, range), prevGray, model.size);
    prevGray = gray;
    outputs.push({ imageData: applyGrayMask(frames[i].imageData, gray, model), delayMs: frames[i].delayMs });
    if (hooks.shouldStop()) return null;
  }
  return outputs;
}

/* AUTO: BiRefNet_lite — the 768 build when the browser offers WebGPU
 * (it is faster there), otherwise the 512 build on WASM. The old rembg
 * models stay as manual options only. */
function pickAutoModel(item) {
  return (typeof navigator !== "undefined" && navigator.gpu) ? "birefnet768" : "birefnet512";
}

/* ---------------- Processing ---------------- */
function computeCum(item) {
  var cum = [], t = 0;
  (item.outputs || []).forEach(function (o) { cum.push(t); t += o.delayMs; });
  item.cumMs = cum;
  item.totalOutMs = t || 1;
}

/* Once a batch grows large, holding every file's SOURCE frames in RAM gets
 * reckless. When retained source bytes pass ~500 MB, drop the source frames
 * of finished, non-active items (their cutouts, first frame and delays are
 * kept, so preview of the AFTER side and all downloads still work; only the
 * BEFORE-side animation of those items becomes a still first frame). */
function maybeFreeFrames() {
  var total = 0;
  state.queue.forEach(function (it) {
    if (it.frames) total += it.width * it.height * 4 * it.frames.length;
  });
  if (total <= 500 * 1024 * 1024) return;
  state.queue.forEach(function (it) {
    if (total <= 500 * 1024 * 1024) return;
    if (it.status === "done" && it.id !== state.activeId && it.frames) {
      total -= it.width * it.height * 4 * it.frames.length;
      it.frames = null;
    }
  });
}

async function processAll() {
  var pending = state.queue.filter(function (it) { return it.status === "queued"; });
  if (!pending.length || state.busy) return;
  state.busy = true;
  state.cancelRequested = false;
  cancelBtn.disabled = false;
  cancelBtn.textContent = "CANCEL";
  updateProcessBtn();
  showError("");
  downloadRow.hidden = true;
  progressWrap.hidden = false;
  setProgress(0, "Processing...");

  try {
    var mode = modeSelect.value;
    var lastModelLabel = "";
    for (var qi = 0; qi < pending.length; qi++) {
      var item = pending[qi];
      item.status = "processing";
      item.progress = 0;
      setActive(item, false);
      renderQueue();
      var key = mode === "auto" ? pickAutoModel(item) : mode;
      var session = await getSession(key);
      // getSession may fall back (768 WebGPU -> 512 WASM); the model that
      // actually runs is the one it recorded.
      var usedKey = state.sessionKey || key;
      var model = MODELS[usedKey];
      lastModelLabel = model.label;
      modelStatus.textContent = "Mode: " + (mode === "auto" ? "AUTO → " : "") + model.label +
        ". Running on your device" + (state.provider === "webgpu" ? " (WebGPU)" : state.threads > 1 ? " with " + state.threads + " threads" : "") + "...";

      var outputs = await processClip(session, item, model, {
        onFrame: function (fi, total) {
          var pct = Math.round(fi / total * 100);
          var label = (pending.length > 1 ? "Processing file " + (qi + 1) + " of " + pending.length + " — frame " : "Processing... frame ") +
            fi + " / " + total + " · " + pct + "%" + (state.threads > 1 ? " · " + state.threads + " threads" : "");
          setProgress((qi + fi / total) / pending.length, label);
          item.progress = pct;
          if (fi % 4 === 0) renderQueue();
        },
        shouldStop: function () { return state.cancelRequested; }
      });
      await yieldToUI();
      if (outputs === null) {
        item.status = "queued";
        item.progress = 0;
        item.outputs = null;
        renderQueue();
        break;
      }
      item.outputs = outputs;
      item.brush = null; // fresh AI cut: old hand paint no longer applies
      item.trim = null;  // fresh AI cut: trim resets to the full range
      computeCum(item);
      item.status = "done";
      item.progress = 100;
      if (item.id === state.activeId) state.outputs = outputs;
      renderQueue();
      maybeFreeFrames();
    }
    if (state.cancelRequested) {
      setProgress(0, "Cancelled — the unfinished file is back in the queue; finished files keep their cutouts.");
      modelStatus.textContent = "";
    } else {
      setProgress(1, pending.length > 1 ? "Done — " + pending.length + " files cut." : "Done — " + pending[0].frameCount + " frames cut.");
      modelStatus.textContent = "Model used: " + lastModelLabel + ". Nothing was uploaded.";
      setActive(pending[pending.length - 1], true);
    }
  } catch (e) {
    state.queue.forEach(function (it) { if (it.status === "processing") it.status = "queued"; });
    renderQueue();
    showError(e.message || "Processing failed.");
    progressWrap.hidden = true;
  }
  state.busy = false;
  updateProcessBtn();
}

function showResults() {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  previewWrap.hidden = false;
  playbackRow.hidden = item.kind === "image";
  downloadRow.hidden = false;
  var isImage = item.kind === "image";
  // style.display, not the hidden attribute: the site's .btn CSS sets its
  // own display value, which overrides the UA [hidden] rule — the buttons
  // would stay visible. (The row-level [hidden] rules in snipgif.css only
  // cover the wrap elements, not these buttons.)
  downloadPngSingleBtn.style.display = isImage ? "" : "none";
  downloadGifBtn.style.display = isImage ? "none" : "";
  downloadWebmBtn.style.display = isImage ? "none" : "";
  downloadPngBtn.style.display = isImage ? "none" : "";
  var gifNote = $("gif-note");
  if (gifNote) gifNote.style.display = isImage ? "none" : "";
  beforeCanvas.width = item.width; beforeCanvas.height = item.height;
  var dims = exportDimsFor(item);
  afterCanvas.width = dims.w; afterCanvas.height = dims.h;
  checkWebmSupport();
  updateDownloadAll();
  updateExportDims();
  syncBrushRow();
  /* v1: trim + target size only exist for animations; share is GIF-only,
   * so a still image hides all three sections. A 1-frame GIF is a still
   * in every practical sense — nothing to trim — so trim hides for it too
   * (it still exports as a GIF, so size + share stay). */
  var isAnim = !isImage;
  var canTrim = isAnim && item.outputs.length > 1;
  trimWrap.hidden = !canTrim;
  sizeWrap.hidden = !isAnim;
  shareBox.hidden = !isAnim;
  if (isAnim) {
    if (canTrim) buildTrimStrip();
    refreshSizeUI();
    refreshShareUI();
    scheduleEstimate();
  } else {
    shareBtn.style.display = "none";
    copyLinkBtn.style.display = "none";
  }
  startPlayback();
}

/* ---------------- Sticker effects ----------------
 * One shared transform drives BOTH the preview and every export, so what
 * you see is exactly what downloads. The phase is derived from the frame's
 * position in the loop (cumulative delays), with an integer number of
 * cycles per loop, so exported GIFs loop seamlessly. SHAKE uses a
 * deterministic per-frame hash — never Math.random — for the same reason:
 * preview and export must agree frame by frame. */
var FX_PAD_RATIO = 0.09; // transparent margin added around the frame when an effect is on

function fxActive() { return state.effect !== "none"; }

function exportDimsFor(item) {
  var pad = fxActive() ? Math.ceil(Math.max(item.width, item.height) * FX_PAD_RATIO) : 0;
  return { w: item.width + 2 * pad, h: item.height + 2 * pad, pad: pad };
}

function fxHash(n) {
  var x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/* cumObj overrides the loop timing: the remove tab passes the TRIMMED
 * cum (so the effect loops seamlessly over the kept frames), the sticker
 * tab passes nothing and the item's own cumMs/totalOutMs are used. */
function fxTransform(item, idx, effect, intensity, cumObj) {
  var t = { angle: 0, dx: 0, dy: 0, sx: 1, sy: 1 };
  var eff = effect !== undefined ? effect : state.effect;
  var inten = intensity !== undefined ? intensity : state.intensity;
  var cum = (cumObj && cumObj.cumMs) || item.cumMs;
  var total = (cumObj && cumObj.totalMs) || item.totalOutMs;
  if (eff === "none" || !cum) return t;
  var k = inten / 10;
  var p = cum[idx] / total; // 0..1 across the loop
  if (eff === "wobble") {
    t.angle = Math.sin(p * Math.PI * 4) * (inten * 1.1) * Math.PI / 180;
  } else if (eff === "shake") {
    var amp = k * 0.02 * Math.max(item.width, item.height);
    t.dx = (fxHash(idx * 2) - 0.5) * 2 * amp;
    t.dy = (fxHash(idx * 2 + 1) - 0.5) * 2 * amp;
  } else if (eff === "bounce") {
    var b = Math.abs(Math.sin(p * Math.PI * 4));
    var land = Math.pow(1 - b, 3);
    t.dy = -b * k * 0.06 * item.height;
    t.sy = 1 - 0.10 * k * land;
    t.sx = 1 + 0.06 * k * land;
  }
  return t;
}

var fxTmpCanvas = document.createElement("canvas");
function drawTransformed(ctx, imageData, item, idx, dims, effect, intensity, cumObj) {
  fxTmpCanvas.width = imageData.width; fxTmpCanvas.height = imageData.height;
  fxTmpCanvas.getContext("2d").putImageData(imageData, 0, 0);
  var t = fxTransform(item, idx, effect, intensity, cumObj);
  ctx.clearRect(0, 0, dims.w, dims.h);
  ctx.save();
  ctx.translate(dims.w / 2 + t.dx, dims.h / 2 + t.dy);
  ctx.rotate(t.angle);
  ctx.scale(t.sx, t.sy);
  ctx.drawImage(fxTmpCanvas, -imageData.width / 2, -imageData.height / 2);
  ctx.restore();
}

/* The item's cutout frames with the current effect baked in, at export
 * dimensions. Cached per (item, effect, intensity); the no-effect path
 * returns the raw outputs untouched. TRIMMED: only the kept frames are
 * returned — every export path (GIF, WebM, PNG sequence, batch ZIP,
 * Meme Maker / GIF Tools hand-off) goes through here, so trim applies
 * to all of them. The target-size ladder does NOT live here: it applies
 * to the GIF export only, in encodeGifBlob. */
function getExportFrames(item) {
  if (!item || !item.outputs || !item.outputs.length) return null;
  var range = trimOf(item);
  var kept = item.outputs.slice(range.start, range.end + 1);
  var base = kept;
  if (item.brush && item.brush.count) {
    base = kept.map(function (o, i) {
      return { imageData: editedFrameImage(item, range.start + i), delayMs: o.delayMs };
    });
  }
  if (!fxActive()) return { frames: base, width: item.width, height: item.height };
  var cache = state.fxCache;
  if (cache && cache.item === item && cache.effect === state.effect && cache.intensity === state.intensity &&
      cache.trimStart === range.start && cache.trimEnd === range.end) {
    return cache.result;
  }
  var dims = exportDimsFor(item);
  var c = document.createElement("canvas");
  c.width = dims.w; c.height = dims.h;
  var ctx = c.getContext("2d", { willReadFrequently: true });
  var cumObj = trimCum(item);
  var frames = base.map(function (o, i) {
    drawTransformed(ctx, o.imageData, item, i, dims, undefined, undefined, cumObj);
    return { imageData: ctx.getImageData(0, 0, dims.w, dims.h), delayMs: o.delayMs };
  });
  var result = { frames: frames, width: dims.w, height: dims.h };
  state.fxCache = { item: item, effect: state.effect, intensity: state.intensity,
    trimStart: range.start, trimEnd: range.end, result: result };
  return result;
}

function fxSuffix() {
  if (!fxActive()) return "";
  return " · effect: " + state.effect.toUpperCase() + " · intensity " + state.intensity;
}

function onFxChanged() {
  state.fxCache = null;
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  var dims = exportDimsFor(item);
  afterCanvas.width = dims.w; afterCanvas.height = dims.h;
  state.playIndex = Math.min(state.playIndex || 0, Math.max(0, keptCount(item) - 1));
  drawFrame(state.playIndex);
  checkWebmSupport();
  updateExportDims();
  scheduleEstimate();
}

/* The export size, shown next to the download buttons BEFORE anything
 * is downloaded whenever it differs from the source size (the sticker
 * effect's transparent margin makes exports bigger — 204x200 in,
 * 242x238 out surprised people). After a download, the status line
 * confirms the same numbers from the actual export frames. */
function updateExportDims() {
  if (!exportDimsEl) return;
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) { exportDimsEl.hidden = true; return; }
  var dims = exportDimsFor(item);
  if (dims.w === item.width && dims.h === item.height) { exportDimsEl.hidden = true; return; }
  exportDimsEl.hidden = false;
  exportDimsEl.textContent = "Export size: " + dims.w + "×" + dims.h + " — the source frames are " +
    item.width + "×" + item.height + "; the sticker effect adds a transparent margin so the motion " +
    "has room. Every download below comes out at exactly " + dims.w + "×" + dims.h + ".";
}

/* ---------------- v1 upgrade: trim + target size + share ----------------
 * Trim runs on the cutout frames, before export: the background stays
 * removed, only the boring part goes. The target-size ladder applies to
 * the GIF export only (PNG sequence / WebM keep their current behaviour);
 * the batch queue gets the same target per file, each estimated from its
 * own frames. Share sends the exported GIF file + the hub link in the
 * shared text — the GIF itself stays clean, no watermark ever. */
var GIFENC_URL = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/+esm";
var SHARE_TEXT = "Made with SnipGIF — cut the background out, free in your browser: https://blob.blob16exe.workers.dev/snipgif/";

function fmtSize(bytes) {
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return Math.round(bytes) + " B";
}
function fmtDur(ms) { return (ms / 1000).toFixed(1) + "s"; }
function fmtTime(ms) {
  var s = Math.max(0, ms) / 1000;
  var m = Math.floor(s / 60);
  var sec = Math.floor(s - m * 60);
  return m + ":" + (sec < 10 ? "0" : "") + sec;
}
/* "0:02", "2", "2.5" -> ms; null when unparseable. */
function parseTimeInput(str) {
  if (str === null || str === undefined) return null;
  var s = String(str).trim();
  if (!s) return null;
  var m = s.match(/^(\d+):([0-5]?\d(?:\.\d+)?)$/);
  if (m) return Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000);
  m = s.match(/^(\d+(?:\.\d+)?)$/);
  if (m) return Math.round(Number(m[1]) * 1000);
  return null;
}
/* Frame active at ms, over the item's FULL outputs. */
function frameAtMs(item, ms) {
  var cum = item.cumMs || [], i = 0;
  for (var k = 0; k < cum.length; k++) { if (cum[k] <= ms) i = k; else break; }
  return i;
}

/* ----- Trim ----- */
function trimOf(item) {
  var n = (item.outputs || []).length;
  if (!n) return { start: 0, end: -1 };
  var t = item.trim;
  if (!t) { t = item.trim = { start: 0, end: n - 1 }; }
  var s = Math.max(0, Math.min(t.start | 0, n - 1));
  var e = Math.max(s, Math.min(t.end | 0, n - 1));
  return { start: s, end: e };
}
function keptCount(item) { var t = trimOf(item); return Math.max(0, t.end - t.start + 1); }
/* Cumulative delays over the KEPT frames only (for effect phase + preview). */
function trimCum(item) {
  var t = trimOf(item), cum = [], x = 0;
  for (var i = t.start; i <= t.end; i++) { cum.push(x); x += item.outputs[i].delayMs; }
  return { cumMs: cum, totalMs: x || 1 };
}

function setTrim(start, end) {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  var n = item.outputs.length;
  start = Math.max(0, Math.min(start | 0, n - 1));
  end = Math.max(start, Math.min(end | 0, n - 1));
  var old = trimOf(item);
  if (old.start === start && old.end === end) { refreshTrimUI(); return; }
  item.trim = { start: start, end: end };
  state.fxCache = null; // exports re-bake over the kept frames
  state.sizeEstimate = null; state.sizeEstimateKey = "";
  state.playIndex = Math.min(state.playIndex || 0, Math.max(0, end - start));
  refreshTrimUI();
  scheduleEstimate();
  if (state.playing) { stopPlayback(); startPlayback(); }
  else drawFrame(state.playIndex);
}

var trimCellFrames = []; // frame index behind each filmstrip cell
function buildTrimStrip() {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  var n = item.outputs.length;
  var cells = Math.min(12, n);
  trimStrip.innerHTML = "";
  trimCellFrames = [];
  for (var i = 0; i < cells; i++) {
    var fi = cells === 1 ? 0 : Math.round(i * (n - 1) / (cells - 1));
    trimCellFrames.push(fi);
    var cell = document.createElement("div");
    cell.className = "sg-trim-cell";
    var cv = document.createElement("canvas");
    cv.width = 96; cv.height = 64;
    var img = editedFrameImage(item, fi);
    var tmp = document.createElement("canvas");
    tmp.width = img.width; tmp.height = img.height;
    tmp.getContext("2d").putImageData(img, 0, 0);
    var ctx = cv.getContext("2d");
    var s = Math.max(96 / img.width, 64 / img.height);
    ctx.drawImage(tmp, (96 - img.width * s) / 2, (64 - img.height * s) / 2, img.width * s, img.height * s);
    cell.appendChild(cv);
    trimStrip.appendChild(cell);
  }
  refreshTrimUI();
}

function refreshTrimUI() {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length || trimWrap.hidden) return;
  var t = trimOf(item), n = item.outputs.length;
  var cells = trimStrip.children;
  for (var i = 0; i < cells.length; i++) {
    var fi = trimCellFrames[i];
    cells[i].classList.toggle("sg-dim", fi < t.start || fi > t.end);
  }
  trimKeepbox.style.left = (t.start / n * 100) + "%";
  trimKeepbox.style.width = ((t.end - t.start + 1) / n * 100) + "%";
  var startMs = item.cumMs[t.start];
  var endMs = item.cumMs[t.end] + item.outputs[t.end].delayMs;
  var totalMs = item.totalOutMs;
  if (document.activeElement !== trimStartTime) trimStartTime.value = fmtTime(startMs);
  if (document.activeElement !== trimEndTime) trimEndTime.value = fmtTime(endMs);
  var kept = t.end - t.start + 1;
  var html;
  if (t.start === 0 && t.end === n - 1) {
    html = "Keeping all <b>" + n + " frames</b> · " + fmtDur(totalMs) + " — drag the green handles to cut the dead ends.";
  } else {
    html = "Keep <b>" + fmtTime(startMs) + " – " + fmtTime(endMs) + "</b> · <b>" + kept + " of " + n + " frames</b>";
    var dropped = [];
    if (t.start > 0) dropped.push(fmtDur(startMs) + " at the start");
    if (t.end < n - 1) dropped.push(fmtDur(totalMs - endMs) + " at the end");
    if (dropped.length) html += " · drops " + dropped.join(" + ");
    if (item.fileSize) {
      var saved = item.fileSize * (n - kept) / n;
      html += ' · <span class="sg-est-fit">and ~' + fmtSize(saved) + " with it.</span>";
    }
  }
  trimRead.innerHTML = html;
}

/* Drag the green handles on the filmstrip: whichever handle is nearer
 * the pointer follows it. */
var trimDrag = null;
function trimFrameFromEvent(e) {
  var item = activeItem();
  var r = trimStrip.getBoundingClientRect();
  var n = item.outputs.length;
  var x = (e.clientX - r.left) / Math.max(1, r.width);
  return Math.max(0, Math.min(n - 1, Math.round(x * n - 0.5)));
}
trimStripWrap.addEventListener("pointerdown", function (e) {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  var t = trimOf(item);
  var f = trimFrameFromEvent(e);
  trimDrag = Math.abs(f - t.start) <= Math.abs(f - t.end) ? "start" : "end";
  try { trimStripWrap.setPointerCapture(e.pointerId); } catch (err) {}
  if (trimDrag === "start") setTrim(f, t.end); else setTrim(t.start, f);
  e.preventDefault();
});
trimStripWrap.addEventListener("pointermove", function (e) {
  if (!trimDrag) return;
  var item = activeItem();
  if (!item || !item.outputs) return;
  var t = trimOf(item);
  var f = trimFrameFromEvent(e);
  if (trimDrag === "start") setTrim(f, t.end); else setTrim(t.start, f);
});
["pointerup", "pointercancel"].forEach(function (ev) {
  trimStripWrap.addEventListener(ev, function () { trimDrag = null; });
});

function trimTimeChanged(which) {
  var item = activeItem();
  if (!item || !item.outputs) return;
  var ms = parseTimeInput(which === "start" ? trimStartTime.value : trimEndTime.value);
  if (ms === null) { refreshTrimUI(); return; } // invalid: snap the input back
  var t = trimOf(item);
  if (which === "start") setTrim(frameAtMs(item, ms), t.end);
  /* End time is exclusive: keep the last frame that STARTS before it —
   * "keep to 0:01" ends at the frame spanning 0.9–1.0s, not the one
   * starting exactly at 1.0s. */
  else setTrim(t.start, Math.max(t.start, frameAtMs(item, Math.max(0, ms - 1))));
}
trimStartTime.addEventListener("change", function () { trimTimeChanged("start"); });
trimEndTime.addEventListener("change", function () { trimTimeChanged("end"); });

/* ----- Target size + auto-shrink ladder ----- */
var SIZE_PRESETS = {
  "10mb": { label: "≤ 10 MB", bytes: 10 * 1024 * 1024, note: "GitHub README" },
  "5mb": { label: "≤ 5 MB", bytes: 5 * 1024 * 1024, note: "README + email" },
  "1mb": { label: "≤ 1 MB", bytes: 1 * 1024 * 1024, note: "X / chat" },
  "orig": { label: "Keep original", bytes: Infinity, note: "No shrinking" }
};
/* Same shape as the GIF → WebP ladder: least harm first — drop fps,
 * then resize to 800 px, then fewer palette colors — until it fits. */
var GIF_LADDER = [
  { fps: 15, maxW: 0, colors: 256 },
  { fps: 10, maxW: 0, colors: 256 },
  { fps: 10, maxW: 800, colors: 256 },
  { fps: 10, maxW: 800, colors: 128 },
  { fps: 8, maxW: 800, colors: 128 },
  { fps: 8, maxW: 800, colors: 64 }
];
var GIF_LADDER_ORIG = { fps: 0, maxW: 0, colors: 256 }; // fps 0 = no resample
function targetBytes() { return SIZE_PRESETS[state.targetSize].bytes; }
var DL_GIF_LABEL = "DOWNLOAD GIF (TRANSPARENT)";

function setTargetSize(id) {
  if (!SIZE_PRESETS[id]) return;
  state.targetSize = id;
  state.sizeEstimate = null; state.sizeEstimateKey = "";
  document.querySelectorAll(".sg-preset").forEach(function (b) {
    var on = b.getAttribute("data-target") === id;
    b.classList.toggle("sg-chip-on", on);
    b.setAttribute("aria-checked", String(on));
  });
  refreshSizeUI();
  scheduleEstimate();
}
document.querySelectorAll(".sg-preset").forEach(function (b) {
  b.addEventListener("click", function () { setTargetSize(b.getAttribute("data-target")); });
});

function refreshSizeUI() {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length || sizeWrap.hidden) return;
  var est = state.sizeEstimate;
  var target = SIZE_PRESETS[state.targetSize];
  if (!est) {
    sizeEst.textContent = "Estimating from your frames…";
    return;
  }
  var html;
  if (state.targetSize === "orig") {
    html = "Estimated after trim: <b>" + fmtSize(est.bytes) + "</b> — Keep original, no shrinking. " +
      '<span class="sg-fx-note">Estimates, not a promise — the real size shows after export.</span>';
  } else {
    html = "Estimated after trim + shrink: <b>" + fmtSize(est.bytes) + "</b> → ";
    if (est.fits) {
      html += '<span class="sg-est-fit">fits ' + target.note + " ✓</span>";
    } else {
      html += '<span class="sg-est-nofit">still over the ' + target.label + " target — the smallest version is " + fmtSize(est.bytes) + "</span>";
    }
    if (est.bytes > SIZE_PRESETS["1mb"].bytes && state.targetSize !== "1mb") {
      html += ' · <span class="sg-est-nofit">still too big for X — pick ≤ 1 MB</span>';
    }
    html += ' <span class="sg-fx-note">Estimates, not a promise — the real size shows after export.</span>';
  }
  sizeEst.innerHTML = html;
  downloadGifBtn.textContent = DL_GIF_LABEL + " · ~" + fmtSize(est.bytes);
}

function sizeEstimateKeyFor(item) {
  var range = trimOf(item);
  return item.id + "|" + range.start + "-" + range.end + "|" + state.targetSize +
    "|" + state.effect + "|" + state.intensity + "|" + item.outputs.length +
    "|" + (item.brush ? item.brush.version : 0);
}

/* Resample to a target fps: pick the frame active at each output tick,
 * so the total duration stays the same (same walk as GIF → WebP). */
function resampleCount(totalMs, fps, frameCount) {
  if (!fps) return frameCount;
  var count = Math.max(1, Math.round(totalMs / (1000 / fps)));
  return Math.min(frameCount, count);
}
function resampleFpsFrames(frames, fps) {
  if (!fps) return frames.slice();
  var total = 0;
  frames.forEach(function (f) { total += f.delayMs; });
  var interval = 1000 / fps;
  var count = Math.max(1, Math.round(total / interval));
  if (count >= frames.length) return frames.slice();
  var starts = [], t = 0;
  frames.forEach(function (f) { starts.push(t); t += f.delayMs; });
  var out = [];
  for (var i = 0; i < count; i++) {
    var at = i * interval, idx = 0;
    for (var j = 0; j < starts.length; j++) { if (starts[j] <= at) idx = j; else break; }
    var delay = (i === count - 1) ? Math.max(20, total - i * interval) : interval;
    out.push({ imageData: frames[idx].imageData, delayMs: Math.round(delay) });
  }
  return out;
}
function resizeImageData(imageData, targetW, targetH) {
  var src = document.createElement("canvas");
  src.width = imageData.width; src.height = imageData.height;
  src.getContext("2d").putImageData(imageData, 0, 0);
  var c = document.createElement("canvas");
  c.width = targetW; c.height = targetH;
  c.getContext("2d").drawImage(src, 0, 0, targetW, targetH);
  return c.getContext("2d").getImageData(0, 0, targetW, targetH);
}
/* Same 1-bit alpha snap as encodeGifFrames: alpha >= 128 -> opaque. */
function rgbaSnapped(imageData) {
  var d = imageData.data;
  var rgba = new Uint8Array(d.length);
  for (var p = 0; p < d.length; p += 4) {
    if (d[p + 3] >= 128) { rgba[p] = d[p]; rgba[p + 1] = d[p + 1]; rgba[p + 2] = d[p + 2]; rgba[p + 3] = 255; }
  }
  return rgba;
}
async function gifFrameBytes(imageData, w, h, colors) {
  var mod = await import(GIFENC_URL);
  var gif = mod.GIFEncoder();
  var rgba = rgbaSnapped(imageData);
  var palette = mod.quantize(rgba, colors, { format: "rgba4444" });
  var index = mod.applyPalette(rgba, palette, "rgba4444");
  gif.writeFrame(index, w, h, { palette: palette, delay: 100, transparent: true, first: true });
  gif.finish();
  return gif.bytes().length;
}

/* Walk the ladder on SAMPLED frames (up to 5, evenly spaced) and return
 * the first rung whose extrapolated size fits the target — the same plan
 * encodeGifBlob then applies to the full export, so the estimate and the
 * download agree on the rung. An estimate, not a promise: per-frame sizes
 * vary, so the real file can land either side of the target. */
async function planGifExport(item) {
  var exp = getExportFrames(item);
  if (!exp) return null;
  var frames = exp.frames;
  var totalMs = 0;
  frames.forEach(function (f) { totalMs += f.delayMs; });
  var target = targetBytes();
  var rungs = state.targetSize === "orig" ? [GIF_LADDER_ORIG] : GIF_LADDER;
  var sampleIdx = [];
  var n = Math.min(5, frames.length);
  for (var s = 0; s < n; s++) sampleIdx.push(Math.round(s * (frames.length - 1) / Math.max(1, n - 1)));
  for (var r = 0; r < rungs.length; r++) {
    var rung = rungs[r];
    var w = exp.width, h = exp.height;
    if (rung.maxW && w > rung.maxW) {
      var sc = rung.maxW / w;
      w = Math.round(w * sc); h = Math.round(h * sc);
    }
    var sum = 0;
    for (var k = 0; k < sampleIdx.length; k++) {
      var f = frames[sampleIdx[k]];
      var img = (w === exp.width) ? f.imageData : resizeImageData(f.imageData, w, h);
      sum += await gifFrameBytes(img, w, h, rung.colors);
    }
    var avg = sum / sampleIdx.length;
    var outCount = resampleCount(totalMs, rung.fps, frames.length);
    var est = Math.round(avg * outCount);
    if (est <= target || r === rungs.length - 1) {
      return { rung: rung, bytes: est, fits: est <= target, outFrames: outCount, width: w, height: h };
    }
  }
  return null;
}

var estimateTimer = null, estimateRunId = 0;
function scheduleEstimate() {
  if (estimateTimer) clearTimeout(estimateTimer);
  estimateTimer = setTimeout(runEstimate, 300);
}
async function runEstimate() {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length || item.kind === "image") return;
  var key = sizeEstimateKeyFor(item);
  if (key === state.sizeEstimateKey && state.sizeEstimate) { refreshSizeUI(); return; }
  var run = ++estimateRunId;
  sizeEst.textContent = "Estimating from your frames…";
  try {
    var plan = await planGifExport(item);
    if (run !== estimateRunId) return; // a newer estimate started
    if (!plan) throw new Error("no plan");
    state.sizeEstimate = plan;
    state.sizeEstimateKey = key;
    refreshSizeUI();
  } catch (e) {
    if (run !== estimateRunId) return;
    state.sizeEstimate = null;
    state.sizeEstimateKey = "";
    sizeEst.textContent = "Could not estimate from your frames — download anyway and the real size shows after export.";
    downloadGifBtn.textContent = DL_GIF_LABEL;
  }
}

/* ----- Share ----- */
function refreshShareUI() {
  var ok = false;
  try {
    var probe = new File([new Uint8Array([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 255, 255, 255, 33, 249, 4, 1, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59])], "snipgif-probe.gif", { type: "image/gif" });
    ok = !!(navigator.canShare && navigator.canShare({ files: [probe] }));
  } catch (e) { ok = false; }
  state.shareFilesOk = ok;
  shareBtn.style.display = ok ? "" : "none";
  copyLinkBtn.style.display = "";
  copyLinkBtn.classList.toggle("sg-primary-choice", !ok);
  shareNote.textContent = ok
    ? "Shares the GIF file + the text above, through your phone / OS share sheet."
    : "This browser can't share files — Copy link copies the same text instead.";
}

async function copyShareText() {
  try {
    await navigator.clipboard.writeText(SHARE_TEXT);
    return true;
  } catch (e) {}
  try {
    var ta = document.createElement("textarea");
    ta.value = SHARE_TEXT;
    ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    var ok = document.execCommand("copy");
    ta.remove();
    return !!ok;
  } catch (e) { return false; }
}
copyLinkBtn.addEventListener("click", async function () {
  var ok = await copyShareText();
  shareStatus.textContent = ok
    ? "Share text copied — paste it anywhere with the GIF."
    : "Copy failed in this browser — select the text above and copy it by hand.";
});
shareBtn.addEventListener("click", async function () {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  shareBtn.disabled = true;
  shareStatus.textContent = "Encoding the GIF to share…";
  try {
    var blob = await encodeGifBlob(item, "Encoding the GIF...", shareStatus);
    var file = new File([blob], item.baseName + "-cutout.gif", { type: "image/gif" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text: SHARE_TEXT });
      shareStatus.textContent = "Shared — the GIF went out with the SnipGIF link in the text.";
    } else {
      var copied = await copyShareText();
      shareStatus.textContent = copied
        ? "This browser can't share files — the share text is copied instead. Paste it with the downloaded GIF."
        : "This browser can't share files — select the share text above and copy it by hand.";
    }
  } catch (e) {
    if (e && e.name === "AbortError") shareStatus.textContent = "Share cancelled — nothing was sent.";
    else shareStatus.textContent = "Sharing failed (" + (e.message || e) + "). Copy link below still works.";
  }
  shareBtn.disabled = false;
});

/* Test hook: the headless driver reads state and drives trim/size through this. */
window.__snipgif = {
  state: state,
  trimOf: trimOf,
  setTrim: setTrim,
  setTargetSize: setTargetSize,
  planGifExport: planGifExport,
  runEstimate: runEstimate,
  encodeGifBlob: encodeGifBlob,
  refreshShareUI: refreshShareUI,
  copyShareText: copyShareText,
  resizeImageData: resizeImageData,
  resampleFpsFrames: resampleFpsFrames,
  SHARE_TEXT: SHARE_TEXT,
  SIZE_PRESETS: SIZE_PRESETS
};

/* ---------------- Preview playback ---------------- */
function drawAfterFrame(idx) {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  var dims = exportDimsFor(item);
  if (afterCanvas.width !== dims.w || afterCanvas.height !== dims.h) {
    afterCanvas.width = dims.w; afterCanvas.height = dims.h;
  }
  var ctx = afterCanvas.getContext("2d");
  if (!fxActive()) {
    ctx.putImageData(editedFrameImage(item, idx), 0, 0);
    return;
  }
  /* idx is the ACTUAL frame; the effect phase runs over the kept loop,
   * so pass the trimmed cum and the position inside it. */
  var range = trimOf(item);
  drawTransformed(ctx, editedFrameImage(item, idx), item, idx - range.start, dims,
    undefined, undefined, trimCum(item));
}

/* drawFrame(pos): pos is the position inside the KEPT range (0..kept-1),
 * so the preview plays exactly what the export will contain. state.shownIndex
 * keeps the ACTUAL frame index (the brush paints on the real frame). */
function drawFrame(pos) {
  var item = activeItem();
  if (!item || !item.frameCount) return;
  var range = trimOf(item);
  var kept = range.end - range.start + 1;
  pos = Math.max(0, Math.min(pos, kept - 1));
  var idx = range.start + pos;
  state.shownIndex = idx;
  var src = item.frames || (item.firstFrame ? [item.firstFrame] : []);
  if (src.length) {
    beforeCanvas.getContext("2d").putImageData(src[Math.min(idx, src.length - 1)].imageData, 0, 0);
  }
  if (item.outputs && item.outputs.length) drawAfterFrame(idx);
  frameReadout.textContent = kept < item.frameCount
    ? "Frame " + (pos + 1) + " / " + kept + " · kept " + (range.start + 1) + "–" + (range.end + 1) + " of " + item.frameCount + fxSuffix()
    : "Frame " + (idx + 1) + " / " + item.frameCount + fxSuffix();
}
function startPlayback() {
  var item = activeItem();
  if (!item || !item.frameCount) return;
  stopPlayback();
  state.playing = true;
  playpauseBtn.innerHTML = "&#10073;&#10073; PAUSE PREVIEW";
  state.playIndex = 0;
  var step = function () {
    if (!state.playing) return;
    var cur = activeItem();
    if (!cur || !cur.frameCount) { stopPlayback(); return; }
    var range = trimOf(cur);
    var kept = range.end - range.start + 1;
    if (state.playIndex >= kept) state.playIndex = 0;
    drawFrame(state.playIndex);
    var delay = (cur.outputs && cur.outputs[range.start + state.playIndex])
      ? cur.outputs[range.start + state.playIndex].delayMs
      : (cur.delays[state.playIndex] || 100);
    state.playIndex = (state.playIndex + 1) % kept;
    state.playTimer = setTimeout(step, Math.max(20, delay));
  };
  step();
}
function stopPlayback() {
  state.playing = false;
  if (state.playTimer) clearTimeout(state.playTimer);
  state.playTimer = null;
}
playpauseBtn.addEventListener("click", function () {
  var item = activeItem();
  if (!item || !item.frameCount) return;
  if (state.playing) {
    stopPlayback();
    playpauseBtn.innerHTML = "&#9654; PLAY PREVIEW";
  } else {
    startPlayback();
  }
});


/* ---------------- Manual mask brush ----------------
 * The AI cut is good, not perfect: leftover background blobs and eaten
 * edges happen. The brush lets the user paint over the AFTER preview to
 * ERASE (alpha -> 0) or RESTORE (alpha -> the source frame's own alpha,
 * 255 when source frames were freed for memory). Paint lives in ONE
 * Int8 layer per queue item (0 = untouched, 1 = erase, -1 = restore),
 * composited over the AI alpha at preview and export time — the AI
 * outputs themselves are never mutated, so RESET is exact and every
 * export path (PNG / GIF / WebM / ZIP / sticker hand-off) picks the
 * edits up through getExportFrames / editedFrameImage.
 *
 * Scope, stated in the UI copy: stills are exact. On GIF/video the same
 * painted layer lands on every frame in the same spot — right for
 * static leftovers (watermarks, corner junk), wrong for a moving
 * subject. Painting requires the sticker effect to be NONE, because the
 * effect rotates/scales the preview and paint coordinates would lie;
 * the effect can be switched back on afterwards and exports still carry
 * the fix. The toolbar is built here in JS so every page sharing this
 * engine (SnipGIF + the Discord/Telegram/WhatsApp sticker pages) gets
 * the brush wherever the cutout preview shows. */

/* BRUSH-CORE-START — pure mask math, no DOM; unit-tested in node. */
function brushStamp(layer, w, h, cx, cy, r, val, rec) {
  var x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
  var y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
  var r2 = r * r;
  for (var y = y0; y <= y1; y++) {
    var dy = y - cy;
    for (var x = x0; x <= x1; x++) {
      var dx = x - cx;
      if (dx * dx + dy * dy > r2) continue;
      var i = y * w + x;
      if (layer[i] === val) continue;
      if (rec && !rec.seen.has(i)) {
        rec.seen.add(i);
        rec.idx.push(i);
        rec.prev.push(layer[i]);
      }
      layer[i] = val;
    }
  }
}
function brushStrokeTo(layer, w, h, x0, y0, x1, y1, r, val, rec) {
  var dist = Math.hypot(x1 - x0, y1 - y0);
  var step = Math.max(1, r / 2);
  var n = Math.max(1, Math.ceil(dist / step));
  for (var s = 0; s <= n; s++) {
    brushStamp(layer, w, h, x0 + (x1 - x0) * s / n, y0 + (y1 - y0) * s / n, r, val, rec);
  }
}
/* Composite the paint layer over the AI cutout. RGB always comes from the
 * AI output (which already carries the source RGB); only alpha changes:
 * erase -> 0, restore -> source alpha (or 255 without a source frame). */
function applyBrushLayer(aiData, srcData, layer, outData) {
  for (var p = 0, i = 0; i < layer.length; i++, p += 4) {
    outData[p] = aiData[p];
    outData[p + 1] = aiData[p + 1];
    outData[p + 2] = aiData[p + 2];
    var v = layer[i];
    outData[p + 3] = v === 1 ? 0 : v === -1 ? (srcData ? srcData[p + 3] : 255) : aiData[p + 3];
  }
}
function brushUndoStroke(layer, rec) {
  for (var k = 0; k < rec.idx.length; k++) layer[rec.idx[k]] = rec.prev[k];
}
/* BRUSH-CORE-END */

function ensureBrush(item) {
  if (!item.brush) {
    item.brush = {
      layer: new Int8Array(item.width * item.height),
      undoStack: [], count: 0, version: 0, cache: null
    };
  }
  return item.brush;
}
function recountBrush(item) {
  var layer = item.brush.layer, n = 0;
  for (var i = 0; i < layer.length; i++) if (layer[i] !== 0) n++;
  item.brush.count = n;
}
function brushChanged(item) {
  item.brush.version++;
  item.brush.cache = null;
  state.fxCache = null; // exports must re-bake with the new paint
  syncBrushRow();
  scheduleEstimate(); // the cut changed, so the size estimate is stale
}
/* The frame as the user should see/export it: AI cutout + paint layer. */
function editedFrameImage(item, idx) {
  var ai = item.outputs[idx].imageData;
  if (!item.brush || !item.brush.count) return ai;
  var c = item.brush.cache;
  if (c && c.idx === idx && c.version === item.brush.version) return c.imageData;
  var out = new ImageData(item.width, item.height);
  var src = (item.frames && item.frames[idx]) ? item.frames[idx].imageData.data : null;
  applyBrushLayer(ai.data, src, item.brush.layer, out.data);
  item.brush.cache = { idx: idx, version: item.brush.version, imageData: out };
  return out;
}

/* ----- Brush toolbar (built in JS, shared by every page on this engine) ----- */
var brushRow = document.createElement("div");
brushRow.className = "sg-fx sg-brush";
brushRow.hidden = true;
brushRow.innerHTML =
  '<div class="sg-fx-row" role="radiogroup" aria-label="Fix the cut by hand">' +
  '<span class="sg-field">FIX THE CUT:</span>' +
  '<button type="button" class="sg-chip" id="brush-erase" role="radio" aria-checked="false">ERASE</button>' +
  '<button type="button" class="sg-chip" id="brush-restore" role="radio" aria-checked="false">RESTORE</button>' +
  '<span class="sg-field">BRUSH SIZE:' +
  '<input type="range" id="brush-size" class="sg-slider" min="4" max="160" step="2" value="40" aria-label="Brush size">' +
  '<span id="brush-size-val" class="sg-fx-val">40</span></span>' +
  '<button type="button" class="sg-chip" id="brush-undo" disabled>UNDO</button>' +
  '<button type="button" class="sg-chip" id="brush-reset" disabled>RESET TO AI CUT</button>' +
  '</div>' +
  '<p class="sg-fx-note" id="brush-note">AI missed a spot? Pick ERASE or RESTORE and paint right on the AFTER preview. ' +
  'ERASE deletes leftover background, RESTORE brings back what the AI ate. On a GIF or video the same paint lands on ' +
  'every frame in the same spot — great for static junk like watermarks, the wrong tool for a moving subject. ' +
  'Painting needs the sticker effect set to NONE; switch the effect back on after and exports still carry your fix.</p>';
playbackRow.parentNode.insertBefore(brushRow, playbackRow.nextSibling);
var brushEraseBtn = brushRow.querySelector("#brush-erase"),
    brushRestoreBtn = brushRow.querySelector("#brush-restore"),
    brushSizeInput = brushRow.querySelector("#brush-size"),
    brushSizeVal = brushRow.querySelector("#brush-size-val"),
    brushUndoBtn = brushRow.querySelector("#brush-undo"),
    brushResetBtn = brushRow.querySelector("#brush-reset"),
    brushNote = brushRow.querySelector("#brush-note");
var brushRing = document.createElement("div");
brushRing.className = "sg-brush-ring";
afterBox.appendChild(brushRing);

function syncBrushRow() {
  var item = activeItem();
  var has = !!(item && item.outputs && item.outputs.length);
  brushRow.hidden = !has;
  if (!has) { brushRing.style.display = "none"; return; }
  var b = item.brush;
  brushUndoBtn.disabled = !(b && b.undoStack.length);
  brushResetBtn.disabled = !(b && b.count);
}
function setBrushMode(mode) {
  state.brushMode = state.brushMode === mode ? "off" : mode;
  brushEraseBtn.classList.toggle("sg-chip-on", state.brushMode === "erase");
  brushRestoreBtn.classList.toggle("sg-chip-on", state.brushMode === "restore");
  brushEraseBtn.setAttribute("aria-checked", String(state.brushMode === "erase"));
  brushRestoreBtn.setAttribute("aria-checked", String(state.brushMode === "restore"));
  afterCanvas.classList.toggle("sg-brushing", state.brushMode !== "off");
  if (state.brushMode === "off") brushRing.style.display = "none";
}
brushEraseBtn.addEventListener("click", function () { setBrushMode("erase"); });
brushRestoreBtn.addEventListener("click", function () { setBrushMode("restore"); });
brushSizeInput.addEventListener("input", function () {
  state.brushSize = Number(brushSizeInput.value) || 40;
  brushSizeVal.textContent = String(state.brushSize);
});
brushUndoBtn.addEventListener("click", function () {
  var item = activeItem();
  if (!item || !item.brush || !item.brush.undoStack.length) return;
  brushUndoStroke(item.brush.layer, item.brush.undoStack.pop());
  recountBrush(item);
  brushChanged(item);
  drawAfterFrame(state.shownIndex || 0);
});
brushResetBtn.addEventListener("click", function () {
  var item = activeItem();
  if (!item || !item.brush || !item.brush.count) return;
  var layer = item.brush.layer, rec = { idx: [], prev: [] };
  for (var i = 0; i < layer.length; i++) {
    if (layer[i] !== 0) { rec.idx.push(i); rec.prev.push(layer[i]); layer[i] = 0; }
  }
  item.brush.undoStack.push({ idx: Int32Array.from(rec.idx), prev: Int8Array.from(rec.prev) });
  recountBrush(item);
  brushChanged(item);
  drawAfterFrame(state.shownIndex || 0);
});

/* ----- Painting on the AFTER preview ----- */
var brushStroke = null; // { item, rec, lastX, lastY } while pointer is down
function brushPos(e) {
  var item = activeItem();
  if (!item) return null;
  var r = afterCanvas.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  return {
    x: (e.clientX - r.left) * item.width / r.width,
    y: (e.clientY - r.top) * item.height / r.height,
    dispScale: r.width / item.width,
    rect: r
  };
}
function moveBrushRing(e) {
  if (state.brushMode === "off") { brushRing.style.display = "none"; return; }
  var p = brushPos(e);
  if (!p) { brushRing.style.display = "none"; return; }
  var box = afterBox.getBoundingClientRect();
  var d = state.brushSize * p.dispScale;
  brushRing.style.display = "block";
  brushRing.style.width = d + "px";
  brushRing.style.height = d + "px";
  brushRing.style.left = (e.clientX - box.left) + "px";
  brushRing.style.top = (e.clientY - box.top) + "px";
}
afterCanvas.addEventListener("pointermove", function (e) {
  moveBrushRing(e);
  if (!brushStroke) return;
  var p = brushPos(e);
  if (!p) return;
  var item = brushStroke.item;
  brushStrokeTo(item.brush.layer, item.width, item.height,
    brushStroke.lastX, brushStroke.lastY, p.x, p.y,
    state.brushSize / 2, state.brushMode === "erase" ? 1 : -1, brushStroke.rec);
  brushStroke.lastX = p.x; brushStroke.lastY = p.y;
  item.brush.cache = null;
  drawAfterFrame(state.shownIndex || 0);
});
afterCanvas.addEventListener("pointerdown", function (e) {
  if (state.brushMode === "off" || state.busy) return;
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  if (fxActive()) {
    brushNote.textContent = "Set the sticker effect to NONE to paint — the effect moves the preview, so paint would land in the wrong spot. Your fix still exports with the effect switched back on.";
    return;
  }
  e.preventDefault();
  if (state.playing) {
    stopPlayback();
    playpauseBtn.innerHTML = "&#9654; PLAY PREVIEW";
  }
  ensureBrush(item);
  var p = brushPos(e);
  if (!p) return;
  brushStroke = { item: item, rec: { idx: [], prev: [], seen: new Set() }, lastX: p.x, lastY: p.y };
  brushStamp(item.brush.layer, item.width, item.height, p.x, p.y,
    state.brushSize / 2, state.brushMode === "erase" ? 1 : -1, brushStroke.rec);
  item.brush.cache = null;
  drawAfterFrame(state.shownIndex || 0);
  try { afterCanvas.setPointerCapture(e.pointerId); } catch (err) { /* older engines */ }
});
function endBrushStroke() {
  if (!brushStroke) return;
  var item = brushStroke.item, rec = brushStroke.rec;
  brushStroke = null;
  if (!rec.idx.length) return;
  item.brush.undoStack.push({ idx: Int32Array.from(rec.idx), prev: Int8Array.from(rec.prev) });
  if (item.brush.undoStack.length > 30) item.brush.undoStack.shift();
  recountBrush(item);
  brushChanged(item);
  drawAfterFrame(state.shownIndex || 0);
}
afterCanvas.addEventListener("pointerup", endBrushStroke);
afterCanvas.addEventListener("pointercancel", endBrushStroke);
afterCanvas.addEventListener("pointerleave", function () { brushRing.style.display = "none"; });

/* ---------------- Downloads ---------------- */
function downloadBlob(blob, filename) {
  var a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  showNextSteps(filename);
}
function frameToPngBlob(imageData) {
  return new Promise(function (resolve) {
    var c = document.createElement("canvas");
    c.width = imageData.width; c.height = imageData.height;
    c.getContext("2d").putImageData(imageData, 0, 0);
    c.toBlob(resolve, "image/png");
  });
}

async function addPngFramesToZip(zip, item) {
  var exp = getExportFrames(item);
  var pad = String(exp.frames.length).length;
  for (var i = 0; i < exp.frames.length; i++) {
    var blob = await frameToPngBlob(exp.frames[i].imageData);
    zip.file("frame_" + String(i).padStart(pad, "0") + ".png", blob);
  }
}

downloadPngBtn.addEventListener("click", async function () {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length || !window.JSZip) return;
  downloadPngBtn.disabled = true;
  downloadStatus.textContent = "Building the ZIP...";
  try {
    var zip = new JSZip();
    await addPngFramesToZip(zip, item);
    var exp = getExportFrames(item);
    var out = await zip.generateAsync({ type: "blob", compression: "STORE" });
    downloadBlob(out, item.baseName + "-cutout-png.zip");
    downloadStatus.textContent = "ZIP downloaded — " + item.outputs.length + " transparent PNG frames, " +
      exp.width + "×" + exp.height + " each.";
  } catch (e) {
    downloadStatus.textContent = "ZIP failed: " + (e.message || e);
  }
  downloadPngBtn.disabled = false;
});

/* Still image: one transparent PNG, no ZIP. The sticker effect (if any)
 * is baked in through the same export path as every other format. */
downloadPngSingleBtn.addEventListener("click", async function () {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  downloadPngSingleBtn.disabled = true;
  downloadStatus.textContent = "Building the PNG...";
  try {
    var exp = getExportFrames(item);
    var blob = await frameToPngBlob(exp.frames[0].imageData);
    downloadBlob(blob, item.baseName + "-cutout.png");
    downloadStatus.textContent = "PNG downloaded — transparent, " + exp.width + "×" + exp.height + ".";
  } catch (e) {
    downloadStatus.textContent = "PNG failed: " + (e.message || e);
  }
  downloadPngSingleBtn.disabled = false;
});

/* Transparent GIF: gifenc (MIT) encodes in the browser. GIF alpha is
 * 1-bit, so the model's soft alpha is snapped at 128 first — pixels below
 * become fully transparent (RGB zeroed, so no colour fringe survives),
 * pixels above become fully opaque. Edges are therefore harder than in
 * the PNG/WebM exports; the UI says so next to the button. */
/* GIF export with the v1 ladder: trim (via getExportFrames) then the
 * planned rung — fps resample, 800 px resize, fewer palette colors —
 * one full encode at that rung. Reuses the cached estimate's plan when
 * it matches the current state, so the download agrees with the estimate
 * line; batch files each plan from their own frames at export time. */
async function encodeGifBlob(item, statusPrefix, statusEl) {
  var exp = getExportFrames(item);
  var plan = null;
  if (state.sizeEstimate && state.sizeEstimateKey === sizeEstimateKeyFor(item)) {
    plan = state.sizeEstimate;
  } else {
    try { plan = await planGifExport(item); } catch (e) { plan = null; }
  }
  if (!plan) plan = { rung: GIF_LADDER_ORIG, bytes: 0, fits: true, outFrames: exp.frames.length, width: exp.width, height: exp.height };
  var frames = resampleFpsFrames(exp.frames, plan.rung.fps);
  if (plan.rung.maxW && exp.width > plan.rung.maxW) {
    var sc = plan.rung.maxW / exp.width;
    var w = Math.round(exp.width * sc), h = Math.round(exp.height * sc);
    frames = frames.map(function (f) { return { imageData: resizeImageData(f.imageData, w, h), delayMs: f.delayMs }; });
    return encodeGifFrames(frames, w, h, statusPrefix, statusEl, plan.rung.colors);
  }
  return encodeGifFrames(frames, exp.width, exp.height, statusPrefix, statusEl, plan.rung.colors);
}

async function encodeGifFrames(frames, w, h, statusPrefix, statusEl, colors) {
  var mod = await import("https://cdn.jsdelivr.net/npm/gifenc@1.0.3/+esm");
  var gif = mod.GIFEncoder();
  for (var i = 0; i < frames.length; i++) {
    var d = frames[i].imageData.data;
    var rgba = new Uint8Array(d.length);
    for (var p = 0; p < d.length; p += 4) {
      if (d[p + 3] >= 128) {
        rgba[p] = d[p]; rgba[p + 1] = d[p + 1]; rgba[p + 2] = d[p + 2]; rgba[p + 3] = 255;
      }
    }
    var palette = mod.quantize(rgba, colors || 256, { format: "rgba4444" });
    var index = mod.applyPalette(rgba, palette, "rgba4444");
    gif.writeFrame(index, w, h, {
      palette: palette,
      delay: frames[i].delayMs,
      transparent: true,
      repeat: i === 0 ? 0 : undefined,
      first: i === 0
    });
    if (statusPrefix && i % 6 === 5) {
      (statusEl || downloadStatus).textContent = statusPrefix + " " + (i + 1) + " / " + frames.length;
      await yieldToUI();
    }
  }
  gif.finish();
  return new Blob([gif.bytes()], { type: "image/gif" });
}

function sgHandoff(blob, name, key) {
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
function sgChain(btnId, key, url, label) {
  var btn = $(btnId);
  if (!btn) return;
  btn.addEventListener("click", async function () {
    var item = activeItem();
    if (!item || !item.outputs || !item.outputs.length) return;
    btn.disabled = true;
    downloadStatus.textContent = "Encoding the GIF for " + label + "...";
    try {
      var blob = await encodeGifBlob(item, "Encoding the GIF...");
      await sgHandoff(blob, item.baseName + "-cutout.gif", key);
      window.location.href = url;
    } catch (e) {
      downloadStatus.textContent = "Could not hand the GIF over — download it and drop it into " + label + " manually, same result.";
      btn.disabled = false;
    }
  });
}
sgChain("sg-chain-mm", "meme-maker-incoming", "/meme-maker/", "Meme Maker");
sgChain("sg-chain-gt", "gif-tools-incoming", "/gif-tools/", "GIF Tools");

downloadGifBtn.addEventListener("click", async function () {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) return;
  downloadGifBtn.disabled = true;
  downloadStatus.textContent = "Encoding the GIF...";
  try {
    var blob = await encodeGifBlob(item, "Encoding the GIF...");
    var exp = getExportFrames(item);
    downloadBlob(blob, item.baseName + "-cutout.gif");
    var kept = exp.frames.length;
    var target = SIZE_PRESETS[state.targetSize];
    var verdict = state.targetSize === "orig" ? "" :
      (blob.size <= target.bytes ? " — fits the " + target.label + " target ✓"
        : " — over the " + target.label + " target; the estimate is live from your frames, not a promise");
    downloadStatus.textContent = "GIF downloaded — transparent, " + kept + " frames" +
      (kept < item.outputs.length ? " (trimmed from " + item.outputs.length + ")" : "") + ", " +
      exp.width + "×" + exp.height + ", " + fmtSize(blob.size) + "." + verdict;
  } catch (e) {
    downloadStatus.textContent = "GIF encoding failed: " + (e.message || e);
  }
  downloadGifBtn.disabled = false;
});

/* WebM alpha: WebCodecs VP9 encode with alpha kept, muxed with webm-muxer.
   Best effort by design — where the browser can't do it, the button is
   disabled with an honest note and the PNG sequence remains the output. */
var webmSupported = false;
async function webmConfigOk(w, h) {
  if (!("VideoEncoder" in window)) return false;
  try {
    var support = await VideoEncoder.isConfigSupported({
      codec: "vp09.00.10.08",
      width: w, height: h,
      alpha: "keep", bitrate: 2_000_000, framerate: 30
    });
    return !!support.supported;
  } catch (e) { return false; }
}
async function checkWebmSupport() {
  webmSupported = false;
  downloadWebmBtn.disabled = true;
  webmNote.hidden = true;
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length) { webmNote.hidden = false; return; }
  var dims = exportDimsFor(item);
  webmSupported = await webmConfigOk(dims.w, dims.h);
  downloadWebmBtn.disabled = !webmSupported;
  webmNote.hidden = webmSupported;
}

async function encodeWebmBlob(item, statusPrefix) {
  var exp = getExportFrames(item);
  return encodeWebmFrames(exp.frames, exp.width, exp.height, statusPrefix);
}

async function encodeWebmFrames(frames, w, h, statusPrefix, statusEl, bitrate) {
  var muxerMod = await import("https://cdn.jsdelivr.net/npm/webm-muxer@5.1.2/build/webm-muxer.mjs");
  var muxer = new muxerMod.Muxer({
    target: new muxerMod.ArrayBufferTarget(),
    video: { codec: "V_VP9", width: w, height: h, alpha: true }
  });
  var encoderError = null;
  var encoder = new VideoEncoder({
    output: function (chunk, meta) { muxer.addVideoChunk(chunk, meta); },
    error: function (e) { encoderError = e; }
  });
  encoder.configure({
    codec: "vp09.00.10.08",
    width: w, height: h,
    alpha: "keep", bitrate: bitrate || 2_000_000, framerate: 30
  });
  var canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  var ctx = canvas.getContext("2d");
  var timestamp = 0;
  for (var i = 0; i < frames.length; i++) {
    ctx.putImageData(frames[i].imageData, 0, 0);
    var durationUs = Math.max(1, Math.round(frames[i].delayMs * 1000));
    var frame = new VideoFrame(canvas, { timestamp: timestamp, duration: durationUs, alpha: "keep" });
    encoder.encode(frame, { keyFrame: i === 0 });
    frame.close();
    timestamp += durationUs;
    if (statusPrefix) (statusEl || downloadStatus).textContent = statusPrefix + " " + (i + 1) + " / " + frames.length;
    if (encoder.encodeQueueSize > 4) {
      await new Promise(function (r) {
        var t = setInterval(function () { if (encoder.encodeQueueSize <= 4) { clearInterval(t); r(); } }, 30);
      });
    }
  }
  await encoder.flush();
  if (encoderError) throw encoderError;
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: "video/webm" });
}

downloadWebmBtn.addEventListener("click", async function () {
  var item = activeItem();
  if (!item || !item.outputs || !item.outputs.length || !webmSupported) return;
  downloadWebmBtn.disabled = true;
  downloadStatus.textContent = "Encoding the WebM...";
  try {
    var blob = await encodeWebmBlob(item, "Encoding the WebM...");
    var exp = getExportFrames(item);
    downloadBlob(blob, item.baseName + "-cutout-alpha.webm");
    downloadStatus.textContent = "WebM downloaded — VP9 with a real alpha channel, " +
      exp.width + "×" + exp.height + ".";
  } catch (e) {
    downloadStatus.textContent = "WebM encoding failed in this browser (" + (e.message || e) + "). The PNG sequence above always works.";
  }
  downloadWebmBtn.disabled = false;
});

/* Batch download: every finished item, in the format picked by the OUTPUT
 * chips, each in its own folder inside one .zip. If WebM is picked but a
 * file's dimensions are not encodable here, that file falls back to GIF
 * and the status line says so. */
downloadAllBtn.addEventListener("click", async function () {
  var done = state.queue.filter(function (it) { return it.status === "done" && it.outputs && it.outputs.length; });
  if (done.length < 2 || !window.JSZip) return;
  downloadAllBtn.disabled = true;
  var fellBack = false;
  try {
    var zip = new JSZip();
    for (var i = 0; i < done.length; i++) {
      var item = done[i];
      var folder = zip.folder(item.baseName);
      downloadStatus.textContent = "Packing file " + (i + 1) + " of " + done.length + " (" + item.name + ")...";
      if (state.outputFormat === "gif") {
        folder.file(item.baseName + "-cutout.gif", await encodeGifBlob(item, null));
      } else if (state.outputFormat === "webm") {
        var dims = exportDimsFor(item);
        if (await webmConfigOk(dims.w, dims.h)) {
          folder.file(item.baseName + "-cutout-alpha.webm", await encodeWebmBlob(item, null));
        } else {
          folder.file(item.baseName + "-cutout.gif", await encodeGifBlob(item, null));
          fellBack = true;
        }
      } else {
        await addPngFramesToZip(folder, item);
      }
      await yieldToUI();
    }
    var out = await zip.generateAsync({ type: "blob", compression: "STORE" });
    downloadBlob(out, "snipgif-batch-" + done.length + "-files.zip");
    downloadStatus.textContent = "Batch ZIP downloaded — " + done.length + " files, one folder each" +
      (fellBack ? " (some files fell back to GIF: WebM is not encodable at their size here)." : ".");
  } catch (e) {
    downloadStatus.textContent = "Batch ZIP failed: " + (e.message || e);
  }
  downloadAllBtn.disabled = false;
});

/* ---------------- UI wiring ---------------- */
dropzone.addEventListener("click", function () { fileInput.click(); });
dropzone.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
["dragenter", "dragover"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add("sg-dragging"); });
});
["dragleave", "drop"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.remove("sg-dragging"); });
});
dropzone.addEventListener("drop", function (e) {
  var files = e.dataTransfer && e.dataTransfer.files;
  if (files && files.length) {
    if (state.tab === "sticker") loadStickerFile(files[0]);
    else addFiles(files);
  }
});
fileInput.addEventListener("change", function () {
  if (fileInput.files && fileInput.files.length) {
    if (state.tab === "sticker") loadStickerFile(fileInput.files[0]);
    else addFiles(fileInput.files);
  }
  fileInput.value = "";
});
processBtn.addEventListener("click", processAll);
cancelBtn.addEventListener("click", function () {
  if (!state.busy) return;
  state.cancelRequested = true;
  cancelBtn.disabled = true;
  cancelBtn.textContent = "CANCELLING...";
});
vresSelect.addEventListener("change", function () { state.videoRes = vresSelect.value; });
vfpsSelect.addEventListener("change", function () { state.videoFps = vfpsSelect.value; });

function syncPreviewBackdrop() {
  var checker = previewSelect.value === "checker";
  afterBox.classList.toggle("sg-checker", checker);
  if (afterLabel) {
    afterLabel.textContent = checker ? "AFTER — TRANSPARENT (ON CHECKERBOARD)" : "AFTER — TRANSPARENT (SHOWN ON BLACK)";
  }
}
previewSelect.addEventListener("change", syncPreviewBackdrop);
syncPreviewBackdrop();

function setOutputChoice(format) {
  state.outputFormat = format;
  var map = { png: chipPng, webm: chipWebm, gif: chipGif };
  Object.keys(map).forEach(function (k) {
    map[k].classList.toggle("sg-chip-on", k === format);
    map[k].setAttribute("aria-checked", String(k === format));
  });
  downloadPngBtn.classList.toggle("sg-primary-choice", format === "png");
  downloadWebmBtn.classList.toggle("sg-primary-choice", format === "webm");
  downloadGifBtn.classList.toggle("sg-primary-choice", format === "gif");
}
chipPng.addEventListener("click", function () { setOutputChoice("png"); });
chipWebm.addEventListener("click", function () { setOutputChoice("webm"); });
chipGif.addEventListener("click", function () { setOutputChoice("gif"); });
setOutputChoice("gif");

function setEffect(name) {
  state.effect = name;
  Object.keys(fxChips).forEach(function (k) {
    fxChips[k].classList.toggle("sg-chip-on", k === name);
    fxChips[k].setAttribute("aria-checked", String(k === name));
  });
  onFxChanged();
}
Object.keys(fxChips).forEach(function (k) {
  fxChips[k].addEventListener("click", function () { setEffect(k); });
});
fxIntensity.addEventListener("input", function () {
  state.intensity = Number(fxIntensity.value) || 5;
  fxIntensityVal.textContent = String(state.intensity);
  onFxChanged();
});
fxIntensityVal.textContent = String(state.intensity);
renderQueue();
updateProcessBtn();

/* ---------------- Sticker mode ----------------
 * A second tool on the same page, behind the MAKE STICKER tab. It takes a
 * cutout that already has transparency — dropped in directly, or the last
 * REMOVE BACKGROUND result via USE MY LAST SNIPGIF RESULT — wraps it in an
 * outline that follows the subject's alpha silhouette (plus an optional
 * drop shadow), applies the same wobble / shake / bounce transforms as the
 * remove tab (through fxTransform's optional effect arguments), and
 * exports at chat-sticker sizes: Telegram exactly 512x512 (WebP still /
 * WebM animated), Discord within 320x320, or the original size.
 * No AI model is ever loaded in this mode. */
var tabRemove = $("tab-remove"), tabSticker = $("tab-sticker"),
    paneRemove = $("pane-remove"), paneSticker = $("pane-sticker"),
    stkUseLastBtn = $("stk-use-last"), stkUseLastNote = $("stk-use-last-note"),
    stkPreviewWrap = $("stk-preview-wrap"),
    stkBeforeCanvas = $("stk-before-canvas"), stkAfterCanvas = $("stk-after-canvas"),
    stkPlaybackRow = $("stk-playback-row"), stkPlaypause = $("stk-playpause"),
    stkReadout = $("stk-readout"),
    stkDownloadRow = $("stk-download-row"), stkDlMain = $("stk-dl-main"),
    stkDlGif = $("stk-dl-gif"), stkDlPng = $("stk-dl-png"),
    stkDlSub = $("stk-dl-sub"), stkStatus = $("stk-status"),
    stkIntensityInput = $("stk-intensity"), stkIntensityVal = $("stk-intensity-val");
var dropBigEl = dropzone.querySelector(".sg-drop-big"),
    dropSubEl = dropzone.querySelector(".sg-drop-sub");
var DROP_BIG_DEFAULT = dropBigEl ? dropBigEl.textContent : "",
    DROP_SUB_DEFAULT = dropSubEl ? dropSubEl.textContent : "";

var stk = {
  frames: null,        // [{ imageData, delayMs }] source frames, alpha intact
  width: 0, height: 0,
  delays: [], cumMs: [], totalMs: 1, frameCount: 0,
  baseName: "sticker",
  outline: "thick",    // 'none' | 'thin' | 'thick'
  outlineColor: "#ffffff",
  shadow: true,
  effect: "wobble",    // 'none' | 'wobble' | 'shake' | 'bounce'
  intensity: 5,        // 1..10
  preset: "telegram",  // 'telegram' | 'whatsapp' | 'discord' | 'original'
  cache: null, cacheKey: "",
  playing: false, playTimer: null, playIndex: 0
};
state.tab = "remove"; // 'remove' | 'sticker' — the dropzone branches on this

function setTab(name) {
  state.tab = name;
  var sticker = name === "sticker";
  tabRemove.classList.toggle("sg-tab-on", !sticker);
  tabSticker.classList.toggle("sg-tab-on", sticker);
  tabRemove.setAttribute("aria-selected", String(!sticker));
  tabSticker.setAttribute("aria-selected", String(sticker));
  paneRemove.hidden = sticker;
  paneSticker.hidden = !sticker;
  if (dropBigEl) dropBigEl.textContent = sticker
    ? "DROP A TRANSPARENT PNG / GIF / WEBP HERE" : DROP_BIG_DEFAULT;
  if (dropSubEl) dropSubEl.textContent = sticker
    ? "a cutout you already have — or any image, and SnipGIF cuts the background first"
    : DROP_SUB_DEFAULT;
  if (sticker) {
    stopPlayback();
    refreshStickerUseLast();
    if (stk.frames) stkStartPlayback();
  } else {
    stkStopPlayback();
  }
}
tabRemove.addEventListener("click", function () { setTab("remove"); });
tabSticker.addEventListener("click", function () { setTab("sticker"); });

/* ----- Sticker input ----- */
function framesHaveAlpha(imageData) {
  var d = imageData.data;
  for (var i = 3; i < d.length; i += 64) { // every 16th pixel's alpha
    if (d[i] < 250) return true;
  }
  return false;
}

async function loadStickerFile(file) {
  showError("");
  stkStopPlayback();
  try {
    var buf = await file.arrayBuffer();
    var type = sniffType(buf, file.name);
    if (!type) throw new Error("Not a GIF, image or WebP file.");
    if (type === "video") {
      throw new Error("Sticker mode takes transparent PNG, GIF or WebP files. For a video, cut it in REMOVE BACKGROUND first, then send it over with USE MY LAST SNIPGIF RESULT.");
    }
    var frames;
    if (type === "gif") frames = await extractGif(buf);
    else if (type === "webp") frames = await extractWebp(file);
    else frames = await extractImage(file);
    if (!frames.length) throw new Error("No frames found in this file.");
    if (!framesHaveAlpha(frames[0].imageData)) {
      // No transparency anywhere: this file still needs cutting. Route it
      // to the remove tab's queue instead of failing.
      setTab("remove");
      addFiles([file]);
      showError("That file has no transparency, so it went to the REMOVE BACKGROUND queue instead — cut it there, then send it back with USE MY LAST SNIPGIF RESULT.");
      return;
    }
    var totalMs = frames.reduce(function (s, f) { return s + f.delayMs; }, 0);
    if (frames.length > 1 && totalMs > MAX_DURATION_MS) {
      throw new Error("Runs " + (totalMs / 1000).toFixed(1) + "s — over the ~15s cap for animations.");
    }
    frames = capFrames(frames);
    var w = frames[0].imageData.width, h = frames[0].imageData.height;
    var scale = Math.min(1, MAX_WIDTH / w);
    var estBytes = w * scale * (h * scale) * frames.length * 4;
    if (estBytes > MEMORY_BUDGET) scale *= Math.sqrt(MEMORY_BUDGET / estBytes);
    if (scale < 1) frames = scaleFrames(frames, scale);
    var base = (file.name.replace(/\.[^.]+$/, "") || "sticker").replace(/[^a-z0-9-_]+/gi, "-");
    setStickerFrames(frames, base);
    fileInfo.hidden = false;
    fileInfo.textContent = file.name + " — " + stk.frameCount + (stk.frameCount > 1 ? " frames" : " frame") +
      ", " + stk.width + "×" + stk.height + ". Pick an outline, a preset, and download.";
  } catch (e) {
    showError(e.message || "Could not read that file.");
  }
}

function lastResultItem() {
  var act = activeItem();
  if (act && act.outputs && act.outputs.length) return act;
  for (var i = state.queue.length - 1; i >= 0; i--) {
    var it = state.queue[i];
    if (it.status === "done" && it.outputs && it.outputs.length) return it;
  }
  return null;
}

function refreshStickerUseLast() {
  if (!stkUseLastBtn) return;
  var it = lastResultItem();
  stkUseLastBtn.disabled = !it;
  stkUseLastNote.textContent = it
    ? "Send the finished cut of " + it.name + " straight into sticker mode — no download, no re-upload."
    : "Cut something in the REMOVE BACKGROUND tab first, then send it straight here — or drop a transparent file above.";
}
stkUseLastBtn.addEventListener("click", function () {
  var it = lastResultItem();
  if (!it) return;
  showError("");
  var frames = it.outputs.map(function (o, i) {
    return { imageData: editedFrameImage(it, i), delayMs: o.delayMs };
  });
  setStickerFrames(frames, it.baseName);
  fileInfo.hidden = false;
  fileInfo.textContent = it.name + " — cutout loaded into sticker mode (" + stk.frameCount +
    (stk.frameCount > 1 ? " frames" : " frame") + ", " + stk.width + "×" + stk.height + ").";
});

function setStickerFrames(frames, baseName) {
  stk.frames = frames;
  stk.width = frames[0].imageData.width;
  stk.height = frames[0].imageData.height;
  stk.delays = frames.map(function (f) { return f.delayMs; });
  var cum = [], t = 0;
  frames.forEach(function (f) { cum.push(t); t += f.delayMs; });
  stk.cumMs = cum;
  stk.totalMs = t || 1;
  stk.frameCount = frames.length;
  stk.baseName = baseName || "sticker";
  stk.cache = null; stk.cacheKey = "";
  stk.playIndex = 0;
  stkBeforeCanvas.width = stk.width;
  stkBeforeCanvas.height = stk.height;
  stkPreviewWrap.hidden = false;
  stkPlaybackRow.hidden = frames.length <= 1;
  stkDownloadRow.hidden = false;
  stkStatus.textContent = "";
  updateStkMainBtn();
  stkStartPlayback();
}

/* ----- Sticker compositing ----- */
function silhouetteOf(content, color) {
  var c = document.createElement("canvas");
  c.width = content.width; c.height = content.height;
  var ctx = c.getContext("2d");
  ctx.drawImage(content, 0, 0);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, c.width, c.height);
  return c;
}

/* Composited sticker frames (outline + shadow, no motion effect yet) at
 * the current preset's dimensions. */
function buildStickerBase() {
  var sw = stk.width, sh = stk.height;
  var outMax = (stk.preset === "telegram" || stk.preset === "whatsapp") ? 512
    : stk.preset === "discord" ? 320 : Math.max(sw, sh);
  var rBase = stk.outline === "thick" ? 8 : stk.outline === "thin" ? 3 : 0;
  var r = rBase ? Math.max(1, Math.round(rBase * outMax / 512)) : 0;
  var margin = r + (stk.shadow ? 20 : 6) +
    (stk.effect !== "none" ? Math.round(outMax * 0.05) : 0) + 2;
  var W, H, s;
  if (stk.preset === "telegram" || stk.preset === "whatsapp") {
    W = 512; H = 512;
    s = Math.min((W - 2 * margin) / sw, (H - 2 * margin) / sh);
  } else if (stk.preset === "discord") {
    s = Math.min(1, (320 - 2 * margin) / sw, (320 - 2 * margin) / sh);
  } else {
    s = 1;
  }
  var cw = Math.max(1, Math.round(sw * s)), ch = Math.max(1, Math.round(sh * s));
  if (stk.preset !== "telegram" && stk.preset !== "whatsapp") { W = cw + 2 * margin; H = ch + 2 * margin; }
  var cx = Math.round((W - cw) / 2), cy = Math.round((H - ch) / 2);
  var shadowDy = Math.max(4, Math.round(10 * outMax / 512));
  var shadowBlur = Math.max(2, Math.round(6 * outMax / 512));

  var frames = stk.frames.map(function (f) {
    var src = document.createElement("canvas");
    src.width = sw; src.height = sh;
    src.getContext("2d").putImageData(f.imageData, 0, 0);
    var content = document.createElement("canvas");
    content.width = cw; content.height = ch;
    var cctx = content.getContext("2d");
    cctx.imageSmoothingEnabled = true; cctx.imageSmoothingQuality = "high";
    cctx.drawImage(src, 0, 0, cw, ch);

    var out = document.createElement("canvas");
    out.width = W; out.height = H;
    var octx = out.getContext("2d", { willReadFrequently: true });
    if (stk.shadow) {
      var shSil = silhouetteOf(content, "#000000");
      octx.save();
      octx.globalAlpha = 0.45;
      try { octx.filter = "blur(" + shadowBlur + "px)"; } catch (e) { /* older engines: sharp shadow */ }
      octx.drawImage(shSil, cx, cy + shadowDy);
      octx.restore();
    }
    if (r > 0) {
      var olSil = silhouetteOf(content, stk.outlineColor);
      var steps = 16;
      for (var k = 0; k < steps; k++) {
        var a = k / steps * Math.PI * 2;
        octx.drawImage(olSil, cx + r * Math.cos(a), cy + r * Math.sin(a));
      }
    }
    octx.drawImage(content, cx, cy);
    return { imageData: octx.getImageData(0, 0, W, H), delayMs: f.delayMs };
  });
  return { frames: frames, width: W, height: H };
}

/* Final sticker frames: composite, then the motion effect (if any) drawn
 * within the same canvas — the margin baked into the composite is the
 * effect's elbow room. Cached per control combination. */
function getStickerFrames() {
  if (!stk.frames) return null;
  var key = [stk.outline, stk.outlineColor, stk.shadow, stk.effect,
    stk.intensity, stk.preset, stk.width + "x" + stk.height, stk.frameCount].join("|");
  if (stk.cache && stk.cacheKey === key) return stk.cache;
  var base = buildStickerBase();
  var result = base;
  if (stk.effect !== "none") {
    var pseudo = {
      cumMs: stk.cumMs, totalOutMs: stk.totalMs,
      width: base.width, height: base.height
    };
    var dims = { w: base.width, h: base.height, pad: 0 };
    var c = document.createElement("canvas");
    c.width = base.width; c.height = base.height;
    var ctx = c.getContext("2d", { willReadFrequently: true });
    var frames = base.frames.map(function (f, i) {
      drawTransformed(ctx, f.imageData, pseudo, i, dims, stk.effect, stk.intensity);
      return { imageData: ctx.getImageData(0, 0, base.width, base.height), delayMs: f.delayMs };
    });
    result = { frames: frames, width: base.width, height: base.height };
  }
  stk.cache = result;
  stk.cacheKey = key;
  return result;
}

function onStkControlsChanged() {
  stk.cache = null; stk.cacheKey = "";
  if (!stk.frames) return;
  updateStkMainBtn();
  stkDrawFrame(stk.playIndex || 0);
}

/* ----- Sticker preview playback ----- */
function stkDrawFrame(idx) {
  if (!stk.frames || !stk.frameCount) return;
  idx = Math.min(idx, stk.frameCount - 1);
  stkBeforeCanvas.getContext("2d").putImageData(stk.frames[idx].imageData, 0, 0);
  var exp = getStickerFrames();
  if (exp && exp.frames[idx]) {
    if (stkAfterCanvas.width !== exp.width || stkAfterCanvas.height !== exp.height) {
      stkAfterCanvas.width = exp.width; stkAfterCanvas.height = exp.height;
    }
    stkAfterCanvas.getContext("2d").putImageData(exp.frames[idx].imageData, 0, 0);
  }
  stkReadout.textContent = "Frame " + (idx + 1) + " / " + stk.frameCount;
}
function stkStartPlayback() {
  stkStopPlayback();
  if (!stk.frames) return;
  stk.playIndex = 0;
  if (stk.frameCount <= 1) { stkDrawFrame(0); return; }
  stk.playing = true;
  stkPlaypause.innerHTML = "&#10073;&#10073; PAUSE PREVIEW";
  var step = function () {
    if (!stk.playing) return;
    stkDrawFrame(stk.playIndex);
    var delay = stk.delays[stk.playIndex] || 100;
    stk.playIndex = (stk.playIndex + 1) % stk.frameCount;
    stk.playTimer = setTimeout(step, Math.max(20, delay));
  };
  step();
}
function stkStopPlayback() {
  stk.playing = false;
  if (stk.playTimer) clearTimeout(stk.playTimer);
  stk.playTimer = null;
}
stkPlaypause.addEventListener("click", function () {
  if (!stk.frames || stk.frameCount <= 1) return;
  if (stk.playing) {
    stkStopPlayback();
    stkPlaypause.innerHTML = "&#9654; PLAY PREVIEW";
  } else {
    stkStartPlayback();
  }
});

/* ----- Sticker controls wiring ----- */
function stkChipGroup(map, current) {
  Object.keys(map).forEach(function (k) {
    if (!map[k]) return; // chip not present on this page
    map[k].classList.toggle("sg-chip-on", k === current);
    map[k].setAttribute("aria-checked", String(k === current));
  });
}
var stkOutlineChips = { none: $("stk-ol-none"), thin: $("stk-ol-thin"), thick: $("stk-ol-thick") };
Object.keys(stkOutlineChips).forEach(function (k) {
  stkOutlineChips[k].addEventListener("click", function () {
    stk.outline = k; stkChipGroup(stkOutlineChips, k); onStkControlsChanged();
  });
});
var stkColorSwatches = { "#ffffff": $("stk-col-white"), "#000000": $("stk-col-black"), "#ffd83d": $("stk-col-yellow") };
Object.keys(stkColorSwatches).forEach(function (color) {
  stkColorSwatches[color].addEventListener("click", function () {
    stk.outlineColor = color;
    Object.keys(stkColorSwatches).forEach(function (c2) {
      stkColorSwatches[c2].classList.toggle("sg-swatch-on", c2 === color);
    });
    onStkControlsChanged();
  });
});
var stkShadowChips = { on: $("stk-sh-on"), off: $("stk-sh-off") };
Object.keys(stkShadowChips).forEach(function (k) {
  stkShadowChips[k].addEventListener("click", function () {
    stk.shadow = k === "on"; stkChipGroup(stkShadowChips, k); onStkControlsChanged();
  });
});
var stkFxChips = {
  none: $("stk-fx-none"), wobble: $("stk-fx-wobble"),
  shake: $("stk-fx-shake"), bounce: $("stk-fx-bounce")
};
Object.keys(stkFxChips).forEach(function (k) {
  stkFxChips[k].addEventListener("click", function () {
    stk.effect = k; stkChipGroup(stkFxChips, k); onStkControlsChanged();
  });
});
stkIntensityInput.addEventListener("input", function () {
  stk.intensity = Number(stkIntensityInput.value) || 5;
  stkIntensityVal.textContent = String(stk.intensity);
  onStkControlsChanged();
});
var stkPresetChips = { telegram: $("stk-pre-telegram"), whatsapp: $("stk-pre-whatsapp"), discord: $("stk-pre-discord"), original: $("stk-pre-original") };
Object.keys(stkPresetChips).forEach(function (k) {
  if (!stkPresetChips[k]) return; // chip not present on this page
  stkPresetChips[k].addEventListener("click", function () {
    stk.preset = k; stkChipGroup(stkPresetChips, k); onStkControlsChanged();
  });
});

/* ----- Size-cap compression loops -----
 * Sticker presets have hard byte caps (Discord 512 KiB, Telegram static
 * 512 KB / animated 256 KB, WhatsApp static 100 KB / animated 500 KB).
 * Like the Discord Emoji Maker, exports now step down a ladder —
 * colours/quality first, then frame rate, then dimensions — until the
 * file fits or the ladder runs out, and the status line reports the
 * final size with a ✓/✗ verdict either way. */
/* SIZE-LADDER-BEGIN (pure helpers, no DOM — unit-tested in node) */
function sgKeepEvery(frames, n) {
  if (n <= 1) return frames;
  var out = [];
  for (var i = 0; i < frames.length; i += n) {
    var d = 0;
    for (var j = i; j < Math.min(i + n, frames.length); j++) d += frames[j].delayMs;
    out.push({ imageData: frames[i].imageData, delayMs: d });
  }
  return out;
}
/* GIF ladder: fewer colours, then fewer frames, then smaller canvas.
 * Scale steps come last because Discord accepts stickers smaller than
 * 320×320, but shrinking is the most visible loss. */
function sgGifLadder() {
  return [
    { colors: 256, keep: 1, scale: 1 },
    { colors: 128, keep: 1, scale: 1 },
    { colors: 64, keep: 1, scale: 1 },
    { colors: 128, keep: 2, scale: 1 },
    { colors: 64, keep: 2, scale: 1 },
    { colors: 32, keep: 2, scale: 1 },
    { colors: 64, keep: 4, scale: 1 },
    { colors: 32, keep: 4, scale: 1 },
    { colors: 64, keep: 2, scale: 0.75 },
    { colors: 32, keep: 4, scale: 0.75 },
    { colors: 32, keep: 4, scale: 0.5 },
    { colors: 16, keep: 6, scale: 0.5 }
  ];
}
function sgWebpQualityLadder() {
  return [0.95, 0.85, 0.75, 0.65, 0.55, 0.45, 0.35, 0.25, 0.18, 0.12, 0.08, 0.05];
}
/* Animated WebP ladder: quality first, frame-skipping as it gets desperate. */
function sgAnimatedWebpLadder() {
  return [
    { quality: 0.9, keep: 1 },
    { quality: 0.75, keep: 1 },
    { quality: 0.6, keep: 1 },
    { quality: 0.45, keep: 2 },
    { quality: 0.3, keep: 2 },
    { quality: 0.2, keep: 3 },
    { quality: 0.12, keep: 4 }
  ];
}
/* WebM bitrate ladder, as fractions of the bitrate that would exactly
 * fill the cap over the clip's duration. */
function sgWebmBitrateLadder(capBytes, durationMs) {
  var exact = Math.floor(capBytes * 8 * 1000 / Math.max(1, durationMs));
  var start = Math.min(2000000, Math.floor(exact * 0.92));
  var steps = [1, 0.7, 0.5, 0.35, 0.22];
  var out = [];
  for (var i = 0; i < steps.length; i++) {
    var b = Math.max(20000, Math.floor(start * steps[i]));
    if (!out.length || b < out[out.length - 1].bitrate) {
      out.push({ bitrate: b, keep: i >= 3 ? 2 : 1 });
    }
  }
  return out;
}
/* --- Animated WebP muxing ---
 * Browsers encode still WebP via canvas but not animated WebP. The
 * container is simple enough to assemble by hand: encode each frame as
 * a still WebP, lift its ALPH/VP8 (or VP8L) sub-chunks out, and wrap
 * them in ANMF frame chunks under a VP8X+ANIM header. */
function sgParseWebpChunks(buf) {
  var u8 = new Uint8Array(buf);
  if (u8.length < 20) return null;
  var riff = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  var webp = String.fromCharCode(u8[8], u8[9], u8[10], u8[11]);
  if (riff !== "RIFF" || webp !== "WEBP") return null;
  var chunks = [];
  var off = 12;
  while (off + 8 <= u8.length) {
    var fourcc = String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
    var size = u8[off + 4] | (u8[off + 5] << 8) | (u8[off + 6] << 16) | (u8[off + 7] << 24);
    if (off + 8 + size > u8.length) return null;
    chunks.push({ fourcc: fourcc, data: u8.subarray(off + 8, off + 8 + size) });
    off += 8 + size + (size % 2);
  }
  return chunks;
}
/* The frame bitstream sub-chunks of a still WebP, re-serialised with
 * headers and padding, ready to drop into an ANMF chunk. */
function sgExtractWebpFrameData(buf) {
  var chunks = sgParseWebpChunks(buf);
  if (!chunks) return null;
  var parts = [];
  var total = 0;
  for (var i = 0; i < chunks.length; i++) {
    var c = chunks[i];
    if (c.fourcc !== "ALPH" && c.fourcc !== "VP8 " && c.fourcc !== "VP8L") continue;
    var head = new Uint8Array(8);
    for (var k = 0; k < 4; k++) head[k] = c.fourcc.charCodeAt(k);
    head[4] = c.data.length & 255;
    head[5] = (c.data.length >> 8) & 255;
    head[6] = (c.data.length >> 16) & 255;
    head[7] = (c.data.length >> 24) & 255;
    parts.push(head, c.data);
    total += 8 + c.data.length;
    if (c.data.length % 2) { parts.push(new Uint8Array(1)); total += 1; }
  }
  if (!parts.length) return null;
  var out = new Uint8Array(total);
  var off = 0;
  parts.forEach(function (p) { out.set(p, off); off += p.length; });
  return out;
}
function sgBuildAnimatedWebp(frameDatas, w, h, delaysMs) {
  function chunk(fourcc, data) {
    var out = new Uint8Array(8 + data.length + (data.length % 2));
    for (var k = 0; k < 4; k++) out[k] = fourcc.charCodeAt(k);
    out[4] = data.length & 255;
    out[5] = (data.length >> 8) & 255;
    out[6] = (data.length >> 16) & 255;
    out[7] = (data.length >> 24) & 255;
    out.set(data, 8);
    return out;
  }
  function u24(v) { return [v & 255, (v >> 8) & 255, (v >> 16) & 255]; }
  var vp8x = new Uint8Array(10);
  vp8x[0] = 0x12; /* alpha + animation flags */
  vp8x.set(u24(w - 1), 4);
  vp8x.set(u24(h - 1), 7);
  var anim = new Uint8Array(6); /* transparent background, loop forever */
  var parts = [chunk("VP8X", vp8x), chunk("ANIM", anim)];
  var total = 12;
  parts.forEach(function (p) { total += p.length; });
  for (var i = 0; i < frameDatas.length; i++) {
    var head = new Uint8Array(16);
    head.set(u24(0), 0);            /* frame X / 2 */
    head.set(u24(0), 3);            /* frame Y / 2 */
    head.set(u24(w - 1), 6);
    head.set(u24(h - 1), 9);
    head.set(u24(Math.max(1, Math.round(delaysMs[i] || 100))), 12);
    head[15] = 0;                   /* blend, keep canvas */
    var body = new Uint8Array(16 + frameDatas[i].length);
    body.set(head, 0);
    body.set(frameDatas[i], 16);
    var anmf = chunk("ANMF", body);
    parts.push(anmf);
    total += anmf.length;
  }
  var out = new Uint8Array(total);
  out.set([0x52, 0x49, 0x46, 0x46], 0); /* RIFF */
  var riffSize = total - 8;
  out[4] = riffSize & 255;
  out[5] = (riffSize >> 8) & 255;
  out[6] = (riffSize >> 16) & 255;
  out[7] = (riffSize >> 24) & 255;
  out.set([0x57, 0x45, 0x42, 0x50], 8); /* WEBP */
  var off = 12;
  parts.forEach(function (p) { out.set(p, off); off += p.length; });
  return out;
}
/* SIZE-LADDER-END */

function sgFmtKB(bytes) {
  return Math.round(bytes / 1024) + " KB";
}
function sgVerdict(blob, capBytes, capLabel, platform) {
  return blob.size <= capBytes
    ? "✓ " + sgFmtKB(blob.size) + " — under " + platform + "'s " + capLabel + " limit."
    : "✗ " + sgFmtKB(blob.size) + " — still over " + platform + "'s " + capLabel +
      " limit even at the strongest compression step; " + platform +
      " will refuse it. A shorter, calmer or simpler cutout is the fix.";
}

function scaleStickerFrames(frames, w, h, scale) {
  if (scale >= 1) return { frames: frames, width: w, height: h };
  var nw = Math.max(1, Math.round(w * scale)), nh = Math.max(1, Math.round(h * scale));
  var src = document.createElement("canvas");
  src.width = w; src.height = h;
  var sctx = src.getContext("2d");
  var dst = document.createElement("canvas");
  dst.width = nw; dst.height = nh;
  var dctx = dst.getContext("2d", { willReadFrequently: true });
  var out = frames.map(function (f) {
    sctx.putImageData(f.imageData, 0, 0);
    dctx.clearRect(0, 0, nw, nh);
    dctx.drawImage(src, 0, 0, nw, nh);
    return { imageData: dctx.getImageData(0, 0, nw, nh), delayMs: f.delayMs };
  });
  return { frames: out, width: nw, height: nh };
}

/* GIF under a byte cap: walk the ladder, keep the first fit (or the
 * smallest attempt when nothing fits). */
async function encodeGifCapped(exp, capBytes, statusEl) {
  var ladder = sgGifLadder();
  var best = null, bestStep = null, bestDims = null, attempts = 0;
  for (var s = 0; s < ladder.length; s++) {
    var step = ladder[s];
    var scaled = scaleStickerFrames(exp.frames, exp.width, exp.height, step.scale);
    var frames = sgKeepEvery(scaled.frames, step.keep);
    attempts++;
    var blob = await encodeGifFrames(frames, scaled.width, scaled.height,
      "Compressing to fit — step " + (s + 1) + " (" + step.colors + " colours" +
      (step.keep > 1 ? ", every " + step.keep + "th frame" : "") +
      (step.scale < 1 ? ", " + scaled.width + "×" + scaled.height : "") + ")",
      statusEl, step.colors);
    if (!best || blob.size < best.size) { best = blob; bestStep = step; bestDims = scaled; }
    if (blob.size <= capBytes) break;
  }
  return { blob: best, step: bestStep, width: bestDims.width, height: bestDims.height,
    fits: best.size <= capBytes, attempts: attempts };
}

/* Still WebP under a byte cap: quality ladder on the canvas encoder. */
async function encodeWebpStillCapped(canvas, capBytes) {
  var ladder = sgWebpQualityLadder();
  var best = null, attempts = 0;
  for (var i = 0; i < ladder.length; i++) {
    attempts++;
    var blob = await canvasWebpBlob(canvas, ladder[i]);
    if (!blob) return { blob: null, fits: false, attempts: attempts };
    if (blob.type !== "image/webp") return { blob: blob, fits: false, attempts: attempts };
    if (!best || blob.size < best.size) best = blob;
    if (blob.size <= capBytes) break;
  }
  return { blob: best, fits: best.size <= capBytes, attempts: attempts };
}

/* Animated WebM under a byte cap: bitrate ladder, frame-skip at the end. */
async function encodeWebmCapped(exp, capBytes, statusEl) {
  var durationMs = exp.frames.reduce(function (t, f) { return t + f.delayMs; }, 0);
  var ladder = sgWebmBitrateLadder(capBytes, durationMs);
  var best = null, attempts = 0;
  for (var i = 0; i < ladder.length; i++) {
    attempts++;
    var frames = sgKeepEvery(exp.frames, ladder[i].keep);
    var blob = await encodeWebmFrames(frames, exp.width, exp.height,
      "Compressing to fit — step " + (i + 1) + " (" + Math.round(ladder[i].bitrate / 1000) + " kbps" +
      (ladder[i].keep > 1 ? ", every other frame" : "") + ")",
      statusEl, ladder[i].bitrate);
    if (!best || blob.size < best.size) best = blob;
    if (blob.size <= capBytes) break;
  }
  return { blob: best, fits: best.size <= capBytes, attempts: attempts };
}

/* Animated WebP under a byte cap, muxed by hand from still encodes.
 * Returns null when the browser cannot encode WebP at all. */
async function encodeAnimatedWebpCapped(exp, capBytes, statusEl) {
  var ladder = sgAnimatedWebpLadder();
  var canvas = document.createElement("canvas");
  canvas.width = exp.width; canvas.height = exp.height;
  var ctx = canvas.getContext("2d");
  var best = null, attempts = 0;
  for (var s = 0; s < ladder.length; s++) {
    var step = ladder[s];
    var frames = sgKeepEvery(exp.frames, step.keep);
    var frameDatas = [], delays = [];
    attempts++;
    for (var i = 0; i < frames.length; i++) {
      ctx.clearRect(0, 0, exp.width, exp.height);
      ctx.putImageData(frames[i].imageData, 0, 0);
      var still = await canvasWebpBlob(canvas, step.quality);
      if (!still || still.type !== "image/webp") return null;
      var data = sgExtractWebpFrameData(await still.arrayBuffer());
      if (!data) return null;
      frameDatas.push(data);
      delays.push(frames[i].delayMs);
      if (i % 6 === 5) {
        statusEl.textContent = "Compressing to fit — step " + (s + 1) + ", frame " +
          (i + 1) + " / " + frames.length;
        await yieldToUI();
      }
    }
    var bytes = sgBuildAnimatedWebp(frameDatas, exp.width, exp.height, delays);
    var blob = new Blob([bytes], { type: "image/webp" });
    if (!best || blob.size < best.size) best = blob;
    if (blob.size <= capBytes) break;
  }
  return { blob: best, fits: best.size <= capBytes, attempts: attempts };
}

/* ----- Sticker exports ----- */
function updateStkMainBtn() {
  var animated = stk.frameCount > 1;
  if (stk.preset === "telegram") {
    stkDlMain.textContent = animated ? "DOWNLOAD TELEGRAM STICKER (.WEBM)" : "DOWNLOAD TELEGRAM STICKER (.WEBP)";
    stkDlSub.textContent = animated
      ? "512×512 WebM video sticker · auto-compressed toward Telegram's 256 KB cap, final size reported."
      : "512×512 WebP · auto-compressed toward the 512 KB cap · ready for the @Stickers bot.";
  } else if (stk.preset === "whatsapp") {
    stkDlMain.textContent = animated ? "DOWNLOAD WHATSAPP STICKER (.WEBP)" : "DOWNLOAD WHATSAPP STICKER (.WEBP)";
    stkDlSub.textContent = animated
      ? "512×512 animated WebP · auto-compressed toward WhatsApp's 500 KB animated cap, final size reported."
      : "512×512 WebP · auto-compressed toward the 100 KB cap · final size reported.";
  } else if (stk.preset === "discord") {
    stkDlMain.textContent = "DOWNLOAD DISCORD STICKER (" + (animated ? ".GIF" : ".PNG") + ")";
    stkDlSub.textContent = "Inside 320×320, auto-compressed toward Discord's 512 KiB sticker cap, final size reported.";
  } else {
    stkDlMain.textContent = "DOWNLOAD STICKER (" + (animated ? ".GIF" : ".PNG") + ")";
    stkDlSub.textContent = "Original size, outline and shadow baked in.";
  }
}

function stkSetBusy(b) {
  stkDlMain.disabled = b; stkDlGif.disabled = b; stkDlPng.disabled = b;
}

function canvasWebpBlob(canvas, quality) {
  return new Promise(function (resolve) { canvas.toBlob(resolve, "image/webp", quality); });
}

stkDlMain.addEventListener("click", async function () {
  var exp = getStickerFrames();
  if (!exp) return;
  var animated = stk.frameCount > 1;
  stkSetBusy(true);
  try {
    if (stk.preset === "telegram" && !animated) {
      stkStatus.textContent = "Encoding the WebP...";
      var c = document.createElement("canvas");
      c.width = exp.width; c.height = exp.height;
      c.getContext("2d").putImageData(exp.frames[0].imageData, 0, 0);
      var tres = await encodeWebpStillCapped(c, 512 * 1024);
      var blob = tres.blob;
      if (!blob) throw new Error("the browser returned no image");
      if (blob.type !== "image/webp") {
        downloadBlob(blob, stk.baseName + "-sticker.png");
        stkStatus.textContent = "This browser cannot encode WebP, so a PNG came out instead — " +
          exp.width + "×" + exp.height + ", " + sgFmtKB(blob.size) + ". Telegram's sticker bot needs WebP; a recent Chrome encodes it natively.";
      } else {
        downloadBlob(blob, stk.baseName + "-sticker.webp");
        stkStatus.textContent = "Telegram sticker downloaded — 512×512 WebP. " +
          sgVerdict(blob, 512 * 1024, "512 KB", "Telegram") +
          (tres.fits ? " Ready for the @Stickers bot." : "");
      }
    } else if (stk.preset === "whatsapp" && !animated) {
      stkStatus.textContent = "Encoding the WebP...";
      var wc = document.createElement("canvas");
      wc.width = exp.width; wc.height = exp.height;
      wc.getContext("2d").putImageData(exp.frames[0].imageData, 0, 0);
      var wres = await encodeWebpStillCapped(wc, 100 * 1024);
      var wblob2 = wres.blob;
      if (!wblob2) throw new Error("the browser returned no image");
      if (wblob2.type !== "image/webp") {
        downloadBlob(wblob2, stk.baseName + "-sticker.png");
        stkStatus.textContent = "This browser cannot encode WebP, so a PNG came out instead — " +
          exp.width + "×" + exp.height + ", " + sgFmtKB(wblob2.size) + ". WhatsApp stickers must be WebP; a recent Chrome encodes it natively.";
      } else {
        downloadBlob(wblob2, stk.baseName + "-sticker.webp");
        stkStatus.textContent = "WhatsApp sticker downloaded — 512×512 WebP. " +
          sgVerdict(wblob2, 100 * 1024, "100 KB", "WhatsApp") +
          (wres.fits ? " Ready to add to a sticker pack." : "");
      }
    } else if (stk.preset === "telegram" && animated) {
      if (!(await webmConfigOk(512, 512))) {
        stkStatus.textContent = "This browser cannot encode VP9-alpha WebM, so the animated Telegram sticker cannot be built here. The GIF below always works, and a recent Chrome encodes the WebM.";
        stkSetBusy(false);
        return;
      }
      stkStatus.textContent = "Encoding the WebM...";
      var wmres = await encodeWebmCapped(exp, 256 * 1024, stkStatus);
      downloadBlob(wmres.blob, stk.baseName + "-sticker.webm");
      stkStatus.textContent = "Telegram video sticker downloaded — 512×512 WebM. " +
        sgVerdict(wmres.blob, 256 * 1024, "256 KB", "Telegram") +
        (wmres.fits ? " Ready for the @Stickers bot." : "");
    } else if (stk.preset === "whatsapp" && animated) {
      stkStatus.textContent = "Encoding the animated WebP...";
      var awres = await encodeAnimatedWebpCapped(exp, 500 * 1024, stkStatus);
      if (!awres) {
        stkStatus.textContent = "This browser cannot encode WebP, so the animated WhatsApp sticker cannot be built here — encoding a GIF instead, which keeps the motion.";
        var fgblob = await encodeGifFrames(exp.frames, exp.width, exp.height, "Encoding the GIF...", stkStatus);
        downloadBlob(fgblob, stk.baseName + "-sticker.gif");
        stkStatus.textContent = "GIF downloaded — " + exp.width + "×" + exp.height + ", " +
          sgFmtKB(fgblob.size) + ". WhatsApp animated stickers must be WebP; a recent Chrome encodes it natively.";
      } else {
        downloadBlob(awres.blob, stk.baseName + "-sticker.webp");
        stkStatus.textContent = "WhatsApp animated sticker downloaded — 512×512 animated WebP. " +
          sgVerdict(awres.blob, 500 * 1024, "500 KB", "WhatsApp") +
          (awres.fits ? " Ready to add to a sticker pack." : "");
      }
    } else if (stk.preset === "discord" && animated) {
      stkStatus.textContent = "Encoding the GIF...";
      var dres = await encodeGifCapped(exp, 512 * 1024, stkStatus);
      downloadBlob(dres.blob, stk.baseName + "-sticker.gif");
      stkStatus.textContent = "Discord sticker downloaded — " + dres.width + "×" + dres.height + " GIF. " +
        sgVerdict(dres.blob, 512 * 1024, "512 KiB", "Discord");
    } else if (stk.preset === "discord" && !animated) {
      stkStatus.textContent = "Building the PNG...";
      var pscales = [1, 0.875, 0.75, 0.625, 0.5];
      var pbest = null, pdims = null;
      for (var pi = 0; pi < pscales.length; pi++) {
        var pscaled = scaleStickerFrames(exp.frames, exp.width, exp.height, pscales[pi]);
        var ppblob = await frameToPngBlob(pscaled.frames[0].imageData);
        if (!ppblob) throw new Error("the browser returned no image");
        if (!pbest || ppblob.size < pbest.size) { pbest = ppblob; pdims = pscaled; }
        if (ppblob.size <= 512 * 1024) break;
      }
      downloadBlob(pbest, stk.baseName + "-sticker.png");
      stkStatus.textContent = "Discord sticker downloaded — " + pdims.width + "×" + pdims.height + " PNG. " +
        sgVerdict(pbest, 512 * 1024, "512 KiB", "Discord");
    } else if (animated) {
      stkStatus.textContent = "Encoding the GIF...";
      var gblob = await encodeGifFrames(exp.frames, exp.width, exp.height, "Encoding the GIF...", stkStatus);
      downloadBlob(gblob, stk.baseName + "-sticker.gif");
      stkStatus.textContent = "GIF downloaded — " + exp.width + "×" + exp.height + ", " +
        stk.frameCount + " frames, " + (gblob.size / 1048576).toFixed(1) + " MB, outline and shadow baked in.";
    } else {
      stkStatus.textContent = "Building the PNG...";
      var pblob = await frameToPngBlob(exp.frames[0].imageData);
      downloadBlob(pblob, stk.baseName + "-sticker.png");
      stkStatus.textContent = "PNG downloaded — " + exp.width + "×" + exp.height + ", transparent, outline and shadow baked in.";
    }
  } catch (e) {
    stkStatus.textContent = "Export failed: " + (e.message || e);
  }
  stkSetBusy(false);
});

stkDlGif.addEventListener("click", async function () {
  var exp = getStickerFrames();
  if (!exp) return;
  stkSetBusy(true);
  stkStatus.textContent = "Encoding the GIF...";
  try {
    if (stk.preset === "discord") {
      var dres2 = await encodeGifCapped(exp, 512 * 1024, stkStatus);
      downloadBlob(dres2.blob, stk.baseName + "-sticker.gif");
      stkStatus.textContent = "GIF downloaded — " + dres2.width + "×" + dres2.height + ". " +
        sgVerdict(dres2.blob, 512 * 1024, "512 KiB", "Discord");
      stkSetBusy(false);
      return;
    }
    var blob = await encodeGifFrames(exp.frames, exp.width, exp.height, "Encoding the GIF...", stkStatus);
    downloadBlob(blob, stk.baseName + "-sticker.gif");
    stkStatus.textContent = "GIF downloaded — " + exp.width + "×" + exp.height + ", " +
      exp.frames.length + " frames, " + (blob.size / 1048576).toFixed(1) + " MB, outline, shadow and effect baked in.";
  } catch (e) {
    stkStatus.textContent = "GIF encoding failed: " + (e.message || e);
  }
  stkSetBusy(false);
});

stkDlPng.addEventListener("click", async function () {
  var exp = getStickerFrames();
  if (!exp) return;
  stkSetBusy(true);
  stkStatus.textContent = "Building the PNG...";
  try {
    var blob = await frameToPngBlob(exp.frames[0].imageData);
    downloadBlob(blob, stk.baseName + "-sticker.png");
    stkStatus.textContent = "PNG downloaded — " + exp.width + "×" + exp.height +
      (stk.frameCount > 1 ? " (first frame of " + stk.frameCount + ")" : "") +
      ", transparent, outline and shadow baked in.";
  } catch (e) {
    stkStatus.textContent = "PNG failed: " + (e.message || e);
  }
  stkSetBusy(false);
});

refreshStickerUseLast();

/* ---------------- Incoming handoff (from Video to GIF) ----------------
 * The Video to GIF page stores its finished GIF in IndexedDB
 * ("blob-tools" / "handoff" / "snipgif-incoming") and navigates here.
 * If a fresh entry (under 10 minutes old) is waiting, clear it and feed
 * the blob into the normal addFiles flow so it lands in the REMOVE
 * BACKGROUND queue like any dropped GIF. Best-effort: any failure is
 * silent and changes nothing else on this page. */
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
      var getReq = store.get("snipgif-incoming");
      getReq.onsuccess = function () {
        var entry = getReq.result;
        store.delete("snipgif-incoming");
        tx.oncomplete = function () { db.close(); };
        if (!entry || !entry.blob || !entry.ts) return;
        if (Date.now() - entry.ts > 10 * 60 * 1000) return;
        var file = new File([entry.blob], entry.name || "video-to-gif.gif", { type: "image/gif" });
        addFiles([file]);
      };
      getReq.onerror = function () { try { db.close(); } catch (e) {} };
    };
  } catch (e) { /* handoff is best-effort */ }
})();

/* ---------------- Saved settings (localStorage, this device only) ------- */
var SETTINGS_KEY = "blob-snipgif-settings-v1";
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      mode: modeSelect ? modeSelect.value : undefined,
      outputFormat: state.outputFormat,
      effect: state.effect,
      intensity: state.intensity,
      brushSize: state.brushSize,
      videoRes: state.videoRes,
      videoFps: state.videoFps
    }));
  } catch (e) {}
}
function restoreSettings() {
  var raw = null;
  try { raw = localStorage.getItem(SETTINGS_KEY); } catch (e) {}
  if (!raw) return;
  var cfg = null;
  try { cfg = JSON.parse(raw); } catch (e) { return; }
  if (!cfg) return;
  if (cfg.mode && modeSelect) modeSelect.value = cfg.mode;
  if (cfg.outputFormat && typeof setOutputChoice === "function") setOutputChoice(cfg.outputFormat);
  if (cfg.effect && typeof setEffect === "function") setEffect(cfg.effect);
  if (cfg.intensity && fxIntensity) {
    fxIntensity.value = cfg.intensity;
    state.intensity = Number(cfg.intensity) || state.intensity;
    if (fxIntensityVal) fxIntensityVal.textContent = String(state.intensity);
  }
  if (cfg.brushSize) {
    state.brushSize = Number(cfg.brushSize) || state.brushSize;
    var bs = document.getElementById("brush-size"), bsv = document.getElementById("brush-size-val");
    if (bs) bs.value = state.brushSize;
    if (bsv) bsv.textContent = String(state.brushSize);
  }
  if (cfg.videoRes && vresSelect) { vresSelect.value = cfg.videoRes; state.videoRes = cfg.videoRes; }
  if (cfg.videoFps && vfpsSelect) { vfpsSelect.value = cfg.videoFps; state.videoFps = cfg.videoFps; }
}
[modeSelect, vresSelect, vfpsSelect].forEach(function (el) {
  if (el) el.addEventListener("change", saveSettings);
});
[chipPng, chipWebm, chipGif].forEach(function (el) {
  if (el) el.addEventListener("click", function () { setTimeout(saveSettings, 0); });
});
Object.keys(fxChips).forEach(function (k) {
  if (fxChips[k]) fxChips[k].addEventListener("click", function () { setTimeout(saveSettings, 0); });
});
if (fxIntensity) fxIntensity.addEventListener("input", saveSettings);
document.addEventListener("input", function (e) {
  if (e.target && e.target.id === "brush-size") saveSettings();
});
restoreSettings();
(function () {
  var note = document.createElement("p");
  note.className = "sg-note";
  note.textContent = "Your settings (mode, effect, output format, brush size) are saved on this device only — nothing is sent anywhere.";
  if (modelStatus && modelStatus.parentNode) modelStatus.parentNode.insertBefore(note, modelStatus.nextSibling);
})();

/* ---------------- Post-download next steps ------------------------------ */
function showNextSteps(filename) {
  var panel = document.getElementById("next-steps");
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "next-steps";
    panel.className = "sg-next-steps";
    var anchorEl = downloadRow || modelStatus;
    if (anchorEl && anchorEl.parentNode) anchorEl.parentNode.insertBefore(panel, anchorEl.nextSibling);
    else document.body.appendChild(panel);
  }
  panel.innerHTML =
    "<strong>Saved.</strong> What\u2019s next with that cutout?" +
    '<div class="sg-next-btns">' +
    '<a class="btn btn-ghost" href="/meme-maker/">ADD MEME TEXT</a>' +
    '<a class="btn btn-ghost" href="/gif-tools/">RESIZE / COMPRESS GIF</a>' +
    '<a class="btn btn-ghost" href="/telegram-sticker-maker/">TELEGRAM STICKER</a>' +
    '<a class="btn btn-ghost" href="/whatsapp-sticker-maker/">WHATSAPP STICKER</a>' +
    '<a class="btn btn-ghost" href="/discord-emoji-maker/">DISCORD EMOJI</a>' +
    '<button type="button" class="btn btn-ghost" id="next-save-preset">SAVE THESE SETTINGS</button>' +
    '<button type="button" class="btn btn-ghost" id="next-dismiss">DISMISS</button>' +
    "</div>" +
    '<p class="sg-note" id="next-preset-note"></p>';
  panel.style.display = "block";
  document.getElementById("next-dismiss").addEventListener("click", function () {
    panel.style.display = "none";
  });
  document.getElementById("next-save-preset").addEventListener("click", function () {
    saveSettings();
    document.getElementById("next-preset-note").textContent =
      "Settings saved on this device — they will be restored next visit.";
  });
}
