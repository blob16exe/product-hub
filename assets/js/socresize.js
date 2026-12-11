/* Social Image Resizer — 100% in the browser.
 * One image in, one platform-sized image out. COVER fills the frame
 * and crops the edges around a focal point you drag; FIT keeps the
 * whole photo and pads the rest with a colour you pick. Export is
 * PNG, JPG or WebP via canvas.toBlob — no uploads, no server. */
"use strict";

var dropzone = document.getElementById("sr-drop");
var fileInput = document.getElementById("sr-file-input");
var fileInfo = document.getElementById("sr-fileinfo");
var errorBox = document.getElementById("sr-error");
var workspace = document.getElementById("sr-workspace");
var beforeLabel = document.getElementById("sr-before-label");
var beforeImg = document.getElementById("sr-before-img");
var afterLabel = document.getElementById("sr-after-label");
var canvas = document.getElementById("sr-canvas");
var ctx = canvas.getContext("2d");
var resultLine = document.getElementById("sr-result");
var downloadBtn = document.getElementById("sr-download");
var cropRow = document.getElementById("sr-crop-row");
var padRow = document.getElementById("sr-pad-row");
var cropX = document.getElementById("sr-crop-x");
var cropY = document.getElementById("sr-crop-y");
var padColorInput = document.getElementById("sr-pad-color");
var qualityWrap = document.getElementById("sr-quality-wrap");
var qualitySlider = document.getElementById("sr-quality");
var qualityVal = document.getElementById("sr-quality-val");

var state = {
  fileName: "",
  baseName: "image",
  fileSize: 0,
  fileUrl: "",
  img: null,             // loaded HTMLImageElement
  iw: 0,
  ih: 0,
  tw: 1200,
  th: 630,
  presetLabel: "OG / FACEBOOK",
  mode: "cover",         // "cover" | "fit"
  fx: 0.5,               // crop focal point, 0..1
  fy: 0.5,
  padColor: "#0a0a10",
  fmt: "png",            // "png" | "jpeg" | "webp"
  quality: 0.9,
  resultBlob: null,
  resultUrl: "",
  resultName: "",
  resultExt: "png",
  exportSeq: 0           // guards stale toBlob callbacks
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

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

/* ---------------- File loading ---------------- */

dropzone.addEventListener("click", function () { fileInput.click(); });
dropzone.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
});
["dragenter", "dragover"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add("sr-dragging"); });
});
["dragleave", "drop"].forEach(function (ev) {
  dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.remove("sr-dragging"); });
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
  if (!/^image\//.test(file.type || "") && !/\.(png|jpe?g|webp|gif)$/i.test(file.name || "")) {
    showError("That does not look like an image. This tool takes one PNG, JPG, WebP or still GIF.");
    return;
  }
  state.fileName = file.name;
  state.baseName = (file.name.replace(/\.[^.]+$/, "") || "image").replace(/[^a-z0-9-_]+/gi, "-");
  state.fileSize = file.size;
  fileInfo.hidden = false;
  fileInfo.textContent = file.name + " — loading...";
  workspace.hidden = true;
  var url = URL.createObjectURL(file);
  var img = new Image();
  img.onload = function () {
    if (!img.naturalWidth || !img.naturalHeight) {
      URL.revokeObjectURL(url);
      fileInfo.hidden = true;
      showError("That image could not be read in this browser.");
      return;
    }
    state.img = img;
    state.iw = img.naturalWidth;
    state.ih = img.naturalHeight;
    if (state.fileUrl) URL.revokeObjectURL(state.fileUrl);
    state.fileUrl = url;
    beforeImg.src = url;
    beforeLabel.textContent = "BEFORE — " + state.iw + "×" + state.ih + " · " + fmtSize(state.fileSize);
    fileInfo.textContent = file.name + " — " + state.iw + "×" + state.ih + " · " + fmtSize(state.fileSize);
    workspace.hidden = false;
    render();
  };
  img.onerror = function () {
    URL.revokeObjectURL(url);
    fileInfo.hidden = true;
    showError("That image could not be read in this browser — it may be damaged or in a format this browser cannot decode.");
  };
  img.src = url;
}

/* ---------------- Rendering ---------------- */

function render() {
  if (!state.img) return;
  canvas.width = state.tw;
  canvas.height = state.th;
  var iw = state.iw, ih = state.ih, tw = state.tw, th = state.th;
  if (state.mode === "cover") {
    var scale = Math.max(tw / iw, th / ih);
    var sw = tw / scale, sh = th / scale;
    var sx = (iw - sw) * state.fx;
    var sy = (ih - sh) * state.fy;
    ctx.drawImage(state.img, sx, sy, sw, sh, 0, 0, tw, th);
  } else {
    ctx.fillStyle = state.padColor;
    ctx.fillRect(0, 0, tw, th);
    var s2 = Math.min(tw / iw, th / ih);
    var dw = iw * s2, dh = ih * s2;
    ctx.drawImage(state.img, (tw - dw) / 2, (th - dh) / 2, dw, dh);
  }
  afterLabel.textContent = "AFTER — " + state.presetLabel + " · " + tw + "×" + th +
    (state.mode === "cover" ? " · COVER" : " · FIT");
  updateExport();
}

function updateExport() {
  if (!state.img) return;
  var seq = ++state.exportSeq;
  var type = state.fmt === "png" ? "image/png" : state.fmt === "jpeg" ? "image/jpeg" : "image/webp";
  var ext = state.fmt === "png" ? "png" : state.fmt === "jpeg" ? "jpg" : "webp";
  var q = state.fmt === "png" ? undefined : state.quality;
  resultLine.textContent = state.tw + "×" + state.th + " · " + ext.toUpperCase() + " · exporting...";
  canvas.toBlob(function (blob) {
    if (seq !== state.exportSeq || !blob) return;
    if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
    state.resultBlob = blob;
    state.resultUrl = URL.createObjectURL(blob);
    state.resultExt = ext;
    state.resultName = state.baseName + "-" + state.tw + "x" + state.th + "." + ext;
    resultLine.textContent = state.tw + "×" + state.th + " · " + ext.toUpperCase() +
      (state.fmt !== "png" ? " · QUALITY " + Math.round(state.quality * 100) + "%" : "") +
      " · " + fmtSize(blob.size);
    downloadBtn.textContent = "DOWNLOAD " + ext.toUpperCase() + " — " + state.tw + "×" + state.th;
  }, type, q);
}

/* ---------------- Controls ---------------- */

function wireChips(selector, fn) {
  var chips = Array.prototype.slice.call(document.querySelectorAll(selector));
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      chips.forEach(function (c) {
        c.classList.toggle("sr-chip-on", c === chip);
        c.setAttribute("aria-checked", String(c === chip));
      });
      fn(chip);
    });
  });
}

wireChips(".sr-preset", function (chip) {
  if (chip.classList.contains("sr-custom-chip")) {
    customRow.hidden = false;
    applyCustomSize();
    return;
  }
  customRow.hidden = true;
  state.tw = parseInt(chip.getAttribute("data-w"), 10);
  state.th = parseInt(chip.getAttribute("data-h"), 10);
  state.presetLabel = (chip.textContent || "").split("·")[0].trim();
  render();
});

var customRow = document.getElementById("sr-custom-row");
var customW = document.getElementById("sr-custom-w");
var customH = document.getElementById("sr-custom-h");
function clampSide(v, fallback) {
  v = parseInt(v, 10);
  if (!v || v < 16) return fallback;
  return Math.min(8000, v);
}
function applyCustomSize() {
  state.tw = clampSide(customW.value, state.tw);
  state.th = clampSide(customH.value, state.th);
  customW.value = String(state.tw);
  customH.value = String(state.th);
  state.presetLabel = "CUSTOM";
  render();
}
customW.addEventListener("change", applyCustomSize);
customH.addEventListener("change", applyCustomSize);

wireChips(".sr-mode", function (chip) {
  state.mode = chip.getAttribute("data-mode");
  cropRow.hidden = state.mode !== "cover";
  padRow.hidden = state.mode !== "fit";
  render();
});

wireChips(".sr-fmt", function (chip) {
  state.fmt = chip.getAttribute("data-fmt");
  qualityWrap.hidden = state.fmt === "png";
  updateExport();
});

cropX.addEventListener("input", function () {
  state.fx = Number(cropX.value) / 100;
  render();
});
cropY.addEventListener("input", function () {
  state.fy = Number(cropY.value) / 100;
  render();
});

qualitySlider.addEventListener("input", function () {
  state.quality = Number(qualitySlider.value) / 100;
  qualityVal.textContent = qualitySlider.value + "%";
  updateExport();
});

var swatches = Array.prototype.slice.call(document.querySelectorAll(".sr-swatch"));
swatches.forEach(function (sw) {
  sw.addEventListener("click", function () {
    state.padColor = sw.getAttribute("data-color");
    padColorInput.value = state.padColor;
    swatches.forEach(function (s) { s.classList.toggle("sr-swatch-on", s === sw); });
    render();
  });
});
padColorInput.addEventListener("input", function () {
  state.padColor = padColorInput.value;
  swatches.forEach(function (s) {
    s.classList.toggle("sr-swatch-on", s.getAttribute("data-color").toLowerCase() === state.padColor.toLowerCase());
  });
  render();
});

/* Drag the preview to move the crop focal point: the point under the
 * cursor becomes the centre of the kept region. */
var dragging = false;
function focalFromEvent(e) {
  var rect = canvas.getBoundingClientRect();
  state.fx = clamp01((e.clientX - rect.left) / rect.width);
  state.fy = clamp01((e.clientY - rect.top) / rect.height);
  cropX.value = String(Math.round(state.fx * 100));
  cropY.value = String(Math.round(state.fy * 100));
  render();
}
canvas.addEventListener("pointerdown", function (e) {
  if (state.mode !== "cover" || !state.img) return;
  dragging = true;
  canvas.setPointerCapture(e.pointerId);
  focalFromEvent(e);
});
canvas.addEventListener("pointermove", function (e) {
  if (!dragging) return;
  focalFromEvent(e);
});
["pointerup", "pointercancel"].forEach(function (ev) {
  canvas.addEventListener(ev, function () { dragging = false; });
});

/* ---------------- Download ---------------- */

downloadBtn.addEventListener("click", function () {
  if (!state.resultUrl) return;
  var a = document.createElement("a");
  a.href = state.resultUrl;
  a.download = state.resultName || ("image." + state.resultExt);
  document.body.appendChild(a);
  a.click();
  a.remove();
});
