const { BLOB_STYLE, MODE_CONFIG, IDLE_CREW, BLOB_FADE_MS, STALE_WORKING_MS } = require("./constants.js");
const { blobAlpha, canvasEllipse, starPoints, applyFadeToShapes } = require("./util.js");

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

  function memberStateIs(m, state) {
    return String(m && m.state).toLowerCase() === state;
  }

  function taskStatusIs(tk, status) {
    return String(tk && tk.status).toLowerCase() === status;
  }

  function hasActiveWorking(members, t) {
    return members.some((m) => memberStateIs(m, "working") && !isMemberStaleWorking(m, t));
  }

  function hasHardError(members, tasks) {
    const memberFailed = members.some((m) => memberStateIs(m, "error") || memberStateIs(m, "failed"));
    const taskFailed = tasks.some((tk) => taskStatusIs(tk, "failed") || taskStatusIs(tk, "error"));
    return memberFailed || taskFailed;
  }

  function hasSoftBlocked(members, tasks) {
    const memberKilled = members.some((m) => memberStateIs(m, "killed"));
    return memberKilled || tasks.some((tk) => taskStatusIs(tk, "blocked"));
  }

  function allTasksDone(tasks) {
    if (tasks.length === 0) return false;
    return tasks.every((tk) => taskStatusIs(tk, "done"));
  }

  function isCompletedBoard(status, tasks) {
    if (status === "completed") return true;
    return allTasksDone(tasks);
  }

  function decideBlobMode(status, members, tasks, t) {
    if (status === "error") return "error";
    if (hasActiveWorking(members, t)) return "working";
    if (hasHardError(members, tasks) || hasSoftBlocked(members, tasks)) return "error";
    if (isCompletedBoard(status, tasks)) return "completed";
    return "idle";
  }

  function blobModeFromSnapshot(snap, now) {
    if (!snap || !snap.board) return "idle";
    const t = typeof now === "number" ? now : Date.now();
    const members = Array.isArray(snap.members) ? snap.members : [];
    const tasks = Array.isArray(snap.tasks) ? snap.tasks : [];
    const status = String(snap.board.status || "").toLowerCase();
    return decideBlobMode(status, members, tasks, t);
  }

  function isRetiredState(r) {
    return r === "killed" || r === "stopped";
  }

  function blobStateIdle(r, index) {
    if (isRetiredState(r)) return "killed";
    if (r === "idle" || r === "hibernating") return r;
    return index % 3 === 2 ? "idle" : "hibernating";
  }

  function blobStateError(r) {
    if (isRetiredState(r)) return "killed";
    if (ERROR_RAW_STATES.has(r)) return "error";
    return "idle";
  }

  const WORKING_RAW_STATES = new Set(["working", "active", "assigned", "open"]);
  const WAITING_RAW_STATES = new Set(["waiting", "pending", "queued"]);
  const ERROR_RAW_STATES = new Set(["error", "failed", "blocked"]);

  function blobStateWorking(r) {
    if (isRetiredState(r)) return "killed";
    if (WORKING_RAW_STATES.has(r)) return "working";
    if (WAITING_RAW_STATES.has(r)) return "waiting";
    if (ERROR_RAW_STATES.has(r)) return "error";
    return "waiting";
  }

  function blobStateFor(rawState, mode, index) {
    const r = String(rawState || "").toLowerCase();
    if (mode === "completed") return "done";
    if (mode === "idle") return blobStateIdle(r, index);
    if (mode === "error") return blobStateError(r);
    return blobStateWorking(r);
  }

  function retiredFade(m, raw, t) {
    if (raw !== "killed" && raw !== "stopped") return 1;
    const age = Math.max(0, t - Number(m.lastActiveAt || 0));
    return Math.max(0, 1 - age / BLOB_FADE_MS);
  }

  function staleRawState(mode) {
    return mode === "idle" ? "idle" : "waiting";
  }

  function rosterEntryFor(m, i, mode, t) {
    const raw = String(m.state || "waiting").toLowerCase();
    const stale = isMemberStaleWorking(m, t);
    return {
      name: String(m.name || "worker" + (i + 1)),
      role: String(m.role || "worker"),
      rawState: stale ? staleRawState(mode) : String(m.state || "waiting"),
      modelId: String(m.modelId || ""),
      activity: stale ? "" : String(m.activity || ""),
      fade: retiredFade(m, raw, t),
    };
  }

  function isCoordinatorMember(m) {
    if (!m) return false;
    const name = String(m.name || "").toLowerCase();
    const role = String(m.role || "").toLowerCase();
    return name === "coordinator" || role === "coordinator";
  }

  function buildBlobRoster(snap, mode, now) {
    const t = typeof now === "number" ? now : Date.now();
    const members = snap && Array.isArray(snap.members)
      ? snap.members.filter((m) => m && !isCoordinatorMember(m))
      : [];
    const base =
      members.length > 0
        ? members.map((m, i) => rosterEntryFor(m, i, mode, t))
        : snap && Array.isArray(snap.members) && snap.members.length > 0
          ? []
          : IDLE_CREW.map((m) => ({ name: m.name, role: m.role, rawState: m.state, modelId: "", activity: "", fade: 1 }));
    return base
      .filter((b) => b.fade > 0.02)
      .slice(0, 24)
      .map((b, i) => ({ ...b, state: blobStateFor(b.rawState, mode, i) }));
  }

  function countBlobStates(roster) {
    const counts = { working: 0, waiting: 0, done: 0, error: 0, killed: 0, idle: 0, hibernating: 0 };
    roster.forEach((b) => {
      if (counts[b.state] !== undefined) counts[b.state] += 1;
    });
    return counts;
  }

  function workingCountText(counts) {
    const parts = [(counts.working || 0) + " working", (counts.waiting || 0) + " waiting"];
    if (counts.killed) parts.push(counts.killed + " stopped");
    return parts.join(" \u00b7 ");
  }

  function errorCountText(counts) {
    const parts = [];
    if (counts.error) parts.push(counts.error + " error");
    if (counts.killed) parts.push(counts.killed + " stopped");
    parts.push((counts.idle || 0) + " idle");
    return parts.join(" \u00b7 ");
  }

  function blobCounts(roster, mode) {
    const counts = countBlobStates(roster);
    if (mode === "working") return workingCountText(counts);
    if (mode === "completed") return roster.length + " done \u00b7 celebrating";
    if (mode === "error") return errorCountText(counts);
    return (counts.hibernating || 0) + " hibernating \u00b7 " + (counts.idle || 0) + " idle";
  }

  function pushZglyph(o) {
    const { shapes, x, y, size, color } = o;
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

  function isAnimatableBlob(blob, awake) {
    if (awake) return true;
    return blob.state === "working" || blob.state === "done" || blob.state === "error";
  }

  function isActiveSwayState(blob, awake) {
    if (awake) return true;
    return blob.state === "working" || blob.state === "done";
  }

  function swayOffset(o) {
    const { blob, idx, sec, awake, effectiveAnimate } = o;
    if (!effectiveAnimate) return { dx: 0, dy: 0 };
    if (isActiveSwayState(blob, awake)) {
      return { dx: Math.sin(sec * 2.1 + idx * 1.1) * 2.0, dy: Math.sin(sec * 3.2 + idx * 1.4) * 3.0 };
    }
    if (blob.state === "waiting") {
      return { dx: Math.sin(sec * 1.6 + idx) * 1.6, dy: Math.sin(sec * 2.3 + idx) * 2.4 };
    }
    if (blob.state === "hibernating" || blob.state === "idle") {
      return { dx: Math.sin(sec * 1.4 + idx) * 1.3, dy: Math.sin(sec * 1.9 + idx) * 2.0 };
    }
    return { dx: Math.sin(sec * 26 + idx) * 4, dy: Math.sin(sec * 7 + idx) * 2 };
  }

  function numOr(v, fallback) {
    return Number.isFinite(v) ? v : fallback;
  }

  function blobBasePos(blob, idx) {
    if (Number.isFinite(blob.x) && Number.isFinite(blob.y)) return [blob.x, blob.y];
    return blobHome(idx);
  }

  function blobGeometry(o) {
    const { blob, idx, sec, animate, awake } = o;
    const effectiveAnimate = animate && isAnimatableBlob(blob, awake);
      let st = BLOB_STYLE[blob.state] || BLOB_STYLE.waiting;
      if (awake && st.eyes === "closed") st = { ...st, eyes: "open" };
      const base = blobBasePos(blob, idx);
      const depthScale = numOr(blob.depthScale, 1);
      const sq = numOr(blob.squeeze, 0);
      const scale = (idx === 6 ? 0.92 : 0.98) * depthScale;
      const bounceOffset = numOr(blob.bounceOffset, 0);
      const stretch = Number.isFinite(blob.elasticWave) ? -blob.elasticWave * 0.28 : 0;
      const { dx, dy } = swayOffset({ blob, idx, sec, awake, effectiveAnimate });
      const cx = base[0] + dx;
      const cy = base[1] + dy - bounceOffset;
      const sx = Math.max(0.35, scale * (1 - sq * 0.52) * (1 - stretch * 0.38));
      const sy = Math.max(0.45, scale * (1 + sq * 0.78) * (1 + stretch * 0.44));
    return { st, base, depthScale, sq, scale, bounceOffset, cx, cy, sx, sy, animate: effectiveAnimate, sec, idx, awake };
  }

  function pushBlobShadowAndReading(shapes, g, blob) {
    const { cx, cy, scale } = g;
      shapes.push({ kind: "polygon", points: canvasEllipse({ cx, cy: cy + 24 * scale, rx: 18 * scale, ry: 4.4 * scale, n: 12 }), fill: "#000000AA" });
      if (blob.reading) {
        const bx = cx + 24 * scale;
        const by = cy - 28 * scale;
        shapes.push({ kind: "circle", center: [bx - 8 * scale, by + 4 * scale], radius: 3.2 * scale, fill: "#F3F4F6" });
        shapes.push({ kind: "circle", center: [bx, by], radius: 4.4 * scale, fill: "#F3F4F6" });
        shapes.push({ kind: "circle", center: [bx + 8 * scale, by + 4 * scale], radius: 3.2 * scale, fill: "#F3F4F6" });
      }
  }

  function pushBlobAura(shapes, g, blob, awake) {
    const { st, cx, cy, scale, sec, animate, idx } = g;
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
  }

  function pushBlobSparkles(shapes, g, blob) {
    const { st, cx, cy, scale, sec, animate, idx, awake } = g;
      if (blob.state === "done" || awake) {
        for (let k = 0; k < 3; k++) {
          const a = (animate ? sec * 1.6 : 0) + k * 2.1 + idx;
          const fx = cx + Math.cos(a) * 31 * scale;
          const fy = cy + Math.sin(a) * 25 * scale;
          const r = 3 + 1.4 * Math.sin(sec * 4 + k);
          shapes.push({ kind: "polygon", points: starPoints(fx, fy, r + 1.6, r * 0.45), fill: "#FDE68A" });
        }
      }
  }

  function pushBlobSweat(shapes, g, blob) {
    const { st, cx, cy, scale, sec, animate, idx, awake } = g;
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
  }

  function pushBlobZzz(shapes, g, blob) {
    const { st, cx, cy, scale, sec, animate, idx, awake } = g;
      if (blob.state === "hibernating" || blob.state === "idle") {
        for (let k = 0; k < 2; k++) {
          const phase = animate ? ((sec * 16 + k * 8 + idx * 4) % 32) / 32 : k / 4;
          const zx = cx + (18 + phase * 16) * scale;
          const zy = cy - (20 + phase * 30) * scale;
          pushZglyph({ shapes, x: zx, y: zy, size: (9.5 - phase * 3.2) * scale, color: blobAlpha(st.hi, 0.9 - phase * 0.6) });
        }
      }
  }

  function blobPointers(g) {
    const { cx, cy, sx, sy } = g;
      const p = (lx, ly) => [
        Number((cx + (lx - 32) * sx).toFixed(1)),
        Number((cy + (ly - 33) * sy).toFixed(1)),
      ];
      const D = (lx, ly) => {
        const q = p(lx, ly);
        return q[0] + " " + q[1];
      };
    return { p, D };
  }

  function pushBlobBody(shapes, g, p, D) {
    const { st, cx, cy, sx, sy } = g;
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
  }

  function pushBlobFace(o) {
    const { shapes, g, blob, p, D } = o;
    const { st, sx, sy } = g;
      const c1 = p(17, 35);
      const c2 = p(47, 35);
      shapes.push({ kind: "polygon", points: canvasEllipse({ cx: c1[0], cy: c1[1], rx: 3.4 * sx, ry: 2.1 * sy, n: 10 }), fill: blobAlpha(st.cheek, 0.9) });
      shapes.push({ kind: "polygon", points: canvasEllipse({ cx: c2[0], cy: c2[1], rx: 3.4 * sx, ry: 2.1 * sy, n: 10 }), fill: blobAlpha(st.cheek, 0.9) });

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
  }

  function pushBlobExtras(shapes, g, blob, awake) {
    if (blob.state === "working" || awake) pushBlobAura(shapes, g, blob, awake);
    if (blob.state === "done" || awake) pushBlobSparkles(shapes, g, blob);
    if (blob.state === "error") pushBlobSweat(shapes, g, blob);
    if (blob.state === "hibernating" || blob.state === "idle") pushBlobZzz(shapes, g, blob);
  }

  function pushBlobShape(o) {
    const { shapes, blob, idx, sec } = o;
    let animate = o.animate;
    const fadeK = Number.isFinite(blob.fade) ? blob.fade : 1;
    const fadeStart = shapes.length;
    const awake = !!blob.awake;
    const g = blobGeometry({ blob, idx, sec, animate, awake });
    pushBlobShadowAndReading(shapes, g, blob);
    pushBlobExtras(shapes, g, blob, awake);
    const { p, D } = blobPointers(g);
    pushBlobBody(shapes, g, p, D);
    pushBlobFace({ shapes, g, blob, p, D });
    if (fadeK < 1) applyFadeToShapes(shapes, fadeStart, fadeK);
  }
  function pushPollenMotes(front, cfg, sec, animate) {
    for (let i = 0; i < 6; i++) {
      const bx = 20 + ((i * 97) % Math.max(40, state.panelW - 40));
      const drift = animate ? (sec * (7 + (i % 4) * 2.2)) % 300 : (i * 23) % 180;
      const by = state.panelH - 20 - ((i * 53 + drift) % Math.max(100, state.panelH - 80));
      const px = bx + (animate ? Math.sin(sec * 0.9 + i * 1.7) * 16 : 0);
      const a = animate ? 0.22 + 0.32 * (0.5 + 0.5 * Math.sin(sec * 2.4 + i * 2.1)) : 0.28;
      front.push({ kind: "circle", center: [Number(px.toFixed(1)), Number(pyFix(by).toFixed(1))], radius: i % 3 === 0 ? 2.0 : 1.3, fill: blobAlpha(cfg.color, a) });
    }
  }

  function isPointerFresh(pointer, now) {
    if (!pointer.inside || !(pointer.at > 0)) return false;
    return now - pointer.at < 1500;
  }

  function pushPointerGlow(front, cfg, now) {
    const pointer = state.getPointer();
    if (!isPointerFresh(pointer, now)) return;
    front.push({
      kind: "circle",
      center: [pointer.x, pointer.y],
      radius: 70,
      gradient: {
        kind: "radial",
        center: [pointer.x, pointer.y],
        radius: 70,
        stops: [
          { offset: 0, color: blobAlpha(cfg.color, 0.16) },
          { offset: 1, color: blobAlpha(cfg.color, 0) },
        ],
      },
    });
  }

  function buildBlobLayers(roster, mode, now) {
    const animate = !state.reducedMotion && !state.paused;
    const sec = animate ? now / 1000 : 0;
    const back = [];
    const front = [];
    const cfg = MODE_CONFIG[mode] || MODE_CONFIG.idle;
    pushPollenMotes(front, cfg, sec, animate);
    pushPointerGlow(front, cfg, now);
    roster.forEach((blob, idx) => {
      const target = blob.behind ? back : front;
      pushBlobShape({ shapes: target, blob, idx, sec, animate, now });
    });
    return { back: back, front: front };
  }

  return { buildBlobRoster, blobModeFromSnapshot, blobCounts, buildBlobLayers, pushBlobShape };
}

module.exports = { createBlobs };
