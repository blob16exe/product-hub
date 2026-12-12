/* Text-to-Diagram UI: paste text -> editable idea tree -> 4 diagram styles.
 * 100% client-side. No network calls; documents/settings live in localStorage. */
(function () {
  "use strict";
  var C = window.TDCore;
  var $ = function (id) { return document.getElementById(id); };

  var PALETTES = {
    blob:   ["#2ee06f", "#57c7ff", "#f0b35e", "#ff9ec7", "#b78cff", "#4fe3a5"],
    ocean:  ["#38bdf8", "#2dd4bf", "#818cf8", "#60a5fa", "#34d399", "#a78bfa"],
    sunset: ["#fb923c", "#f87171", "#facc15", "#fb7185", "#fdba74", "#e879f9"],
    mono:   ["#f2f0e9", "#b3b0c0", "#8b8b9c", "#d6d3c8", "#9c9cb0", "#c8c4b8"]
  };
  var FONTS = {
    sans:  { label: "Clean sans (Vietnamese-ready)", family: "'Be Vietnam Pro',system-ui,sans-serif", charW: 0.52 },
    mono:  { label: "Monospace", family: "ui-monospace,'Cascadia Mono',Consolas,monospace", charW: 0.60 },
    serif: { label: "Serif", family: "Georgia,'Times New Roman',serif", charW: 0.50 },
    pixel: { label: "Pixel (English)", family: "'VT323',monospace", charW: 0.42 }
  };
  var SAMPLE = "# How to start a YouTube channel\n## Pick a niche\n- One topic you can repeat\n- One audience you understand\n## Make the first videos\n1. Write a tight script\n2. Record on your phone\n  - Good light beats a good camera\n3. Edit for pace, cut the dead air\n## Publish and learn\n- Same days every week\n- Read retention, not just views\n- Double down on what holds people";

  var DEFAULT_CUSTOM = { font: "sans", theme: "dark", palette: "blob", shape: "rounded", connector: "curved", bg: "default" };
  var state = {
    root: null, style: "mindmap", custom: Object.assign({}, DEFAULT_CUSTOM),
    headers: [], selectedId: null, docId: null, view: null
  };

  /* ---------- storage ---------- */
  function loadJSON(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function docs() { return loadJSON("td-docs", []); }
  function persistSettings() { saveJSON("td-settings", state.custom); }
  function autosave() {
    saveJSON("td-autosave", { root: state.root, style: state.style, headers: state.headers, text: $("td-input").value });
  }

  /* ---------- layout ---------- */
  function themeColors() {
    var dark = state.custom.theme !== "light";
    var bg = state.custom.bg !== "default" ? state.custom.bg : (dark ? "#0a0a10" : "#f7f5ef");
    return { dark: dark, bg: bg, ink: dark ? "#f2f0e9" : "#171724",
             nodeFill: dark ? "#171724" : "#ffffff", faint: dark ? "#8b8b9c" : "#5c5c70" };
  }
  function nodeSize(node, depth) {
    var f = FONTS[state.custom.font], fs = depth === 0 ? 20 : 15;
    var lines = C.wrapText(node.text, depth === 0 ? 30 : 26, 3);
    var w = Math.max.apply(null, lines.map(function (l) { return l.length; })) * fs * f.charW + 30;
    return { w: Math.max(90, Math.min(w, 300)), h: lines.length * (fs + 5) + 20, lines: lines, fs: fs };
  }
  function visibleChildren(n) { return n.collapsed ? [] : n.children; }
  function leafWeight(n) { var k = visibleChildren(n); return k.length ? k.reduce(function (a, c) { return a + leafWeight(c); }, 0) : 1; }

  function layoutMindmap(root) {
    var pos = {}, edges = [], palette = PALETTES[state.custom.palette];
    function place(n, x, y, depth, color) {
      var s = nodeSize(n, depth);
      pos[n.id] = { x: x + (n.dx || 0), y: y + (n.dy || 0), w: s.w, h: s.h, lines: s.lines, fs: s.fs, color: color, depth: depth, node: n };
    }
    place(root, 0, 0, 0, palette[0]);
    var branches = visibleChildren(root), total = branches.reduce(function (a, b) { return a + leafWeight(b); }, 0) || 1;
    var angle = -Math.PI / 2;
    branches.forEach(function (b, bi) {
      var span = (leafWeight(b) / total) * Math.PI * 2;
      walk(b, angle, angle + span, 1, b.color || palette[bi % palette.length]);
      angle += span;
    });
    function walk(n, a0, a1, depth, color) {
      var mid = (a0 + a1) / 2, r = depth * 215;
      place(n, Math.cos(mid) * r, Math.sin(mid) * r, depth, n.color || color);
      edges.push([n.id]);
      var kids = visibleChildren(n), tot = kids.reduce(function (a, c) { return a + leafWeight(c); }, 0) || 1, a = a0;
      kids.forEach(function (k) { var sp = (leafWeight(k) / tot) * (a1 - a0); walk(k, a, a + sp, depth + 1, color); a += sp; });
    }
    // edges as parent->child pairs
    edges = [];
    (function collect(n) { visibleChildren(n).forEach(function (k) { edges.push([n.id, k.id]); collect(k); }); })(root);
    return { pos: pos, edges: edges };
  }

  function layoutTree(root) {
    var pos = {}, edges = [], palette = PALETTES[state.custom.palette], leafX = 0;
    function walk(n, depth, color) {
      var kids = visibleChildren(n), xs = kids.map(function (k, i) {
        return walk(k, depth + 1, depth === 0 ? (k.color || palette[i % palette.length]) : (k.color || color));
      });
      var s = nodeSize(n, depth);
      var x = kids.length ? (xs[0] + xs[xs.length - 1]) / 2 : leafX;
      if (!kids.length) leafX += 250;
      pos[n.id] = { x: x + (n.dx || 0), y: depth * 150 + (n.dy || 0), w: s.w, h: s.h, lines: s.lines, fs: s.fs, color: color, depth: depth, node: n };
      kids.forEach(function (k) { edges.push([n.id, k.id]); });
      return x;
    }
    walk(root, 0, palette[0]);
    return { pos: pos, edges: edges };
  }

  function layoutProcess(root) {
    var pos = {}, edges = [], palette = PALETTES[state.custom.palette];
    var steps = visibleChildren(root), colW = 280;
    var s0 = nodeSize(root, 0);
    pos[root.id] = { x: (steps.length - 1) * colW / 2, y: -170, w: s0.w, h: s0.h, lines: s0.lines, fs: s0.fs, color: palette[0], depth: 0, node: root };
    steps.forEach(function (step, i) {
      var color = step.color || palette[i % palette.length], s = nodeSize(step, 1);
      pos[step.id] = { x: i * colW, y: 0, w: Math.max(s.w, 200), h: s.h, lines: s.lines, fs: s.fs, color: color, depth: 1, node: step, step: i + 1 };
      if (i > 0) edges.push([steps[i - 1].id, step.id, "arrow"]);
      var y = 95;
      (function subs(n, depth) {
        visibleChildren(n).forEach(function (k) {
          var ks = nodeSize(k, depth);
          pos[k.id] = { x: i * colW + (depth - 2) * 26, y: y, w: Math.max(ks.w, 190), h: ks.h, lines: ks.lines, fs: ks.fs, color: k.color || color, depth: depth, node: k };
          edges.push([n.id, k.id]);
          y += ks.h + 26;
          subs(k, depth + 1);
        });
      })(step, 2);
    });
    return { pos: pos, edges: edges };
  }

  function tableModel(root) {
    var rows = visibleChildren(root);
    var cols = Math.min(5, 1 + Math.max.apply(null, [0].concat(rows.map(function (r) { return visibleChildren(r).length; }))));
    var headers = state.headers.slice();
    while (headers.length < cols) headers.push(headers.length === 0 ? "Topic" : "Detail " + headers.length);
    return { rows: rows, cols: cols, headers: headers.slice(0, cols) };
  }
  function layoutTable(root) {
    var pos = {}, edges = [], palette = PALETTES[state.custom.palette];
    var m = tableModel(root), colW = 250, rowH = 92, headH = 52;
    var s0 = nodeSize(root, 0);
    pos[root.id] = { x: (m.cols * colW) / 2 - colW / 2, y: -headH - 95, w: s0.w, h: s0.h, lines: s0.lines, fs: s0.fs, color: palette[0], depth: 0, node: root };
    m.rows.forEach(function (row, ri) {
      var color = row.color || palette[ri % palette.length];
      var cells = [row].concat(visibleChildren(row));
      for (var ci = 0; ci < m.cols; ci++) {
        var cell = cells[ci];
        if (cell) {
          var extra = ci > 0 && visibleChildren(cell).length
            ? " — " + visibleChildren(cell).map(function (c) { return c.text; }).join(", ") : "";
          var lines = C.wrapText(cell.text + extra, 30, 3);
          pos[cell.id] = { x: ci * colW, y: headH + ri * rowH, w: colW - 14, h: rowH - 14, lines: lines, fs: 14.5,
                           color: cell.color || color, depth: ci === 0 ? 1 : 2, node: cell, cell: true };
        } else {
          pos["empty-" + ri + "-" + ci] = { x: ci * colW, y: headH + ri * rowH, w: colW - 14, h: rowH - 14, lines: ["+ add"], fs: 14,
            color: color, depth: 2, node: null, cell: true, emptyFor: row.id };
        }
      }
    });
    return { pos: pos, edges: edges, table: m, colW: colW, headH: headH };
  }

  /* ---------- SVG render ---------- */
  function esc(s) { return C.xmlEsc(s); }
  function shapeAttrs(p) {
    var sh = state.custom.shape;
    return sh === "square" ? 'rx="2"' : sh === "pill" ? 'rx="' + Math.round(p.h / 2) + '"' : 'rx="12"';
  }
  function connectorPath(a, b, arrow) {
    var x1 = a.x + (arrow ? a.w / 2 : 0), y1 = a.y + (arrow ? 0 : a.h / 2);
    var x2 = b.x - (arrow ? b.w / 2 : 0), y2 = b.y - (arrow ? 0 : b.h / 2);
    if (state.custom.connector === "straight" || arrow) return "M" + x1 + "," + y1 + " L" + x2 + "," + y2;
    var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    return state.style === "mindmap"
      ? "M" + x1 + "," + y1 + " Q" + mx + "," + y1 + " " + x2 + "," + y2
      : "M" + x1 + "," + y1 + " C" + x1 + "," + my + " " + x2 + "," + my + " " + x2 + "," + y2;
  }

  function renderSVG() {
    var root = state.root, t = themeColors(), f = FONTS[state.custom.font];
    var L = state.style === "tree" ? layoutTree(root)
          : state.style === "process" ? layoutProcess(root)
          : state.style === "table" ? layoutTable(root) : layoutMindmap(root);
    var ids = Object.keys(L.pos);
    var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    ids.forEach(function (id) { var p = L.pos[id];
      minX = Math.min(minX, p.x - p.w / 2); maxX = Math.max(maxX, p.x + p.w / 2);
      minY = Math.min(minY, p.y - p.h / 2); maxY = Math.max(maxY, p.y + p.h / 2); });
    if (L.table) { minY = Math.min(minY, -L.headH / 2 - 10); maxX = Math.max(maxX, (L.table.cols - 1) * L.colW + L.colW / 2); }
    var pad = 46;
    var vb = { x: minX - pad, y: minY - pad, w: (maxX - minX) + pad * 2, h: (maxY - minY) + pad * 2 };
    var out = [];
    out.push('<rect x="' + vb.x + '" y="' + vb.y + '" width="' + vb.w + '" height="' + vb.h + '" fill="' + t.bg + '"/>');
    if (L.table) {
      L.table.headers.forEach(function (h, ci) {
        out.push('<g class="td-head" data-head="' + ci + '" style="cursor:pointer">' +
          '<rect x="' + (ci * L.colW - L.colW / 2 + 7) + '" y="' + (-L.headH / 2) + '" width="' + (L.colW - 14) + '" height="' + (L.headH - 12) +
          '" rx="8" fill="' + t.nodeFill + '" stroke="' + t.faint + '" stroke-width="1.5" stroke-dasharray="5 4"/>' +
          '<text x="' + (ci * L.colW) + '" y="4" text-anchor="middle" font-size="15" font-weight="700" fill="' + t.ink + '">' + esc(h) + "</text></g>");
      });
    }
    L.edges.forEach(function (e) {
      var a = L.pos[e[0]], b = L.pos[e[1]]; if (!a || !b) return;
      out.push('<path d="' + connectorPath(a, b, e[2] === "arrow") + '" fill="none" stroke="' + b.color +
        '" stroke-width="' + (e[2] === "arrow" ? 3.5 : 2.5) + '" opacity="0.85"' +
        (e[2] === "arrow" ? ' marker-end="url(#td-arrow)"' : "") + "/>");
    });
    ids.forEach(function (id) {
      var p = L.pos[id], sel = p.node && p.node.id === state.selectedId;
      var g = ['<g class="td-node" data-id="' + id + '"' + (p.emptyFor ? ' data-empty-for="' + p.emptyFor + '"' : "") + ' style="cursor:pointer">'];
      g.push('<rect x="' + (p.x - p.w / 2) + '" y="' + (p.y - p.h / 2) + '" width="' + p.w + '" height="' + p.h + '" ' + shapeAttrs(p) +
        ' fill="' + (p.node ? t.nodeFill : "transparent") + '" stroke="' + p.color + '" stroke-width="' + (sel ? 4 : p.depth === 0 ? 3.5 : 2.5) + '"' +
        (p.node ? "" : ' stroke-dasharray="5 4" opacity="0.55"') + "/>");
      if (p.step) g.push('<circle cx="' + (p.x - p.w / 2) + '" cy="' + (p.y - p.h / 2) + '" r="15" fill="' + p.color + '"/>' +
        '<text x="' + (p.x - p.w / 2) + '" y="' + (p.y - p.h / 2 + 5) + '" text-anchor="middle" font-size="15" font-weight="800" fill="#0a0a10">' + p.step + "</text>");
      var startY = p.y - ((p.lines.length - 1) * (p.fs + 5)) / 2 + p.fs * 0.36;
      p.lines.forEach(function (line, li) {
        g.push('<text x="' + p.x + '" y="' + (startY + li * (p.fs + 5)) + '" text-anchor="middle" font-size="' + p.fs +
          '" font-weight="' + (p.depth <= 1 ? 700 : 400) + '" fill="' + (p.node ? t.ink : t.faint) + '">' + esc(line) + "</text>");
      });
      if (p.node && p.node.children.length && state.style !== "table") {
        g.push('<g class="td-collapse" data-id="' + id + '"><circle cx="' + (p.x + p.w / 2) + '" cy="' + p.y + '" r="11" fill="' + p.color + '"/>' +
          '<text x="' + (p.x + p.w / 2) + '" y="' + (p.y + 5) + '" text-anchor="middle" font-size="15" font-weight="800" fill="#0a0a10">' +
          (p.node.collapsed ? "+" + p.node.children.length : "−") + "</text></g>");
      }
      g.push("</g>");
      out.push(g.join(""));
    });
    var svg = '<svg id="td-svg" xmlns="http://www.w3.org/2000/svg" viewBox="' + vb.x + " " + vb.y + " " + vb.w + " " + vb.h +
      '" font-family="' + f.family.replace(/"/g, "'") + '" role="img" aria-label="Diagram">' +
      '<defs><marker id="td-arrow" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">' +
      '<path d="M0,0 L9,4.5 L0,9 z" fill="' + t.ink + '"/></marker></defs>' + out.join("") + "</svg>";
    return { svg: svg, vb: vb, layout: L };
  }

  var current = null;
  function render() {
    current = renderSVG();
    var stage = $("td-stage");
    stage.innerHTML = current.svg;
    stage.style.background = themeColors().bg;
    applyView();
    bindNodes();
    updateToolbar();
    $("td-count").textContent = C.countNodes(state.root) + " ideas · " + state.root.children.length + " branches";
    autosave();
  }
  function applyView() {
    var svg = $("td-svg"); if (!svg || !current) return;
    var v = state.view || current.vb;
    svg.setAttribute("viewBox", v.x + " " + v.y + " " + v.w + " " + v.h);
  }

  /* ---------- interaction ---------- */
  function svgPoint(evt) {
    var svg = $("td-svg"), r = svg.getBoundingClientRect(), v = state.view || current.vb;
    return { x: v.x + ((evt.clientX - r.left) / r.width) * v.w, y: v.y + ((evt.clientY - r.top) / r.height) * v.h };
  }
  function bindNodes() {
    var svg = $("td-svg"); if (!svg) return;
    svg.querySelectorAll(".td-collapse").forEach(function (el) {
      el.addEventListener("pointerdown", function (e) {
        e.stopPropagation();
        var f = C.findNode(state.root, el.getAttribute("data-id"));
        if (f) { f.node.collapsed = !f.node.collapsed; render(); }
      });
    });
    svg.querySelectorAll(".td-head").forEach(function (el) {
      el.addEventListener("dblclick", function () {
        var ci = +el.getAttribute("data-head");
        editInline(el, tableModel(state.root).headers[ci], function (val) {
          state.headers = tableModel(state.root).headers; state.headers[ci] = val; render();
        });
      });
    });
    svg.querySelectorAll(".td-node").forEach(function (el) {
      var id = el.getAttribute("data-id"), emptyFor = el.getAttribute("data-empty-for");
      el.addEventListener("dblclick", function () {
        if (emptyFor) { var n = C.addChild(state.root, emptyFor, "New detail"); state.selectedId = n.id; render(); renameSelected(); return; }
        state.selectedId = id; render(); renameSelected();
      });
      el.addEventListener("pointerdown", function (e) {
        if (emptyFor) return;
        state.selectedId = id; updateToolbar();
        svg.querySelectorAll(".td-node rect").forEach(function (r) { r.setAttribute("stroke-width", "2.5"); });
        var rect = el.querySelector("rect"); if (rect) rect.setAttribute("stroke-width", "4");
        if (state.style === "table" || state.style === "process") return;
        var start = svgPoint(e), f = C.findNode(state.root, id);
        if (!f || !f.parent) return;
        var origDx = f.node.dx || 0, origDy = f.node.dy || 0, moved = false;
        function move(ev) {
          var p = svgPoint(ev);
          if (Math.abs(p.x - start.x) + Math.abs(p.y - start.y) > 6) moved = true;
          if (!moved) return;
          f.node.dx = origDx + (p.x - start.x); f.node.dy = origDy + (p.y - start.y);
          var keep = state.view; render(); state.view = keep; applyView();
        }
        function up(ev) {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          if (!moved) return;
          var p = svgPoint(ev), target = null, best = 1e18;
          Object.keys(current.layout.pos).forEach(function (oid) {
            if (oid === id) return;
            var q = current.layout.pos[oid]; if (!q.node) return;
            var d = Math.hypot(q.x - p.x, q.y - p.y);
            if (d < best) { best = d; target = oid; }
          });
          if (target && best < 90 && C.reparent(state.root, id, target)) {
            setStatus("Moved under “" + C.findNode(state.root, target).node.text + "”.");
          }
          render();
        }
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      });
    });
    // pan on background drag
    svg.addEventListener("pointerdown", function (e) {
      if (e.target !== svg && e.target.tagName !== "rect") return;
      var v0 = Object.assign({}, state.view || current.vb), sx = e.clientX, sy = e.clientY;
      var r = svg.getBoundingClientRect();
      function move(ev) {
        state.view = { x: v0.x - ((ev.clientX - sx) / r.width) * v0.w, y: v0.y - ((ev.clientY - sy) / r.height) * v0.h, w: v0.w, h: v0.h };
        applyView();
      }
      function up() { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); }
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
    svg.addEventListener("wheel", function (e) {
      e.preventDefault();
      zoom(e.deltaY < 0 ? 0.88 : 1.14);
    }, { passive: false });
  }
  function zoom(factor) {
    var v = Object.assign({}, state.view || current.vb);
    var cx = v.x + v.w / 2, cy = v.y + v.h / 2;
    v.w *= factor; v.h *= factor; v.x = cx - v.w / 2; v.y = cy - v.h / 2;
    state.view = v; applyView();
  }
  function editInline(el, value, done) {
    var r = el.getBoundingClientRect(), stage = $("td-stage-wrap").getBoundingClientRect();
    var input = $("td-rename");
    input.value = value; input.hidden = false;
    input.style.left = (r.left - stage.left) + "px"; input.style.top = (r.top - stage.top) + "px";
    input.style.width = Math.max(160, r.width) + "px";
    input.focus(); input.select();
    function finish(save) {
      input.hidden = true;
      input.onkeydown = null; input.onblur = null;
      if (save && input.value.trim()) done(input.value.trim());
    }
    input.onkeydown = function (e) { if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); };
    input.onblur = function () { finish(true); };
  }
  function renameSelected() {
    var f = C.findNode(state.root, state.selectedId); if (!f) return;
    var el = document.querySelector('.td-node[data-id="' + state.selectedId + '"]');
    if (el) editInline(el, f.node.text, function (val) { f.node.text = val; render(); });
  }
  function updateToolbar() {
    var f = state.selectedId ? C.findNode(state.root, state.selectedId) : null;
    $("td-selected").textContent = f ? "Selected: " + f.node.text : "Click an idea to select it — double-click to rename, drag onto another idea to move it.";
    $("td-del").disabled = !f || !f.parent;
    $("td-add-child").disabled = !f;
    $("td-add-sibling").disabled = !f;
    $("td-rename-btn").disabled = !f;
  }
  function setStatus(msg) { $("td-status").textContent = msg; var m = $("td-status-main"); if (m) m.textContent = msg; }

  /* ---------- export ---------- */
  function download(name, blob) {
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  }
  function fileBase() { return (state.root.text || "diagram").toLowerCase().replace(/[^a-z0-9\u00C0-\u1EF9]+/gi, "-").replace(/^-|-$/g, "") || "diagram"; }
  function exportPNG() {
    var keep = state.view; state.view = null;
    var r = renderSVG(); state.view = keep;
    var scale = 2, img = new Image();
    img.onload = function () {
      var cv = document.createElement("canvas");
      cv.width = Math.round(r.vb.w * scale); cv.height = Math.round(r.vb.h * scale);
      cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
      cv.toBlob(function (b) { download(fileBase() + ".png", b); setStatus("PNG saved — made on your device."); }, "image/png");
    };
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(r.svg);
  }
  function exportPDF() {
    var keep = state.view; state.view = null;
    var r = renderSVG(); state.view = keep;
    var w = window.open("", "_blank");
    if (!w) { setStatus("Popup blocked — allow popups to print/PDF, or export PNG instead."); return; }
    w.document.write("<!DOCTYPE html><title>" + esc(state.root.text) + "</title>" +
      "<style>@page{size:landscape;margin:10mm}body{margin:0}svg{width:100%;height:auto}</style>" + r.svg +
      "<script>window.onload=function(){window.print()}<\/script>");
    w.document.close();
    setStatus("Print dialog opened — choose “Save as PDF”.");
  }

  /* ---------- documents ---------- */
  function refreshDocList() {
    var list = $("td-docs"); list.innerHTML = "";
    var all = docs();
    if (!all.length) { list.innerHTML = '<p class="td-dim">Nothing saved yet. Saved diagrams live only in this browser.</p>'; return; }
    all.forEach(function (d) {
      var row = document.createElement("div"); row.className = "td-doc";
      var open = document.createElement("button"); open.type = "button"; open.className = "td-doc-open";
      open.textContent = d.title;
      open.onclick = function () {
        state.root = C.reassignIds(C.cloneTree(d.root));
        state.style = d.style || "mindmap"; state.headers = d.headers || [];
        state.custom = Object.assign({}, DEFAULT_CUSTOM, d.custom || {});
        state.docId = d.id; state.selectedId = state.root.id; state.view = null;
        $("td-input").value = d.text || "";
        syncControls(); render();
        setStatus("Opened “" + d.title + "”.");
      };
      var del = document.createElement("button"); del.type = "button"; del.className = "td-doc-del"; del.textContent = "✕";
      del.title = "Delete saved diagram";
      del.onclick = function () { saveJSON("td-docs", docs().filter(function (x) { return x.id !== d.id; })); refreshDocList(); };
      row.appendChild(open); row.appendChild(del); list.appendChild(row);
    });
  }
  function saveDoc() {
    var all = docs();
    var entry = { id: state.docId || "d" + Date.now(), title: state.root.text || "Untitled",
      root: C.cloneTree(state.root), style: state.style, headers: state.headers,
      custom: state.custom, text: $("td-input").value, savedAt: Date.now() };
    var i = all.findIndex(function (d) { return d.id === entry.id; });
    if (i >= 0) all[i] = entry; else all.unshift(entry);
    saveJSON("td-docs", all.slice(0, 40));
    state.docId = entry.id;
    refreshDocList();
    setStatus("Saved on this device. Nothing was uploaded.");
  }

  /* ---------- controls ---------- */
  function syncControls() {
    document.querySelectorAll(".td-tab").forEach(function (b) {
      b.classList.toggle("on", b.getAttribute("data-style") === state.style);
    });
    $("td-font").value = state.custom.font;
    $("td-theme").value = state.custom.theme;
    $("td-palette").value = state.custom.palette;
    $("td-shape").value = state.custom.shape;
    $("td-connector").value = state.custom.connector;
    $("td-bg").value = state.custom.bg;
  }
  function makeDiagram() {
    var text = $("td-input").value;
    if (!text.trim()) { setStatus("Paste some text first — or load the sample."); return; }
    state.root = C.parseText(text);
    state.headers = []; state.docId = null; state.selectedId = state.root.id; state.view = null;
    render();
    setStatus("✓ Diagram made — " + C.countNodes(state.root) + " ideas. Switch styles above; your edits carry over.");
    var wrap = $("td-stage-wrap");
    if (wrap && wrap.scrollIntoView) {
      var r = wrap.getBoundingClientRect();
      if (r.top < 0 || r.top > window.innerHeight * 0.6) wrap.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function init() {
    state.custom = Object.assign({}, DEFAULT_CUSTOM, loadJSON("td-settings", {}));
    var auto = loadJSON("td-autosave", null);
    if (auto && auto.root) {
      state.root = C.reassignIds(auto.root); state.style = auto.style || "mindmap";
      state.headers = auto.headers || []; $("td-input").value = auto.text || "";
    } else {
      $("td-input").value = SAMPLE;
      state.root = C.parseText(SAMPLE);
    }
    state.selectedId = state.root.id;

    $("td-make").onclick = makeDiagram;
    $("td-sample").onclick = function () { $("td-input").value = SAMPLE; makeDiagram(); };
    $("td-clear").onclick = function () { $("td-input").value = ""; $("td-input").focus(); };
    document.querySelectorAll(".td-tab").forEach(function (b) {
      b.onclick = function () { state.style = b.getAttribute("data-style"); state.view = null; syncControls(); render(); };
    });
    [["td-font", "font"], ["td-theme", "theme"], ["td-palette", "palette"],
     ["td-shape", "shape"], ["td-connector", "connector"], ["td-bg", "bg"]].forEach(function (pair) {
      $(pair[0]).onchange = function () {
        state.custom[pair[1]] = $(pair[0]).value; persistSettings(); render();
      };
    });
    $("td-add-child").onclick = function () { var n = C.addChild(state.root, state.selectedId); if (n) { state.selectedId = n.id; render(); renameSelected(); } };
    $("td-add-sibling").onclick = function () { var n = C.addSibling(state.root, state.selectedId); if (n) { state.selectedId = n.id; render(); renameSelected(); } };
    $("td-rename-btn").onclick = renameSelected;
    $("td-del").onclick = function () {
      var f = C.findNode(state.root, state.selectedId);
      if (f && f.parent && C.removeNode(state.root, state.selectedId)) { state.selectedId = f.parent.id; render(); }
    };
    document.querySelectorAll(".td-swatch").forEach(function (b) {
      b.onclick = function () {
        var f = C.findNode(state.root, state.selectedId);
        if (f) { f.node.color = b.getAttribute("data-color") || null; render(); }
      };
    });
    $("td-zoom-in").onclick = function () { zoom(0.8); };
    $("td-zoom-out").onclick = function () { zoom(1.25); };
    $("td-zoom-fit").onclick = function () { state.view = null; applyView(); };
    $("td-save").onclick = saveDoc;
    $("td-export-png").onclick = exportPNG;
    $("td-export-pdf").onclick = exportPDF;
    $("td-export-opml").onclick = function () { download(fileBase() + ".opml", new Blob([C.toOPML(state.root)], { type: "text/x-opml" })); };
    $("td-export-md").onclick = function () { download(fileBase() + ".md", new Blob([C.toMarkdown(state.root)], { type: "text/markdown" })); };

    try { syncControls(); render(); refreshDocList(); }
    catch (e) { setStatus("Something failed while drawing — your text is safe above. Try MAKE DIAGRAM again."); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
