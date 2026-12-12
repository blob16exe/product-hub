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

  /* Parse pasted text into a tree. Returns root node.
   * Rules: # heading = depth by #'s; "1." / "1)" numbered and - * • + bullets
   * nest by indentation; a bold-only line acts as a heading one level below
   * the current heading; plain lines become nodes under the current heading;
   * blank lines separate paragraphs. First heading (or first short line)
   * becomes the root. */
  function parseText(text) {
    var lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    var root = null;
    var stack = []; // {node, level}
    var headingLevel = 0;

    function attach(node, level) {
      if (!root) { root = node; stack = [{ node: node, level: 0 }]; return; }
      if (level <= 0) level = 1;
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
      stack[stack.length - 1].node.children.push(node);
      stack.push({ node: node, level: level });
    }

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      if (!raw.trim()) continue;
      var indent = 0, m;
      var lead = raw.match(/^[\t ]*/)[0];
      indent = lead.replace(/\t/g, "  ").length;

      if ((m = raw.match(/^\s*(#{1,6})\s+(.+)$/))) {
        headingLevel = m[1].length;
        var h = mkNode(cleanText(m[2]));
        if (!root) { root = h; stack = [{ node: h, level: 0 }]; }
        else attach(h, headingLevel - 1); // ## level1 under # root, ### level2
        continue;
      }
      if ((m = raw.match(/^(\s*)(?:[-*•+]|\d{1,3}[.)])\s+(.+)$/))) {
        var lvl = Math.max(headingLevel, 1) + Math.floor(indent / 2);
        attach(mkNode(cleanText(m[2])), lvl);
        continue;
      }
      var trimmed = raw.trim();
      if (/^\*\*.+\*\*:?$/.test(trimmed) && trimmed.length < 120) {
        attach(mkNode(cleanText(trimmed.replace(/:$/, ""))), Math.max(headingLevel, 1));
        continue;
      }
      // plain line
      if (!root) {
        if (trimmed.length <= 80) { root = mkNode(cleanText(trimmed)); stack = [{ node: root, level: 0 }]; continue; }
        root = mkNode("My diagram"); stack = [{ node: root, level: 0 }];
      }
      attach(mkNode(cleanText(trimmed)), Math.max(headingLevel, 0) + 1 + Math.floor(indent / 2));
    }
    if (!root) root = mkNode("My diagram");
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
      if (!n.children.length) return pad + '<outline text="' + xmlEsc(n.text) + '"/>\n';
      return pad + '<outline text="' + xmlEsc(n.text) + '">\n' +
        n.children.map(function (c) { return out(c, d + 1); }).join("") + pad + "</outline>\n";
    }
    return '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n<head><title>' + xmlEsc(root.text) +
      "</title></head>\n<body>\n" + out(root, 1) + "</body>\n</opml>\n";
  }
  function toMarkdown(root) {
    var lines = ["# " + root.text, ""];
    function out(n, d) {
      n.children.forEach(function (c) {
        if (d === 0) lines.push("## " + c.text);
        else lines.push(new Array(d).join("  ") + "- " + c.text);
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

  var api = { mkNode: mkNode, resetUid: resetUid, parseText: parseText, findNode: findNode,
    isDescendant: isDescendant, addChild: addChild, addSibling: addSibling, removeNode: removeNode,
    reparent: reparent, countNodes: countNodes, maxDepth: maxDepth, cloneTree: cloneTree,
    reassignIds: reassignIds, toOPML: toOPML, toMarkdown: toMarkdown, wrapText: wrapText, xmlEsc: xmlEsc };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.TDCore = api;
})(typeof window !== "undefined" ? window : globalThis);
