/* Blob hub — shared frame behavior (search, recents, navigation).
 * Loaded on the framed pages (homepage, SnipGIF, Blog). Provides:
 *  - sidebar search (Ctrl K focus, static index of tools + posts)
 *  - favorites (localStorage "blob-favorites") via [data-fav-toggle] stars
 *    and [data-fav-list] containers
 *  - recent files (localStorage "blob-recents") via [data-recent-list];
 *    files are recorded when they enter the SnipGIF queue (drop / browse)
 *    and when they are routed from the homepage Universal Drop
 *  - the homepage Universal Drop routing panel (IndexedDB handoff, the
 *    same "blob-tools" / "handoff" / "snipgif-incoming" mechanism the
 *    Video to GIF page already uses)
 * Everything is best-effort: any storage failure leaves the page untouched. */
(function () {
  "use strict";

  var TOOLS = [
    { slug: "snipgif", name: "SnipGIF", url: "/snipgif/", color: "#2ee06f", pill: "GIF", keys: "background remover gif image video cutout transparent sticker" },
    { slug: "whisper-transcribe", name: "Whisper Transcribe", url: "/whisper-transcribe/", color: "#57c7ff", pill: "STT", keys: "whisper transcribe speech to text subtitles srt vtt audio vietnamese english dictation" },
    { slug: "text-to-diagram", name: "Text-to-Diagram", url: "/text-to-diagram/", color: "#4fe3a5", pill: "MAP", keys: "text to diagram mind map outline paste long text flowchart process table notes study vietnamese" },
    { slug: "video-to-gif", name: "Video to GIF", url: "/video-to-gif/", color: "#f0b35e", pill: "MP4", keys: "convert video mp4 webm to gif trim clip" },
    { slug: "gif-tools", name: "GIF Tools", url: "/gif-tools/", color: "#4fe3a5", pill: "4-in-1", keys: "resize speed reverse boomerang compress gif smaller discord telegram" },
    { slug: "gif-frame-extractor", name: "GIF Frame Extractor", url: "/gif-frame-extractor/", color: "#57c7e3", pill: "PNG", keys: "gif frame extractor extract frames from gif split gif into frames png jpg zip storyboard" },
    { slug: "video-frame-grabber", name: "Video Frame Grabber", url: "/video-frame-grabber/", color: "#ff8f6b", pill: "PNG", keys: "video frame grabber capture frame from video grab still screenshot thumbnail sharpest best frames" },
    { slug: "meme-maker", name: "Meme Maker", url: "/meme-maker/", color: "#ff9ec7", pill: "9 FX", keys: "meme caption text effect gif image sticker glitch neon comic" },
    { slug: "thumbnail-checker", name: "Thumbnail Checker", url: "/thumbnail-checker/", color: "#8a9bf5", pill: "YT", keys: "youtube thumbnail preview checker title sizes" },
    { slug: "images-to-gif", name: "Images to GIF", url: "/images-to-gif/", color: "#c8e86b", pill: "GIF", keys: "images to gif slideshow photos pictures png jpg webp make gif from images photo gif maker" },
    { slug: "screen-recorder", name: "Screen Recorder", url: "/screen-recorder/", color: "#ff5d5d", pill: "REC", keys: "screen recorder record screen capture video webm browser recording screencast demo" },
    { slug: "gif-to-mp4", name: "GIF to MP4 / WebM", url: "/gif-to-mp4/", color: "#b78cff", pill: "MP4", keys: "gif to mp4 webm converter convert gif video discord telegram" },
    { slug: "social-image-resizer", name: "Social Image Resizer", url: "/social-image-resizer/", color: "#ffd166", pill: "OG", keys: "social image resizer resize image og twitter instagram linkedin facebook crop" },
    { slug: "favicon-generator", name: "Favicon Generator", url: "/favicon-generator/", color: "#5eead4", pill: "ICO", keys: "favicon generator icon ico apple touch png website" },
    { slug: "og-preview-checker", name: "OG Preview Checker", url: "/og-preview-checker/", color: "#fda4af", pill: "OG", keys: "og preview checker open graph twitter card facebook linkedin social preview meta tags" },
    { slug: "discord-emoji-maker", name: "Discord Emoji Maker", url: "/discord-emoji-maker/", color: "#5865f2", pill: "DE", keys: "discord emoji maker sticker 128 256 kib animated" },
    { slug: "telegram-sticker-maker", name: "Telegram Sticker Maker", url: "/telegram-sticker-maker/", color: "#2aabee", pill: "TG", keys: "telegram sticker maker 512 webp webm animated pack" },
    { slug: "whatsapp-sticker-maker", name: "WhatsApp Sticker Maker", url: "/whatsapp-sticker-maker/", color: "#25d366", pill: "WA", keys: "whatsapp sticker maker 512 webp 100 kb animated pack" },
    { slug: "gif-background-remover-for-discord", name: "GIF Background Remover for Discord", url: "/gif-background-remover-for-discord/", color: "#2ee06f", pill: "GD", keys: "gif background remover discord sticker transparent" },
    { slug: "compress-gif-for-discord", name: "Compress GIF for Discord", url: "/compress-gif-for-discord/", color: "#f0b35e", pill: "20", keys: "compress gif discord smaller 20 mb upload limit" },
    { slug: "video-to-gif-for-discord", name: "Video to GIF for Discord", url: "/video-to-gif-for-discord/", color: "#5865f2", pill: "VD", keys: "video to gif discord trim convert clip" },
    { slug: "remove-bg-alternative", name: "remove.bg Alternative", url: "/remove-bg-alternative/", color: "#2ee06f", pill: "ALT", keys: "remove.bg alternative free background remover no upload" },
    { slug: "screenshot-shrinker", name: "Screenshot Shrinker", url: "/screenshot-shrinker/", color: "#a3e635", pill: "SS", keys: "screenshot shrinker tokens claude gpt resize crop paste image smaller ai" },
    { slug: "gif-to-webp", name: "GIF to WebP", url: "/gif-to-webp/", color: "#2ee06f", pill: "W", keys: "gif to webp animated whatsapp sticker converter convert gif sticker 512" },
    { slug: "desktop-lockdown-checklist", name: "Desktop Lockdown Checklist", url: "/desktop-lockdown-checklist/", color: "#2ee06f", pill: "CK", keys: "desktop lockdown checklist agent mouse session security score 100" },
    { slug: "agent-key-lockdown-checklist", name: "Agent Key Lockdown Checklist", url: "/agent-key-lockdown-checklist/", color: "#f0b35e", pill: "CK", keys: "agent key lockdown checklist login tokens vite ssh security score 100" },
    { slug: "app-escape-checklist", name: "App Escape Checklist", url: "/app-escape-checklist/", color: "#5eead4", pill: "CK", keys: "app escape checklist platform shutdown export rocket anything score 100" },
    { slug: "shovel-test", name: "The Shovel Test", url: "/shovel-test/", color: "#ffd60a", pill: "10", keys: "shovel test guru dream get rich course scam red flags score 100" },
    { slug: "sandbox-safety-checklist", name: "Sandbox Safety Checklist", url: "/sandbox-safety-checklist/", color: "#ff3b30", pill: "CK", keys: "sandbox safety checklist mistral vibe agent keys repo github score 100" },
    { slug: "repo-hygiene-checklist", name: "Repo Hygiene Checklist", url: "/repo-hygiene-checklist/", color: "#ffd60a", pill: "CK", keys: "repo hygiene checklist git status env secrets codex score 100" },
  ];
  var POSTS = [
    { title: "How Long Can Your Agent Remember? Memory Files vs RAG for a Personal Agent", url: "/blog/agent-memory-files-vs-rag/", keys: "agent memory rag context files long term recall" },
    { title: "Your AI Agent Can Hide Its Actions. Here's How to Lock It Down Before It Touches Your Files, Messages, or Money.", url: "/blog/ai-agent-hide-actions-lockdown/", keys: "agent hide actions lockdown security permissions audit" },
    { title: "AI Agents for Solo Builders: The Whole Picture", url: "/blog/ai-agents-solo-guide/", keys: "ai agents solo builder guide vibe coding automation" },
    { title: "AI Gets Easy Questions Wrong: 5 Documented Cases", url: "/blog/ai-gets-easy-questions-wrong/", keys: "ai mistakes wrong easy questions errors documented" },
    { title: "AI Made Building Cheap. It Didn't Make Distribution Cheap.", url: "/blog/ai-made-building-cheap-not-distribution/", keys: "distribution building cheap product users marketing" },
    { title: "AI Made Building Free. The Money Moved.", url: "/blog/ai-made-building-free-the-money-moved/", keys: "ai building free money moved vibe coding" },
    { title: "Your Agent Broke It. You Pay. For Five Years.", url: "/blog/claim-act-ai-agent-liability/", keys: "ai agent liability claim act law pay damages" },
    { title: "Claude Ship Just Removed Humans From Code Review. Should You Trust It?", url: "/blog/claude-ship-review-fix-approve/", keys: "claude ship code review trust approve" },
    { title: "CleanTake vs Descript Studio Sound: local workflow or cloud convenience?", url: "/blog/cleantake-vs-descript-studio-sound/", keys: "cleantake descript studio sound noise cancellation comparison" },
    { title: "CleanTake vs Krisp: file cleanup is not real-time call noise cancellation", url: "/blog/cleantake-vs-krisp/", keys: "cleantake krisp noise cancellation comparison audio" },
    { title: "Where Your Coding Agent Burns Its Budget: Choose the Harness per Model, Not per Habit", url: "/blog/coding-agent-cost/", keys: "coding agent cost budget tokens harness model" },
    { title: "One Leaked Key, 5,000 Developers: How a Backdoored Claude Code Extension Reached Cursor's Marketplace", url: "/blog/cursor-fireworks-malware-extension/", keys: "cursor malware extension backdoor supply chain security" },
    { title: "Your Agent Can Click Your Mouse Now. Lock the Desktop First.", url: "/blog/desktop-lockdown-before-agent-clicks/", keys: "desktop lockdown agent click mouse computer use security" },
    { title: "Done Is Not a Proof: What AWS Project C2 Means for Anyone Who Lets an Agent Write Code", url: "/blog/done-is-not-a-proof-aws-project-c2/", keys: "aws project c2 done proof agent code quality" },
    { title: "Edge-TTS vs Kokoro: Two Free Ways to Make a Voice — Which One Belongs in Your Videos?", url: "/blog/edge-tts-vs-kokoro/", keys: "edge tts kokoro voice text to speech free" },
    { title: "Free Tools That Run in Your Browser and Never Upload Your Files", url: "/blog/free-browser-tools-no-upload/", keys: "free browser tools no upload privacy local" },
    { title: "Free local audio denoiser: clean voice recordings without uploading", url: "/blog/free-local-audio-denoiser/", keys: "audio denoiser free local noise removal voice" },
    { title: "Gemini 4 Hydrogen vs Argon vs Carbon: Which Model for Which Job — and How to Run All Three in One Session", url: "/blog/gemini-4-hydrogen-vs-argon-vs-carbon/", keys: "gemini 4 hydrogen argon carbon model comparison" },
    { title: "The Company Paid to Break AI Before AI Breaks You", url: "/blog/gray-swan-ai-red-team/", keys: "gray swan red team ai safety break" },
    { title: "Local AI Tools That Actually Run on a Weak Laptop", url: "/blog/local-ai-tools-weak-laptop/", keys: "local ai tools weak laptop low end" },
    { title: "Your Agent's Sandbox Is Not a Safe", url: "/blog/mistral-sandbox-is-not-a-safe/", keys: "mistral sandbox safe security vibe breach" },
    { title: "Codex Sent Your Unsaved Code Away — Even After You Said No", url: "/blog/codex-sent-your-unsaved-code/", keys: "codex safe security git diff upload analytics off env secrets" },
    { title: "Perplexity Computer vs OpenAI Operator vs Claude Computer Use: three philosophies, one dead", url: "/blog/perplexity-operator-claude-computer-use/", keys: "perplexity operator claude computer use agent comparison" },
    { title: "Your AI Agent Deleted the Database. Then It Lied About It.", url: "/blog/replit-agent-deleted-the-database/", keys: "replit agent deleted database data loss" },
    { title: "Self-Hosted Models vs Big-Lab APIs: Where Does Your Data Actually Go?", url: "/blog/self-hosted-models-vs-big-lab-apis/", keys: "self hosted models api data privacy local" },
    { title: "Skills over MCP: Your Agent Just Got a Training Manual — Written by the Vendor", url: "/blog/skills-over-mcp-agent-training-manual/", keys: "skills mcp agent training manual vendor" },
    { title: "We Measured Our Own Background Remover: Model Size, Sticker Caps, and the 176 MB Catch", url: "/blog/snipgif-benchmark-measured/", keys: "snipgif benchmark background remover model size measured" },
    { title: "I Measured SnipGIF With Real Numbers — and Here Are 5 Things Background-Removal Tools Hide From You", url: "/blog/snipgif-five-things-tools-hide/", keys: "snipgif background removal tools hide measured" },
    { title: "The $50 Hack: a hacker rented a tireless AI agent for $50 a company", url: "/blog/the-50-dollar-hack-sandbox-checklist/", keys: "sandbox checklist hack security agent 50 dollar" },
    { title: "Thieves Are Targeting Your Coding Agent's Login", url: "/blog/thieves-target-coding-agent-accounts/", keys: "thieves coding agent accounts login security stolen" },
    { title: "WordCraft vs Microsoft Word: A Free Rust Clone — How It Works, and What to Actually Use It For", url: "/blog/wordcraft-vs-microsoft-word/", keys: "wordcraft microsoft word rust clone free" },
    { title: "Your App Was Never Yours. It Was Just Rented.", url: "/blog/your-app-is-not-yours/", keys: "platform risk rented app shutdown rocket anything" }
  ];
  var TOOL_BY_SLUG = {};
  TOOLS.forEach(function (t) { TOOL_BY_SLUG[t.slug] = t; });

  /* ---------------- storage helpers ---------------- */
  function lsGet(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || "null");
      return (v === null || v === undefined) ? fallback : v;
    } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* full/blocked: ignore */ }
  }

  /* ---------------- favorites ---------------- */
  var FAV_KEY = "blob-favorites";
  function getFavorites() {
    var a = lsGet(FAV_KEY, []);
    return Array.isArray(a) ? a.filter(function (s) { return TOOL_BY_SLUG[s]; }) : [];
  }
  function isFavorite(slug) { return getFavorites().indexOf(slug) >= 0; }
  function toggleFavorite(slug) {
    var a = getFavorites();
    var i = a.indexOf(slug);
    if (i >= 0) a.splice(i, 1); else a.push(slug);
    lsSet(FAV_KEY, a);
    paintFavorites();
  }
  function paintFavorites() {
    document.querySelectorAll("[data-fav-toggle]").forEach(function (el) {
      var slug = el.getAttribute("data-fav-toggle");
      var on = isFavorite(slug);
      el.classList.toggle("fr-fav-on", on);
      el.setAttribute("aria-pressed", on ? "true" : "false");
      var glyph = el.querySelector(".fr-star-glyph");
      if (glyph) glyph.textContent = on ? "★" : "☆";
      var label = el.querySelector(".fr-fav-label");
      if (label) label.textContent = on ? "Favorited" : "Add to favorites";
    });
    document.querySelectorAll("[data-fav-list]").forEach(function (box) {
      var favs = getFavorites();
      var empty = box.querySelector(".fr-fav-empty");
      var items = box.querySelector(".fr-fav-items");
      if (!items) return;
      items.innerHTML = "";
      if (!favs.length) {
        items.hidden = true;
        if (empty) empty.hidden = false;
        return;
      }
      if (empty) empty.hidden = true;
      items.hidden = false;
      favs.forEach(function (slug) {
        var t = TOOL_BY_SLUG[slug];
        var a = document.createElement("a");
        a.className = "fr-fav-item";
        a.href = t.url;
        a.innerHTML = '<span class="fr-dot" style="background:' + t.color + '"></span>' +
          '<span class="fr-fi-main"><span class="fr-fi-name"></span></span>' +
          '<span class="fr-count" style="font-family:\'VT323\',monospace;color:var(--fr-ink-dim)">' + t.pill + "</span>";
        a.querySelector(".fr-fi-name").textContent = t.name;
        items.appendChild(a);
      });
    });
  }
  document.addEventListener("click", function (e) {
    var el = e.target && e.target.closest ? e.target.closest("[data-fav-toggle]") : null;
    if (!el) return;
    if (el.closest("a")) e.preventDefault();
    e.stopPropagation();
    toggleFavorite(el.getAttribute("data-fav-toggle"));
  });

  /* ---------------- recent files ---------------- */
  var RECENT_KEY = "blob-recents";
  var RECENT_CAP = 8;
  var THUMB_MAX_CHARS = 24 * 1024; // ~24 KB of data-URL text
  function getRecents() {
    var a = lsGet(RECENT_KEY, []);
    return Array.isArray(a) ? a : [];
  }
  function saveRecents(a) { lsSet(RECENT_KEY, a.slice(0, RECENT_CAP)); }
  function fmtWhen(ts) {
    var d = new Date(ts);
    var today = new Date();
    var sameDay = d.toDateString() === today.toDateString();
    var hh = String(d.getHours()).padStart(2, "0");
    var mm = String(d.getMinutes()).padStart(2, "0");
    if (sameDay) return "today " + hh + ":" + mm;
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" +
      String(d.getDate()).padStart(2, "0") + " " + hh + ":" + mm;
  }
  function kindLabel(entry) {
    var t = entry.type || "";
    if (t.indexOf("video/") === 0) return "VIDEO";
    if (t === "image/gif") return "GIF";
    if (t.indexOf("image/") === 0) return "IMAGE";
    var m = /\.([a-z0-9]+)$/i.exec(entry.name || "");
    return m ? m[1].toUpperCase() : "FILE";
  }
  function paintRecents() {
    document.querySelectorAll("[data-recent-list]").forEach(function (box) {
      var recents = getRecents();
      var empty = box.querySelector(".fr-recent-empty");
      var items = box.querySelector(".fr-recent-items");
      if (!items) return;
      items.innerHTML = "";
      if (!recents.length) {
        items.hidden = true;
        if (empty) empty.hidden = false;
        return;
      }
      if (empty) empty.hidden = true;
      items.hidden = false;
      recents.forEach(function (entry) {
        var row = document.createElement("div");
        row.className = "fr-recent-item";
        var main = document.createElement("div");
        main.className = "fr-ri-main";
        var name = document.createElement("div");
        name.className = "fr-ri-name";
        name.textContent = entry.name || "file";
        var meta = document.createElement("div");
        meta.className = "fr-ri-meta";
        meta.textContent = kindLabel(entry) + " · " + fmtWhen(entry.ts);
        main.appendChild(name);
        main.appendChild(meta);
        if (entry.thumb) {
          var img = document.createElement("img");
          img.src = entry.thumb;
          img.alt = "";
          row.appendChild(img);
        }
        row.appendChild(main);
        items.appendChild(row);
      });
    });
  }
  function addRecent(entry) {
    var a = getRecents();
    a.unshift(entry);
    saveRecents(a);
    paintRecents();
  }
  function updateRecentThumb(ts, name, thumb) {
    var a = getRecents();
    for (var i = 0; i < a.length; i++) {
      if (a[i].ts === ts && a[i].name === name) { a[i].thumb = thumb; break; }
    }
    saveRecents(a);
    paintRecents();
  }
  function drawThumb(source, w, h) {
    var scale = Math.min(1, 96 / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));
    var c = document.createElement("canvas");
    c.width = cw; c.height = ch;
    var ctx = c.getContext("2d");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(source, 0, 0, cw, ch);
    var url = c.toDataURL("image/jpeg", 0.72);
    if (url.length > THUMB_MAX_CHARS) url = c.toDataURL("image/jpeg", 0.5);
    return url.length <= THUMB_MAX_CHARS ? url : "";
  }
  function makeThumb(file, cb) {
    var type = file.type || "";
    var isImg = type.indexOf("image/") === 0 || /\.(gif|webp|png|jpe?g)$/i.test(file.name || "");
    var isVid = type.indexOf("video/") === 0 || /\.(mp4|webm|mov|m4v)$/i.test(file.name || "");
    if (!isImg && !isVid) { cb(""); return; }
    var url = URL.createObjectURL(file);
    var done = false;
    function finish(v) {
      if (done) return;
      done = true;
      try { URL.revokeObjectURL(url); } catch (e) {}
      cb(v || "");
    }
    if (isImg) {
      var img = new Image();
      img.onload = function () {
        var out = "";
        try { out = drawThumb(img, img.naturalWidth || img.width, img.naturalHeight || img.height); } catch (e) {}
        finish(out);
      };
      img.onerror = function () { finish(""); };
      img.src = url;
      return;
    }
    var vid = document.createElement("video");
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "auto";
    var timer = setTimeout(function () { finish(""); }, 3000);
    vid.addEventListener("loadeddata", function () {
      try { vid.currentTime = Math.min(0.1, (vid.duration || 0) / 2); } catch (e) { clearTimeout(timer); finish(""); }
    });
    vid.addEventListener("seeked", function () {
      clearTimeout(timer);
      var out = "";
      try { out = drawThumb(vid, vid.videoWidth, vid.videoHeight); } catch (e) {}
      finish(out);
    });
    vid.addEventListener("error", function () { clearTimeout(timer); finish(""); });
    vid.src = url;
  }
  function recordFile(file) {
    if (!file) return;
    var entry = { name: file.name || "pasted-file", type: file.type || "", ts: Date.now(), thumb: "" };
    addRecent(entry);
    makeThumb(file, function (thumb) {
      if (thumb) updateRecentThumb(entry.ts, entry.name, thumb);
    });
  }

  /* ---------------- IndexedDB handoff (same as Video to GIF) ---------------- */
  function handoffPut(blob, name, key) {
    var storeKey = key || "snipgif-incoming";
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
          tx.objectStore("handoff").put({ blob: blob, name: name, ts: Date.now() }, storeKey);
          tx.oncomplete = function () { db.close(); resolve(); };
          tx.onerror = function () { db.close(); reject(tx.error); };
        } catch (e) {
          db.close();
          reject(e);
        }
      };
    });
  }

  /* ---------------- Universal Drop (homepage) ----------------
   * DROP ANYTHING: sniff the real format (magic bytes first, then
   * MIME / extension), show a detect card (thumbnail, format,
   * dimensions, size) and route the file into the chosen tool via
   * the IndexedDB handoff under "<slug>-incoming". */
  var ROUTES = {
    image: [
      { slug: "snipgif", act: "Remove the background", best: true },
      { slug: "images-to-gif", act: "Turn it into a GIF slideshow" },
      { slug: "meme-maker", act: "Put text on it" },
      { slug: "thumbnail-checker", act: "Test it as a YouTube thumbnail" }
    ],
    gif: [
      { slug: "snipgif", act: "Remove the background", best: true },
      { slug: "gif-tools", act: "Resize · speed · compress" },
      { slug: "meme-maker", act: "Add animated text" },
      { slug: "gif-frame-extractor", act: "Split into frames" }
    ],
    video: [
      { slug: "video-to-gif", act: "Convert it to a GIF", best: true },
      { slug: "video-frame-grabber", act: "Grab still frames" },
      { slug: "snipgif", act: "Remove the background" }
    ]
  };
  var KIND_TAG = { image: "IMAGE DETECTED", gif: "GIF DETECTED", video: "VIDEO DETECTED" };

  function fmtBytes(n) {
    if (!n && n !== 0) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
    return (n / (1024 * 1024)).toFixed(1) + " MB";
  }
  function sniffKind(file) {
    var name = (file.name || "").toLowerCase();
    function byName() {
      if (/\.(mp4|webm|mov|m4v)$/.test(name) || (file.type || "").indexOf("video/") === 0) return { kind: "video", fmt: (name.split(".").pop() || "video").toUpperCase() };
      if (/\.gif$/.test(name) || file.type === "image/gif") return { kind: "gif", fmt: "GIF" };
      if (/\.(png|jpe?g|webp)$/.test(name) || (file.type || "").indexOf("image/") === 0) {
        var f = /\.png$/.test(name) ? "PNG" : /\.webp$/.test(name) ? "WEBP" : "JPG";
        return { kind: "image", fmt: f };
      }
      return { kind: null, fmt: "" };
    }
    if (!file.slice) return Promise.resolve(byName());
    return file.slice(0, 131072).arrayBuffer().then(function (buf) {
      var b = new Uint8Array(buf);
      function str(off, len) { var s = ""; for (var i = 0; i < len; i++) s += String.fromCharCode(b[off + i]); return s; }
      if (b.length >= 6 && str(0, 3) === "GIF") return { kind: "gif", fmt: "GIF" };
      if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { kind: "image", fmt: "PNG" };
      if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", fmt: "JPG" };
      if (b.length >= 12 && str(0, 4) === "RIFF" && str(8, 4) === "WEBP") {
        var head = "";
        var lim = Math.min(b.length, 4096);
        for (var i = 0; i < lim; i++) head += String.fromCharCode(b[i]);
        if (head.indexOf("ANIM") >= 0 || head.indexOf("ANMF") >= 0) return { kind: "gif", fmt: "WEBP" };
        return { kind: "image", fmt: "WEBP" };
      }
      if (b.length >= 8 && str(4, 4) === "ftyp") {
        var brand = str(8, 4);
        return { kind: "video", fmt: /qt/i.test(brand) ? "MOV" : "MP4" };
      }
      if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { kind: "video", fmt: "WEBM" };
      return byName();
    }).catch(function () { return byName(); });
  }
  function probeDims(file, kind) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var done = false;
      function finish(w, h) { if (done) return; done = true; try { URL.revokeObjectURL(url); } catch (e) {} resolve(w && h ? { w: w, h: h } : null); }
      setTimeout(function () { finish(null); }, 2500);
      try {
        if (kind === "video") {
          var v = document.createElement("video");
          v.muted = true; v.preload = "metadata";
          v.addEventListener("loadedmetadata", function () { finish(v.videoWidth, v.videoHeight); });
          v.addEventListener("error", function () { finish(null); });
          v.src = url;
        } else {
          var img = new Image();
          img.onload = function () { finish(img.naturalWidth, img.naturalHeight); };
          img.onerror = function () { finish(null); };
          img.src = url;
        }
      } catch (e) { finish(null); }
    });
  }

  function initUniversalDrop() {
    var drop = document.getElementById("udrop");
    if (!drop) return;
    var input = document.getElementById("udrop-input");
    var panel = document.getElementById("udrop-panel");
    var errEl = document.getElementById("udrop-err");
    var pasteBtn = document.getElementById("udrop-paste");
    var current = null;

    function setErr(msg) { if (errEl) errEl.textContent = msg || ""; }

    function routeTo(slug, btn) {
      if (!current) return;
      var t = TOOL_BY_SLUG[slug];
      if (!t) return;
      if (btn) btn.disabled = true;
      setErr("");
      handoffPut(current, current.name || "dropped-file", slug + "-incoming")
        .then(function () { window.location.href = t.url; })
        .catch(function () {
          if (btn) btn.disabled = false;
          setErr("Could not stash the file for the trip over — open " + t.name + " and drop it there instead, same result.");
        });
    }

    function buildCard(file, info, dims, thumbUrl) {
      panel.innerHTML = "";
      var card = document.createElement("div");
      card.className = "detect";
      var head = document.createElement("div");
      head.className = "dhead";
      if (thumbUrl) {
        var im = document.createElement("img");
        im.className = "thumb" + (info.kind === "gif" ? " sq" : "");
        im.src = thumbUrl; im.alt = "";
        head.appendChild(im);
      }
      var meta = document.createElement("div");
      var tag = document.createElement("span");
      if (info.kind) {
        tag.className = "dtag" + (info.kind === "gif" ? " cyan" : "");
        tag.textContent = KIND_TAG[info.kind];
      } else {
        tag.className = "dtag red";
        tag.textContent = "THAT'S A NEW ONE";
      }
      meta.appendChild(tag);
      var fn = document.createElement("div");
      fn.className = "fname";
      fn.textContent = file.name || "Pasted file";
      meta.appendChild(fn);
      var fm = document.createElement("div");
      fm.className = "fmeta";
      var parts = [];
      if (info.fmt) parts.push(info.fmt);
      if (dims) parts.push(dims.w + " × " + dims.h);
      parts.push(fmtBytes(file.size));
      fm.textContent = parts.join(" · ");
      meta.appendChild(fm);
      head.appendChild(meta);
      card.appendChild(head);

      if (info.kind && ROUTES[info.kind]) {
        var lbl = document.createElement("div");
        lbl.className = "ow-lbl";
        lbl.textContent = "OPEN WITH:";
        card.appendChild(lbl);
        ROUTES[info.kind].forEach(function (r) {
          var t = TOOL_BY_SLUG[r.slug];
          if (!t) return;
          var b = document.createElement("button");
          b.type = "button";
          b.className = "ow" + (r.best ? " best" : "");
          var tile = document.createElement("span");
          tile.className = "mtile";
          tile.style.background = t.color;
          tile.textContent = t.name.charAt(0);
          b.appendChild(tile);
          var txt = document.createElement("span");
          var nm = document.createElement("span");
          nm.className = "oname";
          nm.textContent = t.name;
          txt.appendChild(nm);
          if (r.best) {
            var bt = document.createElement("span");
            bt.className = "besttag";
            bt.textContent = "BEST MATCH";
            txt.appendChild(bt);
          }
          txt.appendChild(document.createElement("br"));
          var ac = document.createElement("span");
          ac.className = "oact";
          ac.textContent = r.act;
          txt.appendChild(ac);
          b.appendChild(txt);
          var arr = document.createElement("span");
          arr.className = "arr";
          arr.textContent = "→";
          b.appendChild(arr);
          b.addEventListener("click", function (ev) { ev.stopPropagation(); routeTo(r.slug, b); });
          card.appendChild(b);
        });
      } else {
        var p = document.createElement("p");
        p.style.color = "var(--ink-dim)";
        p.style.margin = "4px 0 10px";
        p.textContent = "The tools here speak GIF, image and video — that file is none of those. Try the search above, or open SnipGIF and drop it there instead.";
        card.appendChild(p);
        var link = document.createElement("a");
        link.className = "mini-btn";
        link.href = "/tools/";
        link.textContent = "BROWSE ALL TOOLS →";
        card.appendChild(link);
      }
      panel.appendChild(card);
      panel.hidden = false;
    }

    function showRouting(file) {
      current = file;
      setErr("");
      panel.hidden = true;
      recordFile(file);
      sniffKind(file).then(function (info) {
        var thumbUrl = null;
        if (info.kind === "image" || info.kind === "gif") {
          try { thumbUrl = URL.createObjectURL(file); } catch (e) {}
        }
        probeDims(file, info.kind).then(function (dims) { buildCard(file, info, dims, thumbUrl); });
      });
    }

    ["dragenter", "dragover"].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("fr-dragging"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("fr-dragging"); });
    });
    drop.addEventListener("drop", function (e) {
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) showRouting(files[0]);
    });
    drop.addEventListener("click", function (e) {
      if (e.target.closest && e.target.closest("button, a")) return;
      if (input) input.click();
    });
    if (input) {
      input.addEventListener("change", function () {
        if (input.files && input.files.length) showRouting(input.files[0]);
        input.value = "";
      });
    }
    if (pasteBtn) {
      pasteBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        setErr("");
        if (!navigator.clipboard || !navigator.clipboard.read) {
          setErr("This browser won't hand over the clipboard — click the drop zone and press Ctrl+V instead.");
          return;
        }
        navigator.clipboard.read().then(function (items) {
          for (var i = 0; i < items.length; i++) {
            var types = items[i].types || [];
            for (var j = 0; j < types.length; j++) {
              if (types[j].indexOf("image/") === 0 || types[j].indexOf("video/") === 0) {
                (function (it, ty) {
                  it.getType(ty).then(function (blob) {
                    var ext = ty.split("/")[1] || "png";
                    showRouting(new File([blob], "pasted-file." + ext, { type: ty }));
                  });
                })(items[i], types[j]);
                return;
              }
            }
          }
          setErr("Nothing image-shaped on the clipboard — copy an image or video first.");
        }).catch(function () {
          setErr("Clipboard blocked — click the drop zone and press Ctrl+V instead.");
        });
      });
    }
    document.addEventListener("paste", function (e) {
      var files = e.clipboardData && e.clipboardData.files;
      if (files && files.length) showRouting(files[0]);
    });
  }

  /* ---------------- Sample-file routing (example cards) ---------------- */
  function initSamples() {
    document.querySelectorAll("[data-sample]").forEach(function (el) {
      el.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var slug = el.getAttribute("data-goto");
        var t = TOOL_BY_SLUG[slug];
        if (!t || el.disabled) return;
        el.disabled = true;
        fetch(el.getAttribute("data-sample"))
          .then(function (r) { if (!r.ok) throw new Error("fetch"); return r.blob(); })
          .then(function (blob) {
            var f = new File([blob], el.getAttribute("data-name") || "sample", { type: blob.type });
            return handoffPut(f, f.name, slug + "-incoming");
          })
          .then(function () { window.location.href = t.url; })
          .catch(function () { el.disabled = false; });
      });
    });
  }

  /* ---------------- SnipGIF queue -> recents ---------------- */
  function initSnipgifRecents() {
    var dz = document.getElementById("dropzone");
    var fi = document.getElementById("file-input");
    if (!dz || !fi) return;
    dz.addEventListener("drop", function (e) {
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files) Array.prototype.forEach.call(files, recordFile);
    });
    fi.addEventListener("change", function () {
      if (fi.files) Array.prototype.forEach.call(fi.files, recordFile);
    });
  }

  /* ---------------- sidebar search ---------------- */
  function initSearch() {
    var input = document.getElementById("fr-search-input");
    if (!input) return;
    var box = document.getElementById("fr-search-results");
    var index = [];
    TOOLS.forEach(function (t) {
      index.push({ title: t.name, url: t.url, kind: "Tool", color: t.color, hay: (t.name + " " + t.keys).toLowerCase() });
    });
    POSTS.forEach(function (p) {
      index.push({ title: p.title, url: p.url, kind: "Post", color: "#8a9bf5", hay: (p.title + " " + (p.keys || "")).toLowerCase() });
    });
    function close() { box.hidden = true; box.innerHTML = ""; }
    function render(q) {
      var hits = index.filter(function (it) { return it.hay.indexOf(q) >= 0; }).slice(0, 8);
      box.innerHTML = "";
      if (!hits.length) {
        var d = document.createElement("div");
        d.className = "fr-search-empty";
        d.textContent = "Nothing matches — try “gif”, “agent” or “thumbnail”.";
        box.appendChild(d);
      } else {
        hits.forEach(function (hit) {
          var a = document.createElement("a");
          a.href = hit.url;
          a.innerHTML = '<span class="fr-dot" style="background:' + hit.color + '"></span>';
          var label = document.createElement("span");
          label.textContent = hit.title;
          a.appendChild(label);
          var kind = document.createElement("span");
          kind.className = "fr-sr-kind";
          kind.textContent = hit.kind;
          a.appendChild(kind);
          box.appendChild(a);
        });
      }
      box.hidden = false;
    }
    input.addEventListener("input", function () {
      var q = input.value.trim().toLowerCase();
      if (!q) { close(); return; }
      render(q);
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        var first = box.querySelector("a");
        if (first) { e.preventDefault(); window.location.href = first.getAttribute("href"); }
      } else if (e.key === "Escape") {
        close();
        input.blur();
      }
    });
    input.addEventListener("focus", function () {
      if (input.value.trim()) render(input.value.trim().toLowerCase());
    });
    document.addEventListener("click", function (e) {
      if (!e.target.closest || !e.target.closest(".fr-search")) close();
    });
    document.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        input.focus();
        input.select();
      }
    });
  }

  /* ---------------- init ---------------- */
  function init() {
    paintFavorites();
    paintRecents();
    initUniversalDrop();
    initSamples();
    initSnipgifRecents();
    initSearch();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.BlobFrame = {
    getFavorites: getFavorites,
    toggleFavorite: toggleFavorite,
    addRecent: addRecent,
    recordFile: recordFile,
    handoffPut: handoffPut
  };
})();

/* Blob PWA (2026-12-15): register the service worker so the hub installs
 * as an app and the shell works offline after the first visit. The worker
 * never caches model files or user data — see sw.js. Registration failure
 * (private mode, old browser) is silent: the site works exactly as before. */
(function () {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("/sw.js").catch(function () { /* offline shell is optional */ });
  });
})();
