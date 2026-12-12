/* Text-to-Diagram core: structure parser, tree ops, exporters.
 * Pure logic, no DOM — unit-testable in node, loaded in browser as window.TDCore.
 * No AI: the tree comes only from headings, numbered lists, bullets, indentation. */
(function (global) {
  "use strict";
  var uid = 1;
  function mkNode(text) { return { id: "n" + (uid++), text: text || "", children: [], collapsed: false, color: null, dx: 0, dy: 0 }; }
  function resetUid(n) { uid = n || 1; }

  function cleanText(s) {
    return s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1")
            .replace(/\*(.+?)\*/g, "$1").replace(/`([^`]+)`/g, "$1")
            .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim();
  }

  var LEADIN_RE = /^(C\u00e1ch l\u00e0m|K\u1ebft qu\u1ea3|\u0110i\u1ec3m m\u1ea5u ch\u1ed1t|T\u00f3m l\u1ea1i|T\u00f3m t\u1eaft|L\u01b0u \u00fd|V\u00ed d\u1ee5|K\u1ebft lu\u1eadn|B\u1ea3ng t\u00f3m t\u1eaft|\u01afu \u0111i\u1ec3m|Nh\u01b0\u1ee3c \u0111i\u1ec3m|How it works|Result|Key takeaway|Note|Example|Summary)\s*:/i;
  var META_LINE_RE = /^(\u2713|\u2714|\u2192)\s|^(")?(Ok|Ch\u1ed1t|Duy\u1ec7t|\u0110\u00e3 s\u1eeda|Deploy)\b/i;

  function splitSentences(s) {
    var out = [], buf = "", i, ch, nxt;
    s = String(s || "").replace(/\s+/g, " ").trim();
    for (i = 0; i < s.length; i++) {
      ch = s[i]; buf += ch;
      if (ch === "." || ch === "!" || ch === "?" || ch === "\u2026") {
        nxt = s.slice(i + 1).replace(/^\s+/, "");
        // end of sentence only if next char starts a new sentence (upper-case, digit, quote)
        if (!nxt || /^[A-Z\u00c0-\u1ef9\u201c"'(]/.test(nxt)) { out.push(buf.trim()); buf = ""; }
      }
    }
    if (buf.trim()) out.push(buf.trim());
    return out.filter(Boolean);
  }

  /* Shorten a sentence to a readable node label (~12 words max). The full
   * sentence is kept on node.full so exports still carry the whole text. */
  function shortenLabel(s) {
    var words = String(s || "").split(/\s+/).filter(Boolean);
    if (words.length <= 12) return s;
    var ex = String(s || "").match(/\((V\u00ed d\u1ee5|Example|e\.g\.)[^)]*\)/);
    var base = null;
    for (var i = 11; i <= 15 && i < words.length; i++) {
      if (/[,;]$/.test(words[i])) { base = words.slice(0, i + 1).join(" "); break; }
    }
    if (!base) base = words.slice(0, 12).join(" ");
    if (ex) {
      // drop a dangling half-parenthetical from the cut ("(Ví" -> gone)
      var bw = base.split(/\s+/);
      while (bw.length && /^\([^)]*$/.test(bw[bw.length - 1])) bw.pop();
      base = bw.join(" ");
      if ((base + " " + ex[0]).length <= 90) return base + " " + ex[0] + "\u2026";
    }
    return base + "\u2026";
  }
  function mkSentenceNode(sentence) {
    var n = mkNode(shortenLabel(sentence));
    n.full = sentence;
    return n;
  }
  function truncTitle(s, max) {
    s = String(s || "").trim();
    if (s.length <= max) return s;
    var cut = s.slice(0, max);
    var sp = cut.lastIndexOf(" ");
    return (sp > max * 0.5 ? cut.slice(0, sp) : cut) + "\u2026";
  }

  /* Parse pasted text into a tree. Returns root node.
   * Title: first # heading, else first short standalone line, else the first
   * sentence of the first paragraph (truncated to ~60 chars). Chat/status
   * lines (starting with a checkmark or "Ok / Done / Fixed...") are skipped.
   * Lead-ins ("C\u00e1ch l\u00e0m:", "K\u1ebft qu\u1ea3:"...) become a sub-branch of
   * their section; numbered lists nest by marker number + indentation, and a
   * blank line closes the current list context. Plain paragraphs split into
   * one node per sentence, labels shortened to ~12 words (full sentence kept
   * on node.full for export). */
  function parseText(text) {
    var lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    var i, raw, m;

    // ---- pick the title first ----
    var title = null, firstPara = null;
    for (i = 0; i < lines.length; i++) {
      raw = lines[i].trim();
      if (!raw || META_LINE_RE.test(raw)) continue;
      if ((m = raw.match(/^#{1,6}\s+(.+)$/))) { title = truncTitle(cleanText(m[1]), 60); break; }
      if (/^\*\*.+\*\*:?$/.test(raw) && raw.length <= 60) { title = truncTitle(cleanText(raw.replace(/:$/, "")), 60); break; }
      if (/^(\s*)(?:[-*\u2022+]|\d{1,3}[.)])\s+/.test(raw)) continue;
      if (!firstPara) firstPara = raw;
      if (raw.length <= 60 && !/[.!?…]$/.test(raw)) { title = truncTitle(cleanText(raw), 60); break; }
      var sents = splitSentences(raw);
      if (sents.length) { title = truncTitle(sents[0], 60); break; }
      break;
    }
    var root = mkNode(title || "My diagram");
    if (firstPara && !title) root.full = firstPara;
    var stack = [{ node: root, level: 0 }];
    var section = root, sectionLevel = 0; // last heading / top-level list item
    var lead = null;                       // {node, level} active lead-in
    var listStack = [];                    // stack of {level, lastNum, indent} list contexts

    function attach(node, level) {
      if (level <= 0) level = 1;
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
      stack[stack.length - 1].node.children.push(node);
      stack.push({ node: node, level: level });
    }
    function attachSentences(sentences, level) {
      sentences.forEach(function (sen) { attach(mkSentenceNode(sen), level); });
    }

    for (i = 0; i < lines.length; i++) {
      raw = lines[i];
      if (!raw.trim()) { lead = null; listStack = []; continue; }
      if (META_LINE_RE.test(raw.trim())) continue;
      var indent = raw.match(/^[\t ]*/)[0].replace(/\t/g, "  ").length;
      var trimmed = raw.trim();

      if ((m = raw.match(/^\s*(#{1,6})\s+(.+)$/))) {
        var hl = m[1].length;
        var h = mkNode(truncTitle(cleanText(m[2]), 60));
        if (title && cleanText(m[2]) === title && !root.children.length && root.text === title) {
          // this heading IS the title already used as root — skip it
          section = root; sectionLevel = 0; lead = null; listStack = [];
          continue;
        }
        attach(h, hl - 1);
        section = h; sectionLevel = hl - 1; lead = null; listStack = [];
        continue;
      }
      if ((m = raw.match(/^(\s*)(?:[-*•+]|\d{1,3}[.)])\s+(.+)$/))) {
        var isNum = /^\s*\d{1,3}[.)]/.test(raw);
        var num = isNum ? parseInt(raw.match(/^\s*(\d{1,3})[.)]/)[1], 10) : null;
        var level;
        var topLevel = (section === root) ? 1 : sectionLevel;
        if (lead && !lead.listStarted && (num === null || num === 1)) {
          level = lead.level + 1; lead.listStarted = true;
          listStack = [{ level: level, lastNum: num === null ? 1 : num, indent: indent }];
        } else {
          if (lead && !lead.listStarted) lead = null;
          while (listStack.length > 1 && indent < listStack[listStack.length - 1].indent) listStack.pop();
          var top = listStack.length ? listStack[listStack.length - 1] : null;
          if (top && indent > top.indent) {
            level = top.level + 1;
            listStack.push({ level: level, lastNum: num === null ? 1 : num, indent: indent });
          } else if (top && num !== null && num > top.lastNum) {
            level = top.level; top.lastNum = num;
          } else if (top && num === null) {
            level = top.level; top.lastNum += 1;
          } else if (top && num !== null && num === 1 && top.lastNum > 1 && listStack.length > 1) {
            listStack.pop(); top = listStack[listStack.length - 1];
            level = top.level; top.lastNum = num;
          } else {
            level = topLevel;
            listStack = [{ level: level, lastNum: num === null ? 1 : num, indent: indent }];
          }
        }
        var content = cleanText(m[2]);
        var parts = splitSentences(content);
        var node = mkSentenceNode(parts[0] || content);
        attach(node, level);
        if (level <= 1) { section = node; sectionLevel = level; }
        if (parts.length > 1) attachSentences(parts.slice(1), level + 1);
        continue;
      }
      if (/^\*\*.+\*\*:?$/.test(trimmed) && trimmed.length < 120) {
        var b = mkNode(truncTitle(cleanText(trimmed.replace(/:$/, "")), 60));
        attach(b, sectionLevel + 1);
        section = b; sectionLevel = sectionLevel + 1; lead = null; listStack = [];
        continue;
      }
      // lead-in: "C\u00e1ch l\u00e0m:" / "K\u1ebft qu\u1ea3:" / "Result:" ...
      if ((m = trimmed.match(LEADIN_RE))) {
        var leadText = cleanText(trimmed.slice(0, m[0].length - 1));
        var leadNode = mkNode(leadText);
        var leadLevel = sectionLevel + 1;
        attach(leadNode, leadLevel);
        listStack = [];
        lead = { node: leadNode, level: leadLevel, listStarted: false };
        var rest = cleanText(trimmed.slice(m[0].length));
        if (rest) attachSentences(splitSentences(rest), leadLevel + 1);
        continue;
      }
      // short standalone line (no terminal punctuation) = section-level node
      if (trimmed.length <= 60 && !/[.!?…]$/.test(trimmed) && !/^["'(\u201c]/.test(trimmed)) {
        attach(mkNode(cleanText(trimmed)), 1);
        continue;
      }
      // plain paragraph: one node per sentence under the current context
      var lvl = lead ? lead.level + 1 : (listStack.length ? listStack[listStack.length - 1].level + 1 : sectionLevel + 1);
      attachSentences(splitSentences(trimmed), lvl);
    }
    return root;
  }

  /* ---- tree ops ---- */
  function findNode(root, id, parent) {
    if (root.id === id) return { node: root, parent: parent || null };
    for (var i = 0; i < root.children.length; i++) {
      var r = findNode(root.children[i], id, root);
      if (r) return r;
    }
    return null;
  }
  function isDescendant(node, id) {
    if (node.id === id) return true;
    return node.children.some(function (c) { return isDescendant(c, id); });
  }
  function addChild(root, parentId, text) {
    var f = findNode(root, parentId); if (!f) return null;
    var n = mkNode(text || "New idea"); f.node.children.push(n); f.node.collapsed = false; return n;
  }
  function addSibling(root, id, text) {
    var f = findNode(root, id); if (!f || !f.parent) return addChild(root, id, text);
    var n = mkNode(text || "New idea");
    f.parent.children.splice(f.parent.children.indexOf(f.node) + 1, 0, n); return n;
  }
  function removeNode(root, id) {
    var f = findNode(root, id); if (!f || !f.parent) return false;
    f.parent.children.splice(f.parent.children.indexOf(f.node), 1); return true;
  }
  function reparent(root, id, newParentId) {
    if (id === newParentId) return false;
    var f = findNode(root, id), t = findNode(root, newParentId);
    if (!f || !t || !f.parent) return false;
    if (isDescendant(f.node, newParentId)) return false;
    f.parent.children.splice(f.parent.children.indexOf(f.node), 1);
    t.node.children.push(f.node); t.node.collapsed = false;
    f.node.dx = 0; f.node.dy = 0;
    return true;
  }
  function countNodes(root) { return 1 + root.children.reduce(function (a, c) { return a + countNodes(c); }, 0); }
  function maxDepth(root) { return root.children.length ? 1 + Math.max.apply(null, root.children.map(maxDepth)) : 0; }
  function cloneTree(root) { return JSON.parse(JSON.stringify(root)); }
  function reassignIds(root) { root.id = "n" + (uid++); root.children.forEach(reassignIds); return root; }

  /* ---- exporters ---- */
  function xmlEsc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function toOPML(root) {
    function out(n, d) {
      var pad = new Array(d + 1).join("  ");
      if (!n.children.length) return pad + '<outline text="' + xmlEsc(n.full || n.text) + '"/>\n';
      return pad + '<outline text="' + xmlEsc(n.full || n.text) + '">\n' +
        n.children.map(function (c) { return out(c, d + 1); }).join("") + pad + "</outline>\n";
    }
    return '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n<head><title>' + xmlEsc(root.text) +
      "</title></head>\n<body>\n" + out(root, 1) + "</body>\n</opml>\n";
  }
  function toMarkdown(root) {
    var lines = ["# " + (root.full || root.text), ""];
    function out(n, d) {
      n.children.forEach(function (c) {
        if (d === 0) lines.push("## " + (c.full || c.text));
        else lines.push(new Array(d).join("  ") + "- " + (c.full || c.text));
        out(c, d + 1);
      });
    }
    out(root, 0);
    return lines.join("\n") + "\n";
  }

  /* Wrap node text for display: maxChars per line, maxLines, ellipsis. */
  function wrapText(text, maxChars, maxLines) {
    var words = String(text || "").split(/\s+/).filter(Boolean);
    if (!words.length) return [""];
    var lines = [], cur = "";
    words.forEach(function (w) {
      if (cur && (cur + " " + w).length > maxChars) { lines.push(cur); cur = w; }
      else cur = cur ? cur + " " + w : w;
      while (cur.length > maxChars) { lines.push(cur.slice(0, maxChars)); cur = cur.slice(maxChars); }
    });
    if (cur) lines.push(cur);
    if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = lines[maxLines - 1].replace(/…?$/, "…"); }
    return lines;
  }

  var api = { mkNode: mkNode, resetUid: resetUid, parseText: parseText, shortenLabel: shortenLabel, splitSentences: splitSentences, findNode: findNode,
    isDescendant: isDescendant, addChild: addChild, addSibling: addSibling, removeNode: removeNode,
    reparent: reparent, countNodes: countNodes, maxDepth: maxDepth, cloneTree: cloneTree,
    reassignIds: reassignIds, toOPML: toOPML, toMarkdown: toMarkdown, wrapText: wrapText, xmlEsc: xmlEsc };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.TDCore = api;
})(typeof window !== "undefined" ? window : globalThis);
