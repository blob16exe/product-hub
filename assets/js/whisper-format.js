/* Whisper Transcribe — pure formatting helpers (no DOM), unit-testable in Node.
 * Segments: [{ start: seconds, end: seconds, text: string }] */

export function stamp(t, sep) {
  if (!isFinite(t) || t < 0) t = 0;
  var ms = Math.round(t * 1000);
  var h = Math.floor(ms / 3600000);
  var m = Math.floor(ms / 60000) % 60;
  var s = Math.floor(ms / 1000) % 60;
  var milli = ms % 1000;
  function p(n, w) { return String(n).padStart(w, "0"); }
  return p(h, 2) + ":" + p(m, 2) + ":" + p(s, 2) + sep + p(milli, 3);
}

export function clockLabel(t) {
  if (!isFinite(t) || t < 0) t = 0;
  var s = Math.floor(t);
  var h = Math.floor(s / 3600);
  var m = Math.floor(s / 60) % 60;
  var sec = s % 60;
  function p(n) { return String(n).padStart(2, "0"); }
  return (h > 0 ? h + ":" + p(m) : m) + ":" + p(sec);
}

/* Clean raw pipeline chunks into sorted, non-empty segments.
 * end may be null (last chunk) — caller passes total duration as fallback. */
export function cleanSegments(chunks, totalDuration) {
  var out = [];
  (chunks || []).forEach(function (c) {
    var text = (c.text || "").trim();
    if (!text) return;
    var start = (c.timestamp && isFinite(c.timestamp[0])) ? c.timestamp[0] : 0;
    var end = (c.timestamp && isFinite(c.timestamp[1])) ? c.timestamp[1] : null;
    if (end === null || end <= start) {
      end = (isFinite(totalDuration) && totalDuration > start) ? totalDuration : start + 2;
    }
    out.push({ start: start, end: end, text: text });
  });
  out.sort(function (a, b) { return a.start - b.start; });
  return out;
}

export function toSRT(segments) {
  return segments.map(function (s, i) {
    return (i + 1) + "\n" + stamp(s.start, ",") + " --> " + stamp(s.end, ",") + "\n" + s.text;
  }).join("\n\n") + (segments.length ? "\n" : "");
}

export function toVTT(segments) {
  return "WEBVTT\n\n" + segments.map(function (s) {
    return stamp(s.start, ".") + " --> " + stamp(s.end, ".") + "\n" + s.text;
  }).join("\n\n") + (segments.length ? "\n" : "");
}

export function toTXT(segments, withTimestamps) {
  if (!withTimestamps) return segments.map(function (s) { return s.text; }).join(" ") + "\n";
  return segments.map(function (s) {
    return "[" + clockLabel(s.start) + "] " + s.text;
  }).join("\n") + "\n";
}
