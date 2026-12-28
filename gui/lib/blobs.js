const { BLOB_STYLE, MODE_CONFIG, IDLE_CREW, BLOB_FADE_MS, STALE_WORKING_MS } = require("./constants.js");
const { blobAlpha, canvasEllipse, starPoints } = require("./util.js");

const BLOB_FRACTIONS = [
  [0.78, 0.14],
  [0.9, 0.86],
  [0.1, 0.88],
  [0.2, 0.14],
  [0.74, 0.56],
  [0.32, 0.8],
  [0.6, 0.92],
];

function pyFix(v) {
  return Number.isFinite(v) ? v : 0;
}

function createBlobs(state) {
  function isMemberStaleWorking(m, now) {
    if (!m) return false;
    const r = String(m.state || "").toLowerCase();
    if (r !== "working") return false;
    const ts = Number(m.lastActiveAt || 0);
    return ts > 0 && now - ts > STALE_WORKING_MS;
  }

  function blobModeFromSnapshot(snap, now) {
    if (!snap || !snap.board) return "idle";
    const t = typeof now === "number" ? now : Date.now();
    const board = snap.board;
    const members = Array.isArray(snap.members) ? snap.members : [];
    const tasks = Array.isArray(snap.tasks) ? snap.tasks : [];
    const status = String(board.status || "").toLowerCase();
    if (status === "error") return "error";
    const activeWorking = members.some(
      (m) => String(m && m.state).toLowerCase() === "working" && !isMemberStaleWorking(m, t),
    );
    const hardError =
      members.some((m) => ["error", "failed"].includes(String(m && m.state).toLowerCase())) ||
      tasks.some((tk) => ["failed", "error"].includes(String(tk && tk.status).toLowerCase()));
    const softBlocked =
      members.some((m) => String(m && m.state).toLowerCase() === "killed") ||
      tasks.some((tk) => String(tk && tk.status).toLowerCase() === "blocked");
    // Killed/replaced workers and blocked tasks must not flip an actively running board into error.
    if (activeWorking) return "working";
    if (hardError || softBlocked) return "error";
    const done = tasks.filter((tk) => String(tk && tk.status).toLowerCase() === "done").length;
    if (status === "completed" || (tasks.length > 0 && done === tasks.length)) return "completed";
    return "idle";
  }

  function blobStateFor(rawState, mode, index) {
    const r = String(rawState || "").toLowerCase();
    if (mode === "completed") return "done";
    if (mode === "idle") {
      if (r === "killed" || r === "stopped") return "killed";
      if (r === "idle" || r === "hibernating") return r;
      return index % 3 === 2 ? "idle" : "hibernating";
    }
    if (mode === "error") {
      if (r === "killed" || r === "stopped") return "killed";
      if (["error", "failed", "blocked"].includes(r)) return "error";
      return "idle";
    }
    if (r === "killed" || r === "stopped") return "killed";
    if (["working", "active", "assigned", "open"].includes(r)) return "working";
    if (["waiting", "pending", "queued"].includes(r)) return "waiting";
    if (["error", "failed", "blocked"].includes(r)) return "error";
    return "waiting";
  }

  function buildBlobRoster(snap, mode, now) {
    const t = typeof now === "number" ? now : Date.now();
    const members = snap && Array.isArray(snap.members) ? snap.members.filter(Boolean) : [];
    const base =
      members.length > 0
        ? members.map((m, i) => {
            const raw = String(m.state || "waiting").toLowerCase();
            const retired = raw === "killed" || raw === "stopped";
            const retiredAge = retired ? Math.max(0, t - Number(m.lastActiveAt || 0)) : 0;
            const fade = retired ? Math.max(0, 1 - retiredAge / BLOB_FADE_MS) : 1;
            return {
              name: String(m.name || "worker" + (i + 1)),
              role: String(m.role || "worker"),
              rawState: isMemberStaleWorking(m, t)
                ? mode === "idle"
                  ? "idle"
                  : "waiting"
                : String(m.state || "waiting"),
              modelId: String(m.modelId || ""),
              activity: isMemberStaleWorking(m, t) ? "" : String(m.activity || ""),
              fade,
            };
          })
        : IDLE_CREW.map((m) => ({ name: m.name, role: m.role, rawState: m.state, modelId: "", activity: "", fade: 1 }));
    return base
      .filter((b) => b.fade > 0.02)
      .slice(0, 24)
      .map((b, i) => ({ ...b, state: blobStateFor(b.rawState, mode, i) }));
  }

  function blobCounts(roster, mode) {
    const counts = { working: 0, waiting: 0, done: 0, error: 0, killed: 0, idle: 0, hibernating: 0 };
    roster.forEach((b) => {
      if (counts[b.state] !== undefined) counts[b.state] += 1;
    });
    if (mode === "working") {
      const parts = [(counts.working || 0) + " working", (counts.waiting || 0) + " waiting"];
      if (counts.killed) parts.push(counts.killed + " stopped");
      return parts.join(" · ");
    }
    if (mode === "completed") return roster.length + " done · celebrating";
    if (mode === "error") {
      const parts = [];
      if (counts.error) parts.push(counts.error + " error");
      if (counts.killed) parts.push(counts.killed + " stopped");
      parts.push((counts.idle || 0) + " idle");
      return parts.join(" · ");
    }
    return (counts.hibernating || 0) + " hibernating · " + (counts.idle || 0) + " idle";
  }

  function pushZglyph(shapes, x, y, size, color) {
    shapes.push({
      kind: "path",
      d: "M " + x.toFixed(1) + " " + y.toFixed(1) + " L " + (x + size).toFixed(1) + " " + y.toFixed(1) + " L " + x.toFixed(1) + " " + (y + size).toFixed(1) + " L " + (x + size).toFixed(1) + " " + (y + size).toFixed(1),
      stroke: color,
      strokeWidth: Math.max(1.2, size * 0.18),
      cap: "round",
      join: "round",
    });
  }

  function blobHome(index) {
      const f = BLOB_FRACTIONS[index % BLOB_FRACTIONS.length];
      return [f[0] * state.globalW, f[1] * state.globalH];
    }

    function pushBlobShape(o) {
    let { shapes, blob, idx, sec, animate, now } = o;
    const fadeK = Number.isFinite(blob.fade) ? blob.fade : 1;
    const fadeStart = shapes.length;
    const awake = !!blob.awake;
    animate = animate && (awake || blob.state === "working" || blob.state === "done" || blob.state === "error");
    let st = BLOB_STYLE[blob.state] || BLOB_STYLE.waiting;
    if (awake && st.eyes === "closed") st = { ...st, eyes: "open" };
    const base = Number.isFinite(blob.x) && Number.isFinite(blob.y) ? [blob.x, blob.y] : blobHome(idx);
    const depthScale = Number.isFinite(blob.depthScale) ? blob.depthScale : 1;
    const sq = Number.isFinite(blob.squeeze) ? blob.squeeze : 0;
    const scale = (idx === 6 ? 0.92 : 0.98) * depthScale;
    const bounceOffset = Number.isFinite(blob.bounceOffset) ? blob.bounceOffset : 0;

    let dx = 0;
    let dy = 0;
    let stretch = Number.isFinite(blob.elasticWave) ? -blob.elasticWave * 0.28 : 0;
    if (animate) {
      if (blob.state === "working" || blob.state === "done" || awake) {
        dx = Math.sin(sec * 2.1 + idx * 1.1) * 2.0;
        dy = Math.sin(sec * 3.2 + idx * 1.4) * 3.0;
      } else if (blob.state === "waiting") {
        dx = Math.sin(sec * 1.6 + idx) * 1.6;
        dy = Math.sin(sec * 2.3 + idx) * 2.4;
      } else if (blob.state === "hibernating" || blob.state === "idle") {
        dx = Math.sin(sec * 1.4 + idx) * 1.3;
        dy = Math.sin(sec * 1.9 + idx) * 2.0;
      } else if (blob.state === "error") {
        dx = Math.sin(sec * 26 + idx) * 4;
        dy = Math.sin(sec * 7 + idx) * 2;
      }
    }

    const cx = base[0] + dx;
    const cy = base[1] + dy - bounceOffset;
    const sx = Math.max(0.35, scale * (1 - sq * 0.52) * (1 - stretch * 0.38));
    const sy = Math.max(0.45, scale * (1 + sq * 0.78) * (1 + stretch * 0.44));

    shapes.push({ kind: "polygon", points: canvasEllipse(cx, cy + 24 * scale, 18 * scale, 4.4 * scale, 12), fill: "#000000AA" });
    if (blob.reading) {
      const bx = cx + 24 * scale;
      const by = cy - 28 * scale;
      shapes.push({ kind: "circle", center: [bx - 8 * scale, by + 4 * scale], radius: 3.2 * scale, fill: "#F3F4F6" });
      shapes.push({ kind: "circle", center: [bx, by], radius: 4.4 * scale, fill: "#F3F4F6" });
      shapes.push({ kind: "circle", center: [bx + 8 * scale, by + 4 * scale], radius: 3.2 * scale, fill: "#F3F4F6" });
    }

    if (blob.state === "working" || awake) {
      const pulse = animate ? 0.5 + 0.5 * Math.sin(sec * 4 + idx) : 0.5;
      shapes.push({
        kind: "circle",
        center: [cx, cy],
        radius: 34 * scale,
        gradient: {
          kind: "radial",
          center: [cx, cy],
          radius: 34 * scale,
          stops: [
            { offset: 0, color: blobAlpha(st.base, 0.22 + pulse * 0.1) },
            { offset: 0.6, color: blobAlpha(st.base, 0.08) },
            { offset: 1, color: blobAlpha(st.base, 0) },
          ],
        },
      });
      shapes.push({
        kind: "circle",
        center: [cx, cy],
        radius: (28 + pulse * 5) * scale,
        stroke: blobAlpha(st.base, 0.40 + pulse * 0.22),
        strokeWidth: 1.3,
      });
      shapes.push({
        kind: "circle",
        center: [cx, cy],
        radius: (33 + pulse * 6) * scale,
        stroke: blobAlpha(st.hi, 0.16 + pulse * 0.12),
        strokeWidth: 0.9,
        dash: [4, 4],
      });
      const gx = cx + 23 * scale;
      const gy = cy - 23 * scale;
      shapes.push({ kind: "circle", center: [gx, gy], radius: 4.6 * scale, stroke: st.hi, strokeWidth: 1.4 });
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI * 2 * k) / 6 + (animate ? sec * 2.4 : 0);
        shapes.push({
          kind: "line",
          from: [gx + Math.cos(a) * 5.6 * scale, gy + Math.sin(a) * 5.6 * scale],
          to: [gx + Math.cos(a) * 9.4 * scale, gy + Math.sin(a) * 9.4 * scale],
          color: st.hi,
          width: 1.5,
          cap: "round",
        });
      }
    }

    if (blob.state === "done" || awake) {
      for (let k = 0; k < 3; k++) {
        const a = (animate ? sec * 1.6 : 0) + k * 2.1 + idx;
        const fx = cx + Math.cos(a) * 31 * scale;
        const fy = cy + Math.sin(a) * 25 * scale;
        const r = 3 + 1.4 * Math.sin(sec * 4 + k);
        shapes.push({ kind: "polygon", points: starPoints(fx, fy, r + 1.6, r * 0.45), fill: "#FDE68A" });
      }
    }

    if (blob.state === "error") {
      const dxDrop = cx + 22 * scale;
      const dyDrop = cy - 22 * scale;
      const rDrop = 4.2 * scale;
      shapes.push({
        kind: "path",
        d: "M " + dxDrop.toFixed(1) + " " + (dyDrop - rDrop * 1.6).toFixed(1) +
          " C " + (dxDrop + rDrop * 1.1).toFixed(1) + " " + (dyDrop - rDrop * 0.2).toFixed(1) +
          ", " + (dxDrop + rDrop * 1.1).toFixed(1) + " " + (dyDrop + rDrop).toFixed(1) +
          ", " + dxDrop.toFixed(1) + " " + (dyDrop + rDrop).toFixed(1) +
          " C " + (dxDrop - rDrop * 1.1).toFixed(1) + " " + (dyDrop + rDrop).toFixed(1) +
          ", " + (dxDrop - rDrop * 1.1).toFixed(1) + " " + (dyDrop - rDrop * 0.2).toFixed(1) +
          ", " + dxDrop.toFixed(1) + " " + (dyDrop - rDrop * 1.6).toFixed(1) + " Z",
        fill: "#60A5FA",
        stroke: "#BFDBFE",
        strokeWidth: 0.7,
      });
      shapes.push({
        kind: "circle",
        center: [Number((dxDrop - 1.2 * scale).toFixed(1)), Number((dyDrop + 0.3 * scale).toFixed(1))],
        radius: 1.0 * scale,
        fill: "#FFFFFFCC",
      });
    }

    if (blob.state === "hibernating" || blob.state === "idle") {
      for (let k = 0; k < 2; k++) {
        const phase = animate ? ((sec * 16 + k * 8 + idx * 4) % 32) / 32 : k / 4;
        const zx = cx + (18 + phase * 16) * scale;
        const zy = cy - (20 + phase * 30) * scale;
        pushZglyph(shapes, zx, zy, (9.5 - phase * 3.2) * scale, blobAlpha(st.hi, 0.9 - phase * 0.6));
      }
    }

    const p = (lx, ly) => [
      Number((cx + (lx - 32) * sx).toFixed(1)),
      Number((cy + (ly - 33) * sy).toFixed(1)),
    ];
    const D = (lx, ly) => {
      const q = p(lx, ly);
      return q[0] + " " + q[1];
    };

    const bodyD =
      "M " + D(12, 40) +
      " C " + D(10, 21) + " " + D(19, 10) + " " + D(32, 10) +
      " C " + D(45, 10) + " " + D(54, 21) + " " + D(52, 40) +
      " C " + D(51, 51) + " " + D(43, 55) + " " + D(32, 55) +
      " C " + D(21, 55) + " " + D(13, 51) + " " + D(12, 40) + " Z";

    // Plump Stitch-style glossy gel body with 3-stop vertical gradient.
    shapes.push({
      kind: "path",
      d: bodyD,
      gradient: {
        kind: "linear",
        from: [cx, cy - 23 * sy],
        to: [cx, cy + 22 * sy],
        stops: [
          { offset: 0, color: st.hi },
          { offset: 0.28, color: st.base },
          { offset: 1, color: st.dark },
        ],
      },
      stroke: blobAlpha(st.hi, 0.65),
      strokeWidth: 1.15,
      join: "round",
    });
    shapes.push({
      kind: "path",
      d: "M " + D(17, 45) + " C " + D(21, 51.5) + " " + D(28, 54) + " " + D(36, 53.5),
      stroke: blobAlpha(st.hi, 0.32),
      strokeWidth: 1.8 * sx,
      cap: "round",
    });

    // Crisp glossy upper-left specular highlight + catchlight dot.
    shapes.push({
      kind: "path",
      d: "M " + D(18.5, 23) + " C " + D(21, 15.5) + " " + D(27, 13.5) + " " + D(33.5, 14.5),
      stroke: "#FFFFFFCC",
      strokeWidth: 2.6 * sx,
      cap: "round",
    });
    shapes.push({ kind: "circle", center: p(17.5, 28.5), radius: 1.7 * sx, fill: "#FFFFFFE6" });

    const c1 = p(17, 35);
    const c2 = p(47, 35);
    shapes.push({ kind: "polygon", points: canvasEllipse(c1[0], c1[1], 3.4 * sx, 2.1 * sy, 10), fill: blobAlpha(st.cheek, 0.9) });
    shapes.push({ kind: "polygon", points: canvasEllipse(c2[0], c2[1], 3.4 * sx, 2.1 * sy, 10), fill: blobAlpha(st.cheek, 0.9) });

    const eyeL = p(24, 29);
    const eyeR = p(40, 29);
    if (st.eyes === "closed") {
      shapes.push({ kind: "path", d: "M " + D(19.5, 29.5) + " Q " + D(24, 34) + " " + D(28.5, 29.5), stroke: "#090D16", strokeWidth: 2.4 * sx, cap: "round" });
      shapes.push({ kind: "path", d: "M " + D(35.5, 29.5) + " Q " + D(40, 34) + " " + D(44.5, 29.5), stroke: "#090D16", strokeWidth: 2.4 * sx, cap: "round" });
    } else if (st.eyes === "cross") {
      shapes.push({ kind: "line", from: p(21, 26), to: p(27, 32), color: "#090D16", width: 2.2 * sx, cap: "round" });
      shapes.push({ kind: "line", from: p(27, 26), to: p(21, 32), color: "#090D16", width: 2.2 * sx, cap: "round" });
      shapes.push({ kind: "line", from: p(37, 26), to: p(43, 32), color: "#090D16", width: 2.2 * sx, cap: "round" });
      shapes.push({ kind: "line", from: p(43, 26), to: p(37, 32), color: "#090D16", width: 2.2 * sx, cap: "round" });
    } else {
      shapes.push({ kind: "circle", center: eyeL, radius: 4.2 * sx, fill: "#090D16" });
      shapes.push({ kind: "circle", center: eyeR, radius: 4.2 * sx, fill: "#090D16" });
      shapes.push({ kind: "circle", center: p(22.6, 27.4), radius: 1.6 * sx, fill: "#FFFFFF" });
      shapes.push({ kind: "circle", center: p(38.6, 27.4), radius: 1.6 * sx, fill: "#FFFFFF" });
    }

    if (st.eyes === "closed") {
      shapes.push({ kind: "path", d: "M " + D(30, 36) + " Q " + D(32, 37.8) + " " + D(34, 36), stroke: "#090D16", strokeWidth: 1.7 * sx, cap: "round" });
    } else if (blob.state === "done") {
      shapes.push({
        kind: "path",
        d: "M " + D(28, 36) + " Q " + D(32, 40) + " " + D(36, 36),
        stroke: "#090D16",
        strokeWidth: 2.0 * sx,
        cap: "round",
      });
    } else if (blob.state === "error") {
      shapes.push({
        kind: "path",
        d: "M " + D(28, 38) + " Q " + D(32, 33) + " " + D(36, 38),
        stroke: "#090D16",
        strokeWidth: 2.0 * sx,
        cap: "round",
      });
    } else {
      shapes.push({ kind: "circle", center: p(32, 35), radius: 2.2 * sx, fill: "#090D16" });
    }
    if (fadeK < 1) applyFadeToShapes(shapes, fadeStart, fadeK);
  }

  function buildBlobLayers(roster, mode, now) {
    const animate = !state.reducedMotion && !state.paused;
    const sec = animate ? now / 1000 : 0;
    const back = [];
    const front = [];
    const cfg = MODE_CONFIG[mode] || MODE_CONFIG.idle;

    // Drifting pollen motes across the whole panel.
    for (let i = 0; i < 6; i++) {
      const bx = 20 + ((i * 97) % Math.max(40, state.panelW - 40));
      const drift = animate ? (sec * (7 + (i % 4) * 2.2)) % 300 : (i * 23) % 180;
      const by = state.panelH - 20 - ((i * 53 + drift) % Math.max(100, state.panelH - 80));
      const px = bx + (animate ? Math.sin(sec * 0.9 + i * 1.7) * 16 : 0);
      const a = animate ? 0.22 + 0.32 * (0.5 + 0.5 * Math.sin(sec * 2.4 + i * 2.1)) : 0.28;
      front.push({ kind: "circle", center: [Number(px.toFixed(1)), Number(pyFix(by).toFixed(1))], radius: i % 3 === 0 ? 2.0 : 1.3, fill: blobAlpha(cfg.color, a) });
    }

    const pointerActive =
      state.getPointer().inside && state.getPointer().at > 0 && now - state.getPointer().at < 1500;
    if (pointerActive) {
      front.push({
        kind: "circle",
        center: [state.getPointer().x, state.getPointer().y],
        radius: 70,
        gradient: {
          kind: "radial",
          center: [state.getPointer().x, state.getPointer().y],
          radius: 70,
          stops: [
            { offset: 0, color: blobAlpha(cfg.color, 0.16) },
            { offset: 1, color: blobAlpha(cfg.color, 0) },
          ],
        },
      });
    }

    roster.forEach((blob, idx) => {
      const target = blob.behind ? back : front;
      pushBlobShape({ shapes: target, blob, idx, sec, animate, now });
    });
    return { back: back, front: front };
  }

  return { buildBlobRoster, blobModeFromSnapshot, blobCounts, buildBlobLayers, pushBlobShape };
}

module.exports = { createBlobs };
