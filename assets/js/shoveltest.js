/* The Shovel Test — inverted checklist logic.
 * Same engine shape as assets/js/checklist.js (score /100, progress bar,
 * verdict by band, Reset + Copy score, localStorage), but scoring runs
 * the other way: every red flag you tick SUBTRACTS 10 points.
 * Config lives on [data-checklist]:
 * data-storage-key (localStorage key), data-title,
 * data-verdict-90 / -50 / -0.
 * Boxes live in [data-checklist-boxes]; score/progress/verdict
 * elements are .ck-score-num / .ck-count / .ck-fill / .ck-verdict.
 * Buttons: .ck-reset, .ck-copy.
 */
(function () {
  var root = document.querySelector("[data-checklist]");
  if (!root) return;
  var boxes = Array.prototype.slice.call(
    document.querySelectorAll("[data-checklist-boxes] input[type=\"checkbox\"]")
  );
  var scoreNum = document.querySelector(".ck-score-num");
  var countEl = document.querySelector(".ck-count");
  var fillEl = document.querySelector(".ck-fill");
  var verdictEl = document.querySelector(".ck-verdict");
  var resetBtn = document.querySelector(".ck-reset");
  var copyBtn = document.querySelector(".ck-copy");
  var key = root.getAttribute("data-storage-key") || "blob-shovel-test";
  var title = root.getAttribute("data-title") || "The Shovel Test";
  var verdicts = {
    90: root.getAttribute("data-verdict-90") || "",
    50: root.getAttribute("data-verdict-50") || "",
    0: root.getAttribute("data-verdict-0") || ""
  };
  var COLORS = { 90: "#34c759", 50: "#ffd60a", 0: "#ff3b30" };

  function bandFor(score) {
    if (score >= 90) return 90;
    if (score >= 50) return 50;
    return 0;
  }

  function save() {
    try {
      localStorage.setItem(key, JSON.stringify(boxes.map(function (b) { return !!b.checked; })));
    } catch (e) { /* private mode: score just won't persist */ }
  }

  function load() {
    var raw = null;
    try { raw = localStorage.getItem(key); } catch (e) { raw = null; }
    if (!raw) return;
    try {
      var arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        boxes.forEach(function (b, i) { if (i < arr.length) b.checked = !!arr[i]; });
      }
    } catch (e) { /* corrupt saved state: start fresh */ }
  }

  function update() {
    var n = 0;
    boxes.forEach(function (b) {
      if (b.checked) n++;
      var row = b.closest(".ck-row");
      if (row) row.classList.toggle("done", b.checked);
    });
    var score = 100 - n * 10;
    var band = bandFor(score);
    if (scoreNum) {
      scoreNum.textContent = String(score);
      scoreNum.style.color = COLORS[band];
    }
    if (countEl) countEl.textContent = n + " of " + boxes.length + " red flags ticked";
    if (fillEl) {
      fillEl.style.width = score + "%";
      fillEl.style.background = COLORS[band];
    }
    if (verdictEl) verdictEl.textContent = verdicts[band];
  }

  function copyText() {
    var n = 0;
    boxes.forEach(function (b) { if (b.checked) n++; });
    var score = 100 - n * 10;
    return "My " + title + " score: " + score + " / 100 — " + verdicts[bandFor(score)];
  }

  function fallbackCopy(text, done) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    done(ok);
  }

  load();
  boxes.forEach(function (b) {
    b.addEventListener("change", function () { save(); update(); });
  });
  if (resetBtn) {
    resetBtn.addEventListener("click", function () {
      boxes.forEach(function (b) { b.checked = false; });
      save();
      update();
    });
  }
  if (copyBtn) {
    copyBtn.addEventListener("click", function () {
      var text = copyText();
      var label = copyBtn.textContent;
      var flash = function (ok) {
        copyBtn.textContent = ok ? "Copied!" : "Copy failed — select the score above";
        setTimeout(function () { copyBtn.textContent = label; }, 2000);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { flash(true); }, function () { fallbackCopy(text, flash); });
      } else {
        fallbackCopy(text, flash);
      }
    });
  }
  update();
})();
