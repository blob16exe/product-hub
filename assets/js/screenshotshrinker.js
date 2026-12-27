/* Screenshot Shrinker — shrink or crop a screenshot in the browser, and
 * show what it will cost in image tokens before you paste it into AI.
 * Pure canvas + vanilla JS. Zero external libraries, zero uploads.
 *
 * Token math (vendors' published formulas — see the page FAQ):
 * - Claude: tiles the image into 28x28 px patches, one token per patch,
 *   after resizing to the largest size that fits BOTH a 2,576 px long-edge
 *   cap and a 4,784-token budget, whichever is stricter.
 *   tokens = ceil(w'/28) * ceil(h'/28) on the resized dims.
 * - GPT-5.6 (detail auto): 32x32 patches, 1.2 tokens per patch, no
 *   downscale until 65,535 px per side.
 *   tokens = ceil(ceil(w/32) * ceil(h/32) * 1.2).
 *
 * Example numbers the page quotes (recomputed from these formulas,
 * 27/12/2026 — the mockup's 522 / 7,068 were wrong for the stated
 * dimensions and were corrected here):
 * - 2880x1800 full Retina: Claude 4,698 (resized 2420x1512), GPT 6,156.
 * - 1200x700 crop of it:   Claude 1,075, GPT 1,004.
 * (The mockup's 522 is what an ~800x500 crop costs — a smaller panel.)
 */
"use strict";

const CLAUDE_TILE = 28;
const CLAUDE_CAP_EDGE = 2576;
const CLAUDE_CAP_TOKENS = 4784;
const GPT_PATCH = 32;
const GPT_MULT = 1.2;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp"];

function claudeTokens(w, h) {
  // Simulate Claude's resize: largest size fitting the long-edge cap
  // and the token budget. Binary search: patch count is a step function
  // in the scale, so a plain proportional shrink stalls on ceil().
  const patchesAt = (s) => {
    const ww = Math.max(1, Math.floor(w * s));
    const hh = Math.max(1, Math.floor(h * s));
    return Math.ceil(ww / CLAUDE_TILE) * Math.ceil(hh / CLAUDE_TILE);
  };
  let s = Math.min(1, CLAUDE_CAP_EDGE / Math.max(w, h));
  if (patchesAt(s) <= CLAUDE_CAP_TOKENS) {
    return { tokens: patchesAt(s), w: Math.floor(w * s), h: Math.floor(h * s) };
  }
  let lo = 0, hi = s;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (patchesAt(mid) <= CLAUDE_CAP_TOKENS) lo = mid; else hi = mid;
  }
  return { tokens: patchesAt(lo), w: Math.floor(w * lo), h: Math.floor(h * lo) };
}

function gptTokens(w, h) {
  const patches = Math.ceil(w / GPT_PATCH) * Math.ceil(h / GPT_PATCH);
  return { tokens: Math.ceil(patches * GPT_MULT), patches };
}

function fmt(n) { return n.toLocaleString("en-US"); }
function fmtBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

const $ = (id) => document.getElementById(id);

const state = {
  file: null,
  fileName: "",
  fileSize: 0,
  img: null,          // ImageBitmap or HTMLImageElement (decoded source)
  objectUrl: null,    // URL for the original file (before preview)
  naturalW: 0,
  naturalH: 0,
  mode: "claude",     // 'claude' | 'gpt' — which mode the labels lead with
  op: "shrink",       // 'shrink' | 'crop'
  longEdge: CLAUDE_CAP_EDGE,
  crop: null,         // {x, y, w, h} in natural-image coords, or null
  outBlob: null,
  outUrl: null,
  outW: 0,
  outH: 0,
  outSize: 0,
  renderSeq: 0,      // increments on every recompute
  renderDoneSeq: 0,  // last render whose blob actually landed
};

let rafPending = false;
let cropDrag = null; // {kind, startX, startY, orig} during a pointer drag

function showError(msg) {
  const el = $("ss-error");
  el.textContent = msg;
  el.hidden = false;
  el.scrollIntoView({ block: "nearest" });
}
function clearError() { $("ss-error").hidden = true; }

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll(".ss-mode").forEach((el) => {
    const on = el.dataset.mode === mode;
    el.classList.toggle("ss-mode-on", on);
    el.setAttribute("aria-checked", on ? "true" : "false");
    // The "● SELECTED" tag lives in the active card only — it used to be
    // static text stuck on Claude even after switching to GPT.
    const tag = el.querySelector(".ss-sel");
    if (tag) tag.textContent = on ? "● SELECTED" : "";
  });
  scheduleUpdate();
}

function setOp(op) {
  state.op = op;
  document.querySelectorAll(".ss-chip").forEach((el) => {
    const on = el.dataset.op === op;
    el.classList.toggle("gt-chip-on", on);
    el.setAttribute("aria-pressed", on ? "true" : "false");
  });
  if (op === "crop" && !state.crop) {
    // Default box: the mockup's example — a centered 1200x700 panel when
    // the image is big enough, else a centered half-size box.
    const bw = state.naturalW >= 1200 && state.naturalH >= 700 ? 1200 : Math.floor(state.naturalW / 2);
    const bh = state.naturalW >= 1200 && state.naturalH >= 700 ? 700 : Math.floor(state.naturalH / 2);
    state.crop = {
      x: Math.floor((state.naturalW - bw) / 2),
      y: Math.floor((state.naturalH - bh) / 2),
      w: bw, h: bh,
    };
  }
  if (op === "shrink") state.crop = null;
  syncCropBox();
  scheduleUpdate();
}

/* ---------- output pipeline ---------- */

function computeOutput() {
  const src = state.crop || { x: 0, y: 0, w: state.naturalW, h: state.naturalH };
  const edge = Math.max(src.w, src.h);
  const s = edge > state.longEdge ? state.longEdge / edge : 1;
  return {
    src,
    outW: Math.max(1, Math.round(src.w * s)),
    outH: Math.max(1, Math.round(src.h * s)),
  };
}

function scheduleUpdate() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; updateOutputs(); });
}

function updateOutputs() {
  if (!state.img) return;
  const { src, outW, outH } = computeOutput();
  state.outW = outW; state.outH = outH;
  // The download button stays disabled until THIS render's blob lands,
  // so a fast drag + instant click can never download a stale output.
  const mySeq = ++state.renderSeq;
  $("ss-download").disabled = true;

  // Before / after token counts, both modes, straight from the pixels.
  const beforeC = claudeTokens(state.naturalW, state.naturalH);
  const beforeG = gptTokens(state.naturalW, state.naturalH);
  const afterC = claudeTokens(outW, outH);
  const afterG = gptTokens(outW, outH);

  const saveC = beforeC.tokens - afterC.tokens;
  const saveG = beforeG.tokens - afterG.tokens;
  const pctC = beforeC.tokens ? Math.round((100 * saveC) / beforeC.tokens) : 0;
  const pctG = beforeG.tokens ? Math.round((100 * saveG) / beforeG.tokens) : 0;

  $("ss-tok-c-before").textContent = fmt(beforeC.tokens);
  $("ss-tok-c-after").textContent = fmt(afterC.tokens);
  $("ss-tok-c-save").textContent = (saveC >= 0 ? "−" : "+") + fmt(Math.abs(saveC)) + " (−" + pctC + "%)";
  $("ss-tok-g-before").textContent = fmt(beforeG.tokens);
  $("ss-tok-g-after").textContent = fmt(afterG.tokens);
  $("ss-tok-g-save").textContent = (saveG >= 0 ? "≈ −" : "≈ +") + fmt(Math.abs(saveG)) + " (≈−" + pctG + "%)";

  const lead = state.mode === "claude" ? afterC.tokens : afterG.tokens;
  const leadName = state.mode === "claude" ? "Claude" : "GPT-5.6";
  $("ss-before-label").textContent =
    "BEFORE — " + state.naturalW + " × " + state.naturalH + " · " + fmt(beforeC.tokens) + " tokens (Claude) · " + fmt(beforeG.tokens) + " (GPT-5.6)";
  $("ss-after-label").textContent =
    "AFTER — " + outW + " × " + outH + " · " + fmt(afterC.tokens) + " tokens (Claude) · " + fmt(afterG.tokens) + " (GPT-5.6)";
  $("ss-status").textContent =
    "✓ Token estimate checked — " + fmt(afterC.tokens) + " tokens for Claude, " + fmt(afterG.tokens) +
    " for GPT-5.6. Ready to download.";
  $("ss-status").hidden = false;
  $("ss-download").textContent =
    "⬇ Download " + downloadName() + " (" + fmt(lead) + " tokens, " + leadName + ")";

  // Render the actual output image (this is what the tokens describe).
  const canvas = document.createElement("canvas");
  canvas.width = outW; canvas.height = outH;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(state.img, src.x, src.y, src.w, src.h, 0, 0, outW, outH);
  canvas.toBlob((blob) => {
    if (!blob) { $("ss-download").disabled = false; return; }
    if (mySeq !== state.renderSeq) return; // a newer render superseded this one
    state.renderDoneSeq = mySeq;
    if (state.outUrl) URL.revokeObjectURL(state.outUrl);
    state.outBlob = blob;
    state.outUrl = URL.createObjectURL(blob);
    state.outSize = blob.size;
    $("ss-after-img").src = state.outUrl;
    $("ss-after-wrap").hidden = false;
    $("ss-download").hidden = false;
    $("ss-download").disabled = false;
    $("ss-outsize").textContent = "Output file: " + fmtBytes(blob.size) + " PNG · " + outW + " × " + outH;
    $("ss-outsize").hidden = false;
  }, "image/png");
}

function downloadName() {
  const base = (state.fileName || "screenshot").replace(/\.[^.]+$/, "") || "screenshot";
  return base + "-shrunk.png";
}

/* ---------- crop box UI ---------- */

function displayScale() {
  const canvas = $("ss-view");
  return canvas.clientWidth / state.naturalW;
}

function syncCropBox() {
  const box = $("ss-cropbox");
  if (!state.img || state.op !== "crop" || !state.crop) { box.hidden = true; return; }
  const scale = displayScale();
  box.hidden = false;
  box.style.left = (state.crop.x * scale) + "px";
  box.style.top = (state.crop.y * scale) + "px";
  box.style.width = (state.crop.w * scale) + "px";
  box.style.height = (state.crop.h * scale) + "px";
  $("ss-cropinfo").textContent =
    "Crop: " + state.crop.w + " × " + state.crop.h + " — drag the box or its corners.";
  $("ss-cropinfo").hidden = false;
}

function cropPointerDown(e) {
  if (state.op !== "crop" || !state.crop) return;
  e.preventDefault();
  const kind = e.target.dataset.handle || "move";
  cropDrag = {
    kind,
    startX: e.clientX, startY: e.clientY,
    orig: { ...state.crop },
  };
  $("ss-stage").setPointerCapture(e.pointerId);
}

function cropPointerMove(e) {
  if (!cropDrag) return;
  const scale = displayScale();
  const dx = (e.clientX - cropDrag.startX) / scale;
  const dy = (e.clientY - cropDrag.startY) / scale;
  const o = cropDrag.orig;
  const nw = state.naturalW, nh = state.naturalH;
  const MIN = 28;
  let c = { ...o };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  switch (cropDrag.kind) {
    case "move":
      c.x = clamp(o.x + dx, 0, nw - o.w);
      c.y = clamp(o.y + dy, 0, nh - o.h);
      break;
    case "nw": c.x = clamp(o.x + dx, 0, o.x + o.w - MIN); c.y = clamp(o.y + dy, 0, o.y + o.h - MIN); c.w = o.x + o.w - c.x; c.h = o.y + o.h - c.y; break;
    case "n":  c.y = clamp(o.y + dy, 0, o.y + o.h - MIN); c.h = o.y + o.h - c.y; break;
    case "ne": c.y = clamp(o.y + dy, 0, o.y + o.h - MIN); c.w = clamp(o.w + dx, MIN, nw - o.x); c.h = o.y + o.h - c.y; break;
    case "e":  c.w = clamp(o.w + dx, MIN, nw - o.x); break;
    case "se": c.w = clamp(o.w + dx, MIN, nw - o.x); c.h = clamp(o.h + dy, MIN, nh - o.y); break;
    case "s":  c.h = clamp(o.h + dy, MIN, nh - o.y); break;
    case "sw": c.x = clamp(o.x + dx, 0, o.x + o.w - MIN); c.w = o.x + o.w - c.x; c.h = clamp(o.h + dy, MIN, nh - o.y); break;
    case "w":  c.x = clamp(o.x + dx, 0, o.x + o.w - MIN); c.w = o.x + o.w - c.x; break;
  }
  c.w = Math.round(Math.max(MIN, c.w)); c.h = Math.round(Math.max(MIN, c.h));
  c.x = Math.round(clamp(c.x, 0, nw - c.w)); c.y = Math.round(clamp(c.y, 0, nh - c.h));
  state.crop = c;
  syncCropBox();
  scheduleUpdate();
}

function cropPointerUp() { cropDrag = null; }

/* ---------- file intake ---------- */

async function decodeFile(file) {
  if (window.createImageBitmap) {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (e) { /* fall through to <img> */ }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("decode")); };
    img.src = url;
  });
}

async function handleFile(file) {
  clearError();
  if (!file) return;
  const typeOk = ACCEPTED_TYPES.includes(file.type) ||
    /\.(png|jpe?g|webp)$/i.test(file.name || "");
  if (!typeOk) {
    showError("That is not a PNG, JPG or WebP image. GIFs go to SnipGIF — this tool is for screenshots.");
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    showError("This file is " + fmtBytes(file.size) + " — the limit is 10 MB. Capture a smaller region, or shrink it first.");
    return;
  }
  let img;
  try {
    img = await decodeFile(file);
  } catch (e) {
    showError("Could not read that image — it may be corrupt or in a format this browser cannot decode.");
    return;
  }
  const w = img.width || img.naturalWidth;
  const h = img.height || img.naturalHeight;
  if (!w || !h) {
    showError("Could not read that image — it has no pixels to count.");
    return;
  }
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  if (state.outUrl) URL.revokeObjectURL(state.outUrl);
  state.file = file;
  state.fileName = file.name || "screenshot.png";
  state.fileSize = file.size;
  state.img = img;
  state.objectUrl = URL.createObjectURL(file);
  state.naturalW = w; state.naturalH = h;
  state.op = "shrink";
  state.crop = null;
  state.longEdge = CLAUDE_CAP_EDGE;
  state.outBlob = null; state.outUrl = null;

  // View canvas: the image scaled to fit the stage.
  const view = $("ss-view");
  const maxW = 860;
  const scale = Math.min(1, maxW / w);
  view.width = Math.max(1, Math.round(w * scale));
  view.height = Math.max(1, Math.round(h * scale));
  view.getContext("2d").drawImage(img, 0, 0, view.width, view.height);
  $("ss-before-img").src = state.objectUrl;

  // Slider bounds follow the image: nothing to shrink below its own size.
  const slider = $("ss-edge");
  const edge = Math.max(w, h);
  slider.max = Math.min(CLAUDE_CAP_EDGE, edge);
  slider.min = Math.min(400, edge);
  slider.value = slider.max;
  slider.disabled = edge <= 400;
  $("ss-edge-val").textContent = slider.max + " px";
  $("ss-edge-note").textContent = edge <= 400
    ? "Already small — the long edge is " + edge + " px, under the 400 px floor. Crop is still useful."
    : "Shrink the long edge to this size (Claude's cap is 2,576 px).";
  state.longEdge = Number(slider.max);

  $("ss-fileinfo").textContent =
    state.fileName + " · " + w + " × " + h + " · " + fmtBytes(file.size);
  $("ss-fileinfo").hidden = false;
  $("ss-workspace").hidden = false;
  $("ss-after-wrap").hidden = true;
  $("ss-download").hidden = true;
  $("ss-outsize").hidden = true;
  setOp("shrink");
  setMode(state.mode);
  syncCropBox();
  updateOutputs();
  $("ss-workspace").scrollIntoView({ block: "nearest" });
}

function resetAll() {
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  if (state.outUrl) URL.revokeObjectURL(state.outUrl);
  state.file = null; state.fileName = ""; state.fileSize = 0;
  state.img = null; state.objectUrl = null;
  state.naturalW = 0; state.naturalH = 0;
  state.crop = null; state.outBlob = null; state.outUrl = null;
  $("ss-file-input").value = "";
  $("ss-workspace").hidden = true;
  $("ss-fileinfo").hidden = true;
  $("ss-status").hidden = true;
  clearError();
}

/* ---------- wiring ---------- */

function init() {
  const drop = $("ss-drop");
  const input = $("ss-file-input");
  drop.addEventListener("click", () => input.click());
  drop.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); }
  });
  input.addEventListener("change", () => handleFile(input.files[0]));
  ["dragenter", "dragover"].forEach((ev) =>
    drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("gt-drop-on"); }));
  ["dragleave", "drop"].forEach((ev) =>
    drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("gt-drop-on"); }));
  drop.addEventListener("drop", (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  document.addEventListener("paste", (e) => {
    const items = (e.clipboardData || window.clipboardData || {}).items;
    if (!items) return;
    for (const it of items) {
      if (it.type && it.type.indexOf("image/") === 0) {
        const f = it.getAsFile();
        if (f) { e.preventDefault(); handleFile(f); return; }
      }
    }
  });

  document.querySelectorAll(".ss-mode").forEach((el) => {
    el.addEventListener("click", () => setMode(el.dataset.mode));
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setMode(el.dataset.mode); }
    });
  });
  document.querySelectorAll(".ss-chip").forEach((el) => {
    el.addEventListener("click", () => setOp(el.dataset.op));
  });

  $("ss-edge").addEventListener("input", (e) => {
    state.longEdge = Number(e.target.value);
    $("ss-edge-val").textContent = e.target.value + " px";
    scheduleUpdate();
  });

  const stage = $("ss-stage");
  $("ss-cropbox").addEventListener("pointerdown", cropPointerDown);
  stage.addEventListener("pointermove", cropPointerMove);
  stage.addEventListener("pointerup", cropPointerUp);
  stage.addEventListener("pointercancel", cropPointerUp);
  window.addEventListener("resize", () => syncCropBox());

  $("ss-download").addEventListener("click", () => {
    if (!state.outBlob || !state.outUrl) return;
    const a = document.createElement("a");
    a.href = state.outUrl;
    a.download = downloadName();
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
  $("ss-again").addEventListener("click", resetAll);
}

// Test hook (same pattern as giftowebp): the driver reads state + the
// pure token functions, and pulls the output blob out for verification.
window.__screenshotshrinker = { state, claudeTokens, gptTokens, computeOutput, handleFile, setOp, setMode };

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
