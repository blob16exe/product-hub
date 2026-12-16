/* Meme Maker V2 — nine animated text-effect packs as free TEXT LAYERS
 * placed by position on a 3x3 grid, plus free text stickers and a classic
 * caption mode, 100% in the browser. GIFs are parsed with gifuct-js and
 * re-encoded with gifenc (same jsDelivr CDN as SnipGIF / Video to GIF /
 * GIF Tools). Every effect is a deterministic function of the loop time
 * t, so the live preview and the export agree frame for frame. "Random"
 * elements use a seeded PRNG. No uploads.
 *
 * V2 change: a pack is only a preset. Picking one drops a starter set of
 * layers into the TEXT LAYERS list; each layer then carries its own
 * words, zone (3x3 position), effect, colour and size, and can be dragged
 * freely on the preview. Layers are never locked to a colour again. */
"use strict";

var GIFUCT_URL = "https://cdn.jsdelivr.net/npm/gifuct-js@2.1.2/+esm";
var GIFENC_URL = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/+esm";
var MIN_DELAY_MS = 20;
var STILL_LOOP_MS = 2000;

/* ---------------- DOM ---------------- */

var dropzone = document.getElementById("mm-drop");
var fileInput = document.getElementById("mm-file-input");
var fileInfo = document.getElementById("mm-fileinfo");
var filebar = document.getElementById("mm-filebar");
var filebarThumb = document.getElementById("mm-filebar-thumb");
var filebarName = document.getElementById("mm-filebar-name");
var filebarSub = document.getElementById("mm-filebar-sub");
var changeFileBtn = document.getElementById("mm-change-file");
var errorBox = document.getElementById("mm-error");
var workspace = document.getElementById("mm-workspace");
var previewCanvas = document.getElementById("mm-canvas");
var previewCtx = previewCanvas.getContext("2d");
var previewMeta = document.getElementById("mm-preview-meta");
var gridToggle = document.getElementById("mm-grid-toggle");
var dragHint = document.getElementById("mm-drag-hint");
var exportBtn = document.getElementById("mm-export");
var exportNote = document.getElementById("mm-export-note");
var progressWrap = document.getElementById("mm-progress-wrap");
var progressText = document.getElementById("mm-progress-text");
var progressBar = document.getElementById("mm-progress-bar");
var cancelBtn = document.getElementById("mm-cancel");
var resultWrap = document.getElementById("mm-result-wrap");
var resultLabel = document.getElementById("mm-result-label");
var resultImg = document.getElementById("mm-result-img");
var downloadBtn = document.getElementById("mm-download");
var sendBtn = document.getElementById("mm-send");
var sendStatus = document.getElementById("mm-send-status");
var packGrid = document.getElementById("mm-pack-grid");
var layerList = document.getElementById("mm-layer-list");
var addLayerBtn = document.getElementById("mm-add-layer");
var stickerList = document.getElementById("mm-sticker-list");
var addStickerBtn = document.getElementById("mm-add-sticker");
var capTop = document.getElementById("mm-cap-top");
var capBottom = document.getElementById("mm-cap-bottom");
var capSize = document.getElementById("mm-cap-size");
var capSizeVal = document.getElementById("mm-cap-size-val");

/* ---------------- State ---------------- */

var state = {
  fileName: "",
  baseName: "meme",
  fileSize: 0,
  kind: null,              // "gif" | "still"
  frames: null,            // gif: [{ imageData, delayMs }] composited
  stillImg: null,          // still: HTMLImageElement
  width: 0,
  height: 0,
  hasTransparency: false,
  loopMs: STILL_LOOP_MS,
  mode: "packs",           // packs | free | caption
  packId: "speed-motion",  // last preset picked (grid highlight only)
  layers: [],              // V2 text layers (packs mode)
  selLayer: 0,
  gridOn: true,
  layerSeq: 0,             // seed counter so layers never animate in sync
  stickers: [],
  selSticker: 0,
  capStyle: "classic",
  capSizePct: 100,
  busy: false,
  cancelRequested: false,
  resultBlob: null,
  resultUrl: "",
  resultName: "",
  playStart: 0,
  stickerRects: [],
  layerRects: []
};

/* ---------------- Small helpers ---------------- */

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
function yieldToUI() { return new Promise(function (r) { setTimeout(r, 0); }); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }

/* Seeded PRNG (mulberry32) + a stable hash for per-frame determinism. */
function mulberry32(seed) {
  var a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash01(n) {
  var x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
function easeOutBack(x) {
  var c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}
function easeOutCubic(x) { return 1 - Math.pow(1 - x, 3); }
/* Pop-in scale: 0 -> overshoot -> 1 over dur, starting at delay (loop fractions). */
function popScale(p, delay, dur) {
  if (p < delay) return 0;
  if (p >= delay + dur) return 1;
  return Math.max(0, easeOutBack((p - delay) / dur));
}

/* ---------------- Fonts ---------------- */

var fontsReady = null;
function ensureFonts() {
  if (fontsReady) return fontsReady;
  var specs = [
    '100px "Luckiest Guy"', '100px "Bungee"', '100px "Anton"',
    '700 100px "Caveat"', '100px "VT323"', '40px "Press Start 2P"'
  ];
  fontsReady = Promise.all(specs.map(function (s) {
    try { return document.fonts.load(s).catch(function () { return []; }); }
    catch (e) { return Promise.resolve([]); }
  })).then(function () { return true; }, function () { return false; });
  return fontsReady;
}

/* ---------------- Text drawing primitives ----------------
 * All effect drawing happens on a 2d context sized to the output canvas.
 * Positions are fractions of the canvas; sizes are fractions of
 * U = min(W, H) unless noted, multiplied by the layer size control. */

function setFont(ctx, family, px) {
  ctx.font = px + 'px ' + family + ', "Arial Black", sans-serif';
}

/* Shrink px until text fits maxW; returns the px used. */
function fitPx(ctx, text, family, px, maxW) {
  setFont(ctx, family, px);
  var w = ctx.measureText(text).width;
  if (w > maxW && w > 0) px = Math.max(8, Math.floor(px * (maxW / w)));
  return px;
}

/* Draw one text run centred at (cx, cy) with transforms + effects.
 * opts: { font, px, fill, stroke, strokeRatio, tilt (deg), scale,
 *         alpha, glow (colour), glowBlur, gradient: [c1, c2],
 *         skewX, stretchX } */
function drawText(ctx, text, cx, cy, o) {
  if (!text) return null;
  var px = o.px;
  ctx.save();
  ctx.translate(cx, cy);
  if (o.tilt) ctx.rotate(o.tilt * Math.PI / 180);
  var sx = (o.stretchX || 1) * (o.scale === undefined ? 1 : o.scale);
  var sy = o.scale === undefined ? 1 : o.scale;
  if (sx !== 1 || sy !== 1 || o.skewX) ctx.transform(sx, 0, o.skewX || 0, sy, 0, 0);
  ctx.globalAlpha = o.alpha === undefined ? 1 : o.alpha;
  setFont(ctx, o.font, px);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  var w = ctx.measureText(text).width;
  var fillStyle = o.fill || "#ffffff";
  if (o.gradient) {
    var g = ctx.createLinearGradient(0, -px * 0.55, 0, px * 0.55);
    g.addColorStop(0, o.gradient[0]);
    g.addColorStop(1, o.gradient[1]);
    fillStyle = g;
  }
  if (o.glow) {
    ctx.shadowColor = o.glow;
    ctx.shadowBlur = o.glowBlur || px * 0.35;
    ctx.fillStyle = fillStyle;
    for (var i = 0; i < 3; i++) ctx.fillText(text, 0, 0);
    ctx.shadowBlur = 0;
  }
  if (o.stroke) {
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.strokeStyle = o.stroke;
    ctx.lineWidth = px * (o.strokeRatio || 0.14);
    ctx.strokeText(text, 0, 0);
  }
  ctx.fillStyle = fillStyle;
  ctx.fillText(text, 0, 0);
  ctx.restore();
  return { w: w, h: px };
}

/* Measure-only twin of drawText (same font logic). */
function measureText(ctx, text, family, px) {
  setFont(ctx, family, px);
  return ctx.measureText(text).width;
}

/* Starburst polygon centred at (cx, cy). flicker 0..1 alternates the
 * inner radius slightly so the rays shimmer. */
function drawBurst(ctx, cx, cy, r, spikes, innerRatio, fill, stroke, lw, rot, flicker) {
  ctx.save();
  ctx.translate(cx, cy);
  if (rot) ctx.rotate(rot);
  ctx.beginPath();
  var inner = r * (innerRatio + (flicker ? 0.05 : -0.02));
  for (var i = 0; i < spikes * 2; i++) {
    var ang = (Math.PI * i) / spikes;
    var rad = i % 2 === 0 ? r : inner;
    var x = rad * Math.cos(ang), y = rad * Math.sin(ang);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.lineJoin = "round";
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw || Math.max(2, r * 0.045);
    ctx.stroke();
  }
  ctx.restore();
}

/* The little three-ray accent mark from the reference GIFs. */
function drawAccent(ctx, cx, cy, s, color) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.strokeStyle = "#000";
  ctx.lineWidth = Math.max(1.5, s * 0.05);
  var rays = [[-0.1, -0.5, 0.35, -0.62], [0.22, -0.18, 0.55, -0.22], [0.18, 0.16, 0.5, 0.28]];
  rays.forEach(function (r) {
    ctx.beginPath();
    ctx.moveTo(r[0] * s, r[1] * s);
    ctx.lineTo(r[2] * s, r[3] * s);
    ctx.lineTo((r[0] + 0.13) * s, (r[3] + 0.2) * s);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  });
  ctx.restore();
}

/* Render a text run into its own layer canvas (for glitch slicing and
 * RGB splits). Returns { canvas, w, h } or null. */
function textLayer(text, o) {
  var probe = textLayer.probe || (textLayer.probe = document.createElement("canvas").getContext("2d"));
  var px = o.px;
  setFont(probe, o.font, px);
  var w = Math.ceil(probe.measureText(text).width + px * 0.6);
  var h = Math.ceil(px * 1.7);
  var c = document.createElement("canvas");
  c.width = Math.max(2, w); c.height = Math.max(2, h);
  var ctx = c.getContext("2d");
  ctx.font = px + 'px ' + o.font + ', "Arial Black", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  var fillStyle = o.fill || "#fff";
  if (o.gradient) {
    var g = ctx.createLinearGradient(0, h / 2 - px * 0.55, 0, h / 2 + px * 0.55);
    g.addColorStop(0, o.gradient[0]);
    g.addColorStop(1, o.gradient[1]);
    fillStyle = g;
  }
  if (o.stroke) {
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.strokeStyle = o.stroke;
    ctx.lineWidth = px * (o.strokeRatio || 0.14);
    ctx.strokeText(text, c.width / 2, c.height / 2);
  }
  ctx.fillStyle = fillStyle;
  ctx.fillText(text, c.width / 2, c.height / 2);
  return { canvas: c, w: c.width, h: c.height };
}

/* Tint a layer canvas to a solid colour, keeping its alpha shape. */
function tintLayer(layer, color) {
  var c = document.createElement("canvas");
  c.width = layer.width; c.height = layer.height;
  var ctx = c.getContext("2d");
  ctx.drawImage(layer, 0, 0);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, c.width, c.height);
  return c;
}

/* ---------------- Packs: metadata + presets ----------------
 * In V2 a pack is metadata plus a preset: a starter set of layers that
 * reproduces the pack's classic layout (same words, spots, colours and
 * relative sizes as the V1 slots). The pack's look itself lives in the
 * per-effect layer painters further down. */

var DISPLAY = '"Luckiest Guy"';
var BUNGEE = '"Bungee"';
var ANTON = '"Anton"';
var CAVEAT = '"Caveat"';
var PIXEL = '"Press Start 2P"';
var VT = '"VT323"';

var PACKS = [
  { id: "comic-explosion", num: "01", name: "COMIC EXPLOSION",
    desc: "Huge yellow type, black outline, sunburst rays, pop-in + shake." },
  { id: "retro-pixel", num: "02", name: "RETRO PIXEL",
    desc: "Pixel speech bubble, blinking cursor, type-in text." },
  { id: "neon-typography", num: "03", name: "NEON TYPOGRAPHY",
    desc: "Pulsing purple glow, flickering colours, sweeping underline." },
  { id: "glitch", num: "04", name: "GLITCH",
    desc: "RGB split, slice shifts, jitter bursts, noise bars." },
  { id: "comic-impact", num: "05", name: "COMIC IMPACT",
    desc: "A punch of type in a red blast frame, staggered landings." },
  { id: "arcade-neon", num: "06", name: "ARCADE NEON",
    desc: "Cyan neon, a pixel word that lights up letter by letter, twinkling stars." },
  { id: "doodle-chaos", num: "07", name: "DOODLE CHAOS",
    desc: "Hand-drawn words, popping symbols, irregular blinking." },
  { id: "speed-motion", num: "08", name: "SPEED MOTION",
    desc: "Words rocket in with motion streaks, hold, and blast out." },
  { id: "maximum-chaos", num: "09", name: "MAXIMUM CHAOS",
    desc: "Everything at once: pulsing giants, flying shapes, unsynced blinking." }
];
var PACK_BY_ID = {};
PACKS.forEach(function (pk) { PACK_BY_ID[pk.id] = pk; });

/* Effect choices for a layer: the nine packs plus Plain. */
var FX_OPTIONS = PACKS.map(function (pk) {
  return { id: pk.id, label: pk.name.charAt(0) + pk.name.slice(1).toLowerCase() };
}).concat([{ id: "plain", label: "Plain" }]);

/* ---------------- Text layers ----------------
 * A layer: { text, zone (0..8 on the 3x3 grid), fx, color, size (%),
 * ox, oy (free-drag offsets as fractions of W / H, added to the zone
 * anchor), seed (keeps layers out of sync deterministically) }. */

var ZONES = [
  "TOP LEFT", "TOP CENTER", "TOP RIGHT",
  "MIDDLE LEFT", "CENTER", "MIDDLE RIGHT",
  "BOTTOM LEFT", "BOTTOM CENTER", "BOTTOM RIGHT"
];
var SWATCHES = ["#ffffff", "#ff5da2", "#37e0e6", "#ffd83d", "#2ee06f"];

function zoneAnchor(zone) {
  var col = zone % 3, row = Math.floor(zone / 3);
  return { x: (col + 0.5) / 3, y: (row + 0.5) / 3 };
}
function layerAnchor(layer, W, H) {
  var a = zoneAnchor(layer.zone);
  return { x: (a.x + layer.ox) * W, y: (a.y + layer.oy) * H };
}
function makeLayer(spec) {
  state.layerSeq += 1;
  return {
    text: spec.text || "",
    zone: spec.zone === undefined ? 4 : spec.zone,
    fx: spec.fx || "plain",
    color: spec.color || "#ffffff",
    size: spec.size === undefined ? 100 : spec.size,
    ox: spec.ox || 0,
    oy: spec.oy || 0,
    seed: state.layerSeq * 7919 + 13
  };
}

/* Font + base px (at size 100%) per effect — the V1 packs' main-slot
 * sizes, so a preset at 100% reads like the pack always did. */
var FX_FONT = {
  "comic-explosion": { font: DISPLAY, base: 0.30, maxW: 0.86 },
  "retro-pixel":     { font: PIXEL,   base: 0.115, maxW: 0.80 },
  "neon-typography": { font: DISPLAY, base: 0.25, maxW: 0.86 },
  "glitch":          { font: ANTON,   base: 0.36, maxW: 0.88 },
  "comic-impact":    { font: DISPLAY, base: 0.21, maxW: 0.62 },
  "arcade-neon":     { font: BUNGEE,  base: 0.21, maxW: 0.86 },
  "doodle-chaos":    { font: CAVEAT,  base: 0.24, maxW: 0.86 },
  "speed-motion":    { font: ANTON,   base: 0.27, maxW: 0.88 },
  "maximum-chaos":   { font: DISPLAY, base: 0.33, maxW: 0.88 },
  "plain":           { font: BUNGEE,  base: 0.20, maxW: 0.90 }
};
function layerFontPx(ctx, W, H, layer) {
  var meta = FX_FONT[layer.fx] || FX_FONT.plain;
  var U = Math.min(W, H);
  var px = fitPx(ctx, layer.text || " ", meta.font,
    U * meta.base * (layer.size / 100), W * meta.maxW);
  return { font: meta.font, px: px };
}

/* ---------------- Per-effect layer painters ----------------
 * draw(ctx, W, H, t, p, layer, cx, cy, idx): paint ONE layer's words at
 * anchor (cx, cy). Pure function of t (idx only shifts phases/seeds),
 * so preview and export agree frame for frame. Returns an approximate
 * bounding box { w, h } of what was painted (for drag hit-testing). */

function fxPlain(ctx, W, H, t, p, L, cx, cy, idx) {
  var m = layerFontPx(ctx, W, H, L);
  drawText(ctx, L.text, cx, cy, {
    font: m.font, px: m.px, fill: L.color, stroke: "#000", strokeRatio: 0.13
  });
  return { w: measureText(ctx, L.text, m.font, m.px), h: m.px * 1.5 };
}

function fxComicExplosion(ctx, W, H, t, p, L, cx, cy, idx) {
  var U = Math.min(W, H);
  var m = layerFontPx(ctx, W, H, L);
  var pop = popScale(p, (idx % 4) * 0.07, 0.16);
  if (pop <= 0) return { w: 0, h: 0 };
  var tw = measureText(ctx, L.text, m.font, m.px);
  var flick = Math.floor(t / 110 + idx) % 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(pop, pop);
  ctx.translate(-cx, -cy);
  drawBurst(ctx, cx, cy, Math.max(tw * 0.72, m.px * 1.25), 16, 0.66,
    L.color, "#000", Math.max(2, U * 0.012), -0.06, flick);
  ctx.restore();
  var shake = p > 0.2 ? Math.sin(t * 0.055 + idx) * W * 0.004 : 0;
  drawText(ctx, L.text, cx + shake, cy, {
    font: m.font, px: m.px, fill: L.color, stroke: "#000",
    strokeRatio: 0.15, tilt: -4, scale: pop
  });
  return { w: tw * 1.5, h: m.px * 2.4 };
}

function fxRetroPixel(ctx, W, H, t, p, L, cx, cy, idx) {
  var U = Math.min(W, H);
  var m = layerFontPx(ctx, W, H, L);
  var full = (L.text || "").toUpperCase();
  var tw = measureText(ctx, full, m.font, m.px);
  var bw = Math.min(W * 0.92, tw + m.px * 1.6);
  var bh = m.px * 2.3;
  var wob = Math.sin(t * 0.0022 + idx) * 0.9;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((-1.5 + wob * 0.3) * Math.PI / 180);
  ctx.translate(0, wob);
  ctx.beginPath();
  var r = Math.max(6, U * 0.03);
  ctx.moveTo(-bw / 2 + r, -bh / 2);
  ctx.lineTo(bw / 2 - r, -bh / 2); ctx.arc(bw / 2 - r, -bh / 2 + r, r, -Math.PI / 2, 0);
  ctx.lineTo(bw / 2, bh / 2 - r); ctx.arc(bw / 2 - r, bh / 2 - r, r, 0, Math.PI / 2);
  ctx.lineTo(-bw / 2 + bw * 0.22, bh / 2);
  ctx.lineTo(-bw / 2 + bw * 0.13, bh / 2 + bh * 0.22);
  ctx.lineTo(-bw / 2 + bw * 0.08, bh / 2);
  ctx.lineTo(-bw / 2, bh / 2 - r); ctx.arc(-bw / 2 + r, bh / 2 - r, r, Math.PI / 2, Math.PI);
  ctx.lineTo(-bw / 2, -bh / 2 + r); ctx.arc(-bw / 2 + r, -bh / 2 + r, r, Math.PI, Math.PI * 1.5);
  ctx.closePath();
  ctx.fillStyle = L.color;
  ctx.fill();
  ctx.lineWidth = Math.max(3, U * 0.012);
  ctx.strokeStyle = "#111";
  ctx.lineJoin = "round";
  ctx.stroke();
  var shown = clamp(Math.floor((p / 0.45) * (full.length + 1)), 0, full.length);
  var typed = full.slice(0, shown);
  setFont(ctx, m.font, m.px);
  ctx.fillStyle = "#111";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(typed, 0, -bh * 0.06);
  if (Math.floor(t / 530) % 2 === 0) {
    var twd = ctx.measureText(typed).width;
    var charW = full.length ? ctx.measureText(full).width / full.length : m.px;
    ctx.fillRect(twd / 2 + charW * 0.18, -bh * 0.06 - m.px * 0.42, m.px * 0.62, m.px * 0.84);
  }
  ctx.restore();
  return { w: bw, h: bh * 1.25 };
}

function fxNeonTypography(ctx, W, H, t, p, L, cx, cy, idx) {
  var U = Math.min(W, H);
  var m = layerFontPx(ctx, W, H, L);
  var phase = idx * 2.1;
  var a = 0.85 + 0.15 * Math.sin(t * 0.02 + phase);
  if (hash01(Math.floor(t / 90) + phase * 131) > 0.94) a *= 0.35;
  var pulse = 0.7 + 0.3 * Math.sin(t * 0.005 + phase);
  drawText(ctx, L.text, cx, cy, {
    font: m.font, px: m.px, fill: "#ffffff", stroke: L.color, strokeRatio: 0.07,
    glow: L.color, glowBlur: U * 0.05 * pulse, alpha: a, tilt: -3
  });
  /* sweeping underline in the layer colour */
  var tw = measureText(ctx, L.text, m.font, m.px);
  var sweep = (t % 1400) / 1400;
  ctx.save();
  ctx.shadowColor = L.color;
  ctx.shadowBlur = U * 0.03;
  ctx.fillStyle = L.color;
  var uw = tw * sweep, uh = Math.max(3, U * 0.014);
  ctx.beginPath();
  ctx.roundRect(cx - tw / 2, cy + m.px * 0.62, Math.max(uw, uh), uh, uh / 2);
  ctx.fill();
  ctx.restore();
  return { w: tw, h: m.px * 1.6 };
}

function fxGlitch(ctx, W, H, t, p, L, cx, cy, idx) {
  var W2 = W;
  var m = layerFontPx(ctx, W, H, L);
  var layer = textLayer(L.text, { font: m.font, px: m.px, fill: L.color });
  if (!layer) return { w: 0, h: 0 };
  var burstSeed = Math.floor(t / 120) + idx * 101;
  var bursting = hash01(burstSeed * 3.7) < 0.38;
  var jit = bursting ? (hash01(burstSeed * 9.1) - 0.5) * W2 * 0.03
                     : (hash01(Math.floor(t / 50) + idx) - 0.5) * W2 * 0.004;
  var off = W2 * 0.008 * (bursting ? 2.6 : 1) * (0.7 + 0.3 * Math.sin(t * 0.03 + idx));
  var x0 = cx + jit - layer.w / 2, y0 = cy - layer.h / 2;
  var cyan = tintLayer(layer.canvas, "#00e5ff");
  var mag = tintLayer(layer.canvas, "#ff2d95");
  ctx.drawImage(cyan, x0 - off, y0);
  ctx.drawImage(mag, x0 + off, y0);
  ctx.drawImage(layer.canvas, x0, y0);
  if (bursting) {
    for (var k = 0; k < 3; k++) {
      var bandH = layer.h * (0.08 + hash01(burstSeed + k * 17) * 0.12);
      var bandY = hash01(burstSeed * 1.3 + k * 29) * (layer.h - bandH);
      var shift = (hash01(burstSeed * 5.3 + k * 41) - 0.5) * W2 * 0.09;
      ctx.drawImage(layer.canvas, 0, bandY, layer.w, bandH, x0 + shift, y0 + bandY, layer.w, bandH);
    }
  }
  var nb = hash01(Math.floor(t / 200) * 7.7 + idx);
  if (nb < 0.20) {
    ctx.save();
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = nb < 0.10 ? "#ffffff" : "#000000";
    ctx.fillRect(0, hash01(Math.floor(t / 200) * 3.1 + idx) * H, W2, H * (0.008 + nb * 0.06));
    ctx.restore();
  }
  return { w: layer.w, h: layer.h };
}

function fxComicImpact(ctx, W, H, t, p, L, cx, cy, idx) {
  var U = Math.min(W, H);
  var m = layerFontPx(ctx, W, H, L);
  var vib = 1 + 0.02 * Math.sin(t * 0.05 + idx);
  var punch = popScale(p, 0.03 + (idx % 4) * 0.13, 0.15);
  if (punch <= 0) return { w: 0, h: 0 };
  var tw = measureText(ctx, L.text, m.font, m.px);
  var r = Math.max(tw * 0.62, m.px * 1.05) * vib;
  ctx.save();
  ctx.translate(cx, cy);
  for (var i = 0; i < 10; i++) {
    var ang = (i / 10) * Math.PI * 2 + 0.3 + idx;
    var r1 = r * 1.03, r2 = r * (1.26 + 0.09 * Math.sin(t * 0.04 + i + idx));
    ctx.beginPath();
    ctx.moveTo(Math.cos(ang - 0.05) * r1, Math.sin(ang - 0.05) * r1);
    ctx.lineTo(Math.cos(ang) * r2, Math.sin(ang) * r2);
    ctx.lineTo(Math.cos(ang + 0.05) * r1, Math.sin(ang + 0.05) * r1);
    ctx.closePath();
    ctx.fillStyle = i % 2 ? "#ffd21f" : "#141414";
    ctx.fill();
  }
  ctx.restore();
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(punch, punch);
  ctx.translate(-cx, -cy);
  drawBurst(ctx, cx, cy, r, 13, 0.78, "#e8332a", "#000",
    Math.max(2, U * 0.014), Math.sin(t * 0.03 + idx) * 0.02, 0);
  ctx.restore();
  drawText(ctx, L.text, cx, cy, {
    font: m.font, px: m.px, fill: L.color, stroke: "#000",
    strokeRatio: 0.15, tilt: -3, scale: punch
  });
  return { w: r * 2, h: r * 2 };
}

function fxArcadeNeon(ctx, W, H, t, p, L, cx, cy, idx) {
  var U = Math.min(W, H);
  var m = layerFontPx(ctx, W, H, L);
  var on = hash01(Math.floor(t / 80) * 3.3 + idx * 57) > 0.06 ? 1 : 0.35;
  drawText(ctx, L.text, cx, cy, {
    font: m.font, px: m.px, fill: "#eafdff", stroke: L.color, strokeRatio: 0.09,
    glow: L.color, glowBlur: U * 0.045, alpha: on, tilt: -3
  });
  return { w: measureText(ctx, L.text, m.font, m.px), h: m.px * 1.6 };
}

function fxDoodleChaos(ctx, W, H, t, p, L, cx, cy, idx) {
  var U = Math.min(W, H);
  var m = layerFontPx(ctx, W, H, L);
  var blink = hash01(Math.floor(t / 140) + idx * 57) > 0.86 ? 0.2 : 1;
  var wob = Math.sin(t * 0.003 + idx * 1.7) * 2.2;
  drawText(ctx, L.text, cx, cy, {
    font: m.font, px: m.px, fill: L.color, stroke: "rgba(0,0,0,0.45)",
    strokeRatio: 0.05, tilt: -3 + wob, alpha: blink
  });
  /* squiggle underline in the layer colour */
  var tw = measureText(ctx, L.text, m.font, m.px) * 0.95;
  ctx.save();
  ctx.strokeStyle = L.color;
  ctx.lineWidth = Math.max(2, U * 0.008);
  ctx.beginPath();
  for (var x = -tw / 2; x <= tw / 2; x += 6) {
    var yy = Math.sin((x / Math.max(tw, 1)) * 9 + t * 0.004 + idx) * U * 0.008;
    if (x === -tw / 2) ctx.moveTo(cx + x, cy + m.px * 0.52 + yy);
    else ctx.lineTo(cx + x, cy + m.px * 0.52 + yy);
  }
  ctx.stroke();
  ctx.restore();
  return { w: tw, h: m.px * 1.5 };
}

function speedPhase(p, delay, dir) {
  var q = p - delay;
  if (q < 0) return { off: dir * 1.2, moving: 1, alpha: 0 };
  if (q < 0.13) { var e = easeOutCubic(q / 0.13); return { off: dir * (1 - e) * 1.2, moving: 1 - e, alpha: 1 }; }
  if (q < 0.72) return { off: 0, moving: 0, alpha: 1 };
  if (q < 0.85) { var e2 = (q - 0.72) / 0.13; return { off: -dir * e2 * e2 * 1.2, moving: e2, alpha: 1 - e2 * 0.6 }; }
  return { off: -dir * 1.2, moving: 1, alpha: 0 };
}
function fxSpeedMotion(ctx, W, H, t, p, L, cx, cy, idx) {
  var m = layerFontPx(ctx, W, H, L);
  var dir = idx % 2 ? -1 : 1;
  var ph = speedPhase(p, (idx % 4) * 0.035, dir);
  if (ph.alpha <= 0) return { w: 0, h: 0 };
  var x = cx + ph.off * W;
  var o = {
    font: m.font, px: m.px, fill: L.color, stroke: "#000",
    strokeRatio: 0.11, skewX: -0.12, stretchX: 1.1
  };
  if (ph.moving > 0.03) {
    for (var k = 6; k >= 1; k--) {
      drawText(ctx, L.text, x + dir * k * W * 0.016 * ph.moving, cy,
        Object.assign({}, o, { alpha: 0.08 * ph.alpha }));
    }
  }
  drawText(ctx, L.text, x, cy, Object.assign({}, o, { alpha: ph.alpha }));
  return { w: measureText(ctx, L.text, m.font, m.px) * 1.15, h: m.px * 1.5 };
}

function fxMaximumChaos(ctx, W, H, t, p, L, cx, cy, idx) {
  var m = layerFontPx(ctx, W, H, L);
  var blink = hash01(Math.floor(t / (170 - (idx % 3) * 15)) + idx * 31) > 0.88 ? 0.15 : 1;
  var pulse = 1 + 0.07 * Math.sin(t * (6.28 / (700 - (idx % 3) * 85)) + idx);
  drawText(ctx, L.text, cx, cy, {
    font: m.font, px: m.px, fill: L.color, stroke: "#000", strokeRatio: 0.15,
    tilt: idx % 2 ? 3 : -3, scale: pulse, alpha: blink
  });
  return { w: measureText(ctx, L.text, m.font, m.px) * pulse, h: m.px * 1.6 };
}

var FX_DRAW = {
  "plain": fxPlain,
  "comic-explosion": fxComicExplosion,
  "retro-pixel": fxRetroPixel,
  "neon-typography": fxNeonTypography,
  "glitch": fxGlitch,
  "comic-impact": fxComicImpact,
  "arcade-neon": fxArcadeNeon,
  "doodle-chaos": fxDoodleChaos,
  "speed-motion": fxSpeedMotion,
  "maximum-chaos": fxMaximumChaos
};

/* ---------------- Scene decorations ----------------
 * The packs' ambient props (speed lines, sparkles, stars, doodle
 * symbols, flying shapes, the explosion accent) are drawn once per
 * frame, only when at least one layer uses that effect — the V1 scene
 * dressing, kept, but no longer welded to fixed words. */

function drawSceneDecor(ctx, W, H, t, p) {
  var U = Math.min(W, H);
  var has = {};
  state.layers.forEach(function (L) { has[L.fx] = true; });
  var i, rng;
  if (has["comic-explosion"]) {
    drawAccent(ctx, W * 0.88, H * 0.15, U * 0.16, "#ffd21f");
  }
  if (has["retro-pixel"]) {
    rng = mulberry32(42);
    ctx.fillStyle = "#fff";
    for (i = 0; i < 7; i++) {
      var sx = rng() * W, sy = rng() * H * 0.9, ph = rng() * 6.28;
      if (Math.sin(t * 0.004 + ph) > 0.2) {
        var ss = U * 0.012 * (1 + 0.3 * Math.sin(t * 0.004 + ph));
        ctx.fillRect(sx - ss, sy - ss * 0.28, ss * 2, ss * 0.56);
        ctx.fillRect(sx - ss * 0.28, sy - ss, ss * 0.56, ss * 2);
      }
    }
  }
  if (has["speed-motion"]) {
    var anyMoving = 0;
    state.layers.forEach(function (L, idx) {
      if (L.fx === "speed-motion") {
        anyMoving = Math.max(anyMoving,
          speedPhase(p, (idx % 4) * 0.035, idx % 2 ? -1 : 1).moving);
      }
    });
    if (anyMoving > 0.05) {
      rng = mulberry32(5);
      ctx.save();
      ctx.strokeStyle = "#ffffff";
      ctx.lineCap = "round";
      for (i = 0; i < 14; i++) {
        var ly = rng() * H, lx = rng() * W, len = (0.05 + rng() * 0.16) * W * anyMoving;
        ctx.globalAlpha = 0.10 + rng() * 0.22;
        ctx.lineWidth = Math.max(1.5, U * 0.006 * rng() + 1);
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(lx + len, ly);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  if (has["arcade-neon"]) {
    var heart = ["01100110", "11111111", "11111111", "01111110", "00111100", "00011000"];
    var cell = U * 0.016 * (1 + 0.09 * Math.sin(t * 0.006));
    var hx = W * 0.86, hy = H * 0.58;
    ctx.save();
    ctx.fillStyle = "#ff4d6d";
    ctx.shadowColor = "#ff4d6d";
    ctx.shadowBlur = U * 0.02;
    for (var ry = 0; ry < heart.length; ry++)
      for (var rx = 0; rx < 8; rx++)
        if (heart[ry][rx] === "1") ctx.fillRect(hx + (rx - 4) * cell, hy + (ry - 3) * cell, cell, cell);
    ctx.restore();
    rng = mulberry32(7);
    for (i = 0; i < 6; i++) {
      var sx2 = rng() * W, sy2 = rng() * H, ph2 = rng() * 6.28;
      var tw2 = 0.5 + 0.5 * Math.sin(t * 0.005 + ph2);
      ctx.save();
      ctx.globalAlpha = 0.3 + 0.7 * tw2;
      ctx.fillStyle = i % 2 ? "#ffe74c" : "#ffffff";
      var ss2 = U * 0.011 * (0.7 + tw2 * 0.6);
      ctx.fillRect(sx2 - ss2 * 2, sy2 - ss2 * 0.5, ss2 * 4, ss2);
      ctx.fillRect(sx2 - ss2 * 0.5, sy2 - ss2 * 2, ss2, ss2 * 4);
      ctx.restore();
    }
  }
  if (has["doodle-chaos"]) {
    rng = mulberry32(99);
    var palette = ["#ffd21f", "#ffffff", "#59d7ff", "#ff5da2"];
    for (i = 0; i < 8; i++) {
      var dx = (0.08 + rng() * 0.84) * W;
      var dy = (0.08 + rng() * 0.84) * H;
      var delay = rng() * 0.55;
      var kind = i % 4;
      var col = palette[i % palette.length];
      var sc = popScale(p, delay, 0.1);
      if (sc <= 0) continue;
      var sz = U * (0.05 + rng() * 0.03) * sc;
      ctx.save();
      ctx.translate(dx, dy);
      ctx.rotate(Math.sin(t * 0.002 + i) * 0.2);
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = Math.max(2, U * 0.007);
      if (kind === 0) {
        setFont(ctx, CAVEAT, sz * 1.5);
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("@", 0, 0);
      } else if (kind === 1) {
        ctx.beginPath();
        for (var k = 0; k < 10; k++) {
          var ang = -Math.PI / 2 + k * Math.PI / 5;
          var rad = k % 2 ? sz * 0.45 : sz;
          var vx = Math.cos(ang) * rad, vy = Math.sin(ang) * rad;
          if (k === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
        }
        ctx.closePath(); ctx.stroke();
      } else if (kind === 2) {
        ctx.beginPath();
        for (var q = -sz; q <= sz; q += 4) {
          var qy = Math.sin(q / sz * 5 + i) * sz * 0.3;
          if (q === -sz) ctx.moveTo(q, qy); else ctx.lineTo(q, qy);
        }
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(-sz, sz * 0.5);
        ctx.quadraticCurveTo(0, -sz * 0.6, sz * 0.7, -sz * 0.3);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(sz * 0.7, -sz * 0.3);
        ctx.lineTo(sz * 0.25, -sz * 0.35);
        ctx.moveTo(sz * 0.7, -sz * 0.3);
        ctx.lineTo(sz * 0.62, sz * 0.12);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  if (has["maximum-chaos"]) {
    rng = mulberry32(1234);
    var cols = ["#ffd21f", "#ff5da2", "#59d7ff", "#2eff5e", "#ff8c42", "#b45cff"];
    for (i = 0; i < 10; i++) {
      var tx = rng() * W, ty = rng() * H;
      var fsx = tx + (rng() - 0.5) * W * 1.6, fsy = ty - H * (0.6 + rng() * 0.8);
      var fdelay = rng() * 0.3, fkind = i % 4, fcol = cols[i % cols.length];
      var fsz = U * (0.03 + rng() * 0.045);
      var rot = rng() * 6.28;
      var fq = clamp((p - fdelay) / 0.35, 0, 1);
      if (fq <= 0) continue;
      var fe = easeOutCubic(fq);
      var fx2 = lerp(fsx, tx, fe), fy2 = lerp(fsy, ty, fe) +
        (fq >= 1 ? Math.sin(t * 0.003 + i * 2) * U * 0.008 : 0);
      ctx.save();
      ctx.translate(fx2, fy2);
      ctx.rotate(rot + t * 0.0006 * (i % 2 ? 1 : -1));
      ctx.fillStyle = fcol;
      ctx.globalAlpha = 0.9;
      if (fkind === 0) { ctx.beginPath(); ctx.arc(0, 0, fsz, 0, 6.29); ctx.fill(); }
      else if (fkind === 1) { ctx.fillRect(-fsz, -fsz, fsz * 2, fsz * 2); }
      else if (fkind === 2) {
        ctx.beginPath();
        ctx.moveTo(0, -fsz); ctx.lineTo(fsz, fsz); ctx.lineTo(-fsz, fsz);
        ctx.closePath(); ctx.fill();
      } else {
        ctx.beginPath(); ctx.arc(0, 0, fsz, 0, 6.29);
        ctx.lineWidth = fsz * 0.55; ctx.strokeStyle = fcol; ctx.stroke();
      }
      ctx.restore();
    }
  }
}

/* ---------------- Presets ----------------
 * Picking a pack replaces the layer list with the pack's classic layout:
 * zone + small ox/oy offsets reproduce the V1 slot positions, colours
 * and relative sizes come from the V1 slots. Speed Motion's preset is
 * the design set verbatim. */

var PRESETS = {
  "comic-explosion": [
    { text: "TRY", zone: 0, fx: "comic-explosion", color: "#ffd83d", size: 100, ox: 0.153, oy: 0.153 },
    { text: "TRY", zone: 6, fx: "comic-explosion", color: "#ff5da2", size: 50, ox: 0.003, oy: 0.017 },
    { text: "Try", zone: 8, fx: "comic-explosion", color: "#37e0e6", size: 50, ox: -0.003, oy: 0.017 }
  ],
  "retro-pixel": [
    { text: "TRY AGAIN", zone: 4, fx: "retro-pixel", color: "#ffffff", size: 100, ox: 0, oy: -0.10 },
    { text: "PRESS START", zone: 7, fx: "plain", color: "#ffffff", size: 60, ox: 0, oy: -0.013 }
  ],
  "neon-typography": [
    { text: "TRY", zone: 0, fx: "neon-typography", color: "#b26bff", size: 100, ox: 0.123, oy: 0.103 },
    { text: "Try", zone: 6, fx: "neon-typography", color: "#39ff6a", size: 60, ox: 0.023, oy: -0.013 },
    { text: "TRY AGAIN", zone: 8, fx: "neon-typography", color: "#ff5a26", size: 55, ox: -0.133, oy: -0.033 }
  ],
  "glitch": [
    { text: "TRY", zone: 4, fx: "glitch", color: "#ffffff", size: 100, ox: 0, oy: -0.12 },
    { text: "AGAIN AND AGAIN", zone: 7, fx: "glitch", color: "#3dff5e", size: 50, ox: 0, oy: -0.033 }
  ],
  "comic-impact": [
    { text: "TRY!", zone: 1, fx: "comic-impact", color: "#ffd83d", size: 100, ox: -0.14, oy: 0.183 },
    { text: "AGAIN", zone: 8, fx: "comic-impact", color: "#b45cff", size: 80, ox: -0.153, oy: -0.153 },
    { text: "and again", zone: 8, fx: "comic-impact", color: "#57b6ff", size: 55, ox: -0.133, oy: 0.037 }
  ],
  "arcade-neon": [
    { text: "TRY", zone: 0, fx: "arcade-neon", color: "#19e3ff", size: 100, ox: 0.133, oy: 0.113 },
    { text: "AGAIN", zone: 7, fx: "arcade-neon", color: "#ff9f1c", size: 50, ox: 0, oy: -0.073 },
    { text: "1UP", zone: 2, fx: "arcade-neon", color: "#bffcff", size: 60, ox: -0.013, oy: -0.017 }
  ],
  "doodle-chaos": [
    { text: "Try", zone: 0, fx: "doodle-chaos", color: "#c77dff", size: 100, ox: 0.083, oy: 0.113 },
    { text: "TRY", zone: 2, fx: "doodle-chaos", color: "#2ed573", size: 90, ox: -0.073, oy: 0.153 },
    { text: "TRY AGAIN", zone: 7, fx: "doodle-chaos", color: "#ffffff", size: 85, ox: 0, oy: -0.053 }
  ],
  "speed-motion": [
    { text: "TRY", zone: 1, fx: "speed-motion", color: "#ffffff", size: 130 },
    { text: "AGAIN AND AGAIN", zone: 7, fx: "speed-motion", color: "#ff5da2", size: 100 },
    { text: "and again", zone: 5, fx: "speed-motion", color: "#37e0e6", size: 85 }
  ],
  "maximum-chaos": [
    { text: "TRY", zone: 0, fx: "maximum-chaos", color: "#ffd21f", size: 100, ox: 0.173, oy: 0.193 },
    { text: "TRY", zone: 2, fx: "maximum-chaos", color: "#2eff5e", size: 50, ox: -0.003, oy: -0.017 },
    { text: "TRY AGAIN", zone: 7, fx: "maximum-chaos", color: "#3d8bff", size: 55, ox: 0, oy: 0.017 }
  ]
};

function applyPreset(packId) {
  var specs = PRESETS[packId] || [];
  state.layers = specs.map(function (s) { return makeLayer(s); });
  state.selLayer = 0;
  renderLayers();
}

/* ---------------- Free stickers ---------------- */

var STICKER_STYLES = {
  comic: { label: "COMIC" },
  gradient: { label: "GRADIENT" },
  neon: { label: "NEON" },
  classic: { label: "CLASSIC" }
};
var STICKER_ANIMS = { still: "STILL", pulse: "PULSE", bounce: "BOUNCE", shake: "SHAKE" };

function defaultSticker(text) {
  return {
    text: text || "WOW",
    style: "comic",
    size: 100,          // % of base size
    tilt: -4,
    anim: "still",
    x: 0.5, y: 0.4      // centre, as fractions
  };
}

function drawSticker(ctx, W, H, t, st, recordRect, rectIndex) {
  if (!st.text) return;
  var U = Math.min(W, H);
  var px = fitPx(ctx, st.text, DISPLAY, U * 0.17 * (st.size / 100), W * 0.92);
  var cx = st.x * W, cy = st.y * H;
  var scale = 1, dx = 0, dy = 0;
  if (st.anim === "pulse") scale = 1 + 0.055 * Math.sin(t * (6.28 / 800));
  else if (st.anim === "bounce") dy = -Math.abs(Math.sin(t * (6.28 / 700))) * H * 0.022;
  else if (st.anim === "shake") dx = Math.sin(t * 0.09) * W * 0.005;
  cx += dx; cy += dy;
  var w = measureText(ctx, st.text, st.style === "classic" ? ANTON : DISPLAY, px);
  if (recordRect) {
    state.stickerRects[rectIndex] = {
      x: cx - w * 0.62, y: cy - px * 0.85,
      w: w * 1.24, h: px * 1.7
    };
  }
  if (st.style === "comic") {
    var flick = Math.floor(t / 130) % 2;
    drawBurst(ctx, cx, cy, Math.max(w * 0.72, px * 1.15) * scale, 16, 0.68,
      "#ffd21f", "#000", Math.max(2, U * 0.01), (st.tilt || 0) * Math.PI / 180, flick);
    drawText(ctx, st.text, cx, cy, {
      font: DISPLAY, px: px, fill: "#ffd21f", stroke: "#000",
      strokeRatio: 0.15, tilt: st.tilt, scale: scale
    });
  } else if (st.style === "gradient") {
    drawText(ctx, st.text, cx, cy, {
      font: DISPLAY, px: px, gradient: ["#ff5df2", "#7b2fff"],
      stroke: "#000", strokeRatio: 0.14, tilt: st.tilt, scale: scale
    });
  } else if (st.style === "neon") {
    drawText(ctx, st.text, cx, cy, {
      font: DISPLAY, px: px, fill: "#bfe9ff", stroke: "#0a50a0",
      strokeRatio: 0.09, glow: "#2f9dff", glowBlur: px * 0.4 * (0.75 + 0.25 * Math.sin(t * 0.005)),
      tilt: st.tilt, scale: scale
    });
  } else {
    drawText(ctx, st.text, cx, cy, {
      font: ANTON, px: px, fill: "#ffffff", stroke: "#000",
      strokeRatio: 0.15, tilt: st.tilt, scale: scale
    });
  }
}

/* ---------------- Caption mode ---------------- */

function wrapLines(ctx, text, family, px, maxW, maxLines) {
  var words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  var lines = [], cur = "";
  words.forEach(function (word) {
    var next = cur ? cur + " " + word : word;
    if (cur && measureText(ctx, next, family, px) > maxW && lines.length < maxLines - 1) {
      lines.push(cur);
      cur = word;
    } else cur = next;
  });
  if (cur) lines.push(cur);
  return lines;
}

function captionFontPx(ctx, W, H, sizeMul) {
  return Math.max(10, H * 0.105 * sizeMul);
}

/* Height of one caption block (bars mode) for the given text. */
function captionBlockH(ctx, W, H, text, sizeMul) {
  if (!text.trim()) return 0;
  var px = captionFontPx(ctx, W, H, sizeMul) * 0.82;
  var lines = wrapLines(ctx, text.toUpperCase(), ANTON, px, W * 0.94, 3);
  return Math.ceil(lines.length * px * 1.22 + px * 0.55);
}

function outputDims() {
  var W = state.width, H = state.height;
  if (state.mode === "caption" && state.capStyle === "bars") {
    var probe = outputDims.probe || (outputDims.probe = document.createElement("canvas").getContext("2d"));
    var top = captionBlockH(probe, W, H, capTop.value, state.capSizePct / 100);
    var bot = captionBlockH(probe, W, H, capBottom.value, state.capSizePct / 100);
    return { w: W, h: H + top + bot, topBar: top, botBar: bot };
  }
  return { w: W, h: H, topBar: 0, botBar: 0 };
}

function drawCaption(ctx, W, H, dims) {
  var sizeMul = state.capSizePct / 100;
  if (state.capStyle === "bars") {
    ctx.save();
    ctx.fillStyle = "#ffffff";
    if (dims.topBar) ctx.fillRect(0, 0, W, dims.topBar);
    if (dims.botBar) ctx.fillRect(0, H - dims.botBar, W, dims.botBar);
    ctx.fillStyle = "#111111";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    [["top", capTop.value, dims.topBar, 0], ["bot", capBottom.value, dims.botBar, H - dims.botBar]].forEach(function (part) {
      var text = part[1], bh = part[2], y0 = part[3];
      if (!bh || !text.trim()) return;
      var px = captionFontPx(ctx, W, state.height, sizeMul) * 0.82;
      var lines = wrapLines(ctx, text.toUpperCase(), ANTON, px, W * 0.94, 3);
      setFont(ctx, ANTON, px);
      lines.forEach(function (line, i) {
        ctx.fillText(line, W / 2, y0 + bh / 2 + (i - (lines.length - 1) / 2) * px * 1.22);
      });
    });
    ctx.restore();
    return;
  }
  /* classic: text burned onto the image, top and bottom */
  var px0 = captionFontPx(ctx, W, H, sizeMul);
  [["top", capTop.value, true], ["bot", capBottom.value, false]].forEach(function (part) {
    var text = part[1];
    if (!text.trim()) return;
    var up = text.toUpperCase();
    var px = px0;
    var lines = wrapLines(ctx, up, ANTON, px, W * 0.94, 3);
    var widest = 0;
    lines.forEach(function (l) { widest = Math.max(widest, measureText(ctx, l, ANTON, px)); });
    if (widest > W * 0.94) {
      px = Math.floor(px * (W * 0.94) / widest);
      lines = wrapLines(ctx, up, ANTON, px, W * 0.94, 3);
    }
    var blockH = lines.length * px * 1.18;
    var cy = part[2] ? px * 0.72 + blockH / 2 - px * 0.59 : H - px * 0.72 - blockH / 2 + px * 0.59;
    lines.forEach(function (line, i) {
      drawText(ctx, line, W / 2, cy + (i - (lines.length - 1) / 2) * px * 1.18, {
        font: ANTON, px: px, fill: "#ffffff", stroke: "#000", strokeRatio: 0.17
      });
    });
  });
}

/* ---------------- Position grid overlay (preview only) ----------------
 * Drawn on the preview canvas after the layers; never part of an
 * export (renderScene only draws it when showSelection is true). */

function drawPositionGrid(ctx, W, H) {
  var cw = W / 3, ch = H / 3;
  var occ = {};
  state.layers.forEach(function (L, idx) {
    if (L.text) (occ[L.zone] = occ[L.zone] || []).push(idx + 1);
  });
  ctx.save();
  for (var z = 0; z < 9; z++) {
    if (!occ[z]) continue;
    var col = z % 3, row = Math.floor(z / 3);
    ctx.fillStyle = "rgba(240,179,94,0.10)";
    ctx.fillRect(col * cw, row * ch, cw, ch);
    ctx.strokeStyle = "rgba(240,179,94,0.75)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(col * cw + 1, row * ch + 1, cw - 2, ch - 2);
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,0.30)";
  ctx.setLineDash([5, 5]);
  for (var i = 1; i <= 2; i++) {
    ctx.beginPath(); ctx.moveTo(cw * i, 0); ctx.lineTo(cw * i, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, ch * i); ctx.lineTo(W, ch * i); ctx.stroke();
  }
  ctx.setLineDash([]);
  var px = clamp(Math.round(W * 0.034), 11, 20);
  ctx.font = px + 'px "VT323", monospace';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (var z2 = 0; z2 < 9; z2++) {
    var c2 = z2 % 3, r2 = Math.floor(z2 / 3);
    var label = ZONES[z2] + (occ[z2] ? " · LAYER " + occ[z2].join(",") : "");
    var tw = ctx.measureText(label).width;
    ctx.fillStyle = occ[z2] ? "#f0b35e" : "rgba(0,0,0,0.55)";
    ctx.fillRect(c2 * cw + 6, r2 * ch + 6, tw + 12, px + 8);
    ctx.fillStyle = occ[z2] ? "#000" : "rgba(255,255,255,0.85)";
    ctx.fillText(label, c2 * cw + 12, r2 * ch + 6 + (px + 8) / 2 + 1);
  }
  ctx.restore();
}

/* ---------------- Scene renderer ----------------
 * Draws the base frame for time t plus the active mode's content. Used
 * by both the live preview and the exporter, so they can never drift
 * apart. showSelection is true only for the preview: it enables the
 * position grid, selection outlines and drag hit-rects. */

var baseCanvas = document.createElement("canvas");
var baseCtx = baseCanvas.getContext("2d");

function frameIndexAt(tMs) {
  if (!state.frames) return -1;
  var acc = 0;
  for (var i = 0; i < state.frames.length; i++) {
    acc += state.frames[i].delayMs;
    if (tMs < acc) return i;
  }
  return state.frames.length - 1;
}

function renderScene(ctx, W, H, tMs, showSelection) {
  var dims = outputDims();
  ctx.clearRect(0, 0, W, H);
  /* base */
  if (state.kind === "gif" && state.frames) {
    var idx = frameIndexAt(tMs % state.loopMs);
    var fd = state.frames[idx].imageData;
    if (baseCanvas.width !== fd.width || baseCanvas.height !== fd.height) {
      baseCanvas.width = fd.width; baseCanvas.height = fd.height;
    }
    baseCtx.putImageData(fd, 0, 0);
    ctx.drawImage(baseCanvas, 0, dims.topBar, state.width, state.height);
  } else if (state.kind === "still" && state.stillImg) {
    ctx.drawImage(state.stillImg, 0, dims.topBar, state.width, state.height);
  }
  var tt = tMs % state.loopMs;
  var p = state.loopMs ? tt / state.loopMs : 0;
  if (state.mode === "packs") {
    ctx.save();
    if (dims.topBar) ctx.translate(0, dims.topBar);
    drawSceneDecor(ctx, state.width, state.height, tt, p);
    if (showSelection) state.layerRects = [];
    state.layers.forEach(function (L, i) {
      if (!L.text) { if (showSelection) state.layerRects[i] = null; return; }
      var a = layerAnchor(L, state.width, state.height);
      var draw = FX_DRAW[L.fx] || fxPlain;
      var bb = draw(ctx, state.width, state.height, tt, p, L, a.x, a.y, i) || { w: 0, h: 0 };
      if (showSelection) {
        state.layerRects[i] = bb.w > 0
          ? { x: a.x - bb.w / 2, y: a.y - bb.h / 2, w: bb.w, h: bb.h }
          : null;
      }
    });
    if (showSelection && state.gridOn) drawPositionGrid(ctx, state.width, state.height);
    var lr = state.layerRects[state.selLayer];
    if (showSelection && lr && state.layers.length) {
      ctx.save();
      ctx.strokeStyle = "rgba(240,179,94,0.9)";
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = 2;
      ctx.strokeRect(lr.x - 5, lr.y - 5, lr.w + 10, lr.h + 10);
      ctx.restore();
    }
    ctx.restore();
  } else if (state.mode === "free") {
    if (showSelection) state.stickerRects = [];
    ctx.save();
    if (dims.topBar) ctx.translate(0, dims.topBar);
    state.stickers.forEach(function (st, i) {
      drawSticker(ctx, state.width, state.height, tt, st, !!showSelection, i);
    });
    /* selection outline for the active sticker (preview only) */
    var r = state.stickerRects[state.selSticker];
    if (showSelection && r && state.stickers.length) {
      ctx.save();
      ctx.strokeStyle = "rgba(240,179,94,0.9)";
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.restore();
    }
    ctx.restore();
  } else if (state.mode === "caption") {
    drawCaption(ctx, W, H, dims);
  }
}

/* ---------------- File loading ---------------- */

dropzone.addEventListener("click", function () { fileInput.click(); });
dropzone.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
["dragenter", "dragover"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add("mm-dragging"); });
});
["dragleave", "drop"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.remove("mm-dragging"); });
});
dropzone.addEventListener("drop", function (e) {
  var files = e.dataTransfer && e.dataTransfer.files;
  if (files && files.length) loadFile(files[0]);
});
fileInput.addEventListener("change", function () {
  if (fileInput.files && fileInput.files.length) loadFile(fileInput.files[0]);
  fileInput.value = "";
});
changeFileBtn.addEventListener("click", function () { fileInput.click(); });

function looksLikeGif(buf, file) {
  var b = new Uint8Array(buf.slice(0, 4));
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return true;
  return (file.type === "image/gif") || /\.gif$/i.test(file.name || "");
}

async function loadFile(file) {
  if (state.busy) return;
  showError("");
  await ensureFonts();
  var buf;
  try {
    buf = await file.arrayBuffer();
  } catch (e) {
    showError("That file could not be read: " + (e && e.message ? e.message : e));
    return;
  }
  state.fileName = file.name;
  state.baseName = (file.name.replace(/\.[^.]+$/, "") || "meme").replace(/[^a-z0-9-_]+/gi, "-");
  state.fileSize = file.size;
  fileInfo.hidden = false;
  fileInfo.textContent = file.name + " — reading...";
  workspace.hidden = true;
  var metaLine = "";
  try {
    if (looksLikeGif(buf, file)) {
      var frames = await extractGif(buf);
      state.kind = "gif";
      state.frames = frames;
      state.stillImg = null;
      /* Cap GIF dimensions at load, mirroring the still-image path
       * (1280 px): a big GIF used to export at full size, so every
       * frame's render + quantize ran for seconds on the main thread
       * and Chrome showed "page unresponsive". 800 px on the long side
       * keeps chat-sized GIFs untouched and bounds the per-frame cost.
       * Frames stay full-size in memory; they are downscaled at draw
       * time because renderScene draws at state.width/height. */
      var gifScale = Math.min(1, 800 / Math.max(frames[0].imageData.width, frames[0].imageData.height));
      state.width = Math.max(1, Math.round(frames[0].imageData.width * gifScale));
      state.height = Math.max(1, Math.round(frames[0].imageData.height * gifScale));
      state.hasTransparency = detectTransparency(frames);
      state.loopMs = frames.reduce(function (a, f) { return a + f.delayMs; }, 0);
      metaLine = state.width + " × " + state.height + " · " +
        frames.length + (frames.length === 1 ? " frame" : " frames") + " · " +
        frames[0].delayMs + " ms per frame · " + fmtDur(state.loopMs) + " total" +
        (gifScale < 1 ? " (scaled down from " + frames[0].imageData.width + "×" + frames[0].imageData.height + ")" : "");
      fileInfo.textContent = file.name + " — " + metaLine + " · " + fmtSize(state.fileSize);
    } else if (/^image\//.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name)) {
      var url = URL.createObjectURL(file);
      var img = await new Promise(function (resolve, reject) {
        var im = new Image();
        im.onload = function () { resolve(im); };
        im.onerror = function () { reject(new Error("image could not be decoded")); };
        im.src = url;
      });
      var scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
      state.kind = "still";
      state.frames = null;
      state.stillImg = img;
      state.width = Math.max(1, Math.round(img.naturalWidth * scale));
      state.height = Math.max(1, Math.round(img.naturalHeight * scale));
      state.hasTransparency = false;
      state.loopMs = STILL_LOOP_MS;
      metaLine = state.width + " × " + state.height + " · still image" +
        (scale < 1 ? " (scaled down from " + img.naturalWidth + "×" + img.naturalHeight + ")" : "");
      fileInfo.textContent = file.name + " — " + metaLine + " · " + fmtSize(state.fileSize);
    } else {
      fileInfo.hidden = true;
      showError("That file is not a GIF or an image this browser can read. For video, Video to GIF is up top — make the GIF first, then bring it here.");
      return;
    }
    state.resultBlob = null;
    if (state.resultUrl) { URL.revokeObjectURL(state.resultUrl); state.resultUrl = ""; }
    resultWrap.hidden = true;
    sendStatus.textContent = "";
    /* file bar: thumbnail + name + meta, dropzone steps aside */
    if (state.thumbUrl) URL.revokeObjectURL(state.thumbUrl);
    state.thumbUrl = URL.createObjectURL(file);
    filebarThumb.src = state.thumbUrl;
    filebarName.textContent = file.name;
    filebarSub.textContent = metaLine;
    filebar.hidden = false;
    fileInfo.hidden = true;
    dropzone.hidden = true;
    workspace.hidden = false;
    exportBtn.textContent = state.kind === "gif" ? "EXPORT GIF" : "EXPORT PNG";
    exportNote.textContent = state.kind === "gif"
      ? "The effect is rendered into every frame, exactly as the preview plays it."
      : "Still image in, PNG out — one frame of the effect, frozen at a good moment. Animated effects need a GIF input.";
    state.playStart = performance.now();
    syncCanvasSize();
    updatePreviewMeta();
  } catch (e) {
    fileInfo.hidden = true;
    showError("That file could not be decoded in this browser: " + (e && e.message ? e.message : e));
  }
}

/* Frame extraction: same compositing walk as GIF Tools / SnipGIF —
 * partial patches and disposal modes are resolved onto a full canvas. */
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
    for (var p = 3; p < d.length; p += 4) {
      if (d[p] < 255) return true;
    }
  }
  return false;
}

/* ---------------- Preview ---------------- */

function syncCanvasSize() {
  if (!state.width) return;
  var dims = outputDims();
  if (previewCanvas.width !== dims.w || previewCanvas.height !== dims.h) {
    previewCanvas.width = dims.w;
    previewCanvas.height = dims.h;
  }
}

function updatePreviewMeta() {
  var dims = outputDims();
  previewMeta.textContent = dims.w + "×" + dims.h + " · " +
    (state.kind === "gif" ? state.frames.length + " frames · " + fmtDur(state.loopMs) + " loop" : "still · 2s effect loop");
  if (state.mode === "free") {
    dragHint.hidden = !state.stickers.length;
    dragHint.textContent = "Drag the selected sticker to move it.";
  } else if (state.mode === "packs") {
    dragHint.hidden = !state.layers.length;
    dragHint.textContent = "How placing works: pick a zone and the word snaps into it — then drag the word on the preview to nudge it anywhere, pixel by pixel. The zone is the starting point, never a cage.";
  } else {
    dragHint.hidden = true;
  }
}

function previewTick(now) {
  requestAnimationFrame(previewTick);
  if (!state.width || workspace.hidden || state.busy) return;
  syncCanvasSize();
  var t = now - state.playStart;
  renderScene(previewCtx, previewCanvas.width, previewCanvas.height, t, true);
}
requestAnimationFrame(previewTick);

/* ---------------- Drag on the preview (layers + stickers) ---------------- */

var dragState = null;   // free stickers
var layerDrag = null;   // packs layers
function canvasPos(e) {
  var r = previewCanvas.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) / r.width * previewCanvas.width,
    y: (e.clientY - r.top) / r.height * previewCanvas.height
  };
}
previewCanvas.addEventListener("pointerdown", function (e) {
  if (state.busy || !state.width) return;
  var pos = canvasPos(e);
  var dims = outputDims();
  var lx = pos.x, ly = pos.y - dims.topBar;
  if (state.mode === "packs" && state.layers.length) {
    for (var i = state.layers.length - 1; i >= 0; i--) {
      var r = state.layerRects[i];
      if (r && lx >= r.x - 6 && lx <= r.x + r.w + 6 && ly >= r.y - 6 && ly <= r.y + r.h + 6) {
        state.selLayer = i;
        layerDrag = {
          i: i, startX: pos.x / state.width, startY: (pos.y - dims.topBar) / state.height,
          ox: state.layers[i].ox, oy: state.layers[i].oy
        };
        previewCanvas.setPointerCapture(e.pointerId);
        renderLayers();
        e.preventDefault();
        return;
      }
    }
    return;
  }
  if (state.mode !== "free" || !state.stickers.length) return;
  for (var j = state.stickers.length - 1; j >= 0; j--) {
    var sr = state.stickerRects[j];
    if (sr && lx >= sr.x && lx <= sr.x + sr.w && ly >= sr.y && ly <= sr.y + sr.h) {
      state.selSticker = j;
      dragState = {
        i: j,
        dx: lx / state.width - state.stickers[j].x,
        dy: ly / state.height - state.stickers[j].y
      };
      previewCanvas.setPointerCapture(e.pointerId);
      renderStickerList();
      e.preventDefault();
      return;
    }
  }
});
previewCanvas.addEventListener("pointermove", function (e) {
  var pos = canvasPos(e);
  var dims = outputDims();
  if (layerDrag) {
    var L = state.layers[layerDrag.i];
    L.ox = clamp(layerDrag.ox + (pos.x / state.width - layerDrag.startX), -0.8, 0.8);
    L.oy = clamp(layerDrag.oy + ((pos.y - dims.topBar) / state.height - layerDrag.startY), -0.8, 0.8);
    return;
  }
  if (!dragState) return;
  var st = state.stickers[dragState.i];
  st.x = clamp((pos.x) / state.width - dragState.dx, -0.1, 1.1);
  st.y = clamp((pos.y - dims.topBar) / state.height - dragState.dy, -0.1, 1.1);
});
["pointerup", "pointercancel"].forEach(function (ev) {
  previewCanvas.addEventListener(ev, function () { dragState = null; layerDrag = null; });
});

/* ---------------- Mode tabs ---------------- */

var MODE_PANELS = { packs: "mm-panel-packs", free: "mm-panel-free", caption: "mm-panel-caption" };
var tabBtns = Array.prototype.slice.call(document.querySelectorAll(".mm-tab"));
function setMode(mode) {
  state.mode = mode;
  tabBtns.forEach(function (b) {
    var on = b.getAttribute("data-mode") === mode;
    b.classList.toggle("mm-tab-on", on);
    b.setAttribute("aria-selected", String(on));
  });
  Object.keys(MODE_PANELS).forEach(function (k) {
    document.getElementById(MODE_PANELS[k]).hidden = k !== mode;
  });
  state.playStart = performance.now();
  syncCanvasSize();
  updatePreviewMeta();
}
tabBtns.forEach(function (b) {
  b.addEventListener("click", function () { setMode(b.getAttribute("data-mode")); });
});

/* ---------------- Pack grid (presets) ---------------- */

PACKS.forEach(function (pk) {
  var btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mm-pack" + (pk.id === state.packId ? " mm-pack-on" : "");
  btn.setAttribute("role", "radio");
  btn.setAttribute("aria-checked", String(pk.id === state.packId));
  btn.setAttribute("data-pack", pk.id);
  btn.innerHTML = '<span class="mm-pack-name"><span class="mm-pack-num">' + pk.num + "</span> " +
    pk.name + '</span><span class="mm-pack-desc">' + pk.desc + "</span>";
  btn.addEventListener("click", function () { selectPack(pk.id); });
  packGrid.appendChild(btn);
});

function selectPack(id) {
  state.packId = id;
  Array.prototype.forEach.call(packGrid.children, function (b) {
    var on = b.getAttribute("data-pack") === id;
    b.classList.toggle("mm-pack-on", on);
    b.setAttribute("aria-checked", String(on));
  });
  applyPreset(id);
  state.playStart = performance.now();
}

/* ---------------- Text layers UI ---------------- */

function renderLayers() {
  layerList.innerHTML = "";
  state.layers.forEach(function (L, i) {
    var box = document.createElement("div");
    box.className = "mm-layer" + (i === state.selLayer ? " mm-layer-on" : "");
    box.addEventListener("click", function () {
      if (state.selLayer !== i) { state.selLayer = i; renderLayers(); }
    });
    /* head: LAYER n · zone chip · delete */
    var head = document.createElement("div");
    head.className = "mm-layer-head";
    var no = document.createElement("span");
    no.className = "mm-layer-no";
    no.textContent = "LAYER " + (i + 1);
    var chip = document.createElement("span");
    chip.className = "mm-zone-chip";
    chip.textContent = ZONES[L.zone];
    var del = document.createElement("button");
    del.type = "button";
    del.className = "mm-layer-del";
    del.textContent = "×";
    del.setAttribute("aria-label", "Delete layer " + (i + 1));
    del.addEventListener("click", function (e) {
      e.stopPropagation();
      state.layers.splice(i, 1);
      state.selLayer = Math.max(0, Math.min(state.selLayer, state.layers.length - 1));
      renderLayers();
      updatePreviewMeta();
    });
    head.appendChild(no);
    head.appendChild(chip);
    head.appendChild(del);
    box.appendChild(head);
    /* words */
    var input = document.createElement("input");
    input.type = "text";
    input.className = "mm-text";
    input.maxLength = 42;
    input.value = L.text;
    input.setAttribute("aria-label", "Layer " + (i + 1) + " text");
    input.addEventListener("input", function () { L.text = input.value; });
    input.addEventListener("click", function (e) { e.stopPropagation(); });
    box.appendChild(input);
    /* controls row */
    var controls = document.createElement("div");
    controls.className = "mm-layer-controls";
    /* position picker */
    var posCtl = document.createElement("div");
    var posLabel = document.createElement("span");
    posLabel.className = "mm-ctl-label";
    posLabel.textContent = "POSITION — TAP A CELL";
    var posWrap = document.createElement("div");
    posWrap.className = "mm-pos-wrap";
    var pick = document.createElement("div");
    pick.className = "mm-pospick";
    for (var z = 0; z < 9; z++) {
      (function (zone) {
        var b = document.createElement("button");
        b.type = "button";
        if (zone === L.zone) b.className = "on";
        b.setAttribute("aria-label", "Place layer " + (i + 1) + " in " + ZONES[zone]);
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          L.zone = zone;
          L.ox = 0; L.oy = 0;
          state.selLayer = i;
          renderLayers();
        });
        pick.appendChild(b);
      })(z);
    }
    var posName = document.createElement("span");
    posName.className = "mm-pos-name";
    posName.textContent = ZONES[L.zone];
    posWrap.appendChild(pick);
    posWrap.appendChild(posName);
    posCtl.appendChild(posLabel);
    posCtl.appendChild(posWrap);
    controls.appendChild(posCtl);
    /* effect */
    var fxCtl = document.createElement("div");
    var fxLabel = document.createElement("span");
    fxLabel.className = "mm-ctl-label";
    fxLabel.textContent = "EFFECT";
    var sel = document.createElement("select");
    sel.className = "mm-fx-select";
    sel.setAttribute("aria-label", "Layer " + (i + 1) + " effect");
    FX_OPTIONS.forEach(function (o) {
      var opt = document.createElement("option");
      opt.value = o.id;
      opt.textContent = o.label;
      if (o.id === L.fx) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.addEventListener("click", function (e) { e.stopPropagation(); });
    sel.addEventListener("change", function () {
      L.fx = sel.value;
      state.selLayer = i;
    });
    fxCtl.appendChild(fxLabel);
    fxCtl.appendChild(sel);
    controls.appendChild(fxCtl);
    /* colour: 5 swatches + custom picker */
    var colCtl = document.createElement("div");
    var colLabel = document.createElement("span");
    colLabel.className = "mm-ctl-label";
    colLabel.textContent = "COLOUR";
    var swWrap = document.createElement("div");
    swWrap.className = "mm-swatches";
    SWATCHES.forEach(function (c) {
      var sw = document.createElement("button");
      sw.type = "button";
      sw.className = "mm-sw" + (L.color.toLowerCase() === c ? " on" : "");
      sw.style.background = c;
      sw.setAttribute("aria-label", "Colour " + c);
      sw.addEventListener("click", function (e) {
        e.stopPropagation();
        L.color = c;
        state.selLayer = i;
        renderLayers();
      });
      swWrap.appendChild(sw);
    });
    var cinput = document.createElement("input");
    cinput.type = "color";
    cinput.className = "mm-color-input";
    cinput.value = /^#[0-9a-f]{6}$/i.test(L.color) ? L.color : "#ffffff";
    cinput.setAttribute("aria-label", "Custom colour");
    cinput.addEventListener("click", function (e) { e.stopPropagation(); });
    cinput.addEventListener("input", function () { L.color = cinput.value; });
    cinput.addEventListener("change", function () { renderLayers(); });
    swWrap.appendChild(cinput);
    colCtl.appendChild(colLabel);
    colCtl.appendChild(swWrap);
    controls.appendChild(colCtl);
    /* size */
    var sizeCtl = document.createElement("div");
    var sizeLabel = document.createElement("span");
    sizeLabel.className = "mm-ctl-label";
    sizeLabel.textContent = "TEXT SIZE";
    var sizeWrap = document.createElement("div");
    sizeWrap.className = "mm-size-ctl";
    var range = document.createElement("input");
    range.type = "range";
    range.className = "mm-slider";
    range.min = "50"; range.max = "180"; range.step = "5";
    range.value = String(L.size);
    range.setAttribute("aria-label", "Layer " + (i + 1) + " text size percent");
    var val = document.createElement("span");
    val.className = "mm-val";
    val.textContent = L.size + "%";
    range.addEventListener("click", function (e) { e.stopPropagation(); });
    range.addEventListener("input", function () {
      L.size = Number(range.value) || 100;
      val.textContent = L.size + "%";
    });
    sizeWrap.appendChild(range);
    sizeWrap.appendChild(val);
    sizeCtl.appendChild(sizeLabel);
    sizeCtl.appendChild(sizeWrap);
    controls.appendChild(sizeCtl);
    box.appendChild(controls);
    layerList.appendChild(box);
  });
}

addLayerBtn.addEventListener("click", function () {
  state.layers.push(makeLayer({
    text: "NEW TEXT", zone: 4, fx: "plain", color: "#ffffff", size: 100
  }));
  state.selLayer = state.layers.length - 1;
  renderLayers();
  updatePreviewMeta();
});

/* ---------------- Position grid toggle ---------------- */

gridToggle.addEventListener("click", function () {
  state.gridOn = !state.gridOn;
  gridToggle.textContent = "POSITION GRID: " + (state.gridOn ? "ON" : "OFF");
  gridToggle.classList.toggle("off", !state.gridOn);
  gridToggle.setAttribute("aria-pressed", String(state.gridOn));
});

/* ---------------- Free sticker UI ---------------- */

function renderStickerList() {
  stickerList.innerHTML = "";
  state.stickers.forEach(function (st, i) {
    var box = document.createElement("div");
    box.className = "mm-sticker" + (i === state.selSticker ? " mm-sticker-on" : "");
    box.addEventListener("click", function () {
      state.selSticker = i;
      renderStickerList();
      updatePreviewMeta();
    });
    var head = document.createElement("div");
    head.className = "mm-sticker-head";
    var title = document.createElement("span");
    title.textContent = "STICKER " + (i + 1);
    head.appendChild(title);
    if (state.stickers.length > 1) {
      var del = document.createElement("button");
      del.type = "button";
      del.className = "mm-sticker-del";
      del.textContent = "×";
      del.setAttribute("aria-label", "Remove sticker " + (i + 1));
      del.addEventListener("click", function (e) {
        e.stopPropagation();
        state.stickers.splice(i, 1);
        state.selSticker = Math.max(0, Math.min(state.selSticker, state.stickers.length - 1));
        renderStickerList();
        updatePreviewMeta();
      });
      head.appendChild(del);
    }
    box.appendChild(head);
    var input = document.createElement("input");
    input.type = "text";
    input.className = "mm-text";
    input.maxLength = 30;
    input.value = st.text;
    input.addEventListener("input", function () { st.text = input.value; });
    input.addEventListener("click", function (e) { e.stopPropagation(); });
    box.appendChild(input);
    var row = document.createElement("div");
    row.className = "mm-row";
    Object.keys(STICKER_STYLES).forEach(function (key) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "mm-chip" + (st.style === key ? " mm-chip-on" : "");
      chip.textContent = STICKER_STYLES[key].label;
      chip.addEventListener("click", function (e) {
        e.stopPropagation();
        st.style = key;
        state.selSticker = i;
        renderStickerList();
      });
      row.appendChild(chip);
    });
    box.appendChild(row);
    var row2 = document.createElement("div");
    row2.className = "mm-row";
    Object.keys(STICKER_ANIMS).forEach(function (key) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "mm-chip" + (st.anim === key ? " mm-chip-on" : "");
      chip.textContent = STICKER_ANIMS[key];
      chip.addEventListener("click", function (e) {
        e.stopPropagation();
        st.anim = key;
        state.selSticker = i;
        renderStickerList();
      });
      row2.appendChild(chip);
    });
    box.appendChild(row2);
    var row3 = document.createElement("div");
    row3.className = "mm-row";
    var sizeLabel = document.createElement("span");
    sizeLabel.className = "mm-field";
    sizeLabel.textContent = "SIZE ";
    var size = document.createElement("input");
    size.type = "range";
    size.className = "mm-slider";
    size.min = "40"; size.max = "220"; size.step = "5";
    size.value = String(st.size);
    var sizeVal = document.createElement("span");
    sizeVal.className = "mm-val";
    sizeVal.textContent = st.size + "%";
    size.addEventListener("input", function () {
      st.size = Number(size.value) || 100;
      sizeVal.textContent = st.size + "%";
    });
    size.addEventListener("click", function (e) { e.stopPropagation(); });
    sizeLabel.appendChild(size);
    sizeLabel.appendChild(sizeVal);
    row3.appendChild(sizeLabel);
    var tiltLabel = document.createElement("span");
    tiltLabel.className = "mm-field";
    tiltLabel.textContent = "TILT ";
    var tilt = document.createElement("input");
    tilt.type = "range";
    tilt.className = "mm-slider";
    tilt.min = "-20"; tilt.max = "20"; tilt.step = "1";
    tilt.value = String(st.tilt);
    var tiltVal = document.createElement("span");
    tiltVal.className = "mm-val";
    tiltVal.textContent = st.tilt + "°";
    tilt.addEventListener("input", function () {
      st.tilt = Number(tilt.value) || 0;
      tiltVal.textContent = st.tilt + "°";
    });
    tilt.addEventListener("click", function (e) { e.stopPropagation(); });
    tiltLabel.appendChild(tilt);
    tiltLabel.appendChild(tiltVal);
    row3.appendChild(tiltLabel);
    box.appendChild(row3);
    stickerList.appendChild(box);
  });
  addStickerBtn.disabled = state.stickers.length >= 4;
  addStickerBtn.textContent = state.stickers.length >= 4 ? "MAX 4 STICKERS" : "+ ADD STICKER";
}

addStickerBtn.addEventListener("click", function () {
  if (state.stickers.length >= 4) return;
  var spots = [{ x: 0.5, y: 0.4 }, { x: 0.28, y: 0.7 }, { x: 0.74, y: 0.68 }, { x: 0.5, y: 0.16 }];
  var spot = spots[state.stickers.length];
  var st = defaultSticker(["WOW", "EPIC", "LOL", "YES"][state.stickers.length] || "WOW");
  st.x = spot.x; st.y = spot.y;
  st.style = ["comic", "gradient", "neon", "classic"][state.stickers.length] || "comic";
  state.stickers.push(st);
  state.selSticker = state.stickers.length - 1;
  renderStickerList();
  updatePreviewMeta();
});

/* ---------------- Caption wiring ---------------- */

Array.prototype.forEach.call(document.querySelectorAll(".mm-cap-style"), function (chip) {
  chip.addEventListener("click", function () {
    state.capStyle = chip.getAttribute("data-style");
    Array.prototype.forEach.call(document.querySelectorAll(".mm-cap-style"), function (c) {
      var on = c === chip;
      c.classList.toggle("mm-chip-on", on);
      c.setAttribute("aria-checked", String(on));
    });
    syncCanvasSize();
    updatePreviewMeta();
  });
});
capSize.addEventListener("input", function () {
  state.capSizePct = Number(capSize.value) || 100;
  capSizeVal.textContent = state.capSizePct + "%";
  syncCanvasSize();
  updatePreviewMeta();
});
[capTop, capBottom].forEach(function (inp) {
  inp.addEventListener("input", function () {
    syncCanvasSize();
    updatePreviewMeta();
  });
});

/* ---------------- Export ---------------- */

var exportCanvas = document.createElement("canvas");
var exportCtx = exportCanvas.getContext("2d", { willReadFrequently: true });

function modeSuffix() {
  if (state.mode === "packs") {
    if (!state.layers.length) return "-meme";
    var seen = {};
    state.layers.forEach(function (L) { seen[L.fx] = true; });
    var keys = Object.keys(seen);
    return keys.length === 1 ? "-" + keys[0] : "-layers";
  }
  if (state.mode === "free") return "-stickers";
  return "-caption";
}

cancelBtn.addEventListener("click", function () {
  if (state.busy) state.cancelRequested = true;
});

exportBtn.addEventListener("click", async function () {
  if (state.busy || !state.width) return;
  showError("");
  await ensureFonts();
  state.busy = true;
  state.cancelRequested = false;
  exportBtn.disabled = true;
  resultWrap.hidden = true;
  progressWrap.hidden = false;
  progressBar.style.width = "0%";
  try {
    if (state.kind === "gif") await exportGif();
    else await exportPng();
  } catch (e) {
    if (e && e.message === "cancelled") {
      progressText.textContent = "Export cancelled — nothing was saved.";
    } else {
      progressWrap.hidden = true;
      showError("Export did not work: " + (e && e.message ? e.message : e));
    }
  }
  state.busy = false;
  exportBtn.disabled = false;
});

async function exportGif() {
  var mod = await import(GIFENC_URL);
  var dims = outputDims();
  exportCanvas.width = dims.w;
  exportCanvas.height = dims.h;
  var gif = mod.GIFEncoder();
  var fmt = state.hasTransparency ? "rgba4444" : "rgb888";
  var tAcc = 0;
  var n = state.frames.length;
  for (var i = 0; i < n; i++) {
    if (state.cancelRequested) throw new Error("cancelled");
    renderScene(exportCtx, dims.w, dims.h, tAcc, false);
    var img = exportCtx.getImageData(0, 0, dims.w, dims.h);
    var src = img.data;
    var rgba = src;
    if (state.hasTransparency) {
      rgba = new Uint8Array(src.length);
      for (var p = 0; p < src.length; p += 4) {
        if (src[p + 3] >= 128) {
          rgba[p] = src[p]; rgba[p + 1] = src[p + 1]; rgba[p + 2] = src[p + 2]; rgba[p + 3] = 255;
        }
      }
    }
    var palette = mod.quantize(rgba, 256, { format: fmt });
    var index = mod.applyPalette(rgba, palette, fmt);
    gif.writeFrame(index, dims.w, dims.h, {
      palette: palette,
      delay: state.frames[i].delayMs,
      transparent: state.hasTransparency,
      repeat: i === 0 ? 0 : undefined,
      first: i === 0
    });
    tAcc += state.frames[i].delayMs;
    progressText.textContent = "Rendering... frame " + (i + 1) + " / " + n;
    progressBar.style.width = Math.round(((i + 1) / n) * 100) + "%";
    /* Yield after EVERY frame (used to be every 2nd): each frame's
     * render + quantize is one long synchronous block on the main
     * thread, and two of them back-to-back were enough for Chrome's
     * "page unresponsive" dialog on long/big GIFs. */
    await yieldToUI();
  }
  gif.finish();
  var blob = new Blob([gif.bytes()], { type: "image/gif" });
  progressText.textContent = "Done — " + n + " frames.";
  setResult(blob, state.baseName + modeSuffix() + ".gif",
    "YOUR MEME — " + dims.w + "×" + dims.h + " · " + n + " FRAMES · " + fmtSize(blob.size), true);
}

function exportPng() {
  var dims = outputDims();
  exportCanvas.width = dims.w;
  exportCanvas.height = dims.h;
  renderScene(exportCtx, dims.w, dims.h, Math.round(state.loopMs * 0.38), false);
  return new Promise(function (resolve, reject) {
    exportCanvas.toBlob(function (blob) {
      if (!blob) { reject(new Error("PNG encoding failed")); return; }
      progressText.textContent = "Done — one frozen frame.";
      progressBar.style.width = "100%";
      setResult(blob, state.baseName + modeSuffix() + ".png",
        "YOUR MEME — " + dims.w + "×" + dims.h + " · PNG · " + fmtSize(blob.size), false);
      resolve();
    }, "image/png");
  });
}

function setResult(blob, name, label, isGif) {
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultBlob = blob;
  state.resultUrl = URL.createObjectURL(blob);
  state.resultName = name;
  resultImg.src = state.resultUrl;
  resultLabel.textContent = label;
  downloadBtn.textContent = "DOWNLOAD " + name.split(".").pop().toUpperCase();
  sendBtn.hidden = !isGif;
  var sendGtBtn = document.getElementById("mm-send-gt");
  if (sendGtBtn) sendGtBtn.hidden = !isGif;
  sendStatus.textContent = "";
  resultWrap.hidden = false;
}

downloadBtn.addEventListener("click", function () {
  if (!state.resultUrl) return;
  var a = document.createElement("a");
  a.href = state.resultUrl;
  a.download = state.resultName || "meme.gif";
  document.body.appendChild(a);
  a.click();
  a.remove();
});

/* SnipGIF handoff — same IndexedDB pattern as Video to GIF. */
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

var sendGtBtnEl = document.getElementById("mm-send-gt");
if (sendGtBtnEl) {
  sendGtBtnEl.addEventListener("click", async function () {
    if (!state.resultBlob) return;
    sendStatus.textContent = "Sending to GIF Tools...";
    try {
      await handoffPut(state.resultBlob, state.resultName, "gif-tools-incoming");
      window.location.href = "/gif-tools/";
    } catch (e) {
      sendStatus.textContent = "Could not hand the GIF over — download it and drop it into GIF Tools manually, same result.";
    }
  });
}

sendBtn.addEventListener("click", async function () {
  if (!state.resultBlob) return;
  sendStatus.textContent = "Sending to SnipGIF...";
  try {
    await handoffPut(state.resultBlob, state.resultName);
    window.location.href = "/snipgif/";
  } catch (e) {
    sendStatus.textContent = "Could not hand the meme over (" + (e && e.message ? e.message : e) +
      "). Download it instead and drop it into SnipGIF manually — same result.";
  }
});

/* ---------------- Init ---------------- */

state.stickers = [defaultSticker("WOW")];
state.selSticker = 0;
applyPreset(state.packId);
renderStickerList();
ensureFonts();
