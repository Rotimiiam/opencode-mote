// @ts-check
"use strict";

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const BOARD_PORT = 6199;
const GUI_INFO_URL = "http://127.0.0.1:" + BOARD_PORT + "/api/gui-info";
const BOARD_EMBED_URL = "http://127.0.0.1:" + BOARD_PORT + "/?embedded=1";
const POLL_INTERVAL_MS = 2000;
const ANIM_INTERVAL_MS = 90;
const PULSE_MS = 4200;
const BEE_RUN_MS = 1150;

// Logical canvas space for the hive graph (the host scales it to the panel width).
const HIVE_W = 450;
const HIVE_H = 250;

module.exports = plugin.defineWindow((ctx) => {
  let Layout = null;
  let System = null;
  let Store = null;
  let Server = null;
  try {
    Server = ctx.GetService("Server");
  } catch {
    Server = null;
  }
  try {
    Layout = ctx.GetService("Layout");
  } catch {
    Layout = null;
  }
  try {
    System = ctx.GetService("System");
  } catch {
    System = null;
  }
  try {
    Store = ctx.GetService("Store");
  } catch {
    Store = null;
  }

  const settingsStore = Store ? Store.Value("settings", { sidebarShow: true }) : null;

  function sidebarShow() {
    try {
      const s = settingsStore ? settingsStore.Get() : null;
      return !s || s.sidebarShow !== false;
    } catch {
      return true;
    }
  }

  let info = null;
  let infoError = null;
  let pollTimer = null;
  let animTimer = null;
  let disposed = false;
  let contrib = null;
  let reducedMotion = false;
  let animTick = 0;
  let lastSeq = 0;
  /** @type {{ author: string, target: string | null, start: number, until: number } | null} */
  let pulse = null;

  function noteSnapshot(snap) {
    try {
      const posts = snap && Array.isArray(snap.posts) ? snap.posts : [];
      let maxSeq = 0;
      let newest = null;
      for (const p of posts) {
        const s = Number(p && p.boardSeq) || 0;
        if (s > maxSeq) {
          maxSeq = s;
          newest = p;
        }
      }
      if (lastSeq > 0 && maxSeq > lastSeq && newest) {
        const members = Array.isArray(snap.members) ? snap.members : [];
        const byName = new Map(members.map((m) => [String(m.name || "").toLowerCase(), m]));
        const author = String(newest.authorName || "").toLowerCase();
        let target =
          (Array.isArray(newest.mentions) ? newest.mentions : [])
            .map((n) => String(n).toLowerCase())
            .find((n) => byName.has(n) && n !== author) || null;
        if (!target) {
          if (author !== "coordinator" && byName.has("coordinator")) {
            target = "coordinator";
          } else {
            target = members.map((m) => String(m.name || "").toLowerCase()).find((n) => n && n !== author) || null;
          }
        }
        pulse = { author, target, start: Date.now(), until: Date.now() + PULSE_MS };
      }
      lastSeq = maxSeq;
    } catch {
      // pulse tracking is best-effort
    }
  }

  async function poll() {
    if (disposed) return;
    let ok = false;
    let rpcErr = null;
    // Primary: server RPC to the plugin (Psychoscript has no fetch global).
    try {
      if (Server && typeof Server.RpcAsync === "function") {
        const res = await Server.RpcAsync("local.opencode-swarm-board", "getSnapshot", {}, {});
        if (res && res.ok && res.json && typeof res.json === "object") {
          const out = res.json;
          const snap = out && out.snapshot ? out.snapshot : out;
          if (snap && typeof snap === "object") {
            noteSnapshot(snap);
            info = { snapshot: snap, board: snap.board ?? null, url: snap.boardUrl || null };
            infoError = null;
            ok = true;
          }
        } else if (res && res.ok === false) {
          rpcErr = "RPC " + (res.status || 0) + ": " + String(res.error || res.text || "failed").slice(0, 160);
        } else {
          rpcErr = "RPC returned empty payload";
        }
      } else {
        rpcErr = "Server.RpcAsync unavailable";
      }
    } catch (err) {
      rpcErr = "RPC error: " + (err && err.message ? String(err.message) : String(err));
    }
    if (!ok) {
      if (typeof fetch === "function") {
        try {
          const res = await fetch(GUI_INFO_URL);
          if (!res.ok) throw new Error("HTTP " + res.status);
          info = await res.json();
          infoError = null;
          ok = true;
        } catch (err) {
          infoError = rpcErr || (err && err.message ? String(err.message) : String(err));
        }
      } else {
        infoError = rpcErr || "Board server unreachable";
      }
    }
    if (contrib && typeof contrib.Refresh === "function") {
      try {
        contrib.Refresh();
      } catch {
        // ignore refresh errors
      }
    }
  }

  // Warm-beehive visual language: cozy beeswax/amber diorama tones (Township/Sims warmth),
  // semantic status/kind shown through text color rather than pill chrome.
  const C = {
    honey: "#C99A45",
    honeyBright: "#E3B564",
    honeyPale: "#F1CB7E",
    line: "#D7A14426",
    card: "#D7A1440D",
    cardLine: "#D7A1441F",
    ok: "#A9B98B",
    err: "#CF7C62",
    muted: "#8F8070",
    hiveCanvasBg: "#1D160F",
    hiveGlowOuter: "#D7A14412",
    hiveGlowInner: "#E3B5641A",
    hiveGlowSage: "#8C9E6E12",
    hiveGlowClay: "#CF7C620F",
    hiveBg: "#D7A1440A",
    hiveFill: "#241C13",
    hiveFillWorking: "#33260F",
    hiveFillKilled: "#1A1611",
    hiveStroke: "#C99A45B3",
    hiveStrokeKilled: "#6B5C49",
    edgeIdle: "#D7A1441E",
    edge: "#D7A1448C",
    edgeBright: "#E3B564",
    beeBody: "#F1CB7E",
    beeStripe: "#2B1E12",
    beeWing: "#FFF6E378",
  };

  function toneFor(value) {
    const v = String(value || "").toLowerCase();
    if (v === "working" || v === "assigned" || v === "open") return C.honeyBright;
    if (v === "waiting" || v === "done" || v === "verdict" || v === "handoff" || v === "complete") return C.ok;
    if (v === "killed" || v === "blocked" || v === "alert" || v === "failed") return C.err;
    if (v === "question" || v === "brief" || v === "progress") return C.honey;
    return C.muted;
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

  // ---------------------------------------------------------------- hive graph

  let honeycombD = "";

  /** Subtle honeycomb tiling as one SVG path (computed once). */
  function honeycombPath() {
    if (honeycombD) return honeycombD;
    const r = 18;
    const w = Math.sqrt(3) * r;
    const vs = 1.5 * r;
    const parts = [];
    let row = 0;
    for (let y = -r; y < HIVE_H + 2 * r; y += vs, row++) {
      const xOff = row % 2 ? w / 2 : 0;
      for (let x = -w + xOff; x < HIVE_W + w; x += w) {
        const pts = [];
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI / 3) * k - Math.PI / 2;
          pts.push((x + r * Math.cos(a)).toFixed(1) + " " + (y + r * Math.sin(a)).toFixed(1));
        }
        parts.push("M" + pts[0] + "L" + pts.slice(1).join("L") + "Z");
      }
    }
    honeycombD = parts.join("");
    return honeycombD;
  }

  function hexPoly(cx, cy, r) {
    const pts = [];
    for (let k = 0; k < 6; k++) {
      const a = (Math.PI / 3) * k - Math.PI / 2;
      pts.push([Number((cx + r * Math.cos(a)).toFixed(1)), Number((cy + r * Math.sin(a)).toFixed(1))]);
    }
    return pts;
  }

  /** Coordinator at the centre, other members on an ellipse around it. */
  function layoutHive(members) {
    const pos = new Map();
    const cx = HIVE_W / 2;
    const cy = HIVE_H / 2;
    const coord = members.find((m) => String(m.name || "").toLowerCase() === "coordinator");
    const ring = members.filter((m) => m !== coord);
    if (coord) {
      pos.set("coordinator", { x: cx, y: cy, r: 27, member: coord, name: "coordinator" });
    }
    const n = ring.length;
    const rx = 158;
    const ry = 86;
    ring.forEach((m, i) => {
      const a = (2 * Math.PI * i) / Math.max(1, n) - Math.PI / 2;
      const name = String(m.name || "").toLowerCase();
      pos.set(name, {
        x: Number((cx + rx * Math.cos(a)).toFixed(1)),
        y: Number((cy + ry * Math.sin(a)).toFixed(1)),
        r: 20,
        member: m,
        name,
      });
    });
    return pos;
  }

  /** Path geometry between two hive nodes: straight for coordinator edges, bowed outward otherwise. */
  function edgeGeom(a, b) {
    const cx = HIVE_W / 2;
    const cy = HIVE_H / 2;
    const straight = a.name === "coordinator" || b.name === "coordinator";
    if (straight) {
      return {
        d: "M" + a.x + " " + a.y + "L" + b.x + " " + b.y,
        qx: (a.x + b.x) / 2,
        qy: (a.y + b.y) / 2,
        straight: true,
      };
    }
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const qx = mx + (mx - cx) * 0.18;
    const qy = my + (my - cy) * 0.18;
    return {
      d: "M" + a.x + " " + a.y + "Q" + qx.toFixed(1) + " " + qy.toFixed(1) + " " + b.x + " " + b.y,
      qx,
      qy,
      straight: false,
    };
  }

  function pointAt(g, a, b, t) {
    if (g.straight) {
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    const u = 1 - t;
    return {
      x: u * u * a.x + 2 * u * t * g.qx + t * t * b.x,
      y: u * u * a.y + 2 * u * t * g.qy + t * t * b.y,
    };
  }

  function alphaHex(a) {
    const clamped = Math.max(0, Math.min(1, a));
    const n = Math.round(clamped * 255);
    return (n < 16 ? "0" : "") + n.toString(16);
  }

  // Curated nectar cells clustered gently around the comb (Township-style filling cells).
  const NECTAR_CELLS = [
    [68, 52], [99, 52], [84, 79],
    [356, 48], [387, 48], [372, 75],
    [54, 188], [85, 188], [70, 215],
    [362, 192], [393, 192], [378, 219],
    [194, 42], [256, 208],
  ];

  // Ambient bee flight orbits (center x, y, radius x, y, speed, phase, scale).
  const AMBIENT_BEES = [
    { cx: 145, cy: 108, rx: 78, ry: 44, speed: 0.42, phase: 0.2, scale: 1.0 },
    { cx: 308, cy: 138, rx: 82, ry: 48, speed: 0.36, phase: 2.3, scale: 0.92 },
    { cx: 225, cy: 126, rx: 126, ry: 68, speed: 0.24, phase: 4.1, scale: 0.85 },
  ];

  function ambientBeePos(cfg, sec) {
    const t = sec * cfg.speed + cfg.phase;
    return {
      x: cfg.cx + Math.sin(t) * cfg.rx,
      y: cfg.cy + Math.sin(2 * t) * cfg.ry * 0.55,
      dx: Math.cos(t) * cfg.rx * cfg.speed,
      dy: Math.cos(2 * t) * cfg.ry * 1.1 * cfg.speed,
    };
  }

  function pushBee(shapes, x, y, dx, dy, sec, seed, scale, bright) {
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const flap = 1.9 + 1.5 * Math.abs(Math.sin(sec * 22 + seed * 3.1));
    const s = scale || 1;
    // Translucent fluttering wings behind body.
    shapes.push({
      kind: "circle",
      center: [Number((x - ux * 1.0 * s + nx * flap * s).toFixed(1)), Number((y - uy * 1.0 * s + ny * flap * s).toFixed(1))],
      radius: Number((2.5 * s).toFixed(1)),
      fill: bright ? "#FFF7E8A8" : C.beeWing,
    });
    shapes.push({
      kind: "circle",
      center: [Number((x - ux * 1.0 * s - nx * flap * s).toFixed(1)), Number((y - uy * 1.0 * s - ny * flap * s).toFixed(1))],
      radius: Number((2.5 * s).toFixed(1)),
      fill: bright ? "#FFF7E8A8" : C.beeWing,
    });
    // Honey body.
    shapes.push({
      kind: "circle",
      center: [Number(x.toFixed(1)), Number(y.toFixed(1))],
      radius: Number((3.4 * s).toFixed(1)),
      fill: bright ? C.honeyPale : C.beeBody,
    });
    // Tiny dark stripe across waist.
    shapes.push({
      kind: "line",
      from: [Number((x - ux * 1.0 * s - nx * 2.5 * s).toFixed(1)), Number((y - uy * 1.0 * s - ny * 2.5 * s).toFixed(1))],
      to: [Number((x - ux * 1.0 * s + nx * 2.5 * s).toFixed(1)), Number((y - uy * 1.0 * s + ny * 2.5 * s).toFixed(1))],
      color: C.beeStripe,
      width: Number((1.4 * s).toFixed(1)),
      cap: "round",
    });
    // Golden head tip.
    shapes.push({
      kind: "circle",
      center: [Number((x + ux * 2.6 * s).toFixed(1)), Number((y + uy * 2.6 * s).toFixed(1))],
      radius: Number((1.8 * s).toFixed(1)),
      fill: bright ? "#FFF3D2" : C.honeyBright,
    });
  }

  /** Cozy beeswax-and-honey backdrop shared by both idle and active hives. */
  function pushHiveBackdrop(shapes, sec, animate) {
    // Base warm espresso-beeswax canvas.
    shapes.push({ kind: "rect", rect: [0, 0, HIVE_W, HIVE_H], radius: 8, fill: C.hiveCanvasBg });
    // Soft ambient light pools (no harsh neon).
    shapes.push({ kind: "circle", center: [HIVE_W / 2, HIVE_H / 2], radius: 175, fill: C.hiveGlowOuter });
    shapes.push({ kind: "circle", center: [HIVE_W / 2, HIVE_H / 2], radius: 108, fill: C.hiveGlowInner });
    shapes.push({ kind: "circle", center: [78, 200], radius: 96, fill: C.hiveGlowSage });
    shapes.push({ kind: "circle", center: [376, 56], radius: 86, fill: C.hiveGlowClay });

    // Honeycomb lattice (faint hex borders, not a solid fill).
    shapes.push({ kind: "path", d: honeycombPath(), stroke: C.edgeIdle, strokeWidth: 0.7 });

    // Shimmering golden nectar cells (gently breathe like Township comb slots).
    NECTAR_CELLS.forEach((pt, idx) => {
      const wave = animate ? 0.5 + 0.5 * Math.sin(sec * 0.9 + idx * 1.37) : 0.45;
      const fillAlpha = 0.04 + wave * 0.14;
      const strokeAlpha = 0.1 + wave * 0.24;
      shapes.push({
        kind: "polygon",
        points: hexPoly(pt[0], pt[1], 15.5),
        fill: "#D7A144" + alphaHex(fillAlpha),
        stroke: "#E3B564" + alphaHex(strokeAlpha),
        strokeWidth: 0.9,
        join: "round",
      });
    });

    // Subtle rising pollen / sunbeam motes.
    for (let i = 0; i < 8; i++) {
      const baseX = 42 + ((i * 53) % (HIVE_W - 84));
      const drift = animate ? sec * (6 + (i % 3) * 2.5) : 0;
      const y = (HIVE_H - ((i * 37 + drift) % HIVE_H));
      const x = baseX + (animate ? Math.sin(sec * 0.7 + i * 1.9) * 10 : 0);
      const a = animate ? 0.18 + 0.26 * (0.5 + 0.5 * Math.sin(sec * 1.6 + i * 2.3)) : 0.28;
      shapes.push({
        kind: "circle",
        center: [Number(x.toFixed(1)), Number(y.toFixed(1))],
        radius: i % 3 === 0 ? 1.8 : 1.2,
        fill: "#F1CB7E" + alphaHex(a),
      });
    }
  }

  /** Idle diorama shapes shown before a board is started (or when empty). */
  function buildIdleHiveShapes(now, animate) {
    const sec = animate ? now / 1000 : 0;
    /** @type {any[]} */
    const shapes = [];
    pushHiveBackdrop(shapes, sec, animate);

    const cx = HIVE_W / 2;
    const cy = HIVE_H / 2;
    const breathe = animate ? 0.5 + 0.5 * Math.sin(sec * 1.4) : 0.5;

    // Gentle hearth aura rings.
    shapes.push({
      kind: "circle",
      center: [cx, cy],
      radius: 44 + breathe * 12,
      stroke: "#E3B564" + alphaHex(0.08 + (1 - breathe) * 0.14),
      strokeWidth: 1.1,
    });
    shapes.push({
      kind: "circle",
      center: [cx, cy],
      radius: 33 + breathe * 4,
      stroke: "#D7A144" + alphaHex(0.18 + breathe * 0.16),
      strokeWidth: 1.0,
    });

    // Subtle flight loops (like warm dotted garden trails).
    AMBIENT_BEES.forEach((cfg) => {
      const pts = [];
      for (let k = 0; k <= 16; k++) {
        const ang = (k / 16) * Math.PI * 2;
        const px = cfg.cx + Math.sin(ang) * cfg.rx;
        const py = cfg.cy + Math.sin(2 * ang) * cfg.ry * 0.55;
        pts.push((k === 0 ? "M" : "L") + px.toFixed(1) + " " + py.toFixed(1));
      }
      shapes.push({
        kind: "path",
        d: pts.join("") + "Z",
        stroke: "#D7A14424",
        strokeWidth: 0.9,
        dash: [2.5, 6],
        dashOffset: animate ? -((sec * 10) % 8.5) : 0,
        cap: "round",
      });
    });

    // Central resting queen-comb cluster.
    const ringR = 26;
    for (let k = 0; k < 6; k++) {
      const a = (Math.PI / 3) * k - Math.PI / 2;
      const hx = cx + ringR * Math.cos(a);
      const hy = cy + ringR * Math.sin(a);
      shapes.push({
        kind: "polygon",
        points: hexPoly(hx, hy, 12.5),
        fill: "#2A2014",
        stroke: "#C99A4559",
        strokeWidth: 1.0,
        join: "round",
      });
    }
    shapes.push({
      kind: "polygon",
      points: hexPoly(cx, cy, 19),
      fill: "#362711",
      stroke: C.honeyBright,
      strokeWidth: 1.6,
      join: "round",
    });
    shapes.push({ kind: "circle", center: [cx, cy], radius: 4.5 + breathe * 1.1, fill: C.honeyPale });

    // Ambient buzzing worker bees with soft pollen trails.
    AMBIENT_BEES.forEach((cfg, idx) => {
      for (let tail = 3; tail >= 1; tail--) {
        const tp = ambientBeePos(cfg, sec - tail * 0.22);
        shapes.push({
          kind: "circle",
          center: [Number(tp.x.toFixed(1)), Number(tp.y.toFixed(1))],
          radius: Number((1.1 + (3 - tail) * 0.35).toFixed(1)),
          fill: "#F1CB7E" + alphaHex(0.14 + (3 - tail) * 0.12),
        });
      }
      const p = ambientBeePos(cfg, sec);
      pushBee(shapes, p.x, p.y, p.dx, p.dy, sec, idx + 1, cfg.scale, false);
    });

    return shapes;
  }

  function buildHiveShapes(snap, now, phase, animate, reduced) {
    const members = Array.isArray(snap.members) ? snap.members : [];
    const graph = Array.isArray(snap.graph) ? snap.graph : [];
    const pos = layoutHive(members);
    const sec = animate ? now / 1000 : 0;
    /** @type {any[]} */
    const shapes = [];

    // 1. Cozy beeswax backdrop, light pools, honeycomb lattice, nectar cells & pollen motes.
    pushHiveBackdrop(shapes, sec, animate);

    // 1b. Two quiet ambient bees cruising the background so the hive stays alive when idle.
    AMBIENT_BEES.slice(0, 2).forEach((cfg, idx) => {
      const p = ambientBeePos(cfg, sec);
      pushBee(shapes, p.x, p.y, p.dx, p.dy, sec, idx + 5, cfg.scale * 0.78, false);
    });

    // 2. Structural spokes coordinator -> every member (faint).
    const coord = pos.get("coordinator");
    if (coord) {
      for (const node of pos.values()) {
        if (node === coord) continue;
        shapes.push({ kind: "line", from: [coord.x, coord.y], to: [node.x, node.y], color: C.edgeIdle, width: 1 });
      }
    }

    // 3. Animated mention edges.
    const pulseActive = !!(pulse && now < pulse.until);
    graph.forEach((e, i) => {
      const a = pos.get(String((e && e.from) || "").toLowerCase());
      const b = pos.get(String((e && e.to) || "").toLowerCase());
      if (!a || !b || a === b) return;
      const g = edgeGeom(a, b);
      const count = Number(e.count) || 0;
      const bright = pulseActive && (a.name === pulse.author || b.name === pulse.author);
      shapes.push({
        kind: "path",
        d: g.d,
        stroke: bright ? C.edgeBright : C.edge,
        strokeWidth: Number(Math.min(2.8, 1 + count * 0.45).toFixed(2)),
        dash: [3.5, 7],
        dashOffset: animate ? -(phase + (i % 5) * 2.1) : 0,
        cap: "round",
      });
    });

    // 4. Pulse halo ring around the author's node while a fresh post runs.
    if (pulseActive && pulse) {
      const authorNode = pos.get(pulse.author);
      if (authorNode) {
        shapes.push({
          kind: "circle",
          center: [authorNode.x, authorNode.y],
          radius: authorNode.r + 7,
          stroke: C.honeyBright,
          strokeWidth: 1.4,
        });
      }
    }

    // 5. A fluttering bee tracing the author -> mentioned target edge for each new post.
    if (animate && pulseActive && pulse) {
      const a = pos.get(pulse.author);
      const b = pulse.target ? pos.get(pulse.target) : null;
      if (a && b && a !== b) {
        const g = edgeGeom(a, b);
        const t = ((now - pulse.start) % BEE_RUN_MS) / BEE_RUN_MS;
        const p1 = pointAt(g, a, b, t);
        const p2 = pointAt(g, a, b, (t + 0.96) % 1);
        const pNext = pointAt(g, a, b, Math.min(1, t + 0.02));
        shapes.push({
          kind: "circle",
          center: [Number(p2.x.toFixed(1)), Number(p2.y.toFixed(1))],
          radius: 2.1,
          fill: "#F1CB7E73",
        });
        pushBee(shapes, p1.x, p1.y, pNext.x - p1.x, pNext.y - p1.y, sec, 9, 1.05, true);
      }
    }

    // 6. State halos on working members (soft breathing ring).
    if (animate && !reduced) {
      const breathe = (now % 1600) / 1600; // 0..1
      for (const node of pos.values()) {
        const st = String((node.member && node.member.state) || "").toLowerCase();
        if (st !== "working") continue;
        shapes.push({
          kind: "circle",
          center: [node.x, node.y],
          radius: node.r + 3 + breathe * 5,
          stroke: "#E3B56433",
          strokeWidth: 1,
        });
      }
    }

    // 7. Hexagon nodes with a state dot at the centre.
    for (const node of pos.values()) {
      const st = String((node.member && node.member.state) || "").toLowerCase();
      const working = st === "working";
      const killed = st === "killed";
      shapes.push({
        kind: "polygon",
        points: hexPoly(node.x, node.y, node.r),
        fill: working ? C.hiveFillWorking : killed ? C.hiveFillKilled : C.hiveFill,
        stroke: working ? C.honeyBright : killed ? C.hiveStrokeKilled : C.hiveStroke,
        strokeWidth: working ? 2 : 1.4,
        join: "round",
      });
      if (working && pulseActive && pulse && pulse.author === node.name) {
        shapes.push({
          kind: "polygon",
          points: hexPoly(node.x, node.y, node.r + 0.5),
          stroke: C.honeyPale,
          strokeWidth: 2.4,
          join: "round",
        });
      }
      if (killed) {
        shapes.push({ kind: "line", from: [node.x - 4, node.y], to: [node.x + 4, node.y], color: C.muted, width: 1.5, cap: "round" });
      } else {
        shapes.push({ kind: "circle", center: [node.x, node.y], radius: 3.4, fill: toneFor(st) });
      }
    }

    return shapes;
  }

  function hiveLegend(members) {
    const chips = members.map((m) =>
      ui.row({ key: "sb-legend-" + m.name, gap: 4, align: "center" }, [
        ui.box({ key: "sb-legend-dot-" + m.name, w: 8, h: 8, radius: 2, fill: toneFor(m.state) }),
        ui.text(m.name, {
          key: "sb-legend-name-" + m.name,
          size: 11,
          weight: 600,
          color: m.state === "killed" ? "text-weak" : "text-strong",
        }),
      ]),
    );
    return ui.row({ key: "sb-legend", gap: 10, wrap: true, align: "center" }, chips);
  }

  function renderIdleHive(now) {
    if (typeof ui.canvas !== "function") return null;
    const animate = !reducedMotion;
    const shapes = buildIdleHiveShapes(now, animate);
    return ui.col({ key: "sb-hive-idle", gap: 6 }, [
      eyebrow("sb-hive-idle-eyebrow", "Apiary · Idle"),
      ui.box({ key: "sb-hive-idle-frame", w: "full", pad: 0, radius: 8, fill: C.hiveCanvasBg, border: C.cardLine, clip: 8 }, [
        ui.canvas({
          key: "sb-hive-idle-canvas",
          w: "full",
          h: HIVE_H,
          viewBox: [HIVE_W, HIVE_H],
          shapes,
          role: "img",
          label: "Idle swarm hive animation with buzzing ambient bees and glowing honeycomb cells",
        }),
      ]),
    ]);
  }

  function renderHive(snap, now) {
    const members = (Array.isArray(snap.members) ? snap.members : []).filter(Boolean);
    if (!members.length) return null;
    if (typeof ui.canvas !== "function") return null;
    const animate = !reducedMotion;
    const phase = animate ? ((now / 1000) * 16) % 10.5 : 0;
    const shapes = buildHiveShapes(snap, now, phase, animate, reducedMotion);
    return ui.col({ key: "sb-hive", gap: 6 }, [
      eyebrow("sb-hive-eyebrow", "Hive · " + members.length),
      ui.box({ key: "sb-hive-frame", w: "full", pad: 0, radius: 8, fill: C.hiveCanvasBg, border: C.cardLine, clip: 8 }, [
        ui.canvas({
          key: "sb-hive-canvas",
          w: "full",
          h: HIVE_H,
          viewBox: [HIVE_W, HIVE_H],
          shapes,
          role: "img",
          label: "Swarm hive graph: " + members.map((m) => m.name + " (" + m.state + ")").join(", "),
        }),
      ]),
      hiveLegend(members),
    ]);
  }

  // ------------------------------------------------------------------ chrome

  function card(key, children) {
    return ui.col({ key, gap: 3, pad: 8, fill: C.card, border: C.cardLine, radius: 6 }, children);
  }

  function eyebrow(key, label) {
    return ui.text(label.toUpperCase(), { key, size: 10, weight: 650, color: C.honey });
  }

  function section(key, label, children) {
    return ui.col({ key, gap: 6 }, [
      eyebrow(key + "-eyebrow", label),
      ui.box({ key: key + "-rule", w: "full", h: 1, fill: C.line }),
      ...children,
    ]);
  }

  function statTile(key, label, value) {
    return ui.col({ key, gap: 2, pad: 9, fill: C.card, border: C.cardLine, radius: 6, grow: 1 }, [
      ui.text(label.toUpperCase(), { key: key + "-label", size: 9, weight: 650, color: C.honey }),
      ui.text(String(value), { key: key + "-value", size: 18, weight: 650, color: "text-strong", tabular: true }),
    ]);
  }

  function renderBoard() {
    const snap = info && info.snapshot;
    const board = (snap && snap.board) || (info && info.board);
    const title = (board && board.title) || "Swarm Board";
    const boardStatus = board && board.status ? String(board.status) : "";
    const children = [
      ui.col({ key: "sb-head", gap: 2 }, [
        eyebrow("sb-kicker", "Swarm Board"),
        ui.row({ key: "sb-head-row", gap: 8, align: "center" }, [
          ui.text(title, { key: "sb-title", size: 15, weight: 650, color: "text-strong", grow: 1, wrap: true }),
          ui.text(boardStatus.toUpperCase(), {
            key: "sb-status",
            size: 10,
            weight: 650,
            color: toneFor(boardStatus),
          }),
        ]),
      ]),
      ui.box({ key: "sb-head-rule", w: "full", h: 1, fill: C.line }),
    ];

    if (!info) {
      children.push(
        ui.row({ key: "sb-loading", gap: 8, align: "center", mt: 8 }, [
          ui.loader({ key: "sb-loader", size: 16 }),
          ui.text(infoError ? "Board server unreachable: " + infoError : "Connecting to swarm board…", {
            key: "sb-loading-text",
            size: 12,
            color: "text-weak",
            wrap: true,
          }),
        ]),
      );
    } else if (!snap || snap.empty || (!snap.board && !(Array.isArray(snap.members) && snap.members.length))) {
      const idleHive = renderIdleHive(Date.now());
      if (idleHive) children.push(idleHive);
      children.push(
        ui.col({ key: "sb-empty", gap: 4, mt: 4 }, [
          ui.text("No active board", { key: "sb-empty-title", size: 13, weight: 650, color: "text-strong" }),
          ui.text("Run /swarm-board in chat to wake the hive. Ambient bees keep patrolling while idle.", {
            key: "sb-empty-text",
            size: 12,
            color: "text-weak",
            wrap: true,
          }),
        ]),
      );
    } else {
      const members = Array.isArray(snap.members) ? snap.members : [];
      const posts = Array.isArray(snap.posts) ? snap.posts : [];
      const tasks = Array.isArray(snap.tasks) ? snap.tasks : [];
      const claims = Array.isArray(snap.claims) ? snap.claims : [];
      const doneTasks = tasks.filter((t) => t.status === "done").length;
      const now = Date.now();
      children.push(
        ui.row({ key: "sb-stats", gap: 6 }, [
          statTile("sb-stat-members", "Members", members.filter((m) => m.state !== "killed").length),
          statTile("sb-stat-posts", "Posts", posts.length),
          statTile("sb-stat-tasks", "Tasks", doneTasks + "/" + tasks.length),
          statTile("sb-stat-claims", "Claims", claims.length),
        ]),
      );
      const hive = renderHive(snap, now);
      if (hive) children.push(hive);
      if (board && board.objective) {
        children.push(
          ui.col({ key: "sb-objective-block", gap: 4, pad: 10, fill: C.card, border: C.cardLine, radius: 6 }, [
            eyebrow("sb-objective-eyebrow", "Objective"),
            ui.text(String(board.objective), { key: "sb-objective", size: 13, color: "text-strong", wrap: true }),
          ]),
        );
      }
      if (members.length > 0) {
        children.push(
          section(
            "sb-members",
            "Members · " + members.length,
            members.map((m) =>
              card("sb-member-" + m.name, [
                ui.row({ key: "sb-member-row-" + m.name, gap: 8, align: "center", justify: "between" }, [
                  ui.text(m.name, { key: "sb-member-name-" + m.name, size: 12, weight: 650, color: "text-strong", grow: 1 }),
                  ui.text(String(m.state || "").toUpperCase(), {
                    key: "sb-member-state-" + m.name,
                    size: 9,
                    weight: 650,
                    color: toneFor(m.state),
                  }),
                ]),
                ui.text(
                  (m.role || "worker") + (m.modelId ? "  ·  " + m.modelId : "") + (m.activity ? "  ·  " + m.activity : ""),
                  { key: "sb-member-meta-" + m.name, size: 11, color: "text-weak", wrap: true },
                ),
              ]),
            ),
          ),
        );
      }
      if (tasks.length > 0) {
        children.push(
          section(
            "sb-tasks",
            "Tasks · " + doneTasks + " of " + tasks.length + " done",
            tasks.map((t) =>
              card("sb-task-" + t.seq, [
                ui.row({ key: "sb-task-row-" + t.seq, gap: 8, align: "center", justify: "between" }, [
                  ui.row({ key: "sb-task-main-" + t.seq, gap: 6, align: "center", grow: 1 }, [
                    ui.text("#" + t.seq, { key: "sb-task-seq-" + t.seq, size: 11, weight: 650, color: C.honey, tabular: true }),
                    ui.text(t.label || "", { key: "sb-task-label-" + t.seq, size: 12, color: "text-strong", wrap: true, grow: 1 }),
                  ]),
                  ui.text(String(t.status || "").toUpperCase(), {
                    key: "sb-task-status-" + t.seq,
                    size: 9,
                    weight: 650,
                    color: toneFor(t.status),
                  }),
                ]),
                ui.text(t.assigneeName ? "Assigned to " + t.assigneeName : "Unassigned", {
                  key: "sb-task-meta-" + t.seq,
                  size: 11,
                  color: "text-weak",
                  wrap: true,
                }),
              ]),
            ),
          ),
        );
      }
      if (posts.length > 0) {
        children.push(
          section(
            "sb-posts",
            "Recent posts",
            posts
              .slice(-8)
              .reverse()
              .map((p) =>
                card("sb-post-" + p.boardSeq, [
                  ui.row({ key: "sb-post-row-" + p.boardSeq, gap: 6, align: "center" }, [
                    ui.text("#" + p.boardSeq, { key: "sb-post-seq-" + p.boardSeq, size: 11, weight: 650, color: C.honey, tabular: true }),
                    ui.text("@" + p.authorName, { key: "sb-post-author-" + p.boardSeq, size: 12, weight: 650, color: "text-strong", grow: 1 }),
                    ui.text(String(p.kind || "").toUpperCase(), {
                      key: "sb-post-kind-" + p.boardSeq,
                      size: 9,
                      weight: 650,
                      color: toneFor(p.kind),
                    }),
                    ui.text(fmtTime(p.createdAt), { key: "sb-post-time-" + p.boardSeq, size: 10, color: "text-weak", tabular: true }),
                  ]),
                  ui.text(String(p.body || "").slice(0, 160), {
                    key: "sb-post-body-" + p.boardSeq,
                    size: 12,
                    color: "text-weak",
                    wrap: true,
                  }),
                ]),
              ),
          ),
        );
      }
    }

    const actions = [];
    if (System && typeof System.OpenExternal === "function") {
      actions.push(
        ui.button({
          key: "sb-open",
          text: "Open Full Board",
          size: "small",
          variant: "outline",
          onPress: () => {
            try {
              System.OpenExternal(BOARD_EMBED_URL);
            } catch {
              // ignore
            }
          },
        }),
      );
    }
    actions.push(
      ui.button({
        key: "sb-refresh",
        text: "Refresh",
        size: "small",
        variant: "ghost",
        onPress: () => {
          poll();
        },
      }),
    );
    children.push(ui.box({ key: "sb-actions-rule", w: "full", h: 1, fill: C.line, mt: 4 }));
    children.push(ui.row({ key: "sb-actions", gap: 6, align: "center" }, actions));

    return ui.col(
      { key: "swarm-board-native", w: "full", grow: 1, minH: 0, scrollY: true, pad: 14, gap: 12 },
      children,
    );
  }

  function animateNeeded() {
    return !reducedMotion;
  }

  contrib = ctx.AddPanel({
    id: "swarm-board",
    title: "Swarm Board",
    width: 480,
    mobile: { title: "Swarm Board", order: 50, kind: "tab", cached: true },
    enabled: () => sidebarShow(),
    onFocus: () => {
      poll();
    },
    render(view) {
      try {
        reducedMotion = !!(view && view.reducedMotion);
        return renderBoard();
      } catch (err) {
        return ui.text("Swarm Board failed to render: " + (err && err.message ? err.message : String(err)), {
          key: "sb-error",
          size: 12,
          color: "text-weak",
          wrap: true,
        });
      }
    },
  });

  poll();
  pollTimer = setInterval(poll, POLL_INTERVAL_MS);
  animTimer = setInterval(() => {
    if (disposed || !contrib) return;
    if (!animateNeeded()) return;
    animTick += 1;
    try {
      if (typeof contrib.Refresh === "function") contrib.Refresh();
    } catch {
      // ignore refresh errors
    }
  }, ANIM_INTERVAL_MS);

  try {
    ctx.Disposing.Connect(() => {
      disposed = true;
      if (pollTimer) clearInterval(pollTimer);
      if (animTimer) clearInterval(animTimer);
      pollTimer = null;
      animTimer = null;
    });
  } catch {
    // Disposing signal optional
  }

  return contrib;
});
