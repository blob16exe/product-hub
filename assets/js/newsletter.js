/* Blob hub — newsletter capture (GEO upgrade, 2026-12-07).
 * No list provider is wired up yet, so this stores the address in the
 * reader's own browser (localStorage "blob-newsletter") and says so
 * plainly. When Minh picks a provider, point this form at it. */
(function () {
  "use strict";
  function onSubmit(ev) {
    ev.preventDefault();
    var form = ev.currentTarget;
    var input = form.querySelector('input[type="email"]');
    var note = form.parentElement.querySelector(".geo-email-note");
    var email = (input.value || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (note) { note.hidden = false; note.textContent = "That email does not look right — check it and try again."; }
      input.focus();
      return;
    }
    try {
      var list = JSON.parse(localStorage.getItem("blob-newsletter") || "[]");
      if (list.indexOf(email) === -1) list.push(email);
      localStorage.setItem("blob-newsletter", JSON.stringify(list));
    } catch (e) { /* storage blocked: still confirm, nothing is kept */ }
    if (note) { note.hidden = false; note.textContent = "Saved on this device. The real list opens soon — nothing leaves your browser until then."; }
    form.querySelector("button").disabled = true;
    input.disabled = true;
  }
  document.addEventListener("DOMContentLoaded", function () {
    var forms = document.querySelectorAll("[data-newsletter-form]");
    for (var i = 0; i < forms.length; i++) forms[i].addEventListener("submit", onSubmit);
  });
})();
