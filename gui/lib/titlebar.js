const { blobAlpha, stopsOf, lerpKeys } = require("./util.js");

function logoAnim(mode, tSec) {
  const t = tSec || 0;
  const loop = (dur, off) => ((((t / dur) + (off || 0)) % 1) + 1) % 1;
  if (mode === "working") {
    const p = loop(2.4);
    const [y, sx, sy] = lerpKeys([[0, 0, 1, 1], [0.25, -2.5, 0.96, 1.05], [0.5, 0, 1.06, 0.94], [0.75, -1.5, 0.98, 1.03], [1, 0, 1, 1]], p);
    return { x: 0, y, scale: Math.sqrt(sx * sy), rotate: 0 };
  }
  if (mode === "completed") {
    const p = loop(2.2);
    const [y, s, rot] = lerpKeys([[0, 0, 1, 0], [0.25, -4, 1.06, -6], [0.5, 0, 0.98, 4], [0.75, -3, 1.05, 5], [1, 0, 1, 0]], p);
    return { x: 0, y, scale: s, rotate: rot };
  }
  if (mode === "error") {
    const p = loop(1.1);
    // errorLogoJitter 1.1s steps(2, end): snap between keyframes.
    const K = [
      [0, 0, 0, 1, 0],
      [0.12, -1.5, 1, 1.04, -2],
      [0.24, 1.5, -1, 0.97, 2],
      [0.36, -1, -1.5, 1.05, -1.5],
      [0.48, 1.5, 1, 0.98, 1.5],
      [0.6, 0, 0, 1.02, 0],
      [0.72, -1.5, 0.5, 1.06, -2.5],
      [0.84, 1, -1, 0.98, 1],
      [1, 0, 0, 1, 0],
    ];
    let v = K[K.length - 1];
    for (let i = 1; i < K.length; i++) {
      if (p < K[i][0]) { v = K[i]; break; }
    }
    return { x: v[1], y: v[2], scale: v[3], rotate: v[4] };
  }
  // idle: moteIdleFloat 3.4s
  const p = loop(3.4);
  const [y, sx, sy] = lerpKeys([[0, 0, 1, 1], [0.5, -2.5, 1.05, 0.95], [1, 0, 1, 1]], p);
  return { x: 0, y, scale: Math.sqrt(sx * sy), rotate: 0 };
}

function makeTitleCtx(tSec) {
  const W = 400;
  const H = 44;
  const t = tSec || 0;
  const out = [];
  const EM = "#10B981";
  const AM = "#F59E0B";
  const VI = "#8B5CF6";
  const RD = "#EF4444";
  const smooth = (x) => x * x * (3 - 2 * x);
  const tri = (p) => (p < 0.5 ? smooth(p * 2) : smooth((1 - p) * 2));
  const loop = (dur, off) => ((((t / dur) + (off || 0)) % 1) + 1) % 1;
  const snap = (keys, p) => {
    let v = keys[keys.length - 1];
    for (let i = 1; i < keys.length; i++) if (p < keys[i][0]) { v = keys[i]; break; }
    return v;
  };
function beam(x, width, skewDeg, stops) {
  const shift = H * Math.tan((skewDeg * Math.PI) / 180);
  out.push({
    kind: "polygon",
    points: [[x, 0], [x + width, 0], [x + width + shift, H], [x + shift, H]],
    gradient: { kind: "linear", from: [x, 0], to: [x + width, 0], stops: stopsOf(stops) },
  });
}

// CSS linear-gradient(115deg, ...) with background-size: 260% 260% and background-position 0% → 100% → 0%.
function wave115(stops, dur) {
  const a = tri(loop(dur));
  const ang = (115 * Math.PI) / 180;
  const dx = Math.sin(ang);
  const dy = -Math.cos(ang);
  const baseLen = Math.abs(W * dx) + Math.abs(H * dy);
  const span = baseLen * 2.6;
  const slide = 1.6 * a * baseLen;
  const cx = W / 2 - dx * slide;
  const cy = H / 2 - dy * slide;
  out.push({
    kind: "rect", x: 0, y: 0, w: W, h: H,
    gradient: {
      kind: "linear",
      from: [cx - (dx * span) / 2, cy - (dy * span) / 2],
      to: [cx + (dx * span) / 2, cy + (dy * span) / 2],
      stops: stopsOf(stops),
    },
  });
}

function radialBlob(cx, cy, r, stops) {
  out.push({
    kind: "circle", center: [cx, cy], radius: r,
    gradient: { kind: "radial", center: [cx, cy], radius: r, stops: stopsOf(stops) },
  });
}
  return { s: out, W, H, t, EM, AM, VI, RD, smooth, tri, loop, snap, beam, wave115, radialBlob };
}

function titleBar_idle(c) {
  const { s: out, W, H, t, EM, AM, VI, RD, smooth, tri, loop, snap, beam, wave115, radialBlob } = c;
  out.push({ kind: "rect", x: 0, y: 0, w: W, h: H, fill: "#09060E" });
  // aurora-wave-1 (6.5s): amber @ 28%/50% + violet @ 75%/45% (opacity-75)
  const a1 = tri(loop(6.5));
  const d1x = W * (-0.22 + 0.40 * a1);
  const d1y = H * (-0.10 + 0.22 * a1);
  const k1 = 1 + 0.18 * a1;
  radialBlob(W * 0.28 + d1x, H * 0.5 + d1y, 175 * k1, [[0, blobAlpha(AM, 0.72 * 0.75)], [0.45, blobAlpha(AM, 0.18 * 0.75)], [0.72, blobAlpha(AM, 0)]]);
  radialBlob(W * 0.75 + d1x, H * 0.45 + d1y, 150 * k1, [[0, blobAlpha(VI, 0.68 * 0.75)], [0.65, blobAlpha(VI, 0)]]);
  // aurora-wave-2 (8s): violet @ 70%/55% + amber @ 25%/60% (opacity-70)
  const a2 = tri(loop(8));
  const d2x = W * (0.20 - 0.40 * a2);
  const d2y = H * (0.10 - 0.22 * a2);
  const k2 = 1.1 - 0.15 * a2;
  radialBlob(W * 0.70 + d2x, H * 0.55 + d2y, 155 * k2, [[0, blobAlpha(VI, 0.75 * 0.70)], [0.45, blobAlpha(VI, 0.20 * 0.70)], [0.70, blobAlpha(VI, 0)]]);
  radialBlob(W * 0.25 + d2x, H * 0.60 + d2y, 140 * k2, [[0, blobAlpha(AM, 0.55 * 0.70)], [0.60, blobAlpha(AM, 0)]]);
  // light-streak 4.2s ease-in-out: translateX(-140% → 260%) skewX(-24deg)
  const sw = W * 0.233;
  const lp = loop(4.2);
  const lx = sw * (-1.4 + 4.0 * smooth(lp));
  const lop = lp < 0.2 ? smooth(lp / 0.2) * 0.85 : lp < 0.8 ? 0.85 : smooth((1 - lp) / 0.2) * 0.85;
  beam(lx, sw, -24, [[0, blobAlpha(AM, 0)], [0.5, blobAlpha(AM, 0.35 * lop)], [1, blobAlpha(AM, 0)]]);
  // 5 drifting embers (emberDrift 3.6s ease-out)
  const embers = [
    [0.16, 4, AM, 3.0, 0],
    [0.38, 2, "#C4B5FD", 2.0, 0.9],
    [0.56, 4, "#FBBF24", 3.0, 1.7],
    [0.72, 2, AM, 2.0, 2.4],
    [0.86, 4, "#A78BFA", 3.0, 1.2],
  ];
  const eo = (p) => (p <= 0 ? 0 : 1 - (1 - p) * (1 - p));
  embers.forEach(([fx, bottom, col, r, delay]) => {
    const p = loop(3.6, -delay / 3.6);
    const pe = eo(p);
    const tx = 18 * pe;
    const ty = 14 - 40 * pe;
    const sc = 0.6 + 0.55 * pe;
    const op = p < 0.25 ? p / 0.25 : p < 0.75 ? 1 - 0.15 * ((p - 0.25) / 0.5) : 0.85 * (1 - (p - 0.75) / 0.25);
    const x = W * fx + tx;
    const y = H - bottom - r + ty;
    out.push({ kind: "circle", center: [x, y], radius: r * sc, fill: blobAlpha(col, Math.max(0, op) * 0.95) });
  });
  return out;
}

function titleBar_completed(c) {
  const { s: out, W, H, t, EM, AM, VI, RD, smooth, tri, loop, snap, beam, wave115, radialBlob } = c;
  const p = loop(2.2);
  const [y, s, rot] = lerpKeys([[0, 0, 1, 0], [0.25, -4, 1.06, -6], [0.5, 0, 0.98, 4], [0.75, -3, 1.05, 5], [1, 0, 1, 0]], p);
  return { x: 0, y, scale: s, rotate: rot };
}

function titleBar_error(c) {
  const { s: out, W, H, t, EM, AM, VI, RD, smooth, tri, loop, snap, beam, wave115, radialBlob } = c;
  const p = loop(1.1);
  // errorLogoJitter 1.1s steps(2, end): snap between keyframes.
  const K = [
    [0, 0, 0, 1, 0],
    [0.12, -1.5, 1, 1.04, -2],
    [0.24, 1.5, -1, 0.97, 2],
    [0.36, -1, -1.5, 1.05, -1.5],
    [0.48, 1.5, 1, 0.98, 1.5],
    [0.6, 0, 0, 1.02, 0],
    [0.72, -1.5, 0.5, 1.06, -2.5],
    [0.84, 1, -1, 0.98, 1],
    [1, 0, 0, 1, 0],
  ];
  let v = K[K.length - 1];
  for (let i = 1; i < K.length; i++) {
    if (p < K[i][0]) { v = K[i]; break; }
  }
  return { x: v[1], y: v[2], scale: v[3], rotate: v[4] };
}

function titleBar_working(c) {
  const { s: out, W, H, t, EM, AM, VI, RD, smooth, tri, loop, snap, beam, wave115, radialBlob } = c;
// running / working
out.push({ kind: "rect", x: 0, y: 0, w: W, h: H, fill: "#000000" });
wave115([
  [0, "#000000F2"],
  [0.22, blobAlpha(EM, 0.32)],
  [0.45, blobAlpha(AM, 0.28)],
  [0.68, blobAlpha(EM, 0.36)],
  [0.85, blobAlpha(AM, 0.22)],
  [1, "#000000F2"],
], 4.5);
// running-grid-lines: 16px grid, gridScroll 2.2s linear (bg-position 0 0 → 24px 12px)
const gx = ((t * 24) / 2.2) % 16;
const gy = ((t * 12) / 2.2) % 16;
let gridV = "";
for (let x = -16 + gx; x < W; x += 16) {
  gridV += "M" + x.toFixed(1) + " 0L" + x.toFixed(1) + " " + H + " ";
}
let gridH = "";
for (let y = -16 + gy; y < H; y += 16) {
  gridH += "M0 " + y.toFixed(1) + "L" + W + " " + y.toFixed(1) + " ";
}
out.push({ kind: "path", d: gridV, stroke: blobAlpha(EM, 0.18 * 0.75), strokeWidth: 1 });
out.push({ kind: "path", d: gridH, stroke: blobAlpha(AM, 0.14 * 0.75), strokeWidth: 1 });
// energy beams: emerald 2.6s, amber 3.4s delay 1.1s; translateX(-140% → 340%) skewX(-24deg)
const bw1 = W * 0.233;
const bp1 = smooth(loop(2.6));
beam(bw1 * (-1.4 + 4.8 * bp1), bw1, -24, [[0, blobAlpha(EM, 0)], [0.5, blobAlpha(EM, 0.55)], [1, blobAlpha(EM, 0)]]);
const bw2 = W * 0.20;
const bp2 = smooth(loop(3.4, -1.1 / 3.4));
beam(bw2 * (-1.4 + 4.8 * bp2), bw2, -24, [[0, blobAlpha(AM, 0)], [0.5, blobAlpha(AM, 0.45)], [1, blobAlpha(AM, 0)]]);
// 4 floating particles (particleFloat 2s ease-in-out)
const pts = [
  [0.24, 0.65, EM, 3.0, 0],
  [0.42, 0.72, AM, 2.0, 0.55],
  [0.58, 0.60, EM, 3.0, 1.05],
  [0.71, 0.70, AM, 2.0, 1.45],
];
pts.forEach(([fx, fy, col, r, delay]) => {
  const p = loop(2.0, -delay / 2.0);
  const [yOff, sc, op] = lerpKeys([[0, 8, 0.7, 0], [0.3, 0.6, 0.85, 1], [0.7, -7, 1.06, 0.9], [1, -14, 1.2, 0]], p);
  out.push({ kind: "circle", center: [W * fx + r, H * fy + r + yOff], radius: r * sc, fill: blobAlpha(col, Math.max(0, op) * 0.95) });
});
return out;
}

function titleBarBgShapes(mode, tSec) {
  const c = makeTitleCtx(tSec);
  if (mode === "idle") return titleBar_idle(c);
  if (mode === "completed") return titleBar_completed(c);
  if (mode === "error") return titleBar_error(c);
  return titleBar_working(c);
}

function statusPingShapes(color, mode, tSec) {
  const t = tSec || 0;
  const cx = 8;
  const cy = 8;
  const core = 4;
  if (mode === "idle") {
    const p = ((t / 2.4) % 1 + 1) % 1;
    const a = p < 0.5 ? p * 2 : (1 - p) * 2;
    const sc = 0.9 + 0.35 * a;
    return [
      { kind: "circle", center: [cx, cy], radius: 9 + 3 * a, fill: blobAlpha(color, 0.25 + 0.2 * a) },
      { kind: "circle", center: [cx, cy], radius: core * sc, fill: blobAlpha(color, 0.65 + 0.35 * a) },
    ];
  }
  const dur = mode === "error" ? 0.75 : 1.0;
  const p = ((t / dur) % 1 + 1) % 1;
  const ringR = core * (1 + p);
  const ringA = (mode === "error" ? 0.85 : 0.75) * (1 - p);
  return [
    { kind: "circle", center: [cx, cy], radius: ringR, fill: blobAlpha(color, ringA) },
    { kind: "circle", center: [cx, cy], radius: core, fill: color },
  ];
}

module.exports = { logoAnim, titleBarBgShapes, statusPingShapes };
