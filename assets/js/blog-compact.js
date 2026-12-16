/* BLOG COMPACT PATTERN (2026-12-16) — accordion helpers. No dependencies.
   Optional buttons (place above the accordions):
     <div class="acc-tools">
       <button type="button" data-acc-expand-all>MỞ HẾT</button>
       <button type="button" data-acc-collapse-all>ĐÓNG HẾT</button>
     </div>
   Deep link: #<id> on a <details class="acc" id="..."> opens it on load. */
(function () {
  document.querySelectorAll("[data-acc-expand-all]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll("details.acc").forEach(function (d) { d.open = true; });
    });
  });
  document.querySelectorAll("[data-acc-collapse-all]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll("details.acc").forEach(function (d) { d.open = false; });
    });
  });
  if (window.location.hash) {
    var t = document.getElementById(window.location.hash.slice(1));
    if (t && t.tagName === "DETAILS") t.open = true;
  }
})();
