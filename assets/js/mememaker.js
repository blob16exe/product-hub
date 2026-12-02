/* Meme Maker — nine animated text-effect packs, free text stickers and a
 * classic caption mode, 100% in the browser. GIFs are parsed with
 * gifuct-js and re-encoded with gifenc (same jsDelivr CDN as SnipGIF /
 * Video to GIF / GIF Tools). Every effect is a deterministic function of
 * the loop time t, so the live preview and the export agree frame for
 * frame. "Random" elements use a seeded PRNG. No uploads. */
"use strict";

var GIFUCT_URL = "https://cdn.jsdelivr.net/npm/gifuct-js@2.1.2/+esm";
var GIFENC_URL = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/+esm";
var MIN_DELAY_MS = 20;
var STILL_LOOP_MS = 2000;

/* ---------------- DOM ---------------- */

var dropzone = document.getElementById("mm-drop");
var fileInput = document.getElementById("mm-file-input");
var fileInfo = document.getElementById("mm-fileinfo");
var errorBox = document.getElementById("mm-error");
var workspace = document.getElementById("mm-workspace");
var previewCanvas = document.getElementById("mm-canvas");
var previewCtx = previewCanvas.getContext("2d");
var previewMeta = document.getElementById("mm-preview-meta");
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
var packSlots = document.getElementById("mm-pack-slots");
var packSize = document.getElementById("mm-pack-size");
var packSizeVal = document.getElementById("mm-pack-size-val");
var packNote = document.getElementById("mm-pack-note");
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
  packId: "comic-explosion",
  packTexts: {},           // packId -> { slotKey: text }
  packSizePct: 100,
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
  stickerRects: []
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
 * U = min(W, H) unless noted, multiplied by the global size control. */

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

/* ---------------- The nine packs ----------------
 * draw(ctx, W, H, t, p, T, S): t = ms into the loop, p = t / loopMs,
 * T = slot texts, S = global size multiplier. Everything is a pure
 * function of t so preview and export match frame for frame. */

var DISPLAY = '"Luckiest Guy"';
var BUNGEE = '"Bungee"';
var ANTON = '"Anton"';
var CAVEAT = '"Caveat"';
var PIXEL = '"Press Start 2P"';
var VT = '"VT323"';

var PACKS = [
{
  id: "comic-explosion", num: "01", name: "COMIC EXPLOSION",
  desc: "Huge yellow type, black outline, sunburst rays, pop-in + shake.",
  note: "The main word pops in fast, then trembles. The burst rays flicker behind it; the two corner words land a beat later.",
  slots: [
    { key: "main", label: "MAIN TEXT", def: "TRY" },
    { key: "sub1", label: "BOTTOM-LEFT TEXT", def: "TRY" },
    { key: "sub2", label: "BOTTOM-RIGHT TEXT", def: "Try" }
  ],
  draw: function (ctx, W, H, t, p, T, S) {
    var U = Math.min(W, H);
    var flick = Math.floor(t / 110) % 2;
    var cx = W * 0.32, cy = H * 0.32;
    var mainPx = fitPx(ctx, T.main, DISPLAY, U * 0.30 * S, W * 0.62);
    var pop = popScale(p, 0, 0.16);
    if (pop > 0) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(pop, pop);
      ctx.translate(-cx, -cy);
      drawBurst(ctx, cx, cy, U * 0.36, 16, 0.66, "#ffd21f", "#000", Math.max(2, U * 0.012), -0.06, flick);
      ctx.restore();
      var shake = p > 0.2 ? Math.sin(t * 0.055) * W * 0.004 : 0;
      drawText(ctx, T.main, cx + shake, cy, {
        font: DISPLAY, px: mainPx, fill: "#ffd21f", stroke: "#000",
        strokeRatio: 0.15, tilt: -4, scale: pop
      });
    }
    drawAccent(ctx, W * 0.88, H * 0.15, U * 0.16, "#ffd21f");
    var s1 = popScale(p, 0.10, 0.14);
    if (s1 > 0) drawText(ctx, T.sub1, W * 0.17, H * 0.85, {
      font: DISPLAY, px: fitPx(ctx, T.sub1, DISPLAY, U * 0.14 * S, W * 0.4),
      fill: "#ff5da2", stroke: "#000", strokeRatio: 0.15, tilt: -6, scale: s1
    });
    var s2 = popScale(p, 0.17, 0.14);
    if (s2 > 0) drawText(ctx, T.sub2, W * 0.83, H * 0.85, {
      font: BUNGEE, px: fitPx(ctx, T.sub2, BUNGEE, U * 0.13 * S, W * 0.4),
      fill: "#59d7ff", stroke: "#062a44", strokeRatio: 0.13, tilt: 5, scale: s2
    });
  }
},
{
  id: "retro-pixel", num: "02", name: "RETRO PIXEL",
  desc: "Pixel speech bubble, blinking cursor, type-in text.",
  note: "The word types itself in at the start of every loop, like an old game dialogue box. The cursor never stops blinking.",
  slots: [
    { key: "main", label: "BUBBLE TEXT", def: "TRY AGAIN" },
    { key: "sub", label: "SMALL TEXT BELOW", def: "PRESS START" }
  ],
  draw: function (ctx, W, H, t, p, T, S) {
    var U = Math.min(W, H);
    var bw = W * 0.86, bh = H * 0.32;
    var cx = W * 0.5, cy = H * 0.40;
    var wob = Math.sin(t * 0.0022) * 0.9;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((-1.5 + wob * 0.3) * Math.PI / 180);
    ctx.translate(0, wob);
    /* bubble body + tail */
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
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.lineWidth = Math.max(3, U * 0.012);
    ctx.strokeStyle = "#111";
    ctx.lineJoin = "round";
    ctx.stroke();
    /* typed-in main word */
    var full = T.main.toUpperCase();
    var shown = clamp(Math.floor((p / 0.45) * (full.length + 1)), 0, full.length);
    var typed = full.slice(0, shown);
    var px = fitPx(ctx, full, PIXEL, U * 0.115 * S, bw * 0.88);
    setFont(ctx, PIXEL, px);
    ctx.fillStyle = "#111";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(typed, 0, -bh * 0.06);
    /* blinking block cursor after the typed text */
    if (Math.floor(t / 530) % 2 === 0) {
      var tw = ctx.measureText(typed).width;
      var charW = full.length ? ctx.measureText(full).width / full.length : px;
      ctx.fillRect(tw / 2 + charW * 0.18, -bh * 0.06 - px * 0.42, px * 0.62, px * 0.84);
    }
    ctx.restore();
    /* sparkle dots */
    var rng = mulberry32(42);
    ctx.fillStyle = "#fff";
    for (var i = 0; i < 7; i++) {
      var sx = rng() * W, sy = rng() * H * 0.9, ph = rng() * 6.28;
      if (Math.sin(t * 0.004 + ph) > 0.2) {
        var ss = U * 0.012 * (1 + 0.3 * Math.sin(t * 0.004 + ph));
        ctx.fillRect(sx - ss, sy - ss * 0.28, ss * 2, ss * 0.56);
        ctx.fillRect(sx - ss * 0.28, sy - ss, ss * 0.56, ss * 2);
      }
    }
    if (T.sub) drawText(ctx, T.sub.toUpperCase(), W * 0.5, H * 0.82, {
      font: VT, px: fitPx(ctx, T.sub.toUpperCase(), VT, U * 0.13 * S, W * 0.8),
      fill: "#ffffff", stroke: "#000", strokeRatio: 0.1
    });
  }
},
{
  id: "neon-typography", num: "03", name: "NEON TYPOGRAPHY",
  desc: "Pulsing purple glow, flickering colours, sweeping underline.",
  note: "Three neon signs that never flicker in sync — that is the point. The red underline sweeps under the last word on repeat.",
  slots: [
    { key: "main", label: "MAIN TEXT (PURPLE)", def: "TRY" },
    { key: "sub1", label: "GREEN TEXT", def: "Try" },
    { key: "sub2", label: "RED-ORANGE TEXT", def: "TRY AGAIN" }
  ],
  draw: function (ctx, W, H, t, p, T, S) {
    var U = Math.min(W, H);
    function flick(phase) {
      var a = 0.85 + 0.15 * Math.sin(t * 0.02 + phase);
      if (hash01(Math.floor(t / 90) + phase * 131) > 0.94) a *= 0.35;
      return a;
    }
    var pulse = 0.7 + 0.3 * Math.sin(t * 0.005);
    drawText(ctx, T.main, W * 0.29, H * 0.27, {
      font: DISPLAY, px: fitPx(ctx, T.main, DISPLAY, U * 0.25 * S, W * 0.55),
      fill: "#ffffff", stroke: "#b26bff", strokeRatio: 0.07,
      glow: "#a64dff", glowBlur: U * 0.05 * pulse, alpha: flick(0), tilt: -3
    });
    drawText(ctx, T.sub1, W * 0.19, H * 0.82, {
      font: DISPLAY, px: fitPx(ctx, T.sub1, DISPLAY, U * 0.14 * S, W * 0.38),
      fill: "#d8ffe2", stroke: "#0d7a33", strokeRatio: 0.08,
      glow: "#39ff6a", glowBlur: U * 0.035 * (0.7 + 0.3 * Math.sin(t * 0.005 + 2)), alpha: flick(2.1), tilt: -4
    });
    var sub2Px = fitPx(ctx, T.sub2, DISPLAY, U * 0.135 * S, W * 0.5);
    var sub2W = measureText(ctx, T.sub2, DISPLAY, sub2Px);
    var sub2X = W * 0.70, sub2Y = H * 0.80;
    drawText(ctx, T.sub2, sub2X, sub2Y, {
      font: DISPLAY, px: sub2Px,
      fill: "#ffe3d8", stroke: "#a12c08", strokeRatio: 0.08,
      glow: "#ff5a26", glowBlur: U * 0.035 * (0.7 + 0.3 * Math.sin(t * 0.005 + 4)), alpha: flick(4.2), tilt: 2
    });
    /* sweeping underline */
    var sweep = ((t % 1400) / 1400);
    ctx.save();
    ctx.shadowColor = "#ff3d1e";
    ctx.shadowBlur = U * 0.03;
    ctx.fillStyle = "#ff3d1e";
    var uw = sub2W * sweep, uh = Math.max(3, U * 0.014);
    var ux = sub2X - sub2W / 2, uy = sub2Y + sub2Px * 0.62;
    ctx.beginPath();
    ctx.roundRect(ux, uy, Math.max(uw, uh), uh, uh / 2);
    ctx.fill();
    ctx.restore();
  }
},
{
  id: "glitch", num: "04", name: "GLITCH",
  desc: "RGB split, slice shifts, jitter bursts, noise bars.",
  note: "The big word tears itself apart in bursts — channel split, sliced bands, the lot. Chaos is seeded, so the preview and the export glitch identically.",
  slots: [
    { key: "main", label: "MAIN TEXT", def: "TRY" },
    { key: "sub", label: "GREEN TEXT BELOW", def: "AGAIN AND AGAIN" }
  ],
  draw: function (ctx, W, H, t, p, T, S) {
    var U = Math.min(W, H);
    var px = fitPx(ctx, T.main, ANTON, U * 0.36 * S, W * 0.86);
    var layer = textLayer(T.main, { font: ANTON, px: px, fill: "#ffffff" });
    if (!layer) return;
    var burstSeed = Math.floor(t / 120);
    var bursting = hash01(burstSeed * 3.7) < 0.38;
    var jit = bursting ? (hash01(burstSeed * 9.1) - 0.5) * W * 0.03 : (hash01(Math.floor(t / 50)) - 0.5) * W * 0.004;
    var off = W * 0.008 * (bursting ? 2.6 : 1) * (0.7 + 0.3 * Math.sin(t * 0.03));
    var cx = W * 0.5 + jit, cy = H * 0.38;
    var x0 = cx - layer.w / 2, y0 = cy - layer.h / 2;
    var cyan = tintLayer(layer.canvas, "#00e5ff");
    var mag = tintLayer(layer.canvas, "#ff2d95");
    ctx.drawImage(cyan, x0 - off, y0);
    ctx.drawImage(mag, x0 + off, y0);
    ctx.drawImage(layer.canvas, x0, y0);
    /* slice bands */
    if (bursting) {
      for (var k = 0; k < 3; k++) {
        var bandH = layer.h * (0.08 + hash01(burstSeed + k * 17) * 0.12);
        var bandY = hash01(burstSeed * 1.3 + k * 29) * (layer.h - bandH);
        var shift = (hash01(burstSeed * 5.3 + k * 41) - 0.5) * W * 0.09;
        ctx.drawImage(layer.canvas, 0, bandY, layer.w, bandH, x0 + shift, y0 + bandY, layer.w, bandH);
      }
    }
    /* noise bars */
    var nb = hash01(Math.floor(t / 200) * 7.7);
    if (nb < 0.20) {
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = nb < 0.10 ? "#ffffff" : "#000000";
      ctx.fillRect(0, hash01(Math.floor(t / 200) * 3.1) * H, W, H * (0.008 + nb * 0.06));
      ctx.restore();
    }
    drawText(ctx, T.sub, W * 0.5 + (bursting ? (hash01(burstSeed * 4.3) - 0.5) * W * 0.012 : 0), H * 0.80, {
      font: ANTON, px: fitPx(ctx, T.sub, ANTON, U * 0.115 * S, W * 0.85),
      fill: "#3dff5e", stroke: "#000", strokeRatio: 0.1
    });
  }
},
{
  id: "comic-impact", num: "05", name: "COMIC IMPACT",
  desc: "A punch of type in a red blast frame, staggered landings.",
  note: "The main word punches in like a fist; the purple and blue words arrive late, the way a joke lands in panels.",
  slots: [
    { key: "main", label: "MAIN TEXT (IN THE BLAST)", def: "TRY!" },
    { key: "sub1", label: "PURPLE TEXT", def: "AGAIN" },
    { key: "sub2", label: "BLUE TEXT", def: "and again" }
  ],
  draw: function (ctx, W, H, t, p, T, S) {
    var U = Math.min(W, H);
    var cx = W * 0.36, cy = H * 0.35;
    var vib = 1 + 0.02 * Math.sin(t * 0.05);
    var punch = popScale(p, 0.03, 0.15);
    if (punch > 0) {
      /* radiating black/yellow rays */
      ctx.save();
      ctx.translate(cx, cy);
      for (var i = 0; i < 10; i++) {
        var ang = (i / 10) * Math.PI * 2 + 0.3;
        var r1 = U * 0.36 * vib, r2 = U * (0.44 + 0.03 * Math.sin(t * 0.04 + i)) * vib;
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
      drawBurst(ctx, cx, cy, U * 0.35 * vib, 13, 0.78, "#e8332a", "#000", Math.max(2, U * 0.014), Math.sin(t * 0.03) * 0.02, 0);
      ctx.restore();
      drawText(ctx, T.main, cx, cy, {
        font: DISPLAY, px: fitPx(ctx, T.main, DISPLAY, U * 0.21 * S, W * 0.5),
        fill: "#ffd21f", stroke: "#000", strokeRatio: 0.15, tilt: -3, scale: punch
      });
    }
    var s1 = popScale(p, 0.28, 0.14);
    if (s1 > 0) drawText(ctx, T.sub1, W * 0.68, H * 0.68, {
      font: DISPLAY, px: fitPx(ctx, T.sub1, DISPLAY, U * 0.175 * S, W * 0.55),
      fill: "#b45cff", stroke: "#000", strokeRatio: 0.14, tilt: 3, scale: s1
    });
    var s2 = popScale(p, 0.42, 0.14);
    if (s2 > 0) drawText(ctx, T.sub2, W * 0.70, H * 0.87, {
      font: BUNGEE, px: fitPx(ctx, T.sub2, BUNGEE, U * 0.105 * S, W * 0.5),
      fill: "#57b6ff", stroke: "#062a44", strokeRatio: 0.12, tilt: -2, scale: s2
    });
  }
},
{
  id: "arcade-neon", num: "06", name: "ARCADE NEON",
  desc: "Cyan neon, a pixel word that lights up letter by letter, twinkling stars.",
  note: "Insert coin. The orange pixel word lights up one letter at a time while the neon hums and the stars do their thing.",
  slots: [
    { key: "main", label: "MAIN TEXT (NEON)", def: "TRY" },
    { key: "sub", label: "PIXEL TEXT", def: "AGAIN" },
    { key: "sub2", label: "SMALL TEXT", def: "1UP" }
  ],
  draw: function (ctx, W, H, t, p, T, S) {
    var U = Math.min(W, H);
    var neonOn = hash01(Math.floor(t / 80) * 3.3) > 0.06 ? 1 : 0.35;
    drawText(ctx, T.main, W * 0.30, H * 0.28, {
      font: BUNGEE, px: fitPx(ctx, T.main, BUNGEE, U * 0.21 * S, W * 0.55),
      fill: "#d9fbff", stroke: "#19e3ff", strokeRatio: 0.09,
      glow: "#19e3ff", glowBlur: U * 0.045, alpha: neonOn, tilt: -3
    });
    /* pixel sub: dim full text, lit prefix */
    var sub = T.sub.toUpperCase();
    var px = fitPx(ctx, sub, PIXEL, U * 0.088 * S, W * 0.78);
    var lit = clamp(Math.floor(((t % 1700) / 1700) * (sub.length + 2)), 0, sub.length);
    drawText(ctx, sub, W * 0.5, H * 0.76, {
      font: PIXEL, px: px, fill: "#ff9f1c", alpha: 0.20
    });
    if (lit > 0) {
      var litText = sub.slice(0, lit);
      var fullW = measureText(ctx, sub, PIXEL, px);
      var litW = measureText(ctx, litText, PIXEL, px);
      drawText(ctx, litText, W * 0.5 - fullW / 2 + litW / 2, H * 0.76, {
        font: PIXEL, px: px, fill: "#ffb84d", glow: "#ff9f1c", glowBlur: U * 0.02
      });
    }
    drawText(ctx, T.sub2, W * 0.82, H * 0.15, {
      font: VT, px: fitPx(ctx, T.sub2, VT, U * 0.115 * S, W * 0.3),
      fill: "#bffcff", glow: "#19e3ff", glowBlur: U * 0.015, alpha: 0.95
    });
    /* pixel heart */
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
    /* twinkling pixel stars */
    var rng = mulberry32(7);
    for (var i = 0; i < 6; i++) {
      var sx2 = rng() * W, sy2 = rng() * H, ph = rng() * 6.28;
      var tw = 0.5 + 0.5 * Math.sin(t * 0.005 + ph);
      ctx.save();
      ctx.globalAlpha = 0.3 + 0.7 * tw;
      ctx.fillStyle = i % 2 ? "#ffe74c" : "#ffffff";
      var ss = U * 0.011 * (0.7 + tw * 0.6);
      ctx.fillRect(sx2 - ss * 2, sy2 - ss * 0.5, ss * 4, ss);
      ctx.fillRect(sx2 - ss * 0.5, sy2 - ss * 2, ss, ss * 4);
      ctx.restore();
    }
  }
},
{
  id: "doodle-chaos", num: "07", name: "DOODLE CHAOS",
  desc: "Hand-drawn words, popping symbols, irregular blinking.",
  note: "A notebook margin that got animated. Symbols pop in whenever they feel like it — seeded, so it is the same chaos every loop.",
  slots: [
    { key: "t1", label: "PURPLE TEXT", def: "Try" },
    { key: "t2", label: "GREEN TEXT", def: "TRY" },
    { key: "t3", label: "WHITE / RED TEXT", def: "TRY AGAIN" }
  ],
  draw: function (ctx, W, H, t, p, T, S) {
    var U = Math.min(W, H);
    function blink(i) {
      return hash01(Math.floor(t / 140) + i * 57) > 0.86 ? 0.2 : 1;
    }
    function wob(i) { return Math.sin(t * 0.003 + i * 1.7) * 2.2; }
    drawText(ctx, T.t1, W * 0.25, H * 0.28, {
      font: CAVEAT, px: fitPx(ctx, T.t1, CAVEAT, U * 0.24 * S, W * 0.45),
      fill: "#c77dff", stroke: "#3c1361", strokeRatio: 0.05, tilt: -5 + wob(0), alpha: blink(0)
    });
    drawText(ctx, T.t2, W * 0.76, H * 0.32, {
      font: CAVEAT, px: fitPx(ctx, T.t2, CAVEAT, U * 0.22 * S, W * 0.45),
      fill: "#2ed573", stroke: "#0a4d24", strokeRatio: 0.05, tilt: 4 + wob(1), alpha: blink(1)
    });
    var t3px = fitPx(ctx, T.t3, CAVEAT, U * 0.21 * S, W * 0.6);
    drawText(ctx, T.t3, W * 0.5, H * 0.78, {
      font: CAVEAT, px: t3px, fill: "#ffffff", stroke: "#ff4757", strokeRatio: 0.06,
      tilt: -2 + wob(2), alpha: blink(2)
    });
    /* squiggle underline under t3 */
    ctx.save();
    ctx.strokeStyle = "#ff4757";
    ctx.lineWidth = Math.max(2, U * 0.008);
    ctx.beginPath();
    var uw = measureText(ctx, T.t3, CAVEAT, t3px) * 0.95;
    for (var x = -uw / 2; x <= uw / 2; x += 6) {
      var yy = Math.sin((x / uw) * 9 + t * 0.004) * U * 0.008;
      if (x === -uw / 2) ctx.moveTo(W * 0.5 + x, H * 0.78 + t3px * 0.52 + yy);
      else ctx.lineTo(W * 0.5 + x, H * 0.78 + t3px * 0.52 + yy);
    }
    ctx.stroke();
    ctx.restore();
    /* doodle symbols popping in at seeded times */
    var rng = mulberry32(99);
    var palette = ["#ffd21f", "#ffffff", "#59d7ff", "#ff5da2"];
    for (var i = 0; i < 8; i++) {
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
      if (kind === 0) { /* @ */
        setFont(ctx, CAVEAT, sz * 1.5);
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("@", 0, 0);
      } else if (kind === 1) { /* star outline */
        ctx.beginPath();
        for (var k = 0; k < 10; k++) {
          var ang = -Math.PI / 2 + k * Math.PI / 5;
          var rad = k % 2 ? sz * 0.45 : sz;
          var vx = Math.cos(ang) * rad, vy = Math.sin(ang) * rad;
          if (k === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
        }
        ctx.closePath(); ctx.stroke();
      } else if (kind === 2) { /* squiggle */
        ctx.beginPath();
        for (var q = -sz; q <= sz; q += 4) {
          var qy = Math.sin(q / sz * 5 + i) * sz * 0.3;
          if (q === -sz) ctx.moveTo(q, qy); else ctx.lineTo(q, qy);
        }
        ctx.stroke();
      } else { /* arrow */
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
},
{
  id: "speed-motion", num: "08", name: "SPEED MOTION",
  desc: "Words rocket in with motion streaks, hold, and blast out.",
  note: "Everything arrives too fast and leaves the same way. Streaks and speed lines sell the velocity; the hold in the middle is where the joke reads.",
  slots: [
    { key: "main", label: "MAIN TEXT", def: "TRY" },
    { key: "sub1", label: "PINK TEXT", def: "AGAIN AND AGAIN" },
    { key: "sub2", label: "CYAN TEXT", def: "and again" }
  ],
  draw: function (ctx, W, H, t, p, T, S) {
    var U = Math.min(W, H);
    /* phase helper: returns {x off in px (fraction of W), moving 0..1, alpha} */
    function phase(delay, dir) {
      var q = p - delay;
      if (q < 0) return { off: dir * 1.2, moving: 1, alpha: 0 };
      if (q < 0.13) { var e = easeOutCubic(q / 0.13); return { off: dir * (1 - e) * 1.2, moving: 1 - e, alpha: 1 }; }
      if (q < 0.72) return { off: 0, moving: 0, alpha: 1 };
      if (q < 0.85) { var e2 = (q - 0.72) / 0.13; return { off: -dir * e2 * e2 * 1.2, moving: e2, alpha: 1 - e2 * 0.6 }; }
      return { off: -dir * 1.2, moving: 1, alpha: 0 };
    }
    function streakText(text, cx, cy, o, ph, dir) {
      if (ph.alpha <= 0) return;
      var x = cx + ph.off * W;
      if (ph.moving > 0.03) {
        /* trail copies behind the direction of travel */
        for (var k = 6; k >= 1; k--) {
          drawText(ctx, text, x + dir * k * W * 0.016 * ph.moving, cy,
            Object.assign({}, o, { alpha: 0.08 * ph.alpha }));
        }
      }
      drawText(ctx, text, x, cy, Object.assign({}, o, { alpha: ph.alpha }));
    }
    /* speed lines while anything moves */
    var anyMoving = Math.max(phase(0, 1).moving, phase(0.03, -1).moving, phase(0.06, 1).moving);
    if (anyMoving > 0.05) {
      var rng = mulberry32(5);
      ctx.save();
      ctx.strokeStyle = "#ffffff";
      ctx.lineCap = "round";
      for (var i = 0; i < 14; i++) {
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
    streakText(T.main, W * 0.42, H * 0.33, {
      font: ANTON, px: fitPx(ctx, T.main, ANTON, U * 0.27 * S, W * 0.7),
      fill: "#ffffff", stroke: "#000", strokeRatio: 0.1, skewX: -0.12, stretchX: 1.12
    }, phase(0, 1), 1);
    streakText(T.sub1, W * 0.55, H * 0.65, {
      font: ANTON, px: fitPx(ctx, T.sub1, ANTON, U * 0.125 * S, W * 0.75),
      fill: "#ff5da2", stroke: "#000", strokeRatio: 0.11, skewX: -0.12
    }, phase(0.03, -1), -1);
    streakText(T.sub2, W * 0.5, H * 0.84, {
      font: BUNGEE, px: fitPx(ctx, T.sub2, BUNGEE, U * 0.10 * S, W * 0.6),
      fill: "#4dd8ff", stroke: "#062a44", strokeRatio: 0.11, skewX: -0.08
    }, phase(0.06, 1), 1);
  }
},
{
  id: "maximum-chaos", num: "09", name: "MAXIMUM CHAOS",
  desc: "Everything at once: pulsing giants, flying shapes, unsynced blinking.",
  note: "Three loud words pulsing at three different rates while geometry rains in. If a meme can be too much, it is this one — that is the appeal.",
  slots: [
    { key: "main", label: "MAIN TEXT", def: "TRY" },
    { key: "sub1", label: "GREEN TEXT (TOP-RIGHT)", def: "TRY" },
    { key: "sub2", label: "BLUE TEXT (BOTTOM)", def: "TRY AGAIN" }
  ],
  draw: function (ctx, W, H, t, p, T, S) {
    var U = Math.min(W, H);
    /* flying geometric shapes */
    var rng = mulberry32(1234);
    var cols = ["#ffd21f", "#ff5da2", "#59d7ff", "#2eff5e", "#ff8c42", "#b45cff"];
    for (var i = 0; i < 10; i++) {
      var tx = rng() * W, ty = rng() * H;
      var sx = tx + (rng() - 0.5) * W * 1.6, sy = ty - H * (0.6 + rng() * 0.8);
      var delay = rng() * 0.3, kind = i % 4, col = cols[i % cols.length];
      var sz = U * (0.03 + rng() * 0.045);
      var rot = rng() * 6.28;
      var q = clamp((p - delay) / 0.35, 0, 1);
      if (q <= 0) continue;
      var e = easeOutCubic(q);
      var x = lerp(sx, tx, e), y = lerp(sy, ty, e) + (q >= 1 ? Math.sin(t * 0.003 + i * 2) * U * 0.008 : 0);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot + t * 0.0006 * (i % 2 ? 1 : -1));
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.9;
      if (kind === 0) { ctx.beginPath(); ctx.arc(0, 0, sz, 0, 6.29); ctx.fill(); }
      else if (kind === 1) { ctx.fillRect(-sz, -sz, sz * 2, sz * 2); }
      else if (kind === 2) {
        ctx.beginPath();
        ctx.moveTo(0, -sz); ctx.lineTo(sz, sz); ctx.lineTo(-sz, sz);
        ctx.closePath(); ctx.fill();
      } else {
        ctx.beginPath(); ctx.arc(0, 0, sz, 0, 6.29);
        ctx.lineWidth = sz * 0.55; ctx.strokeStyle = col; ctx.stroke();
      }
      ctx.restore();
    }
    function chaosBlink(i, rate) {
      return hash01(Math.floor(t / rate) + i * 31) > 0.88 ? 0.15 : 1;
    }
    var pulse1 = 1 + 0.06 * Math.sin(t * (6.28 / 700));
    drawText(ctx, T.main, W * 0.34, H * 0.36, {
      font: DISPLAY, px: fitPx(ctx, T.main, DISPLAY, U * 0.33 * S, W * 0.66),
      fill: "#ffd21f", stroke: "#8b2fe0", strokeRatio: 0.16, tilt: -3,
      scale: pulse1, alpha: chaosBlink(0, 170)
    });
    var pulse2 = 1 + 0.08 * Math.sin(t * (6.28 / 530) + 1);
    drawText(ctx, T.sub1, W * 0.83, H * 0.15, {
      font: DISPLAY, px: fitPx(ctx, T.sub1, DISPLAY, U * 0.145 * S, W * 0.34),
      fill: "#2eff5e", stroke: "#000", strokeRatio: 0.14, tilt: 4,
      scale: pulse2, alpha: chaosBlink(1, 140)
    });
    var pulse3 = 1 + 0.07 * Math.sin(t * (6.28 / 610) + 2);
    drawText(ctx, T.sub2, W * 0.5, H * 0.85, {
      font: DISPLAY, px: fitPx(ctx, T.sub2, DISPLAY, U * 0.155 * S, W * 0.6),
      fill: "#3d8bff", stroke: "#000", strokeRatio: 0.14, tilt: -2,
      scale: pulse3, alpha: chaosBlink(2, 190)
    });
  }
}
];

var PACK_BY_ID = {};
PACKS.forEach(function (pk) { PACK_BY_ID[pk.id] = pk; });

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

/* ---------------- Scene renderer ----------------
 * Draws the base frame for time t plus the active effect. Used by both
 * the live preview and the exporter, so they can never drift apart. */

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
  var p = state.loopMs ? (tMs % state.loopMs) / state.loopMs : 0;
  if (state.mode === "packs") {
    var pk = PACK_BY_ID[state.packId];
    var texts = {};
    pk.slots.forEach(function (s) {
      var v = state.packTexts[state.packId] && state.packTexts[state.packId][s.key];
      texts[s.key] = (v === undefined ? s.def : v).toString().slice(0, 42);
    });
    ctx.save();
    if (dims.topBar) ctx.translate(0, dims.topBar);
    pk.draw(ctx, state.width, state.height, tMs % state.loopMs, p, texts, state.packSizePct / 100);
    ctx.restore();
  } else if (state.mode === "free") {
    if (showSelection) state.stickerRects = [];
    ctx.save();
    if (dims.topBar) ctx.translate(0, dims.topBar);
    state.stickers.forEach(function (st, i) {
      drawSticker(ctx, state.width, state.height, tMs % state.loopMs, st, !!showSelection, i);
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
  try {
    if (looksLikeGif(buf, file)) {
      var frames = await extractGif(buf);
      state.kind = "gif";
      state.frames = frames;
      state.stillImg = null;
      state.width = frames[0].imageData.width;
      state.height = frames[0].imageData.height;
      state.hasTransparency = detectTransparency(frames);
      state.loopMs = frames.reduce(function (a, f) { return a + f.delayMs; }, 0);
      fileInfo.textContent = file.name + " — " + state.width + "×" + state.height + " · " +
        frames.length + (frames.length === 1 ? " frame" : " frames") + " · " +
        fmtDur(state.loopMs) + " loop · " + fmtSize(state.fileSize);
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
      fileInfo.textContent = file.name + " — " + state.width + "×" + state.height +
        " · still image · " + fmtSize(state.fileSize) +
        (scale < 1 ? " (scaled down from " + img.naturalWidth + "×" + img.naturalHeight + ")" : "");
    } else {
      fileInfo.hidden = true;
      showError("That file is not a GIF or an image this browser can read. For video, Video to GIF is up top — make the GIF first, then bring it here.");
      return;
    }
    state.resultBlob = null;
    if (state.resultUrl) { URL.revokeObjectURL(state.resultUrl); state.resultUrl = ""; }
    resultWrap.hidden = true;
    sendStatus.textContent = "";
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
  dragHint.hidden = state.mode !== "free" || !state.stickers.length;
}

function previewTick(now) {
  requestAnimationFrame(previewTick);
  if (!state.width || workspace.hidden || state.busy) return;
  syncCanvasSize();
  var t = now - state.playStart;
  renderScene(previewCtx, previewCanvas.width, previewCanvas.height, t, true);
}
requestAnimationFrame(previewTick);

/* ---------------- Drag stickers on the preview ---------------- */

var dragState = null;
function canvasPos(e) {
  var r = previewCanvas.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) / r.width * previewCanvas.width,
    y: (e.clientY - r.top) / r.height * previewCanvas.height
  };
}
previewCanvas.addEventListener("pointerdown", function (e) {
  if (state.mode !== "free" || !state.stickers.length || state.busy) return;
  var pos = canvasPos(e);
  var dims = outputDims();
  var lx = pos.x, ly = pos.y - dims.topBar;
  for (var i = state.stickers.length - 1; i >= 0; i--) {
    var r = state.stickerRects[i];
    if (r && lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h) {
      state.selSticker = i;
      dragState = {
        i: i,
        dx: lx / state.width - state.stickers[i].x,
        dy: ly / state.height - state.stickers[i].y
      };
      previewCanvas.setPointerCapture(e.pointerId);
      renderStickerList();
      e.preventDefault();
      return;
    }
  }
});
previewCanvas.addEventListener("pointermove", function (e) {
  if (!dragState) return;
  var pos = canvasPos(e);
  var dims = outputDims();
  var st = state.stickers[dragState.i];
  st.x = clamp((pos.x) / state.width - dragState.dx, -0.1, 1.1);
  st.y = clamp((pos.y - dims.topBar) / state.height - dragState.dy, -0.1, 1.1);
});
["pointerup", "pointercancel"].forEach(function (ev) {
  previewCanvas.addEventListener(ev, function () { dragState = null; });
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

/* ---------------- Pack grid + slot inputs ---------------- */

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
  buildSlotInputs();
  state.playStart = performance.now();
}

function packText(id, key, def) {
  if (!state.packTexts[id]) state.packTexts[id] = {};
  if (state.packTexts[id][key] === undefined) state.packTexts[id][key] = def;
  return state.packTexts[id][key];
}

function buildSlotInputs() {
  var pk = PACK_BY_ID[state.packId];
  packSlots.innerHTML = "";
  pk.slots.forEach(function (slot) {
    var row = document.createElement("div");
    row.className = "mm-row";
    var label = document.createElement("label");
    label.className = "mm-field mm-grow";
    label.textContent = slot.label;
    var input = document.createElement("input");
    input.type = "text";
    input.className = "mm-text";
    input.maxLength = 42;
    input.value = packText(pk.id, slot.key, slot.def);
    input.addEventListener("input", function () {
      if (!state.packTexts[pk.id]) state.packTexts[pk.id] = {};
      state.packTexts[pk.id][slot.key] = input.value;
    });
    label.appendChild(input);
    row.appendChild(label);
    packSlots.appendChild(row);
  });
  packNote.textContent = pk.note;
}
packSize.addEventListener("input", function () {
  state.packSizePct = Number(packSize.value) || 100;
  packSizeVal.textContent = state.packSizePct + "%";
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
  if (state.mode === "packs") return "-" + state.packId;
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
    if (i % 2 === 1) await yieldToUI();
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
function handoffPut(blob, name) {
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
          "snipgif-incoming"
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
PACKS.forEach(function (pk) {
  state.packTexts[pk.id] = {};
  pk.slots.forEach(function (s) { state.packTexts[pk.id][s.key] = s.def; });
});
buildSlotInputs();
renderStickerList();
ensureFonts();
