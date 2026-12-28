const { ROLE_TITLES, ROLE_INITIALS, C } = require("./constants.js");

function alphaHex(a) {
  const clamped = Math.max(0, Math.min(1, a));
  const n = Math.round(clamped * 255);
  return (n < 16 ? "0" : "") + n.toString(16);
}

function roleTitle(role) {
  const r = String(role || "worker").toLowerCase();
  if (ROLE_TITLES[r]) return ROLE_TITLES[r];
  return r ? r.charAt(0).toUpperCase() + r.slice(1) : "Worker";
}

function roleInitials(role) {
  const r = String(role || "worker").toLowerCase();
  if (ROLE_INITIALS[r]) return ROLE_INITIALS[r];
  const t = roleTitle(role).replace(/[^A-Za-z]/g, "");
  return (t.slice(0, 2) || "WK").toUpperCase();
}

function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  try {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function stopsOf(pairs) {
  return pairs.map((p) => ({ offset: p[0], color: p[1] }));
}

function blobAlpha(hex, a) {
  const c = String(hex || "").replace("#", "");
  const base = c.length >= 6 ? c.slice(0, 6) : "FFFFFF";
  const n = Math.max(0, Math.min(1, a));
  return "#" + base + (n < 1 / 255 ? "00" : Math.round(n * 255).toString(16).padStart(2, "0"));
}

function hexAlpha2(a) {
  const n = Math.max(0, Math.min(1, a));
  return n < 1 / 255 ? "00" : Math.round(n * 255).toString(16).padStart(2, "0");
}

function fadeColor(color, k) {
  if (typeof color !== "string" || color[0] !== "#") return color;
  const hex = color.slice(1);
  if (hex.length === 6) return "#" + hex + hexAlpha2(k);
  if (hex.length === 8) return "#" + hex.slice(0, 6) + hexAlpha2((parseInt(hex.slice(6), 16) / 255) * k);
  return color;
}

function applyFadeToShapes(shapes, from, k) {
  for (let i = from; i < shapes.length; i++) {
    const sh = shapes[i];
    if (!sh || typeof sh !== "object") continue;
    if (sh.fill) sh.fill = fadeColor(sh.fill, k);
    if (sh.stroke) sh.stroke = fadeColor(sh.stroke, k);
    if (sh.color) sh.color = fadeColor(sh.color, k);
    if (sh.gradient && Array.isArray(sh.gradient.stops)) {
      sh.gradient = {
        ...sh.gradient,
        stops: sh.gradient.stops.map((st) => ({ ...st, color: fadeColor(st.color, k) })),
      };
    }
  }
}

function lerpKeys(keys, p) {
  for (let i = 1; i < keys.length; i++) {
    if (p <= keys[i][0]) {
      const a = keys[i - 1];
      const b = keys[i];
      const f = (p - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return a.slice(1).map((v, j) => v + (b[j + 1] - v) * f);
    }
  }
  return keys[keys.length - 1].slice(1);
}

function mixHex(a, b, t) {
  const ca = String(a || "#000000").replace("#", "");
  const cb = String(b || "#000000").replace("#", "");
  const pa = ca.length >= 6 ? ca.slice(0, 6) : "000000";
  const pb = cb.length >= 6 ? cb.slice(0, 6) : "000000";
  const k = Math.max(0, Math.min(1, t));
  const out = [0, 1, 2].map((i) => {
    const va = parseInt(pa.slice(i * 2, i * 2 + 2), 16) || 0;
    const vb = parseInt(pb.slice(i * 2, i * 2 + 2), 16) || 0;
    return Math.round(va + (vb - va) * k).toString(16).padStart(2, "0");
  });
  return "#" + out.join("").toUpperCase();
}

function canvasEllipse(cx, cy, rx, ry, n) {
  const pts = [];
  const count = n || 14;
  for (let k = 0; k < count; k++) {
    const a = (Math.PI * 2 * k) / count;
    pts.push([Number((cx + rx * Math.cos(a)).toFixed(1)), Number((cy + ry * Math.sin(a)).toFixed(1))]);
  }
  return pts;
}

function starPoints(cx, cy, rOuter, rInner) {
  const pts = [];
  for (let k = 0; k < 8; k++) {
    const r = k % 2 === 0 ? rOuter : rInner;
    const a = (Math.PI / 4) * k - Math.PI / 2;
    pts.push([Number((cx + r * Math.cos(a)).toFixed(1)), Number((cy + r * Math.sin(a)).toFixed(1))]);
  }
  return pts;
}


function toneFor(value) {
  const v = String(value || "").toLowerCase();
  if (v === "working" || v === "assigned" || v === "open") return C.honeyBright;
  if (v === "waiting" || v === "done" || v === "verdict" || v === "handoff" || v === "complete") return C.ok;
  if (v === "killed" || v === "blocked" || v === "alert" || v === "failed") return C.err;
  if (v === "question" || v === "brief" || v === "progress") return C.honey;
  return C.muted;
}

module.exports = { toneFor, alphaHex, roleTitle, roleInitials, fmtTime, stopsOf, blobAlpha, hexAlpha2, fadeColor, applyFadeToShapes, lerpKeys, mixHex, canvasEllipse, starPoints };
