/* Blob hub — generic handoff receiver.
 * Include with data-key (IndexedDB "blob-tools"/"handoff" key, e.g.
 * "gif-tools-incoming") and data-input (id of this page's file
 * input). If a fresh entry (under 10 minutes old) is waiting, it is
 * cleared and fed into the input exactly like a browse pick, so the
 * tool's own change handler does the rest. Best-effort: any failure
 * is silent and changes nothing else. */
(function () {
  "use strict";
  var s = document.currentScript;
  if (!s) return;
  var KEY = s.getAttribute("data-key");
  var INPUT_ID = s.getAttribute("data-input");
  if (!KEY || !INPUT_ID) return;
  function run() {
    var input = document.getElementById(INPUT_ID);
    if (!input) return;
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
        var getReq = store.get(KEY);
        getReq.onsuccess = function () {
          var entry = getReq.result;
          store.delete(KEY);
          tx.oncomplete = function () { db.close(); };
          if (!entry || !entry.blob || !entry.ts) return;
          if (Date.now() - entry.ts > 10 * 60 * 1000) return;
          var file = new File([entry.blob], entry.name || "routed-file", {
            type: entry.blob.type || ""
          });
          try {
            var dt = new DataTransfer();
            dt.items.add(file);
            input.files = dt.files;
            input.dispatchEvent(new Event("change", { bubbles: true }));
          } catch (e) { /* older browser: leave the page untouched */ }
        };
        getReq.onerror = function () { try { db.close(); } catch (e) {} };
      };
    } catch (e) { /* handoff is best-effort */ }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run);
  } else {
    run();
  }
})();
