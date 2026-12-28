// @ts-check
"use strict";

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const BOARD_PORT = 6199;
const GUI_INFO_URL = "http://127.0.0.1:" + BOARD_PORT + "/api/gui-info";
const BOARD_EMBED_URL = "http://127.0.0.1:" + BOARD_PORT + "/?embedded=1";
const POLL_INTERVAL_MS = 2000;
const BOOST_ANIM_MS = 66;
const BOOST_DURATION_MS = 5000;
const ACTIVE_ANIM_MS = 160;
const IDLE_SLEEP_MS = 20 * 60 * 1000;
const PULSE_MS = 4200;
const BEE_RUN_MS = 1150;

// Logical canvas space for the hive graph (the host scales it to the panel width).
const HIVE_W = 450;
const HIVE_H = 300;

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
  let Embeds = null;
  let Browser = null;
  let Theme = null;
  let Tabs = null;
  try {
    Embeds = ctx.GetService("Embeds");
  } catch {
    Embeds = null;
  }
  try {
    Browser = ctx.GetService("Browser");
  } catch {
    Browser = null;
  }
  try {
    Theme = ctx.GetService("Theme");
  } catch {
    Theme = null;
  }
  try {
    Tabs = ctx.GetService("Tabs");
  } catch {
    Tabs = null;
  }
  let Shaders = null;
  try {
    Shaders = ctx.GetService("Shaders");
  } catch {
    Shaders = null;
  }
  let liquidShaderId = null;
  let liquidShaderTried = false;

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
  let boostUntil = 0;
  let disposed = false;
  let contrib = null;
  let reducedMotion = false;
  let animTick = 0;
  let lastSeq = 0;
  /** @type {{ author: string, target: string | null, start: number, until: number } | null} */
  let pulse = null;

  // ---- Embedded web board state (Colony-style side panel) ----
  /** @type {string | null} */
  let embedId = null;
  let creating = false;
  let createGen = 0;
  let lastNavUrl = "";
  let reloadNonce = 0;
  let preferNative = true;
  let expanded = false;
  let savedSideWidth = 480;
  /** @type {string | null} */
  let embedError = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let coldStartTimer = null;
  let coldStartRetried = false;

  function notifyPanelChanged() {
    if (contrib && typeof contrib.Refresh === "function") {
      try {
        contrib.Refresh();
      } catch {
        // ignore
      }
    }
  }

  function clearColdStartTimer() {
    if (coldStartTimer) {
      clearTimeout(coldStartTimer);
      coldStartTimer = null;
    }
  }

  function isLoopbackBoardUrl(u) {
    return typeof u === "string" && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(u);
  }

  function buildBoardUrl(base, embedded) {
    if (!base) return "";
    const hashIdx = base.indexOf("#");
    const hash = hashIdx >= 0 ? base.slice(hashIdx) : "";
    const withoutHash = hashIdx >= 0 ? base.slice(0, hashIdx) : base;
    const qIdx = withoutHash.indexOf("?");
    const pathPart = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
    const rawQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : "";
    const params = [];
    if (rawQuery) {
      for (const part of rawQuery.split("&")) {
        if (!part) continue;
        const eq = part.indexOf("=");
        const k = eq >= 0 ? part.slice(0, eq) : part;
        let dk = k;
        try {
          dk = decodeURIComponent(k.replace(/\+/g, " "));
        } catch {
          // keep raw
        }
        if (dk === "token" || dk === "embedded" || dk === "_r" || dk === "boardId") continue;
        params.push(part);
      }
    }
    if (embedded === true) params.push("embedded=1");
    if (reloadNonce > 0) params.push("_r=" + encodeURIComponent(String(reloadNonce)));
    return pathPart + (params.length ? "?" + params.join("&") : "") + hash;
  }

  function currentBoardUrl() {
    if (info && typeof info.url === "string" && info.url) return info.url;
    const port = info && Number.isFinite(Number(info.port)) && Number(info.port) > 0 ? Number(info.port) : BOARD_PORT;
    return "http://127.0.0.1:" + port + "/";
  }

  function scheduleColdStartWatchdog(id) {
    clearColdStartTimer();
    if (disposed || coldStartRetried) return;
    coldStartTimer = setTimeout(() => {
      coldStartTimer = null;
      if (disposed || embedId !== id || preferNative || !Embeds) return;
      try {
        const est = Embeds.State(id);
        if (!est || est.status === "error" || est.status === "unavailable" || est.status === "closed") return;
        if (est.status === "ready" && !est.loading && isLoopbackBoardUrl(est.url)) return;
        coldStartRetried = true;
        if (lastNavUrl) {
          try {
            Embeds.Navigate(id, lastNavUrl);
          } catch {
            // ignore
          }
        }
        notifyPanelChanged();
      } catch {
        // ignore
      }
    }, 1800);
  }

  function syncThemeToEmbed() {
    if (!embedId || !Embeds) return;
    try {
      const mode = Theme && typeof Theme.IsDark === "function" && Theme.IsDark() ? "dark" : "dark";
      const map = [
        ["--background", "bg-base"],
        ["--card", "surface-1"],
        ["--secondary", "surface-2"],
        ["--foreground", "text-strong"],
        ["--secondary-foreground", "text-base"],
        ["--muted-foreground", "text-weak"],
        ["--border", "border-weak"],
        ["--card-border", "border-weak"],
        ["--primary", "text-interactive"],
        ["--sw-success", "status-success"],
        ["--sw-warning", "status-warning"],
        ["--sw-error", "status-danger"],
      ];
      const tokens = {};
      if (Theme && typeof Theme.Resolve === "function") {
        for (const [dest, src] of map) {
          const val = Theme.Resolve(src);
          if (val) tokens[dest] = val;
        }
      }
      if (Theme && typeof Theme.Font === "function") {
        const sans = Theme.Font("sans");
        const mono = Theme.Font("mono");
        if (sans) tokens["--font-family"] = sans;
        if (mono) tokens["--editor-font-family"] = mono;
      }
      if (typeof Embeds.PostMessage === "function") {
        Embeds.PostMessage(embedId, { type: "colony:theme", mode, tokens });
      }
    } catch {
      // ignore
    }
  }

  function resetEmbed() {
    createGen += 1;
    clearColdStartTimer();
    coldStartRetried = false;
    if (embedId && Embeds) {
      try {
        Embeds.Close(embedId);
      } catch {
        // ignore
      }
    }
    embedId = null;
    creating = false;
    lastNavUrl = "";
    embedError = null;
    reloadNonce += 1;
    notifyPanelChanged();
  }

  function ensureEmbed(targetUrl) {
    if (!targetUrl || disposed) return;
    if (!Embeds || typeof Embeds.Available !== "function" || !Embeds.Available()) {
      embedError = "Embedded web view is unavailable in this build.";
      return;
    }
    if (Browser && typeof Browser.Engine === "function") {
      try {
        const engine = Browser.Engine();
        if (engine && (engine.state === "missing" || engine.state === "unsupported")) {
          embedError = engine.message || "Embedded web engine is " + engine.state + ".";
          return;
        }
      } catch {
        // proceed
      }
    }
    if (!embedId && !creating && !embedError) {
      if (Browser && typeof Browser.Prepare === "function") {
        try {
          Browser.Prepare(15);
        } catch {
          // ignore
        }
      }
      const sideW = Layout && typeof Layout.SideWidth === "function" ? Number(Layout.SideWidth()) : 480;
      const width = Number.isFinite(sideW) && sideW >= 320 ? Math.round(sideW) : 480;
      creating = true;
      embedError = null;
      lastNavUrl = targetUrl;
      const gen = ++createGen;
      Embeds.CreateAsync({
        url: targetUrl,
        title: "Swarm Board",
        width,
        height: 640,
        backgroundColor: "bg-base",
      }).then(
        (id) => {
          const resolvedId = typeof id === "string" ? id : id && typeof id === "object" && typeof (/** @type {any} */ (id).id) === "string" ? /** @type {any} */ (id).id : "";
          if (disposed || gen !== createGen) {
            if (resolvedId && Embeds) {
              try {
                Embeds.Close(resolvedId);
              } catch {
                // ignore
              }
            }
            return;
          }
          creating = false;
          if (!resolvedId) {
            notifyPanelChanged();
            return;
          }
          embedId = resolvedId;
          lastNavUrl = targetUrl;
          embedError = null;
          coldStartRetried = false;
          try {
            const st = Embeds.State(resolvedId);
            if (st && st.status === "ready" && !st.loading && isLoopbackBoardUrl(st.url)) {
              syncThemeToEmbed();
            } else if (st && (st.status === "error" || st.status === "unavailable")) {
              embedError = st.error || "Embedded web engine is unavailable";
            } else if (st && st.status === "closed") {
              clearColdStartTimer();
              embedId = null;
              lastNavUrl = "";
              embedError = st.error || "Embedded web view closed.";
            } else {
              scheduleColdStartWatchdog(resolvedId);
            }
          } catch {
            scheduleColdStartWatchdog(resolvedId);
          }
          notifyPanelChanged();
        },
        (err) => {
          if (disposed || gen !== createGen) return;
          creating = false;
          embedError = err instanceof Error ? err.message : String(err || "Failed to create embed");
          notifyPanelChanged();
        },
      );
      return;
    }
    if (embedId && targetUrl !== lastNavUrl) {
      lastNavUrl = targetUrl;
      try {
        Embeds.Navigate(embedId, targetUrl);
      } catch (err) {
        embedError = err instanceof Error ? err.message : String(err || "Navigation failed");
      }
    }
  }

  if (Theme && Theme.Changed && typeof Theme.Changed.Connect === "function") {
    Theme.Changed.Connect(() => syncThemeToEmbed());
  }

  if (Embeds && Embeds.Changed && typeof Embeds.Changed.Connect === "function") {
    Embeds.Changed.Connect((id) => {
      if (id !== embedId) return;
      try {
        const st = Embeds.State(id);
        if (st && st.status === "ready" && !st.loading && isLoopbackBoardUrl(st.url)) {
          clearColdStartTimer();
          embedError = null;
          syncThemeToEmbed();
        }
        if (st && (st.status === "error" || st.status === "unavailable")) {
          clearColdStartTimer();
          embedError = st.error || "Embedded web engine is unavailable";
        }
        if (st && st.status === "closed") {
          clearColdStartTimer();
          embedId = null;
          lastNavUrl = "";
          embedError = st.error || "Embedded web view closed.";
        }
      } catch {
        // ignore
      }
      notifyPanelChanged();
    });
  }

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

  function alphaHex(a) {
    const clamped = Math.max(0, Math.min(1, a));
    const n = Math.round(clamped * 255);
    return (n < 16 ? "0" : "") + n.toString(16);
  }

  const ROLE_TITLES = {
    orchestrator: "Orchestrator",
    coordinator: "Orchestrator",
    oracle: "Oracle",
    council: "Council",
    librarian: "Librarian",
    explorer: "Explorer",
    explore: "Explorer",
    designer: "Designer",
    fixer: "Fixer",
    observer: "Observer",
    reviewer: "Reviewer",
    verifier: "Reviewer",
    planner: "Planner",
    tester: "Tester",
    worker: "Worker",
  };

  const ROLE_INITIALS = {
    orchestrator: "OR",
    coordinator: "QN",
    oracle: "OC",
    council: "CN",
    librarian: "LB",
    explorer: "EX",
    explore: "EX",
    designer: "DS",
    fixer: "FX",
    observer: "OB",
    reviewer: "RV",
    verifier: "RV",
    planner: "PL",
    tester: "QA",
    worker: "WK",
  };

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

  const HX_R = 32;
  const HX_DX = Math.sqrt(3) * HX_R;
  const HX_DY = 1.5 * HX_R;
  const HX_TILT = (-6 * Math.PI) / 180;
  const HX_SQUASH = 0.93;
  const HX_QUEEN_R = 42;

  function stopsOf(pairs) {
    return pairs.map((p) => ({ offset: p[0], color: p[1] }));
  }

  function tf(x, y) {
    const cx = HIVE_W / 2;
    const cy = HIVE_H / 2;
    const dx = x - cx;
    const dy = y - cy;
    return [
      Number((cx + dx * Math.cos(HX_TILT) - dy * Math.sin(HX_TILT)).toFixed(1)),
      Number((cy + (dx * Math.sin(HX_TILT) + dy * Math.cos(HX_TILT)) * HX_SQUASH).toFixed(1)),
    ];
  }

  let honeycombD = "";

  /** Faint ghost honeycomb tiling for the backdrop. */
  function honeycombPath() {
    if (honeycombD) return honeycombD;
    const r = 20;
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

  function hexPtsTf(cx, cy, r) {
    return hexPoly(cx, cy, r).map((p) => tf(p[0], p[1]));
  }

  function axialPos(q, r) {
    return { x: HIVE_W / 2 + HX_DX * (q + r / 2), y: HIVE_H / 2 + HX_DY * r };
  }

  const RING1_AXIAL = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  const RING2_AXIAL = (() => {
    const out = [];
    for (let q = -2; q <= 2; q++) {
      for (let r = -2; r <= 2; r++) {
        if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) === 2) out.push([q, r]);
      }
    }
    return out;
  })();

  const NECTAR_CELLS = [
    [48, 40], [72, 54], [396, 44], [372, 58], [36, 246], [58, 232], [412, 250], [390, 236], [200, 26], [260, 276],
  ];

  // Ambient bee flight orbits (screen-space center, radii, speed, phase, scale).
  const AMBIENT_BEES = [
    { cx: 110, cy: 118, rx: 72, ry: 40, speed: 0.42, phase: 0.2, scale: 0.74 },
    { cx: 338, cy: 168, rx: 74, ry: 44, speed: 0.36, phase: 2.3, scale: 0.7 },
    { cx: 225, cy: 150, rx: 132, ry: 78, speed: 0.24, phase: 4.1, scale: 0.66 },
  ];

  function ambientBeePos(cfg, sec) {
    const t = sec * cfg.speed + cfg.phase;
    return {
      x: cfg.cx + Math.sin(t) * cfg.rx,
      y: cfg.cy + Math.sin(2 * t) * cfg.ry * 0.55,
      dx: Math.cos(t) * cfg.rx,
      dy: Math.cos(2 * t) * cfg.ry * 1.1,
    };
  }

  function ellipsePtsTf(P, lx, ly, rx, ry, rot) {
    const cr = Math.cos(rot || 0);
    const sr = Math.sin(rot || 0);
    const out = [];
    for (let k = 0; k < 14; k++) {
      const a = (Math.PI * 2 * k) / 14;
      const ex = rx * Math.cos(a);
      const ey = ry * Math.sin(a);
      out.push(P(lx + ex * cr - ey * sr, ly + ex * sr + ey * cr));
    }
    return out;
  }

  function cellGradient(state, cx, cy, r) {
    const table = {
      queen: [[0, "#FFF7CC"], [0.35, "#FBBF24"], [0.78, "#D97706"], [1, "#7C2D12"]],
      active: [[0, "#FDE68A"], [0.46, "#F59E0B"], [1, "#7C2D12"]],
      pollinated: [[0, "#D1FAE5"], [0.45, "#22C55E"], [1, "#14532D"]],
      queued: [[0, "#E0F2FE"], [0.45, "#38BDF8"], [1, "#4C1D95"]],
      killed: [[0, "#52525B"], [0.6, "#27272A"], [1, "#09090B"]],
      capped: [[0, "#D7C49C"], [0.55, "#9C8456"], [1, "#4A3A1E"]],
      dimhoney: [[0, "#8A5A16"], [0.55, "#4A2C0A"], [1, "#1A0D03"]],
      empty: [[0, "#2A1C0D"], [0.6, "#160E06"], [1, "#0A0603"]],
    };
    const st = table[state] || table.empty;
    return {
      kind: "radial",
      center: [Number((cx - r * 0.25).toFixed(1)), Number((cy - r * 0.3).toFixed(1))],
      radius: r * 1.75,
      stops: stopsOf(st),
    };
  }

  function rimGradient(state, x1, y1, x2, y2) {
    let st;
    if (state === "queen") st = [[0, "#FFF3C4"], [0.45, "#F59E0B"], [1, "#7C2D12"]];
    else if (state === "pollinated") st = [[0, "#BBF7D0"], [0.45, "#22C55E"], [1, "#14532D"]];
    else if (state === "queued") st = [[0, "#BAE6FD"], [0.45, "#38BDF8"], [1, "#4C1D95"]];
    else if (state === "killed") st = [[0, "#71717A"], [0.6, "#3F3F46"], [1, "#18181B"]];
    else if (state === "active") st = [[0, "#FDE68A"], [0.45, "#B45309"], [1, "#3B1A04"]];
    else st = [[0, "#5B4630"], [0.55, "#3A2A1A"], [1, "#1A1008"]];
    return { kind: "linear", from: [x1, y1], to: [x2, y2], stops: stopsOf(st) };
  }

  /** Photoreal-ish honeycomb cell: drop shadow, wax bevel rim, glossy honey fill, glints, state marks. */
  function pushCell(shapes, cx, cy, r, state) {
    const t = tf(cx, cy);
    const tx = t[0];
    const ty = t[1];

    shapes.push({ kind: "polygon", points: hexPtsTf(cx, cy + 7, r + 6), fill: "#00000059" });
    shapes.push({ kind: "polygon", points: hexPtsTf(cx, cy + 5, r + 4), fill: "#00000080" });
    shapes.push({
      kind: "polygon",
      points: hexPtsTf(cx, cy, r + 4),
      gradient: rimGradient(state, tx - r, ty - r, tx + r, ty + r),
      stroke: "#120A03CC",
      strokeWidth: 1.1,
      join: "round",
    });
    shapes.push({ kind: "polygon", points: hexPtsTf(cx, cy, r + 1.6), fill: "#1D1004" });
    shapes.push({
      kind: "polygon",
      points: hexPtsTf(cx, cy, r),
      gradient: cellGradient(state, tx, ty, r),
      stroke: "#00000073",
      strokeWidth: 1.4,
      join: "round",
    });

    if (state === "queen" || state === "active" || state === "pollinated" || state === "queued") {
      const p0 = tf(cx - r * 0.74, cy - r * 0.16);
      const pc = tf(cx - r * 0.62, cy - r * 0.66);
      const p1 = tf(cx - r * 0.12, cy - r * 0.86);
      shapes.push({
        kind: "path",
        d: "M " + p0[0] + " " + p0[1] + " Q " + pc[0] + " " + pc[1] + " " + p1[0] + " " + p1[1],
        stroke: "#FFFFFF66",
        strokeWidth: 3.2,
        cap: "round",
      });
      shapes.push({ kind: "circle", center: tf(cx + r * 0.32, cy + r * 0.3), radius: 2.1, fill: "#FFFFFF3D" });
      shapes.push({ kind: "circle", center: tf(cx - r * 0.25, cy + r * 0.45), radius: 1.3, fill: "#FFFFFF33" });
    }
    if (state === "killed") {
      shapes.push({ kind: "line", from: tf(cx - 9, cy - 9), to: tf(cx + 9, cy + 9), color: "#A1A1AACC", width: 2.4, cap: "round" });
      shapes.push({ kind: "line", from: tf(cx + 9, cy - 9), to: tf(cx - 9, cy + 9), color: "#A1A1AACC", width: 2.4, cap: "round" });
    }
    if (state === "pollinated") {
      const a = tf(cx - 7, cy);
      const b = tf(cx - 2, cy + 5);
      const c = tf(cx + 8, cy - 6);
      shapes.push({
        kind: "path",
        d: "M " + a[0] + " " + a[1] + " L " + b[0] + " " + b[1] + " L " + c[0] + " " + c[1],
        stroke: "#D1FAE5",
        strokeWidth: 2.6,
        cap: "round",
        join: "round",
      });
    }
    if (state === "queen") {
      const pts = [
        tf(cx - 12, cy - r - 6), tf(cx - 14, cy - r - 15), tf(cx - 7, cy - r - 10),
        tf(cx, cy - r - 18), tf(cx + 7, cy - r - 10), tf(cx + 14, cy - r - 15), tf(cx + 12, cy - r - 6),
      ];
      shapes.push({ kind: "polygon", points: pts, fill: "#FDE68A", stroke: "#B45309", strokeWidth: 1, join: "round" });
    }
  }

  /** Realistic-ish bee drawn from transformed local coordinates. */
  function pushBee(shapes, bx, by, angle, sec, seed, scale, bright, isQueen) {
    const s = scale || 1;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const P = (lx, ly) => [Number((bx + (lx * ca - ly * sa) * s).toFixed(1)), Number((by + (lx * sa + ly * ca) * s).toFixed(1))];
    const EP = (lx, ly, rx, ry, rot) => ellipsePtsTf(P, lx, ly, rx, ry, rot || 0);

    // shadow
    shapes.push({ kind: "polygon", points: EP(-2, 14, 22, 6, 0), fill: "#00000055" });

    const abRx = isQueen ? 20 : 15;
    const abRy = isQueen ? 10 : 7.6;
    shapes.push({
      kind: "polygon",
      points: EP(-10, 0.5, abRx, abRy, 0),
      gradient: {
        kind: "radial",
        center: P(-12, -2.5),
        radius: abRx * 1.4 * s,
        stops: stopsOf(bright || isQueen
          ? [[0, "#FFF3C4"], [0.35, "#FBBF24"], [0.78, "#D97706"], [1, "#6B2408"]]
          : [[0, "#FDE68A"], [0.45, "#F59E0B"], [1, "#7C2D12"]]),
      },
      stroke: "#2A150599",
      strokeWidth: 1,
    });
    const stripeCount = isQueen ? 5 : 4;
    for (let k = 0; k < stripeCount; k++) {
      const sx = -2 - k * (isQueen ? 4.6 : 4.4);
      const t = (sx + 10) / abRx;
      if (Math.abs(t) >= 0.97) continue;
      const hh = abRy * Math.sqrt(1 - t * t) * 0.86;
      shapes.push({ kind: "line", from: P(sx, -hh), to: P(sx - 1.2, hh), color: "#2A1505", width: Number((2.4 * s).toFixed(1)), cap: "round" });
    }
    shapes.push({ kind: "polygon", points: EP(-12, -3, abRx * 0.52, abRy * 0.3, -0.2), fill: "#FFFFFF2E" });

    // thorax
    shapes.push({
      kind: "polygon",
      points: EP(8, 0, isQueen ? 10.5 : 8.5, isQueen ? 9.4 : 7.5, 0),
      gradient: { kind: "radial", center: P(6, -2), radius: 13 * s, stops: stopsOf([[0, "#FCD34D"], [0.5, "#B45309"], [1, "#451A03"]]) },
    });
    // legs
    const legs = [
      [P(11, 5), P(14, 13), P(18, 14)],
      [P(7, 6), P(6, 14), P(9, 16)],
      [P(3, 6), P(-1, 13), P(2, 16)],
    ];
    legs.forEach((pts) => {
      shapes.push({ kind: "polyline", points: pts, color: "#3B2410E6", width: Number((1.5 * s).toFixed(1)), cap: "round", closed: false });
    });
    // head
    const headR = (isQueen ? 8.6 : 6.4) * s;
    shapes.push({
      kind: "circle",
      center: P(20, -0.5),
      radius: headR,
      gradient: { kind: "radial", center: P(18.5, -2.5), radius: 9.4 * s, stops: stopsOf([[0, "#A16207"], [0.55, "#3F2610"], [1, "#120A04"]]) },
    });
    shapes.push({ kind: "polygon", points: EP(22, -2, isQueen ? 3.4 : 2.6, isQueen ? 4.2 : 3.3, 0), fill: "#140A03" });
    shapes.push({ kind: "circle", center: P(21.2, -3), radius: 0.9 * s, fill: "#FFFFFFCC" });
    // antennae
    shapes.push({
      kind: "path",
      d: "M " + P(24, -4)[0] + " " + P(24, -4)[1] + " Q " + P(30, -11)[0] + " " + P(30, -11)[1] + " " + P(35, -9)[0] + " " + P(35, -9)[1],
      stroke: "#2A1706",
      strokeWidth: 1.4 * s,
      cap: "round",
    });
    shapes.push({
      kind: "path",
      d: "M " + P(22, -5)[0] + " " + P(22, -5)[1] + " Q " + P(26, -13)[0] + " " + P(26, -13)[1] + " " + P(31, -13)[0] + " " + P(31, -13)[1],
      stroke: "#2A1706",
      strokeWidth: 1.4 * s,
      cap: "round",
    });

    // wings (translucent, fluttering size)
    const flap = 1 + 0.14 * Math.abs(Math.sin(sec * 22 + seed * 3.1));
    const wingGrad = {
      kind: "linear",
      from: P(4, -10),
      to: P(2, -26),
      stops: stopsOf([[0, "#FFFFFFD9"], [0.55, "#E5E7EB73"], [1, "#9CA3AF1A"]]),
    };
    shapes.push({ kind: "polygon", points: EP(3, -12, 14 * flap, 5.6, -0.5), gradient: wingGrad, stroke: "#FFFFFFA6", strokeWidth: 0.8 });
    shapes.push({ kind: "polygon", points: EP(1, -11, 12 * flap, 4.8, 0.42), gradient: wingGrad, stroke: "#FFFFFFA6", strokeWidth: 0.8 });
    shapes.push({ kind: "line", from: P(4, -12), to: P(10, -19), color: "#FFFFFF59", width: 0.6 });
    shapes.push({ kind: "line", from: P(3, -12), to: P(-2, -18), color: "#FFFFFF59", width: 0.6 });
  }

  /** Warm beeswax backdrop shared by idle and active hives. */
  function pushHiveBackdrop(shapes, sec, animate) {
    const cx = HIVE_W / 2;
    const cy = HIVE_H / 2;
    shapes.push({
      kind: "rect",
      rect: [0, 0, HIVE_W, HIVE_H],
      radius: 10,
      gradient: {
        kind: "radial",
        center: [cx, cy * 0.95],
        radius: 300,
        stops: stopsOf([[0, "#2B1A08"], [0.44, "#120D07"], [1, "#050505"]]),
      },
    });
    shapes.push({ kind: "path", d: honeycombPath(), stroke: "#F59E0B12", strokeWidth: 0.8 });
    shapes.push({ kind: "polygon", points: [[40, 0], [150, 0], [260, HIVE_H], [130, HIVE_H]], fill: "#FBBF2418" });
    shapes.push({ kind: "polygon", points: [[260, 0], [335, 0], [430, HIVE_H], [325, HIVE_H]], fill: "#F59E0B14" });
    shapes.push({
      kind: "circle",
      center: [cx, cy],
      radius: 186,
      gradient: { kind: "radial", center: [cx, cy], radius: 186, stops: stopsOf([[0, "#F59E0B1F"], [1, "#F59E0B00"]]) },
    });
    // shimmering nectar cells
    NECTAR_CELLS.forEach((pt, idx) => {
      const wave = animate ? 0.5 + 0.5 * Math.sin(sec * 0.9 + idx * 1.37) : 0.45;
      shapes.push({
        kind: "polygon",
        points: hexPoly(pt[0], pt[1], 15.5),
        fill: "#D7A144" + alphaHex(0.04 + wave * 0.14),
        stroke: "#E3B564" + alphaHex(0.1 + wave * 0.24),
        strokeWidth: 0.9,
        join: "round",
      });
    });
    // rising pollen motes
    for (let i = 0; i < 14; i++) {
      const baseX = 26 + ((i * 53) % (HIVE_W - 52));
      const drift = animate ? sec * (6 + (i % 3) * 2.5) : 0;
      const y = HIVE_H - ((i * 37 + drift) % HIVE_H);
      const x = baseX + (animate ? Math.sin(sec * 0.7 + i * 1.9) * 10 : 0);
      const a = animate ? 0.16 + 0.28 * (0.5 + 0.5 * Math.sin(sec * 1.6 + i * 2.3)) : 0.26;
      shapes.push({ kind: "circle", center: [Number(x.toFixed(1)), Number(y.toFixed(1))], radius: i % 3 === 0 ? 1.8 : 1.2, fill: "#F1CB7E" + alphaHex(a) });
    }
  }

  function pushAmbientBees(shapes, sec, animate, count) {
    AMBIENT_BEES.slice(0, count).forEach((cfg, idx) => {
      const p = ambientBeePos(cfg, sec);
      pushBee(shapes, p.x, p.y, Math.atan2(p.dy, p.dx), sec, idx + 5, cfg.scale, false, false);
    });
  }

  function layoutHive(members) {
    const cx = HIVE_W / 2;
    const cy = HIVE_H / 2;
    const pos = new Map();
    const coord = members.find((m) => String(m.name || "").toLowerCase() === "coordinator") || members[0] || null;
    const rest = members.filter((m) => m !== coord);
    const ring1Slots = RING1_AXIAL.map(([q, r]) => axialPos(q, r));
    const ring2Slots = RING2_AXIAL.map(([q, r]) => axialPos(q, r));
    const ring1 = [];
    const ring2 = [];
    if (coord) {
      const name = String(coord.name || "").toLowerCase();
      pos.set(name, { x: cx, y: cy, r: HX_QUEEN_R, member: coord, name, cellState: "queen" });
    }
    rest.forEach((m, i) => {
      const st = String(m.state || "").toLowerCase();
      const cellState = st === "working" ? "active" : st === "killed" || st === "stopped" ? "killed" : "queued";
      const name = String(m.name || "").toLowerCase();
      if (i < 6) {
        const s = ring1Slots[i];
        const node = { x: s.x, y: s.y, r: HX_R, member: m, name, cellState, slot: i };
        ring1[i] = node;
        pos.set(name, node);
      } else {
        const k = i - 6;
        const s = ring2Slots[k % ring2Slots.length];
        const node = { x: s.x, y: s.y, r: HX_R, member: m, name, cellState, slot: k };
        ring2[k] = node;
        pos.set(name, node);
      }
    });
    return { pos, ring1, ring2, ring1Slots, ring2Slots, coord };
  }

  function quadPoint(A, qc, B, t) {
    const u = 1 - t;
    return {
      x: u * u * A[0] + 2 * u * t * qc[0] + t * t * B[0],
      y: u * u * A[1] + 2 * u * t * qc[1] + t * t * B[1],
    };
  }

  /** Idle diorama shapes shown before a board is started (or when empty). */
  function buildIdleHiveShapes(now, animate) {
    const sec = animate ? now / 1000 : 0;
    const shapes = [];
    pushHiveBackdrop(shapes, sec, animate);
    pushAmbientBees(shapes, sec, animate, 2);

    const cx = HIVE_W / 2;
    const cy = HIVE_H / 2;
    const ring1Slots = RING1_AXIAL.map(([q, r]) => axialPos(q, r));
    const ring2Slots = RING2_AXIAL.map(([q, r]) => axialPos(q, r));

    ring2Slots.forEach((s, k) => {
      const st = k % 5 === 0 ? "capped" : k % 5 === 1 ? "dimhoney" : "empty";
      pushCell(shapes, s.x, s.y, HX_R, st);
    });
    ring1Slots.forEach((s) => pushCell(shapes, s.x, s.y, HX_R, "empty"));

    const qc = tf(cx, cy);
    shapes.push({
      kind: "circle",
      center: qc,
      radius: 92,
      gradient: { kind: "radial", center: qc, radius: 92, stops: stopsOf([[0, "#F59E0B38"], [1, "#F59E0B00"]]) },
    });
    pushCell(shapes, cx, cy, HX_QUEEN_R, "queen");

    const breathe = animate ? 0.5 + 0.5 * Math.sin(sec * 1.4) : 0.5;
    shapes.push({
      kind: "circle",
      center: qc,
      radius: 52 + breathe * 8,
      stroke: "#E3B564" + alphaHex(0.1 + (1 - breathe) * 0.14),
      strokeWidth: 1.2,
    });
    // queen bee hovering over her cell
    const bx = qc[0] + (animate ? Math.sin(sec * 0.8) * 5 : 0);
    const by = qc[1] - 6 + (animate ? Math.sin(sec * 1.6) * 4 : 0);
    pushBee(shapes, bx, by, animate ? Math.cos(sec * 0.8) * 0.4 : 0.2, sec, 1, 1.12, true, true);

    return shapes;
  }

  function buildHiveShapes(snap, now, phase, animate, reduced) {
    const members = Array.isArray(snap.members) ? snap.members : [];
    const graph = Array.isArray(snap.graph) ? snap.graph : [];
    const tasks = Array.isArray(snap.tasks) ? snap.tasks : [];
    const sec = animate ? now / 1000 : 0;
    const shapes = [];

    const L = layoutHive(members);
    const pos = L.pos;

    pushHiveBackdrop(shapes, sec, animate);
    pushAmbientBees(shapes, sec, animate, 2);

    const doneTasks = tasks.filter((t) => String((t && t.status) || "").toLowerCase() === "done").length;
    let doneBudget = doneTasks;

    // outer comb ring
    L.ring2Slots.forEach((s, k) => {
      const node = L.ring2[k];
      if (node) {
        pushCell(shapes, s.x, s.y, HX_R, node.cellState);
        return;
      }
      let st;
      if (doneBudget > 0) {
        st = "pollinated";
        doneBudget -= 1;
      } else {
        st = k % 5 === 0 ? "capped" : k % 5 === 1 ? "dimhoney" : "empty";
      }
      pushCell(shapes, s.x, s.y, HX_R, st);
    });

    // inner ring
    L.ring1Slots.forEach((s, k) => {
      const node = L.ring1[k];
      if (node) {
        pushCell(shapes, s.x, s.y, HX_R, node.cellState);
        return;
      }
      let st;
      if (doneBudget > 0) {
        st = "pollinated";
        doneBudget -= 1;
      } else {
        st = "empty";
      }
      pushCell(shapes, s.x, s.y, HX_R, st);
    });

    // queen cell
    const qc = tf(HIVE_W / 2, HIVE_H / 2);
    shapes.push({
      kind: "circle",
      center: qc,
      radius: 96,
      gradient: { kind: "radial", center: qc, radius: 96, stops: stopsOf([[0, "#F59E0B38"], [1, "#F59E0B00"]]) },
    });
    pushCell(shapes, HIVE_W / 2, HIVE_H / 2, HX_QUEEN_R, "queen");

    // breathing rings on active cells
    if (animate && !reduced) {
      const breathe = (now % 1600) / 1600;
      pos.forEach((node) => {
        if (node.cellState !== "active") return;
        const c = tf(node.x, node.y);
        shapes.push({
          kind: "circle",
          center: c,
          radius: node.r + 7 + breathe * 5,
          stroke: "#E3B564" + alphaHex(0.14 + (1 - breathe) * 0.16),
          strokeWidth: 1.1,
        });
      });
    }

    // mention edges
    const pulseActive = !!(pulse && now < pulse.until);
    graph.forEach((e, i) => {
      const a = pos.get(String((e && e.from) || "").toLowerCase());
      const b = pos.get(String((e && e.to) || "").toLowerCase());
      if (!a || !b || a === b) return;
      const A = tf(a.x, a.y);
      const B = tf(b.x, b.y);
      const mx = (A[0] + B[0]) / 2;
      const my = (A[1] + B[1]) / 2;
      const dx = B[0] - A[0];
      const dy = B[1] - A[1];
      const len = Math.hypot(dx, dy) || 1;
      const bow = a.name === "coordinator" || b.name === "coordinator" || a.cellState === "queen" || b.cellState === "queen" ? 14 : 26;
      const qc2 = [Number((mx - (dy / len) * bow).toFixed(1)), Number((my + (dx / len) * bow).toFixed(1))];
      const bright = pulseActive && (a.name === pulse.author || b.name === pulse.author);
      const count = Number(e.count) || 0;
      shapes.push({
        kind: "path",
        d: "M " + A[0] + " " + A[1] + " Q " + qc2[0] + " " + qc2[1] + " " + B[0] + " " + B[1],
        stroke: bright ? C.edgeBright : C.edge,
        strokeWidth: Number(Math.min(3, 1.4 + count * 0.4).toFixed(2)),
        dash: [4, 6],
        dashOffset: animate ? -(phase + (i % 5) * 2.1) : 0,
        cap: "round",
      });
    });

    // pulse halo + tracer bee
    if (pulseActive && pulse) {
      const authorNode = pos.get(pulse.author);
      if (authorNode) {
        const ac = tf(authorNode.x, authorNode.y);
        shapes.push({ kind: "circle", center: ac, radius: authorNode.r + 9, stroke: C.honeyBright, strokeWidth: 1.5 });
      }
      if (animate) {
        const a = pos.get(pulse.author);
        const b = pulse.target ? pos.get(pulse.target) : null;
        if (a && b && a !== b) {
          const A = tf(a.x, a.y);
          const B = tf(b.x, b.y);
          const mx = (A[0] + B[0]) / 2;
          const my = (A[1] + B[1]) / 2;
          const dx = B[0] - A[0];
          const dy = B[1] - A[1];
          const len = Math.hypot(dx, dy) || 1;
          const bow = 22;
          const qc2 = [mx - (dy / len) * bow, my + (dx / len) * bow];
          const t = ((now - pulse.start) % BEE_RUN_MS) / BEE_RUN_MS;
          const p1 = quadPoint(A, qc2, B, t);
          const p2 = quadPoint(A, qc2, B, Math.min(1, t + 0.04));
          pushBee(shapes, p1.x, p1.y, Math.atan2(p2.y - p1.y, p2.x - p1.x), sec, 9, 0.86, true, false);
        }
      }
    }

    // queen bee hovering at the centre
    const bx = qc[0] + (animate ? Math.sin(sec * 0.8) * 5 : 0);
    const by = qc[1] - 8 + (animate ? Math.sin(sec * 1.6) * 4 : 0);
    pushBee(shapes, bx, by, animate ? Math.cos(sec * 0.8) * 0.4 : 0.2, sec, 1, 1.12, true, true);

    // resting/working bees on active cells
    pos.forEach((node) => {
      if (node.cellState !== "active") return;
      const c = tf(node.x, node.y);
      const wob = animate ? Math.sin(sec * 1.8 + node.x * 0.07) * 3 : 0;
      pushBee(shapes, c[0] + wob, c[1] - node.r * 0.35, -0.35 + wob * 0.04, sec, 3, 0.78, false, false);
    });

    return shapes;
  }

  function stateLegend() {
    const items = [
      ["Pollinated", "#22C55E"],
      ["Active", "#F59E0B"],
      ["Queued", "#38BDF8"],
      ["Queen", "#FBBF24"],
      ["Killed", "#71717A"],
    ];
    return ui.row(
      { key: "sb-state-legend", gap: 10, wrap: true, align: "center" },
      items.map((it) =>
        ui.row({ key: "sb-sl-" + it[0], gap: 4, align: "center" }, [
          ui.box({ key: "sb-sl-dot-" + it[0], w: 8, h: 8, radius: 4, fill: it[1] }),
          ui.text(it[0], { key: "sb-sl-text-" + it[0], size: 10, color: "text-weak" }),
        ]),
      ),
    );
  }

  function hiveLegend(members) {
    const chips = members.map((m) =>
      ui.row({ key: "sb-legend-" + m.name, gap: 4, align: "center" }, [
        ui.box({ key: "sb-legend-dot-" + m.name, w: 8, h: 8, radius: 2, fill: toneFor(m.state) }),
        ui.text(roleTitle(m.role) + " · " + m.name, {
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
      ui.box({ key: "sb-hive-idle-frame", w: "full", pad: 0, radius: 10, fill: C.hiveCanvasBg, border: C.cardLine, clip: 10 }, [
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
      stateLegend(),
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
      ui.box({ key: "sb-hive-frame", w: "full", pad: 0, radius: 10, fill: C.hiveCanvasBg, border: C.cardLine, clip: 10 }, [
        ui.canvas({
          key: "sb-hive-canvas",
          w: "full",
          h: HIVE_H,
          viewBox: [HIVE_W, HIVE_H],
          shapes,
          role: "img",
          label: "Swarm hive graph: " + members.map((m) => roleTitle(m.role) + " " + m.name + " (" + m.state + ")").join(", "),
        }),
      ]),
      stateLegend(),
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
                ui.row({ key: "sb-member-row-" + m.name, gap: 8, align: "center" }, [
                  ui.box(
                    { key: "sb-member-avatar-" + m.name, w: 30, h: 30, radius: 8, fill: C.card, border: C.cardLine, align: "center", justify: "center" },
                    [
                      ui.text(roleInitials(m.role), {
                        key: "sb-member-initials-" + m.name,
                        size: 11,
                        weight: 700,
                        color: toneFor(m.state),
                      }),
                    ],
                  ),
                  ui.col({ key: "sb-member-main-" + m.name, gap: 1, grow: 1 }, [
                    ui.row({ key: "sb-member-top-" + m.name, gap: 6, align: "center" }, [
                      ui.text(roleTitle(m.role), { key: "sb-member-role-" + m.name, size: 12, weight: 650, color: "text-strong", grow: 1 }),
                      ui.text(String(m.state || "").toUpperCase(), {
                        key: "sb-member-state-" + m.name,
                        size: 9,
                        weight: 650,
                        color: toneFor(m.state),
                      }),
                    ]),
                    ui.text(
                      "@" + m.name + (m.modelId ? "  ·  " + m.modelId : "") + (m.activity ? "  ·  " + m.activity : ""),
                      { key: "sb-member-meta-" + m.name, size: 10, color: "text-weak", wrap: true },
                    ),
                  ]),
                ]),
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
            [
              ui.box({ key: "sb-task-track", w: "full", h: 5, radius: 3, fill: C.cardLine }, [
                ui.box({
                  key: "sb-task-fill",
                  w: tasks.length ? Math.round((doneTasks / tasks.length) * 100) + "%" : "0%",
                  h: 5,
                  radius: 3,
                  fill: C.honeyBright,
                }),
              ]),
              ...tasks.map((t) =>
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
            )],
          ),
        );
      }
      if (claims.length > 0) {
        children.push(
          section(
            "sb-claims",
            "Claims · " + claims.length,
            claims.map((c) =>
              card("sb-claim-" + c.id, [
                ui.text(c.globPattern, { key: "sb-claim-glob-" + c.id, size: 11, color: "text-strong", wrap: true }),
                ui.text("@" + c.ownerName + (c.claimedAt ? "  ·  " + fmtTime(c.claimedAt) : ""), {
                  key: "sb-claim-meta-" + c.id,
                  size: 10,
                  color: "text-weak",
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

  // ------------------------------------------------------------ Blobs AMOLED panel (native Rune UI)
  // Stitch design: "Swarm Board — Blobs AMOLED" (working / completed / error / idle).

  const AMO = {
    bg: "#000000",
    card: "#0A0A0A",
    card2: "#0A0A0A",
    btn: "#111111",
    line: "#27313D",
    line2: "#2E3946",
    steelA: "#11161D",
    steelB: "#080A0D",
    text: "#F3F4F6",
    dim: "#9CA3AF",
    muted: "#6B7280",
    emerald: "#10B981",
    emeraldSoft: "#A7F3D0",
    emeraldDark: "#047857",
    amber: "#F59E0B",
    amberSoft: "#FDE68A",
    amberDark: "#92400E",
    violet: "#8B5CF6",
    violetSoft: "#DDD6FE",
    violetDark: "#4C1D95",
    red: "#EF4444",
    redSoft: "#FCA5A5",
    redDark: "#991B1B",
    pink: "#FB7185",
    pinkSoft: "#F472B6",
    mint: "#34D399",
    blue: "#38BDF8",
    white: "#FFFFFF",
  };

  let paused = false;
  let membersExpanded = false;
  let tasksExpanded = false;

  let PANEL_W = 480;
  let PANEL_H = 820;
  const BLOB_FRACTIONS = [
    [0.78, 0.14],
    [0.90, 0.86],
    [0.10, 0.88],
    [0.20, 0.14],
    [0.74, 0.56],
    [0.32, 0.80],
    [0.60, 0.92],
  ];

  function blobHome(index) {
    const f = BLOB_FRACTIONS[index % BLOB_FRACTIONS.length];
    return [f[0] * globalW, f[1] * globalH];
  }

  // Idle crew mirrors the real oh-my-opencode-slim subagent roles.
  const IDLE_CREW = [
    { name: "orchestrator", role: "orchestrator", state: "hibernating" },
    { name: "fixer", role: "fixer", state: "hibernating" },
    { name: "explorer", role: "explorer", state: "hibernating" },
    { name: "planner", role: "planner", state: "hibernating" },
    { name: "reviewer", role: "reviewer", state: "idle" },
    { name: "designer", role: "designer", state: "idle" },
  ];

  const BLOB_STYLE = {
    working: { base: AMO.emerald, hi: AMO.emeraldSoft, dark: AMO.emeraldDark, cheek: AMO.pink, eyes: "open" },
    waiting: { base: AMO.amber, hi: AMO.amberSoft, dark: AMO.amberDark, cheek: AMO.pink, eyes: "open" },
    hibernating: { base: AMO.amber, hi: AMO.amberSoft, dark: AMO.amberDark, cheek: AMO.pink, eyes: "closed" },
    idle: { base: AMO.violet, hi: AMO.violetSoft, dark: AMO.violetDark, cheek: AMO.pinkSoft, eyes: "closed" },
    done: { base: AMO.mint, hi: AMO.emeraldSoft, dark: AMO.emeraldDark, cheek: AMO.pinkSoft, eyes: "open" },
    error: { base: AMO.red, hi: AMO.redSoft, dark: AMO.redDark, cheek: AMO.pink, eyes: "cross" },
    killed: { base: "#6B7280", hi: "#E5E7EB", dark: "#374151", cheek: AMO.pink, eyes: "cross" },
  };

  const MODE_CONFIG = {
    working: {
      status: "running",
      color: AMO.emerald,
      soft: AMO.emeraldSoft,
      pillBg: "#071F16",
      pillBorder: "#10B98155",
      hubTitle: "BLOBS.CREW // ACTIVE",
      action: "Simulate Work",
      primary: "Open Full Board",
      legend: [
        ["WORKING", AMO.emerald],
        ["WAITING", AMO.amber],
        ["IDLE", AMO.violet],
      ],
    },
    completed: {
      status: "completed",
      color: AMO.mint,
      soft: AMO.emeraldSoft,
      pillBg: "#071F16",
      pillBorder: "#34D39955",
      hubTitle: "BLOBS.CREW // COMPLETED",
      action: "Party Mode",
      primary: "Open Full Board",
      legend: [
        ["DONE", AMO.mint],
        ["CELEBRATING", AMO.amber],
        ["PARTY", AMO.violet],
      ],
    },
    error: {
      status: "error",
      color: AMO.red,
      soft: AMO.redSoft,
      pillBg: "#220B0B",
      pillBorder: "#EF444466",
      hubTitle: "BLOBS.CREW // ERROR",
      action: "Retry Crew",
      primary: "Reconnect",
      legend: [
        ["ERROR", AMO.red],
        ["IDLE", AMO.violet],
        ["ACTIVE", AMO.emerald],
      ],
    },
    idle: {
      status: "idle",
      color: AMO.amber,
      soft: AMO.amberSoft,
      pillBg: "#22170B",
      pillBorder: "#F59E0B55",
      hubTitle: "BLOBS.CREW // HIBERNATING",
      action: "Wake Crew",
      primary: "Open Full Board",
      legend: [
        ["HIBERNATING", AMO.amber],
        ["IDLE", AMO.violet],
        ["WAKING", AMO.emerald],
      ],
    },
  };

  const BLOB_QUOTES = {
    orchestrator: ["Spec locked!", "Plan ready~", "Routing crew!"],
    fixer: ["Shipping PR!", "Tests green~", "Patching now"],
    explorer: ["Found it!", "Mapping files~", "Looking deeper"],
    reviewer: ["LGTM!", "Diff checked", "One more pass"],
    planner: ["On schedule~", "Next up!", "Queue sorted"],
    designer: ["Pixels ready!", "Polish done~", "Layout tuned"],
    oracle: ["Edge cases found", "Forecast clear", "Signal locked"],
    worker: ["On it!", "Working~", "Progress!"],
  };

  let blobPhysics = {
    key: "",
    last: 0,
    entities: [],
    roles: [],
    pointer: { x: -9999, y: -9999, at: 0, inside: false },
    bubble: null,
  };
  function blobAlpha(hex, a) {
    const c = String(hex || "").replace("#", "");
    const base = c.length >= 6 ? c.slice(0, 6) : "FFFFFF";
    const n = Math.max(0, Math.min(1, a));
    return "#" + base + (n < 1 / 255 ? "00" : Math.round(n * 255).toString(16).padStart(2, "0"));
  }

  function blobModeFromSnapshot(snap) {
    if (!snap || !snap.board) return "idle";
    const board = snap.board;
    const members = Array.isArray(snap.members) ? snap.members : [];
    const tasks = Array.isArray(snap.tasks) ? snap.tasks : [];
    const status = String(board.status || "").toLowerCase();
    const anyError =
      status === "error" ||
      members.some((m) => ["error", "failed", "killed"].includes(String(m && m.state).toLowerCase())) ||
      tasks.some((t) => ["blocked", "failed", "error"].includes(String(t && t.status).toLowerCase()));
    if (anyError) return "error";
    const done = tasks.filter((t) => String(t && t.status).toLowerCase() === "done").length;
    const working = members.some((m) => String(m && m.state).toLowerCase() === "working");
    if (status === "completed" || (tasks.length > 0 && done === tasks.length && !working)) return "completed";
    if (!working && tasks.length === 0 && members.length === 0 && (snap.posts || []).length === 0) return "idle";
    return "working";
  }

  function blobStateFor(rawState, mode, index) {
    const r = String(rawState || "").toLowerCase();
    if (mode === "completed") return "done";
    if (mode === "idle") {
      if (r === "idle" || r === "hibernating") return r;
      return index % 3 === 2 ? "idle" : "hibernating";
    }
    if (mode === "error") {
      if (["killed", "error", "failed", "blocked"].includes(r)) return "error";
      return "idle";
    }
    if (["working", "active", "assigned", "open"].includes(r)) return "working";
    if (["waiting", "pending", "queued"].includes(r)) return "waiting";
    if (["killed", "error", "failed", "blocked"].includes(r)) return "error";
    return "waiting";
  }

  function buildBlobRoster(snap, mode) {
    const members = snap && Array.isArray(snap.members) ? snap.members.filter(Boolean) : [];
    const base =
      members.length > 0
        ? members.map((m, i) => ({
            name: String(m.name || "worker" + (i + 1)),
            role: String(m.role || "worker"),
            rawState: String(m.state || "waiting"),
            modelId: String(m.modelId || ""),
            activity: String(m.activity || ""),
          }))
        : IDLE_CREW.map((m) => ({ name: m.name, role: m.role, rawState: m.state, modelId: "", activity: "" }));
    return base.slice(0, 24).map((b, i) => ({ ...b, state: blobStateFor(b.rawState, mode, i) }));
  }

  function blobCounts(roster, mode) {
    const counts = { working: 0, waiting: 0, done: 0, error: 0, idle: 0, hibernating: 0 };
    roster.forEach((b) => {
      if (counts[b.state] !== undefined) counts[b.state] += 1;
    });
    if (mode === "working") return (counts.working || 0) + " working · " + (counts.waiting || 0) + " waiting";
    if (mode === "completed") return roster.length + " done · celebrating";
    if (mode === "error") return (counts.error || 0) + " error · " + (counts.idle || 0) + " idle";
    return (counts.hibernating || 0) + " hibernating · " + (counts.idle || 0) + " idle";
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

  function pickQuote(role) {
    const list = BLOB_QUOTES[String(role || "").toLowerCase()] || BLOB_QUOTES.worker;
    return list[Math.floor(Math.random() * list.length)] || "Hi!";
  }

  function triggerWake(index) {
    boostAnimation();
    const e = blobPhysics.entities[index];
    if (!e) return;
    const now = Date.now();
    const role = blobPhysics.roles[index] || "worker";
    e.vx += (e.x < globalW / 2 ? 1 : -1) * (80 + Math.random() * 50);
    e.vy -= 160 + Math.random() * 80;
    e.hopBoost = 1.85;
    e.elasticBounce = 1.0;
    e.elasticPhase = 0;
    e.depthState = "FRONT";
    e.stateStartTime = now;
    e.stateDuration = 3200 + Math.random() * 1400;
    e.awakeUntil = now + 2600;
    blobPhysics.bubble = { role, text: pickQuote(role), until: now + 2000, index };
  }

  function triggerAllBlobs() {
    boostAnimation(7000);
    const now = Date.now();
    blobPhysics.entities.forEach((e) => {
      e.vx += (Math.random() - 0.5) * 240;
      e.vy -= 150 + Math.random() * 90;
      e.hopBoost = 1.85;
      e.elasticBounce = 1.0;
      e.elasticPhase = 0;
      e.depthState = "FRONT";
      e.stateStartTime = now;
      e.stateDuration = 3600;
      e.awakeUntil = now + 3200;
    });
    blobPhysics.bubble = { role: "orchestrator", text: "Crew awake!", until: now + 2000 };
  }

  let globalContrib = null;
  let globalW = 1200;
  let globalH = 800;

  function buildGlobalOverlayShapes(now) {
    const snap = info && info.snapshot;
    const mode = blobModeFromSnapshot(snap);
    const roster = buildBlobRoster(snap, mode);
    syncAndStepBlobs(roster, now);
    const sidebarLeft = Math.max(0, globalW - PANEL_W);
    const shapes = [];
    const animate = !reducedMotion && !paused;
    const sec = animate ? now / 1000 : 0;
    const pointerActive = blobPhysics.pointer.inside && blobPhysics.pointer.at > 0 && now - blobPhysics.pointer.at < 1600;
    const hitPoints = [];
    roster.forEach((b, idx) => {
      b.reading = false;
      if (pointerActive) {
        const d = Math.hypot(b.x - blobPhysics.pointer.x, b.y - blobPhysics.pointer.y);
        if (d < 90) {
          b.reading = true;
          b.awake = true;
          b.vx *= 0.55;
          b.vy *= 0.55;
        }
      }
      // Sidebar-local copies are drawn by the Swarm Board panel; global overlay draws the rest.
      if (b.x < sidebarLeft + 18) {
        pushBlobShape(shapes, b, idx, sec, animate, now);
        hitPoints.push({ x: b.x, y: b.y, idx });
      }
    });
    return { shapes: shapes, w: globalW, h: globalH, hitPoints };
  }

  function syncAndStepBlobs(roster, now) {
    const key = roster.map((b) => b.name + ":" + b.role).join("|");
    if (blobPhysics.key !== key) {
      blobPhysics.key = key;
      blobPhysics.last = now;
      blobPhysics.bubble = null;
      blobPhysics.roles = roster.map((b) => b.role);
      blobPhysics.entities = roster.map((b, i) => {
        const pos = blobHome(i);
        return {
          name: b.name,
          x: pos[0],
          y: pos[1],
          vx: 0,
          vy: 0,
          edge: i % 2 === 0 ? "left" : "right",
          slotIdx: i,
          phase: i * 1.37,
          wanderPhase: i * 1.6,
          depthState: "BEHIND",
          stateStartTime: now,
          stateDuration: 1400 + i * 420,
          squeeze: 0.25,
          depthScale: 0.9,
          hopBoost: 0,
          elasticBounce: 0,
          elasticPhase: 0,
          bounce: 0,
          awakeUntil: 0,
          isStuck: false,
        };
      });
    }
    blobPhysics.roles = roster.map((b) => b.role);
    if (blobPhysics.bubble && now > blobPhysics.bubble.until) blobPhysics.bubble = null;

    const animate = !reducedMotion && !paused;
    if (blobPhysics.last === 0) blobPhysics.last = now;
    let dt = (now - blobPhysics.last) / 1000;
    blobPhysics.last = now;
    if (!animate) dt = 0;
    if (!isFinite(dt) || dt < 0) dt = 0;
    if (dt > 0.08) dt = 0.08;

    const pointerActive =
      blobPhysics.pointer.inside && blobPhysics.pointer.at > 0 && now - blobPhysics.pointer.at < 1800;

    const minX = 24;
    const maxX = Math.max(minX + 40, globalW - 24);
    const minY = 58;
    const maxY = Math.max(minY + 40, globalH - 42);

    blobPhysics.entities.forEach((e, i) => {
      const blob = roster[i];
      const isWorking = blob && (blob.state === "working" || blob.state === "done");
      const sleepingBlob = !isWorking && now >= e.awakeUntil;
      if (sleepingBlob && blob) {
        e.vx = 0;
        e.vy = 0;
        e.squeeze = animate ? e.squeeze + (0.22 - e.squeeze) * 0.2 : 0.22;
        e.bounceOffset = 0;
        blob.x = e.x;
        blob.y = e.y;
        blob.squeeze = e.squeeze;
        blob.depthScale = e.depthScale;
        blob.hopBoost = 0;
        blob.elasticWave = 0;
        blob.bounceOffset = 0;
        blob.behind = e.depthState === "BEHIND" || e.depthState === "ENTERING";
        blob.awake = false;
        blob.depthState = e.depthState;
        return;
      }
      const resting = Math.sin(e.wanderPhase * 0.16 + i * 2.1) > 0.62;
      const chatRight = Math.max(180, globalW - PANEL_W - 36);
      const roamX = globalW * (0.5 + Math.sin(e.wanderPhase * 0.22 + i * 1.3) * 0.43);
      const restX = chatRight * (0.45 + 0.18 * Math.sin(i * 1.9));
      const baseEdgeX = Math.max(minX + 16, Math.min(maxX - 16, resting ? restX : roamX));
      const baseY = resting
        ? Math.max(minY + 12, globalH - 150 - (i % 3) * 22)
        : globalH * (0.52 + Math.cos(e.wanderPhase * 0.19 + i * 1.7) * 0.31);
      const targetY = Math.max(minY + 12, Math.min(maxY - 12, baseY + Math.cos(e.wanderPhase * 0.7) * 35));
      const inwardDir = 0;
      const elapsed = now - e.stateStartTime;

      e.phase += dt * (isWorking ? 4.0 : 2.2);
      e.wanderPhase += dt * (isWorking ? 0.95 : 0.68);

      let targetX = e.x;
      let targetSqueeze = 0;
      let targetDepthScale = 1.0;

      if (e.depthState === "BEHIND") {
        targetX = baseEdgeX + inwardDir * (8 + Math.sin(e.wanderPhase) * 14);
        targetSqueeze = 0.25;
        targetDepthScale = 0.9;
        if (realElapsed(elapsed) >= e.stateDuration) {
          e.depthState = "EMERGING";
          e.stateStartTime = now;
          e.stateDuration = 650;
        }
      } else if (e.depthState === "EMERGING") {
        const p = Math.min(1, elapsed / e.stateDuration);
        targetX = baseEdgeX + inwardDir * (35 + p * 35);
        if (p < 0.5) {
          targetSqueeze = 1.15;
          targetDepthScale = 0.94;
        } else {
          targetSqueeze = -0.35 * Math.sin(((p - 0.5) / 0.5) * Math.PI);
          targetDepthScale = 1.0;
          if (e.hopBoost < 0.3) e.hopBoost = 1.1;
        }
        if (p >= 1) {
          e.depthState = "FRONT";
          e.stateStartTime = now;
          e.stateDuration = 2400 + Math.random() * 1800;
        }
      } else if (e.depthState === "FRONT") {
        const sweep = 48 + Math.sin(e.wanderPhase) * (isWorking ? 44 : 30);
        targetX = baseEdgeX + inwardDir * sweep;
        targetSqueeze = 0;
        targetDepthScale = 1.0;
        if (elapsed >= e.stateDuration) {
          e.depthState = "ENTERING";
          e.stateStartTime = now;
          e.stateDuration = 650;
        }
      } else {
        const p = Math.min(1, elapsed / e.stateDuration);
        targetX = baseEdgeX + inwardDir * (30 - p * 22);
        if (p < 0.5) {
          targetSqueeze = 1.15;
          targetDepthScale = 0.95;
        } else {
          targetSqueeze = 0.55 - 0.2 * Math.sin(((p - 0.5) / 0.5) * Math.PI);
          targetDepthScale = 0.9;
        }
        if (p >= 1) {
          e.depthState = "BEHIND";
          e.stateStartTime = now;
          e.stateDuration = 2200 + Math.random() * 1400;
        }
      }

      if (dt > 0) {
        const stiffness = isWorking ? 7.5 : 5.5;
        e.vx += (targetX - e.x) * stiffness * dt;
        e.vy += (targetY - e.y) * stiffness * dt;
        if (pointerActive) {
          const dx = e.x - blobPhysics.pointer.x;
          const dy = e.y - blobPhysics.pointer.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 1 && dist < 95) {
            const push = (95 - dist) / 95;
            e.vx += (dx / dist) * push * 700 * dt;
            e.vy += (dy / dist) * push * 700 * dt;
          }
        }
        const damp = 1 - Math.min(0.85, dt * 2.6);
        e.vx *= damp;
        e.vy *= damp;
        e.x += e.vx * dt;
        e.y += e.vy * dt;
        if (e.x < minX) { e.x = minX; e.vx = Math.abs(e.vx) * 0.8; }
        if (e.x > maxX) { e.x = maxX; e.vx = -Math.abs(e.vx) * 0.8; }
        if (e.y < minY) { e.y = minY; e.vy = Math.abs(e.vy) * 0.8; }
        if (e.y > maxY) { e.y = maxY; e.vy = -Math.abs(e.vy) * 0.8; }
        e.squeeze += (targetSqueeze - e.squeeze) * Math.min(1, dt * 10);
        e.depthScale += (targetDepthScale - e.depthScale) * Math.min(1, dt * 8);
        e.hopBoost *= Math.max(0, 1 - dt * 3.0);
        e.elasticBounce *= Math.max(0, 1 - dt * 2.5);
        e.elasticPhase += dt * 22;
        e.bounce *= Math.max(0, 1 - dt * 2.5);
      }

      let behind = false;
      if (e.depthState === "BEHIND") behind = true;
      else if (e.depthState === "EMERGING") {
        const p = Math.min(1, elapsed / e.stateDuration);
        behind = p < 0.5;
      } else if (e.depthState === "ENTERING") {
        const p = Math.min(1, elapsed / e.stateDuration);
        behind = p >= 0.5;
      }
      e.behind = behind;

      if (blob) {
        blob.x = e.x;
        blob.y = e.y;
        blob.squeeze = e.squeeze;
        blob.depthScale = e.depthScale;
        blob.hopBoost = e.hopBoost;
        blob.elasticWave = e.elasticBounce > 0.01 ? Math.sin(e.elasticPhase) * e.elasticBounce : 0;
        blob.bounceOffset = Math.abs(Math.sin(e.phase)) * (isWorking ? 6 : 2.2) + e.hopBoost * 28;
        blob.behind = behind;
        blob.awake = now < e.awakeUntil;
        blob.depthState = e.depthState;
      }
    });
  }

  function realElapsed(v) {
    return Number.isFinite(v) ? v : 0;
  }

  function handleBlobPointerMove(ev) {
    if (!ev || typeof ev.nx !== "number" || typeof ev.ny !== "number") return;
    blobPhysics.pointer.x = ev.nx * PANEL_W;
    blobPhysics.pointer.y = ev.ny * PANEL_H;
    blobPhysics.pointer.at = Date.now();
    blobPhysics.pointer.inside = ev.inside !== false;
  }

  function handleBlobPointerDown(ev) {
    if (!ev || typeof ev.nx !== "number" || typeof ev.ny !== "number") return;
    const px = ev.nx * PANEL_W;
    const py = ev.ny * PANEL_H;
    let best = -1;
    let bestDist = 62;
    blobPhysics.entities.forEach((e, i) => {
      const d = Math.hypot(e.x - px, e.y - py);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    if (best >= 0) {
      triggerWake(best);
      notifyPanelChanged();
    }
  }

  function pushBlobShape(shapes, blob, idx, sec, animate, now) {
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
        radius: (29 + pulse * 4) * scale,
        stroke: blobAlpha(st.base, 0.34 + pulse * 0.2),
        strokeWidth: 1.4,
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
      shapes.push({ kind: "circle", center: [cx + 22 * scale, cy - 18 * scale], radius: 3.2 * scale, fill: "#93C5FD" });
      shapes.push({
        kind: "path",
        d: "M " + (cx + 18 * scale) + " " + (cy - 30 * scale) + " Q " + (cx + 22 * scale) + " " + (cy - 34 * scale) + " " + (cx + 26 * scale) + " " + (cy - 30 * scale),
        stroke: "#93C5FD",
        strokeWidth: 1.6,
        cap: "round",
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

    // Crisp flat fill like Stitch's SVG blob.
    shapes.push({
      kind: "path",
      d: bodyD,
      fill: st.base,
      stroke: st.hi,
      strokeWidth: 1.5,
      join: "round",
    });
    shapes.push({
      kind: "path",
      d: "M " + D(16, 43) + " C " + D(19, 51) + " " + D(27, 55) + " " + D(32, 55),
      stroke: blobAlpha(st.hi, 0.45),
      strokeWidth: 2.0 * sx,
      cap: "round",
    });

    shapes.push({
      kind: "path",
      d: "M " + D(19, 22) + " C " + D(22, 15) + " " + D(28, 13) + " " + D(34, 14),
      stroke: "#FFFFFFB3",
      strokeWidth: 2.4 * sx,
      cap: "round",
    });
    shapes.push({ kind: "circle", center: p(17, 28), radius: 1.8 * sx, fill: "#FFFFFFD9" });

    const c1 = p(17, 35);
    const c2 = p(47, 35);
    shapes.push({ kind: "polygon", points: canvasEllipse(c1[0], c1[1], 3.4 * sx, 2.1 * sy, 10), fill: blobAlpha(st.cheek, 0.9) });
    shapes.push({ kind: "polygon", points: canvasEllipse(c2[0], c2[1], 3.4 * sx, 2.1 * sy, 10), fill: blobAlpha(st.cheek, 0.9) });

    const eyeL = p(24, 29);
    const eyeR = p(40, 29);
    if (st.eyes === "closed") {
      shapes.push({ kind: "path", d: "M " + D(20, 29) + " Q " + D(24, 33) + " " + D(28, 29), stroke: "#090D16", strokeWidth: 2.2 * sx, cap: "round" });
      shapes.push({ kind: "path", d: "M " + D(36, 29) + " Q " + D(40, 33) + " " + D(44, 29), stroke: "#090D16", strokeWidth: 2.2 * sx, cap: "round" });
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
      shapes.push({ kind: "circle", center: p(32, 35), radius: 2.0 * sx, fill: "#090D16" });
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

  function buildBlobLayers(roster, mode, now) {
    const animate = !reducedMotion && !paused;
    const sec = animate ? now / 1000 : 0;
    const back = [];
    const front = [];
    const cfg = MODE_CONFIG[mode] || MODE_CONFIG.idle;

    // Drifting pollen motes across the whole panel.
    for (let i = 0; i < 6; i++) {
      const bx = 20 + ((i * 97) % Math.max(40, PANEL_W - 40));
      const drift = animate ? (sec * (7 + (i % 4) * 2.2)) % 300 : (i * 23) % 180;
      const by = PANEL_H - 20 - ((i * 53 + drift) % Math.max(100, PANEL_H - 80));
      const px = bx + (animate ? Math.sin(sec * 0.9 + i * 1.7) * 16 : 0);
      const a = animate ? 0.22 + 0.32 * (0.5 + 0.5 * Math.sin(sec * 2.4 + i * 2.1)) : 0.28;
      front.push({ kind: "circle", center: [Number(px.toFixed(1)), Number(pyFix(by).toFixed(1))], radius: i % 3 === 0 ? 2.0 : 1.3, fill: blobAlpha(cfg.color, a) });
    }

    const pointerActive =
      blobPhysics.pointer.inside && blobPhysics.pointer.at > 0 && now - blobPhysics.pointer.at < 1500;
    if (pointerActive) {
      front.push({
        kind: "circle",
        center: [blobPhysics.pointer.x, blobPhysics.pointer.y],
        radius: 70,
        gradient: {
          kind: "radial",
          center: [blobPhysics.pointer.x, blobPhysics.pointer.y],
          radius: 70,
          stops: [
            { offset: 0, color: blobAlpha(cfg.color, 0.16) },
            { offset: 1, color: blobAlpha(cfg.color, 0) },
          ],
        },
      });
    }

    // Dot-gradient field: subtle halftone dots that light up around blobs (alive panels).
    const cols = 8;
    const rows = 10;
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const dx = ((gx + 0.5) / cols) * PANEL_W;
        const dy = ((gy + 0.5) / rows) * PANEL_H;
        let near = 0;
        let dotColor = cfg.color;
        roster.forEach((b) => {
          if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
          const d = Math.hypot(b.x - dx, b.y - dy);
          if (d < 130) {
            const p = 1 - d / 130;
            if (p > near) {
              near = p;
              const st = BLOB_STYLE[b.state] || BLOB_STYLE.waiting;
              dotColor = st.base;
            }
          }
        });
        const twinkle = animate ? 0.5 + 0.5 * Math.sin(sec * 1.8 + gx * 0.9 + gy * 0.7) : 0.5;
        const alpha = 0.03 + near * 0.22 * twinkle;
        const r = 1.1 + near * 1.9;
        front.push({
          kind: "circle",
          center: [Number(dx.toFixed(1)), Number(dy.toFixed(1))],
          radius: Number(r.toFixed(2)),
          fill: blobAlpha(dotColor, alpha),
        });
      }
    }

    roster.forEach((blob, idx) => {
      const target = blob.behind ? back : front;
      pushBlobShape(target, blob, idx, sec, animate, now);
    });
    return { back: back, front: front };
  }

  function pyFix(v) {
    return Number.isFinite(v) ? v : 0;
  }

  function amoStatTile(key, label, value, accent, highlight, bend, border, gradient, transform) {
    const inner = ui.col(
      { key: key + "-inner", gap: 2, pad: 6, px: 8, grow: 1, minW: 0 },
      [
        ui.text(String(label).toUpperCase(), { key: key + "-label", size: 9, weight: 600, color: highlight || AMO.dim }),
        ui.text(String(value), { key: key + "-value", size: 20, weight: 750, color: accent || "#FFFFFF", tabular: true }),
      ],
    );
    if (bend) {
      const bg = ui.canvas({
        key: key + "-bent-bg",
        w: "full",
        h: "full",
        pin: { left: 0, top: 0, right: 0, bottom: 0 },
        viewBox: [100, 100],
        shapes: bentPanelShapes(bend, border || AMO.line, gradient),
        role: "presentation",
      });
      return ui.box(
        {
          key,
          grow: 1,
          minW: 0,
          offset: transform && transform.offset,
          scale: transform && transform.scale,
          rotate: transform && transform.rotate,
        },
        [bg, inner],
      );
    }
    return ui.col(
      {
        key,
        gap: 2,
        pad: 6,
        px: 8,
        gradient: [AMO.steelA, AMO.steelB],
        angle: 180,
        border: highlight ? blobAlpha(highlight, 0.55) : AMO.line,
        radius: 4,
        grow: 1,
        minW: 0,
      },
      [
        ui.text(String(label).toUpperCase(), { key: key + "-label", size: 9, weight: 600, color: highlight || AMO.dim }),
        ui.text(String(value), { key: key + "-value", size: 20, weight: 750, color: accent || "#FFFFFF", tabular: true }),
      ],
    );
  }

  function loserHorizontalEdge(xStart, xEnd, y, contactX, bend, radius) {
    if (Math.abs(bend) < 0.12) return "L " + xEnd.toFixed(2) + " " + y.toFixed(2);
    const minX = Math.min(xStart, xEnd);
    const maxX = Math.max(xStart, xEnd);
    const half = Math.min(radius, (maxX - minX - 2) / 2);
    if (half <= 1) return "L " + xEnd.toFixed(2) + " " + y.toFixed(2);
    const cx = Math.max(minX + half, Math.min(maxX - half, contactX));
    const k = half * 0.48;
    const peakY = y + bend;
    const p0 = cx - half;
    const p2 = cx + half;
    return "L " + p0.toFixed(2) + " " + y.toFixed(2) +
      " C " + (p0 + k).toFixed(2) + " " + y.toFixed(2) + ", " + (cx - k).toFixed(2) + " " + peakY.toFixed(2) + ", " + cx.toFixed(2) + " " + peakY.toFixed(2) +
      " C " + (cx + k).toFixed(2) + " " + peakY.toFixed(2) + ", " + (p2 - k).toFixed(2) + " " + y.toFixed(2) + ", " + p2.toFixed(2) + " " + y.toFixed(2) +
      " L " + xEnd.toFixed(2) + " " + y.toFixed(2);
  }

  function loserVerticalEdge(yStart, yEnd, x, contactY, bend, radius) {
    if (Math.abs(bend) < 0.12) return "L " + x.toFixed(2) + " " + yEnd.toFixed(2);
    const minY = Math.min(yStart, yEnd);
    const maxY = Math.max(yStart, yEnd);
    const half = Math.min(radius, (maxY - minY - 2) / 2);
    if (half <= 1) return "L " + x.toFixed(2) + " " + yEnd.toFixed(2);
    const cy = Math.max(minY + half, Math.min(maxY - half, contactY));
    const k = half * 0.48;
    const peakX = x + bend;
    const p0 = cy - half;
    const p2 = cy + half;
    return "L " + x.toFixed(2) + " " + p0.toFixed(2) +
      " C " + x.toFixed(2) + " " + (p0 + k).toFixed(2) + ", " + peakX.toFixed(2) + " " + (cy - k).toFixed(2) + ", " + peakX.toFixed(2) + " " + cy.toFixed(2) +
      " C " + peakX.toFixed(2) + " " + (cy + k).toFixed(2) + ", " + x.toFixed(2) + " " + (p2 - k).toFixed(2) + ", " + x.toFixed(2) + " " + p2.toFixed(2) +
      " L " + x.toFixed(2) + " " + yEnd.toFixed(2);
  }

  function bentPanelPath(b) {
    const w = 100;
    const h = 100;
    const r = 1.6;
    const top = b ? b.top : 0;
    const right = b ? b.right : 0;
    const bottom = b ? b.bottom : 0;
    const left = b ? b.left : 0;
    const topEdge = loserHorizontalEdge(r, w - r, 0, w * (b ? b.topPos : 0.5), top, 16);
    const rightEdge = loserVerticalEdge(r, h - r, w, h * (b ? b.rightPos : 0.5), right, 16);
    const bottomEdge = loserHorizontalEdge(w - r, r, h, w * (b ? b.bottomPos : 0.5), bottom, 16);
    const leftEdge = loserVerticalEdge(h - r, r, 0, h * (b ? b.leftPos : 0.5), left, 16);
    return "M " + r + " 0 " + topEdge +
      " Q " + w + " 0, " + w + " " + r + " " + rightEdge +
      " Q " + w + " " + h + ", " + (w - r) + " " + h + " " + bottomEdge +
      " Q 0 " + h + ", 0 " + (h - r) + " " + leftEdge +
      " Q 0 0, " + r + " 0 Z";
  }

  function bentPanelShapes(b, stroke, gradient) {
    const path = bentPanelPath(b);
    const shapes = [];
    const g = gradient && gradient.length >= 2 ? gradient : [AMO.steelA, AMO.steelB];
    shapes.push({
      kind: "path",
      d: path,
      gradient: {
        kind: "linear",
        from: [0, 0],
        to: [0, 100],
        stops: [
          { offset: 0, color: g[0] },
          { offset: 1, color: g[1] },
        ],
      },
      stroke: stroke || AMO.line,
      strokeWidth: 0.42,
      join: "round",
    });
    return shapes;
  }

  function amoCard(key, children, extra) {
    const e = extra || {};
    if (e.bends) {
      const bends = e.bends;
      const bg = ui.canvas({
        key: key + "-bent-bg",
        w: "full",
        h: "full",
        pin: { left: 0, top: 0, right: 0, bottom: 0 },
        viewBox: [100, 100],
        shapes: bentPanelShapes(bends, e.border || AMO.line, e.gradient),
        role: "presentation",
      });
      return ui.box(
        {
          key,
          w: "full",
          pad: e.pad != null ? e.pad : 8,
          gap: e.gap != null ? e.gap : 6,
          offset: e.offset,
          scale: e.scale,
          rotate: e.rotate,
        },
        [bg, ui.col({ key: key + "-inner", w: "full", gap: e.gap != null ? e.gap : 6 }, children)],
      );
    }
    const props = {
      key,
      gap: 6,
      pad: 8,
      gradient: [AMO.steelA, AMO.steelB],
      angle: 180,
      border: AMO.line,
      ...e,
    };
    if (!e.corners) props.radius = e.radius != null ? e.radius : 11;
    else delete props.radius;
    return ui.col(props, children);
  }

  function amoSectionHead(key, title, meta, metaColor) {
    return ui.row({ key, w: "full", gap: 6, align: "center" }, [
      ui.text(title, { key: key + "-title", size: 12, weight: 700, color: AMO.text, grow: 1 }),
      meta ? ui.text(meta, { key: key + "-meta", size: 10, weight: 600, color: metaColor || AMO.muted, tabular: true }) : null,
    ]);
  }

  function logoShapes(color) {
    const c = color || AMO.amber;
    const shapes = [];
    const nodes = [
      [4, 4],
      [16, 4],
      [4, 16],
      [16, 16],
    ];
    nodes.forEach(([x, y]) => {
      shapes.push({ kind: "line", from: [10, 10], to: [x, y], color: c, width: 1.6, cap: "round" });
    });
    shapes.push({ kind: "circle", center: [10, 10], radius: 2.4, fill: c });
    nodes.forEach(([x, y]) => shapes.push({ kind: "circle", center: [x, y], radius: 2.0, fill: c }));
    return shapes;
  }

  function smallDarkBtn(key, label, onPress, extra) {
    return ui.row(
      {
        key,
        gap: 4,
        align: "center",
        justify: "center",
        pad: 2,
        px: 6,
        py: 2,
        gradient: [AMO.steelA, AMO.steelB],
        angle: 180,
        border: AMO.line2,
        radius: 4,
        onPress,
        ...(extra || {}),
      },
      [typeof label === "string" ? ui.text(label, { key: key + "-text", size: 10, weight: 650, color: AMO.dim }) : label],
    );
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

  const panelBendState = {};

  function panelGlow(key, y0, y1, roster, mode, xLArg, xRArg) {
    const f = PANEL_H / 820;
    const xL = xLArg != null ? xLArg : 10;
    const xR = xRArg != null ? xRArg : Math.max(xL + 20, PANEL_W - 10);
    const yT = y0 * f;
    const yB = y1 * f;
    let best = 0;
    let color = AMO.line;
    let ox = 0;
    let oy = 0;
    let rot = 0;
    let tTop = 0, tRight = 0, tBottom = 0, tLeft = 0;
    let tTopPos = 0.5, tRightPos = 0.5, tBottomPos = 0.5, tLeftPos = 0.5;

    roster.forEach((b) => {
      if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      const xOut = b.x < xL ? xL - b.x : b.x > xR ? b.x - xR : 0;
      const yOut = b.y < yT ? yT - b.y : b.y > yB ? b.y - yB : 0;
      const dRect = Math.hypot(xOut, yOut);
      const dTop = Math.abs(b.y - yT) + xOut * 0.4;
      const dBottom = Math.abs(b.y - yB) + xOut * 0.4;
      const dLeft = Math.abs(b.x - xL) + yOut * 0.4;
      const dRight = Math.abs(b.x - xR) + yOut * 0.4;
      const minD = Math.min(dRect, dTop, dBottom, dLeft, dRight);
      if (minD < 70) {
        const stuckBoost = String(b.state) === "error" ? 1.25 : 0.95;
        const prox = Math.max(0, 1 - minD / 70) * stuckBoost;
        if (prox > best) {
          best = prox;
          const st = BLOB_STYLE[b.state] || BLOB_STYLE.waiting;
          color = st.base;
          const cyMid = (yT + yB) / 2;
          const ny = Math.max(-1, Math.min(1, (b.y - cyMid) / Math.max(1, (yB - yT) / 2)));
          const nx = b.x < PANEL_W / 2 ? -1 : 1;
          ox = -nx * 8 * prox;
          oy = -ny * 5 * prox;
          rot = nx * 1.4 * prox;
          const relX = Math.max(0.12, Math.min(0.88, (b.x - xL) / Math.max(1, xR - xL)));
          const relY = Math.max(0.12, Math.min(0.88, (b.y - yT) / Math.max(1, yB - yT)));
          tTop = 0; tRight = 0; tBottom = 0; tLeft = 0;
          if (minD === dTop) {
            tTop = (b.y < yT ? 1 : -0.85) * 10 * prox;
            tTopPos = relX;
          } else if (minD === dBottom) {
            tBottom = (b.y > yB ? -1 : 0.85) * 10 * prox;
            tBottomPos = relX;
          } else if (minD === dLeft) {
            tLeft = (b.x < xL ? 1 : -0.85) * 7 * prox;
            tLeftPos = relY;
          } else if (minD === dRight) {
            tRight = (b.x > xR ? -1 : 0.85) * 7 * prox;
            tRightPos = relY;
          }
        }
      }
    });

    let ps = panelBendState[key];
    const now = Date.now();
    if (!ps) {
      ps = { top: 0, topVel: 0, topPos: 0.5, right: 0, rightVel: 0, rightPos: 0.5, bottom: 0, bottomVel: 0, bottomPos: 0.5, left: 0, leftVel: 0, leftPos: 0.5, last: now };
      panelBendState[key] = ps;
    }
    const dt = Math.max(0.2, Math.min(3, (now - ps.last) / 16.7 || 1));
    ps.last = now;
    const stiff = Math.min(0.5, 0.22 * dt);
    const damp = Math.pow(0.72, dt);
    ps.topVel = (ps.topVel + (tTop - ps.top) * stiff) * damp;
    ps.top += ps.topVel;
    ps.rightVel = (ps.rightVel + (tRight - ps.right) * stiff) * damp;
    ps.right += ps.rightVel;
    ps.bottomVel = (ps.bottomVel + (tBottom - ps.bottom) * stiff) * damp;
    ps.bottom += ps.bottomVel;
    ps.leftVel = (ps.leftVel + (tLeft - ps.left) * stiff) * damp;
    ps.left += ps.leftVel;
    ps.topPos += (tTopPos - ps.topPos) * Math.min(0.6, 0.22 * dt);
    ps.rightPos += (tRightPos - ps.rightPos) * Math.min(0.6, 0.22 * dt);
    ps.bottomPos += (tBottomPos - ps.bottomPos) * Math.min(0.6, 0.22 * dt);
    ps.leftPos += (tLeftPos - ps.leftPos) * Math.min(0.6, 0.22 * dt);

    const active = best > 0.03;
    return {
      border: active ? blobAlpha(color, 0.45 + best * 0.5) : undefined,
      gradient: active
        ? [mixHex(AMO.steelA, color, 0.22 * best), mixHex(AMO.steelB, color, 0.08 * best)]
        : undefined,
      fill: AMO.card,
      offset: active ? { x: Number(ox.toFixed(2)), y: Number(oy.toFixed(2)) } : undefined,
      scale: active ? 1 + 0.035 * best : 1,
      rotate: active ? Number(rot.toFixed(2)) : 0,
      bends: {
        top: Number(ps.top.toFixed(2)),
        right: Number(ps.right.toFixed(2)),
        bottom: Number(ps.bottom.toFixed(2)),
        left: Number(ps.left.toFixed(2)),
        topPos: ps.topPos,
        rightPos: ps.rightPos,
        bottomPos: ps.bottomPos,
        leftPos: ps.leftPos,
      },
      prox: best,
    };
  }

  function ensureLiquidShader() {
    if (liquidShaderTried || !Shaders || typeof Shaders.Load !== "function") return;
    liquidShaderTried = true;
    try {
      liquidShaderId = Shaders.Load("liquid-metal.wgsl", "fs_main");
    } catch {
      liquidShaderId = null;
    }
  }

  function liquidWrap(key, node) {
    if (!liquidShaderId || typeof ui.shader !== "function") return node;
    return ui.shader(
      {
        key: key + "-liquid",
        w: "full",
        shader: liquidShaderId,
        uniforms: [1.0],
        clock: true,
        pending: "unshaded",
      },
      [node],
    );
  }

  function renderBlobsPanel() {
    const now = Date.now();
    ensureLiquidShader();
    if (!info) {
      return ui.col({ key: "sb-amo-root", w: "full", grow: 1, minH: 0, fill: AMO.bg, pad: 14, gap: 10 }, [
        ui.row({ key: "sb-amo-loading", gap: 8, align: "center" }, [
          ui.loader({ key: "sb-amo-loader", size: 16 }),
          ui.text(infoError ? "Board server unreachable: " + infoError : "Connecting to swarm board…", {
            key: "sb-amo-loading-text",
            size: 12,
            color: AMO.dim,
            wrap: true,
          }),
        ]),
      ]);
    }

    const snap = info && info.snapshot;
    const board = (snap && snap.board) || (info && info.board) || null;
    const hasBoard = !!(snap && snap.board && !snap.empty);
    const mode = blobModeFromSnapshot(snap);
    const cfg = MODE_CONFIG[mode] || MODE_CONFIG.idle;
    const roster = buildBlobRoster(snap, mode);
    syncAndStepBlobs(roster, now);
    const sidebarLeft = Math.max(0, globalW - PANEL_W);
    const panelRoster = roster
      .map((b, i) => ({ ...b, _idx: i, x: Number.isFinite(b.x) ? b.x - sidebarLeft : -9999, y: b.y }))
      .filter((b) => b.x > -70 && b.x < PANEL_W + 70);

    const posts = snap && Array.isArray(snap.posts) ? snap.posts : [];
    const tasks = snap && Array.isArray(snap.tasks) ? snap.tasks : [];
    const claims = snap && Array.isArray(snap.claims) ? snap.claims : [];
    const members = snap && Array.isArray(snap.members) ? snap.members : [];
    const doneTasks = tasks.filter((t) => String(t && t.status).toLowerCase() === "done").length;
    const blockedTask = tasks.find((t) => ["blocked", "failed", "error"].includes(String(t && t.status).toLowerCase())) || null;
    const workingCount = roster.filter((b) => b.state === "working" || b.state === "done").length;
    const externalUrl = buildBoardUrl(currentBoardUrl(), false);

    const header = ui.row({ key: "sb-amo-head", w: "full", gap: 8, align: "center", px: 8, py: 6, gradient: [AMO.steelA, AMO.steelB], angle: 180, border: AMO.line, radius: 8 }, [
      ui.canvas({ key: "sb-amo-logo", w: 20, h: 20, viewBox: [20, 20], shapes: logoShapes(AMO.amber), role: "presentation" }),
      ui.text("Swarm Board", { key: "sb-amo-title", size: 19, weight: 650, color: "#FFFFFF", grow: 1 }),
      ui.row(
        { key: "sb-amo-status-pill", gap: 5, align: "center", px: 8, py: 2, gradient: [AMO.steelA, AMO.steelB], angle: 180, border: cfg.pillBorder, radius: 6 },
        [
          ui.box(
            { key: "sb-amo-status-ring", w: 10, h: 10, radius: 5, border: blobAlpha(cfg.color, 0.55), align: "center", justify: "center" },
            [ui.box({ key: "sb-amo-status-dot", w: 5, h: 5, radius: 3, fill: cfg.color })],
          ),
          ui.text(cfg.status, { key: "sb-amo-status-text", size: 11, weight: 650, color: cfg.color }),
        ],
      ),
    ]);

    const memberCount = hasBoard ? members.length : roster.length;
    const statW = Math.max(60, (PANEL_W - 20 - 18) / 4);
    const statDefs = [
      ["sb-amo-stat-members", "MEMBERS", memberCount, undefined, undefined],
      ["sb-amo-stat-posts", "POSTS", posts.length, undefined, undefined],
      ["sb-amo-stat-tasks", "TASKS", doneTasks + "/" + tasks.length, mode === "error" ? AMO.red : undefined, mode === "error" ? AMO.red : undefined],
      ["sb-amo-stat-claims", "CLAIMS", claims.length, undefined, undefined],
    ];
    const stats = ui.row({ key: "sb-amo-stats", w: "full", gap: 6 }, statDefs.map((d, idx) => {
      const xL = 10 + idx * (statW + 6);
      const glow = panelGlow("stat-" + idx, 52, 104, panelRoster, mode, xL, xL + statW);
      return amoStatTile(d[0], d[1], d[2], d[3], d[4], glow.bends, glow.border || AMO.line, glow.gradient, glow);
    }));

    const hubSub =
      mode === "completed"
        ? "mission complete // " + doneTasks + "/" + tasks.length
        : mode === "error"
          ? "halted // task failed"
          : mode === "idle"
            ? "standby // idle"
            : "active // " + workingCount + " working";

    const rawBubble = blobPhysics.bubble && now < blobPhysics.bubble.until ? blobPhysics.bubble : null;
    const bubble = rawBubble && (rawBubble.index == null || panelRoster.some((b) => b._idx === rawBubble.index)) ? rawBubble : null;
    const bubbleRow = bubble
      ? ui.row({ key: "sb-amo-bubble", w: "full", justify: "center" }, [
          ui.row({ key: "sb-amo-bubble-pill", gap: 4, align: "center", px: 8, py: 3, gradient: [AMO.steelA, AMO.steelB], angle: 180, border: AMO.line2, radius: 12 }, [
            ui.box({ key: "sb-amo-bubble-dot", w: 5, h: 5, radius: 3, fill: cfg.color }),
            ui.text(roleTitle(bubble.role) + ": " + bubble.text, { key: "sb-amo-bubble-text", size: 10, weight: 650, color: AMO.text }),
          ]),
        ])
      : null;

    const hubHeader = ui.row({ key: "sb-amo-hub-head", w: "full", gap: 5, align: "center", wrap: true }, [
      ui.text(cfg.hubTitle, { key: "sb-amo-hub-eyebrow", size: 10, weight: 650, color: AMO.dim, grow: 1 }),
      smallDarkBtn("sb-amo-pause", paused ? "Resume" : "Pause", () => {
        paused = !paused;
        blobPhysics.last = 0;
        notifyPanelChanged();
      }),
      smallDarkBtn("sb-amo-sim", cfg.action, () => {
        if (mode === "error") poll();
        triggerAllBlobs();
        notifyPanelChanged();
      }),
      ui.text(hubSub, { key: "sb-amo-hub-count", size: 10, weight: 650, color: cfg.color, tabular: true }),
    ]);

    const hubCenter = ui.box(
      {
        key: "sb-amo-hub-center",
        w: "full",
        h: 86,
        align: "center",
        justify: "center",
        gradient: [AMO.steelA, AMO.steelB],
        angle: 180,
        border: blobAlpha(cfg.color, 0.45),
        radius: 10,
      },
      [
        ui.col({ key: "sb-amo-hub-center-inner", gap: 2, align: "center", justify: "center" }, [
          ui.row({ key: "sb-amo-hub-title-row", gap: 5, align: "center" }, [
            ui.box({ key: "sb-amo-hub-dot", w: 6, h: 6, radius: 3, fill: cfg.color }),
            ui.text("WORK HUB", { key: "sb-amo-hub-title", size: 10, weight: 750, color: cfg.color }),
          ]),
          ui.text(hubSub, { key: "sb-amo-hub-sub", size: 9, color: AMO.dim }),
        ]),
      ],
    );

    const legend = ui.row(
      { key: "sb-amo-legend", w: "full", gap: 12, wrap: true, align: "center", justify: "center" },
      cfg.legend.map((it) =>
        ui.row({ key: "sb-amo-legend-" + it[0], gap: 5, align: "center" }, [
          ui.box({ key: "sb-amo-legend-dot-" + it[0], w: 10, h: 10, radius: 2, fill: it[1] }),
          ui.text(it[0], { key: "sb-amo-legend-text-" + it[0], size: 11, weight: 500, color: AMO.dim }),
        ]),
      ),
    );

    const workGlow = panelGlow("workhub", 90, 245, panelRoster, mode);
    const workHub = amoCard("sb-amo-workhub", [hubHeader, bubbleRow, hubCenter, legend].filter(Boolean), {
      border: mode === "error" ? blobAlpha(AMO.red, 0.45) : workGlow.border || AMO.line,
      fill: AMO.card,
      offset: workGlow.offset,
      scale: workGlow.scale,
      rotate: workGlow.rotate,
      corners: workGlow.corners,
      gradient: workGlow.gradient,
      bends: workGlow.bends,
      gap: 5,
      pad: 7,
    });

    const objectiveLabel = mode === "error" ? "OBJECTIVE // BLOCKED" : "OBJECTIVE";
    const objectiveText =
      mode === "idle"
        ? "No active objective. Swarm is hibernating and awaiting next directive."
        : mode === "error" && blockedTask
          ? "Blocked: Task #" + blockedTask.seq + " FAILED"
          : (board && board.objective) || "No active objective yet.";
    const objectiveBadge =
      mode === "completed"
        ? ui.row({ key: "sb-amo-obj-badge", gap: 4, align: "center", px: 5, py: 1, fill: "#072116", border: "#34D39955", radius: 4 }, [
            ui.text("CHECK COMPLETE", { key: "sb-amo-obj-badge-text", size: 9, weight: 700, color: AMO.mint }),
          ])
        : mode === "error" && blockedTask
          ? ui.text("ERR_TASK_" + blockedTask.seq, { key: "sb-amo-obj-badge-text", size: 9, weight: 700, color: AMO.red })
          : null;

    const objGlow = panelGlow("objective", 250, 315, panelRoster, mode);
    const objective = amoCard(
      "sb-amo-objective",
      [
        ui.row({ key: "sb-amo-obj-head", w: "full", gap: 6, align: "center" }, [
          ui.text(objectiveLabel, { key: "sb-amo-obj-label", size: 10, weight: 700, color: mode === "error" ? AMO.red : AMO.dim, grow: 1 }),
          objectiveBadge,
        ]),
        ui.text(objectiveText, { key: "sb-amo-obj-text", size: 13, weight: 400, color: mode === "idle" ? AMO.dim : "#E5E7EB", wrap: true }),
      ],
      {
        border: mode === "error" ? blobAlpha(AMO.red, 0.5) : objGlow.border || AMO.line,
        fill: AMO.card,
        offset: objGlow.offset,
        scale: objGlow.scale,
        rotate: objGlow.rotate,
        corners: objGlow.corners,
        gradient: objGlow.gradient,
        bends: objGlow.bends,
        gap: 4,
      },
    );

    // Members (compact chips; expand for detail).
    const compactChips = roster.map((b) => {
      const st = BLOB_STYLE[b.state] || BLOB_STYLE.waiting;
      return ui.row(
        { key: "sb-amo-member-" + b.name, gap: 5, align: "center", pad: 3, px: 7, gradient: [AMO.steelA, AMO.steelB], angle: 180, border: AMO.line, radius: 5 },
        [
          ui.box(
            { key: "sb-amo-member-avatar-" + b.name, w: 20, h: 20, radius: 3, fill: st.base, align: "center", justify: "center" },
            [ui.text(roleInitials(b.role), { key: "sb-amo-member-initials-" + b.name, size: 9, weight: 750, color: "#000000" })],
          ),
          ui.text(roleTitle(b.role), { key: "sb-amo-member-role-" + b.name, size: 11, weight: 650, color: "#FFFFFF" }),
          ui.box({ key: "sb-amo-member-dot-" + b.name, w: 6, h: 6, radius: 3, fill: st.base }),
        ],
      );
    });

    const memberDetail = membersExpanded
      ? roster.map((b) => {
          const st = BLOB_STYLE[b.state] || BLOB_STYLE.waiting;
          return ui.row({ key: "sb-amo-member-detail-" + b.name, w: "full", gap: 6, align: "center", pad: 5, px: 8, gradient: [AMO.steelA, AMO.steelB], angle: 180, border: AMO.line, radius: 5 }, [
            ui.box({ key: "sb-amo-md-avatar-" + b.name, w: 24, h: 24, radius: 4, fill: st.base, align: "center", justify: "center" }, [
              ui.text(roleInitials(b.role), { key: "sb-amo-md-initials-" + b.name, size: 9, weight: 750, color: "#000000" }),
            ]),
            ui.col({ key: "sb-amo-md-info-" + b.name, gap: 0, grow: 1, minW: 0 }, [
              ui.row({ key: "sb-amo-md-top-" + b.name, gap: 5, align: "center" }, [
                ui.text(roleTitle(b.role), { key: "sb-amo-md-role-" + b.name, size: 12, weight: 650, color: "#FFFFFF", grow: 1 }),
                ui.row({ key: "sb-amo-md-state-pill-" + b.name, gap: 4, align: "center", pad: 1, px: 5, gradient: [AMO.steelA, AMO.steelB], angle: 180, border: blobAlpha(st.base, 0.35), radius: 4 }, [
                  ui.box({ key: "sb-amo-md-state-dot-" + b.name, w: 5, h: 5, radius: 3, fill: st.base }),
                  ui.text(String(b.state).toLowerCase(), { key: "sb-amo-md-state-" + b.name, size: 9, weight: 650, color: st.base }),
                ]),
              ]),
              ui.text(b.activity || ("@" + b.name), {
                key: "sb-amo-md-meta-" + b.name,
                size: 10,
                color: AMO.muted,
                wrap: true,
              }),
            ]),
          ]);
        })
      : [];

    const membersBody = membersExpanded ? memberDetail : [ui.box({ key: "sb-amo-member-box", w: "full", pad: 6, gradient: [AMO.steelB, "#050608"], angle: 180, border: AMO.line, radius: 5 }, [
      ui.row({ key: "sb-amo-member-grid", w: "full", gap: 5, wrap: true }, compactChips),
    ])];

    const memGlow = panelGlow("members", 320, 435, panelRoster, mode);
    const membersCard = amoCard("sb-amo-members", [
      ui.row({ key: "sb-amo-members-head", w: "full", gap: 6, align: "center" }, [
        ui.text("MEMBERS", { key: "sb-amo-members-title", size: 11, weight: 650, color: AMO.dim, grow: 1 }),
        ui.text(blobCounts(roster, mode), { key: "sb-amo-members-meta", size: 10, weight: 500, color: AMO.dim }),
        smallDarkBtn("sb-amo-members-toggle", membersExpanded ? "▴" : "▾", () => {
          membersExpanded = !membersExpanded;
          notifyPanelChanged();
        }, { px: 4, py: 1 }),
      ]),
      ...membersBody,
    ], { border: memGlow.border || AMO.line, fill: AMO.card, offset: memGlow.offset, scale: memGlow.scale, rotate: memGlow.rotate, gradient: memGlow.gradient, bends: memGlow.bends, pad: 8, gap: 5 });

    // Tasks (collapsed summary; expand for rows).
    const progressPct = tasks.length ? Math.round((doneTasks / tasks.length) * 100) : 0;
    const taskRows = tasks.slice(0, 10).map((t) => {
      const st = String(t.status || "").toLowerCase();
      const isBlocked = ["blocked", "failed", "error"].includes(st);
      const tone = isBlocked ? AMO.red : st === "done" ? AMO.mint : st === "assigned" ? AMO.amber : AMO.violet;
      return ui.row(
        {
          key: "sb-amo-task-" + t.seq,
          w: "full",
          gap: 6,
          align: "center",
          pad: 4,
          px: 7,
          gradient: [AMO.steelA, AMO.steelB],
          angle: 180,
          radius: 5,
          border: isBlocked ? blobAlpha(AMO.red, 0.45) : AMO.line,
        },
        [
          ui.box({ key: "sb-amo-task-dot-" + t.seq, w: 6, h: 6, radius: 3, fill: tone }),
          ui.text(String(t.label || "").slice(0, 48), { key: "sb-amo-task-label-" + t.seq, size: 11, weight: st === "done" ? 500 : 600, color: st === "pending" ? AMO.dim : "#FFFFFF", grow: 1, wrap: true }),
          ui.text(st.toUpperCase(), { key: "sb-amo-task-status-" + t.seq, size: 8, weight: 700, color: tone }),
        ],
      );
    });

    const compactTaskChips = tasks.slice(0, 5).map((t) => {
      const st = String(t.status || "").toLowerCase();
      const isBlocked = ["blocked", "failed", "error"].includes(st);
      const tone = isBlocked ? AMO.red : st === "done" ? AMO.mint : st === "assigned" ? AMO.amber : AMO.violet;
      return ui.row({ key: "sb-amo-tchip-" + t.seq, gap: 5, align: "center", px: 7, py: 3, gradient: [AMO.steelA, AMO.steelB], angle: 180, border: blobAlpha(tone, 0.35), radius: 4 }, [
        ui.box({ key: "sb-amo-tchip-dot-" + t.seq, w: 6, h: 6, radius: 3, fill: tone }),
        ui.text(String(t.label || "").slice(0, 18), { key: "sb-amo-tchip-text-" + t.seq, size: 10, weight: 600, color: "#FFFFFF" }),
      ]);
    });

    const tasksBody = tasksExpanded
      ? [...(taskRows.length ? taskRows : [ui.text("No tasks yet.", { key: "sb-amo-tasks-empty", size: 10, color: AMO.muted })])]
      : [ui.box({ key: "sb-amo-tasks-box", w: "full", pad: 6, gradient: [AMO.steelB, "#050608"], angle: 180, border: AMO.line, radius: 5 }, [
          ui.row({ key: "sb-amo-tasks-compact", w: "full", gap: 5, wrap: true }, compactTaskChips.length ? compactTaskChips : [ui.text("No tasks yet.", { key: "sb-amo-tasks-empty", size: 10, color: AMO.muted })]),
        ])];

    const taskGlow = panelGlow("tasks", 440, 530, panelRoster, mode);
    const tasksCard = amoCard(
      "sb-amo-tasks",
      [
        ui.row({ key: "sb-amo-tasks-head", w: "full", gap: 6, align: "center" }, [
          ui.text("TASKS", { key: "sb-amo-tasks-title", size: 11, weight: 650, color: AMO.dim, grow: 1 }),
          ui.text(doneTasks + " of " + tasks.length + " done", { key: "sb-amo-tasks-meta", size: 11, weight: 600, color: mode === "error" ? AMO.red : AMO.mint, tabular: true }),
          smallDarkBtn("sb-amo-tasks-toggle", tasksExpanded ? "▴" : "▾", () => {
            tasksExpanded = !tasksExpanded;
            notifyPanelChanged();
          }, { px: 4, py: 1 }),
        ]),
        ...(tasksExpanded
          ? [ui.box({ key: "sb-amo-task-track", w: "full", h: 6, radius: 3, gradient: [AMO.steelA, AMO.steelB], angle: 180, border: AMO.line }, [
              ui.box({ key: "sb-amo-task-fill", w: progressPct + "%", h: 4, radius: 2, fill: mode === "error" ? AMO.red : mode === "completed" ? AMO.mint : AMO.emerald }),
            ])]
          : []),
        ...tasksBody,
      ],
      { border: mode === "error" ? blobAlpha(AMO.red, 0.5) : taskGlow.border || AMO.line, fill: AMO.card, offset: taskGlow.offset, scale: taskGlow.scale, rotate: taskGlow.rotate, gradient: taskGlow.gradient, bends: taskGlow.bends, gap: 5, pad: 8 },
    );

    // Recent posts (last 3).
    const recent = posts.slice(-3).reverse();
    const postRows = recent.map((p) => {
      const kind = String(p.kind || "").toLowerCase();
      const tone = kind === "done" || kind === "verdict" ? AMO.mint : kind === "alert" ? AMO.red : AMO.amber;
      const stamp = fmtTime(p.createdAt);
      return ui.row({ key: "sb-amo-post-" + p.boardSeq, w: "full", gap: 7, align: "center", pad: 5, px: 7, gradient: [AMO.steelA, AMO.steelB], angle: 180, border: AMO.line, radius: 5 }, [
        ui.box({ key: "sb-amo-post-seq-badge-" + p.boardSeq, px: 5, py: 1, fill: blobAlpha(tone, 0.15), border: blobAlpha(tone, 0.35), radius: 3 }, [
          ui.text("#" + p.boardSeq, { key: "sb-amo-post-seq-" + p.boardSeq, size: 9, weight: 700, color: tone, tabular: true }),
        ]),
        ui.col({ key: "sb-amo-post-col-" + p.boardSeq, gap: 0, grow: 1, minW: 0 }, [
          ui.text(String(p.body || "").slice(0, 140), { key: "sb-amo-post-body-" + p.boardSeq, size: 11, weight: 500, color: "#E5E7EB", wrap: true }),
          ui.text("@" + p.authorName + " · " + kind + (stamp ? " · " + stamp : ""), { key: "sb-amo-post-meta-" + p.boardSeq, size: 9, color: AMO.muted, wrap: true }),
        ]),
      ]);
    });

    const postGlow = panelGlow("posts", 535, 670, panelRoster, mode);
    const postsCard = amoCard(
      "sb-amo-posts",
      [
        ui.row({ key: "sb-amo-posts-head", w: "full", gap: 6, align: "center" }, [
          ui.text("RECENT POSTS", { key: "sb-amo-posts-title", size: 11, weight: 650, color: AMO.dim, grow: 1 }),
          mode === "error" ? ui.text("error log", { key: "sb-amo-posts-meta", size: 9, color: AMO.red }) : null,
        ]),
        ...(postRows.length ? postRows : [ui.box({ key: "sb-amo-posts-empty-box", w: "full", pad: 8, gradient: [AMO.steelB, "#050608"], angle: 180, border: AMO.line, align: "center", radius: 5 }, [
          ui.text("Feed quiet — no recent activity.", { key: "sb-amo-posts-empty", size: 11, color: AMO.muted }),
        ])]),
      ],
      { border: mode === "completed" ? blobAlpha(AMO.violet, 0.5) : postGlow.border || AMO.line, fill: AMO.card, offset: postGlow.offset, scale: postGlow.scale, rotate: postGlow.rotate, gradient: postGlow.gradient, bends: postGlow.bends, gap: 5, pad: 8 },
    );

    const resetRefresh = () => {
      reloadNonce += 1;
      clearColdStartTimer();
      coldStartRetried = false;
      poll();
      notifyPanelChanged();
    };

    const primaryPress = () => {
      if (mode === "error") {
        resetRefresh();
      } else if (System && typeof System.OpenExternal === "function") {
        try {
          System.OpenExternal(externalUrl || BOARD_EMBED_URL);
        } catch {
          resetRefresh();
        }
      }
    };

    const footerActions = ui.row({ key: "sb-amo-actions", w: "full", gap: 6, align: "center" }, [
      ui.row({ key: "sb-amo-primary-btn", gap: 5, align: "center", justify: "center", pad: 5, px: 10, gradient: mode === "error" ? ["#F45B5B", "#B91C1C"] : ["#F8B84A", "#D68A12"], angle: 180, border: mode === "error" ? "#FF8A8A" : "#FFD480", radius: 5, grow: 1, onPress: primaryPress }, [
        ui.text(cfg.primary, { key: "sb-amo-primary-text", size: 12, weight: 750, color: "#000000" }),
      ]),
      smallDarkBtn("sb-amo-refresh-btn", "Refresh", resetRefresh, { pad: 5, px: 10, radius: 4, py: 5 }),
      smallDarkBtn("sb-amo-web-btn", "Web", () => {
        preferNative = false;
        notifyPanelChanged();
      }, { pad: 5, px: 10, radius: 4, py: 5 }),
    ]);

    const content = ui.col({ key: "sb-amo-content", w: "full", gap: 6, pad: 10, fill: "#00000000" }, [
      header,
      stats,
      workHub,
      objective,
      membersCard,
      tasksCard,
      postsCard,
      footerActions,
    ]);

    const layers = buildBlobLayers(panelRoster, mode, now);
    const backCanvas = ui.canvas({
      key: "sb-amo-overlay-back",
      w: "full",
      h: "full",
      pin: { left: 0, top: 0, right: 0, bottom: 0 },
      viewBox: [PANEL_W, PANEL_H],
      shapes: layers.back,
      role: "presentation",
    });
    const frontCanvas = ui.canvas({
      key: "sb-amo-overlay-front",
      w: "full",
      h: "full",
      pin: { left: 0, top: 0, right: 0, bottom: 0 },
      viewBox: [PANEL_W, PANEL_H],
      shapes: layers.front,
      role: "presentation",
    });

    const hitTargets = panelRoster.map((b, i) => {
      const globalIdx = Number.isInteger(b._idx) ? b._idx : i;
      const x = Number.isFinite(b.x) ? b.x : 0;
      const y = Number.isFinite(b.y) ? b.y : 0;
      return ui.box({
        key: "sb-blob-hit-" + globalIdx,
        w: 64,
        h: 64,
        pin: { left: Math.round(x - 32), top: Math.round(y - 32) },
        radius: 32,
        fill: "#00000001",
        onPress: () => {
          triggerWake(globalIdx);
          notifyPanelChanged();
        },
        onHover: (ev) => {
          if (ev && ev.entered) {
            blobPhysics.pointer.x = typeof b.x === "number" ? b.x : blobPhysics.pointer.x;
            blobPhysics.pointer.y = typeof b.y === "number" ? b.y : blobPhysics.pointer.y;
            blobPhysics.pointer.at = Date.now();
            blobPhysics.pointer.inside = true;
            triggerWake(globalIdx);
            notifyPanelChanged();
          }
        },
      });
    });

    return ui.box(
      {
        key: "sb-amo-root",
        w: "full",
        h: "full",
        fill: AMO.bg,
      },
      [backCanvas, content, frontCanvas, ...hitTargets],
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
      boostAnimation(5000);
      poll();
    },
    render(view, props) {
      try {
        reducedMotion = !!(view && view.reducedMotion);
        if (props && Number.isFinite(props.width) && props.width > 0) PANEL_W = props.width;
        if (props && Number.isFinite(props.height) && props.height > 0) PANEL_H = props.height;
        if (preferNative) return renderBlobsPanel();
        const base = currentBoardUrl();
        const embedUrl = buildBoardUrl(base, true);
        const externalUrl = buildBoardUrl(base, false);

        if (embedUrl && !preferNative) {
          ensureEmbed(embedUrl);
        }

        let embedReady = false;
        let fallbackReason = embedError;
        if (embedUrl && !preferNative && embedId && Embeds) {
          try {
            const est = Embeds.State(embedId);
            if (est && est.status !== "error" && est.status !== "unavailable" && est.status !== "closed") {
              embedReady = true;
              fallbackReason = null;
            } else if (est && (est.status === "error" || est.status === "unavailable")) {
              fallbackReason = est.error || "Embedded web engine is unavailable";
            } else if (est && est.status === "closed") {
              clearColdStartTimer();
              embedId = null;
              lastNavUrl = "";
              embedError = est.error || "Embedded web view closed.";
              fallbackReason = embedError;
            }
          } catch {
            embedReady = false;
          }
        } else if (embedUrl && !preferNative && creating && !fallbackReason) {
          fallbackReason = "Starting embedded Swarm Board view...";
        }

        const snap = info && info.snapshot;
        const board = (snap && snap.board) || (info && info.board);
        const panelTitle = (board && board.title) || "Swarm Board";

        /** @type {any[]} */
        const headerChildren = [
          ui.text(panelTitle, {
            key: "swarm-title-label",
            size: 13,
            weight: "semibold",
            color: "text-strong",
            truncate: true,
            grow: 1,
            minW: 0,
          }),
          ui.button({
            key: "swarm-refresh",
            icon: "refresh",
            label: "Refresh",
            help: "Refresh Swarm Board",
            size: "small",
            variant: "ghost",
            onPress: () => {
              poll();
              reloadNonce += 1;
              clearColdStartTimer();
              coldStartRetried = false;
              if (embedId && lastNavUrl && Embeds) {
                try {
                  Embeds.Navigate(embedId, buildBoardUrl(currentBoardUrl(), true));
                } catch {
                  // ignore
                }
              }
              notifyPanelChanged();
            },
          }),
        ];

        if (embedUrl) {
          headerChildren.push(
            ui.button({
              key: "swarm-view-toggle",
              text: preferNative ? "Web" : "Native",
              help: preferNative
                ? "Switch to embedded Swarm Board web view"
                : "Switch to native Rune view",
              size: "small",
              variant: "ghost",
              onPress: () => {
                preferNative = !preferNative;
                notifyPanelChanged();
              },
            }),
          );
        }

        if (!embedUrl || preferNative) {
          headerChildren.push(
            ui.button({
              key: "swarm-expand",
              icon: expanded ? "collapse" : "expand",
              label: expanded ? "Restore panel width" : "Expand panel width",
              help: expanded ? "Restore panel width" : "Expand panel width",
              size: "small",
              variant: "ghost",
              onPress: () => {
                if (Layout && typeof Layout.ResizeSide === "function") {
                  if (!expanded) {
                    const currentW = typeof Layout.SideWidth === "function" ? Number(Layout.SideWidth()) : 480;
                    savedSideWidth = Number.isFinite(currentW) && currentW > 0 ? currentW : 480;
                    expanded = true;
                    Layout.ResizeSide(Math.max(840, savedSideWidth + 320));
                  } else {
                    expanded = false;
                    Layout.ResizeSide(savedSideWidth);
                  }
                  notifyPanelChanged();
                }
              },
            }),
          );
        }

        if (externalUrl && System && typeof System.OpenExternal === "function") {
          headerChildren.push(
            ui.button({
              key: "swarm-open-external",
              text: "Open",
              help: "Open Swarm Board in browser",
              size: "small",
              variant: "outline",
              onPress: () => {
                try {
                  System.OpenExternal(externalUrl);
                } catch {
                  // ignore
                }
              },
            }),
          );
        }

        let body;
        if (embedUrl && !preferNative && embedReady && embedId) {
          body = ui.embed({
            key: "swarm-board-embed",
            embed: embedId,
            w: "full",
            grow: 1,
          });
        } else if (embedUrl && !preferNative && creating && !embedError) {
          body = ui.col(
            { key: "swarm-embed-loading", w: "full", grow: 1, pad: 24, gap: 12, align: "center", justify: "center" },
            [
              ui.row({ gap: 8, align: "center" }, [
                ui.loader({ size: 16 }),
                ui.text("Loading Swarm Board...", { size: 13, weight: "medium", color: "text-strong" }),
              ]),
              ui.text("Connecting to the embedded live board for this session.", {
                size: 12,
                color: "text-weak",
                textAlign: "center",
                wrap: true,
              }),
              ui.row({ gap: 8, align: "center", wrap: true }, [
                ui.button({
                  key: "swarm-loading-native",
                  text: "Switch to Native",
                  size: "small",
                  variant: "ghost",
                  onPress: () => {
                    preferNative = true;
                    notifyPanelChanged();
                  },
                }),
                ui.button({
                  key: "swarm-loading-browser",
                  text: "Open in Browser",
                  size: "small",
                  variant: "outline",
                  onPress: () => {
                    if (System && typeof System.OpenExternal === "function") {
                      System.OpenExternal(externalUrl);
                    }
                  },
                }),
              ]),
            ],
          );
        } else {
          body = renderFallback(view, fallbackReason);
        }

        return ui.col({ key: "swarm-panel-root", w: "full", h: "full", fill: "bg-base" }, [
          ui.row(
            {
              key: "swarm-panel-header",
              w: "full",
              px: 8,
              py: 6,
              gap: 6,
              align: "center",
              wrap: true,
            },
            headerChildren,
          ),
          ui.divider({ key: "swarm-panel-divider" }),
          body,
        ]);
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

  try {
    if (typeof ctx.AddSlot === "function") {
      globalContrib = ctx.AddSlot({
        id: "swarm-blobs-overlay",
        at: "window.overlay",
        order: 5,
        render(view, props) {
          try {
            reducedMotion = !!(view && view.reducedMotion);
            if (props && Number.isFinite(props.width) && props.width > 0) globalW = props.width;
            if (props && Number.isFinite(props.height) && props.height > 0) globalH = props.height;
            const built = buildGlobalOverlayShapes(Date.now());
            if (typeof ui.canvas !== "function") return null;
            const canvas = ui.canvas({
              key: "swarm-global-blobs",
              w: built.w,
              h: built.h,
              viewBox: [built.w, built.h],
              shapes: built.shapes,
              role: "presentation",
            });
            const hits = (built.hitPoints || []).map((h) =>
              ui.box({
                key: "swarm-global-hit-" + h.idx,
                w: 46,
                h: 46,
                pin: { left: Math.round(h.x - 23), top: Math.round(h.y - 23) },
                radius: 23,
                fill: "#00000001",
                onPress: () => {
                  triggerWake(h.idx);
                  notifyPanelChanged();
                },
                onHover: (ev) => {
                  if (ev && ev.entered) {
                    blobPhysics.pointer.x = h.x;
                    blobPhysics.pointer.y = h.y;
                    blobPhysics.pointer.at = Date.now();
                    blobPhysics.pointer.inside = true;
                    triggerWake(h.idx);
                    notifyPanelChanged();
                  }
                },
              }),
            );
            return ui.box({ key: "swarm-global-root", w: built.w, h: built.h }, [canvas, ...hits]);
          } catch {
            return null;
          }
        },
      });
    }
  } catch {
    globalContrib = null;
  }

  function renderFallback(view, reason) {
    const native = renderBoard();
    if (!reason) return native;
    void view;
    return ui.col({ key: "swarm-native-with-notice", w: "full", grow: 1, minH: 0 }, [
      ui.col({ key: "swarm-native-notice", w: "full", pad: 10, gap: 6, fill: "surface-1", border: "border-weak", radius: 6 }, [
        ui.text(reason, { size: 12, color: "text-weak", wrap: true }),
        ui.row({ gap: 6, align: "center" }, [
          ui.button({
            key: "swarm-retry-embed",
            text: "Retry Web View",
            size: "small",
            variant: "ghost",
            onPress: () => {
              preferNative = false;
              resetEmbed();
            },
          }),
        ]),
      ]),
      native,
    ]);
  }

  poll();
  pollTimer = setInterval(poll, POLL_INTERVAL_MS);

  function boostAnimation(ms) {
    if (reducedMotion || paused) return;
    const now = Date.now();
    boostUntil = Math.max(boostUntil, now + (ms || BOOST_DURATION_MS));
    scheduleAnimation();
  }

  function currentAnimDelay() {
    if (reducedMotion || paused) return 5000;
    if (Date.now() < boostUntil) return BOOST_ANIM_MS;
    try {
      const mode = blobModeFromSnapshot((info && info.snapshot) || null);
      if (mode === "working" || mode === "completed" || mode === "error") return ACTIVE_ANIM_MS;
    } catch {
      // fall through
    }
    return IDLE_SLEEP_MS;
  }

  function refreshAnimated() {
    try {
      if (contrib && typeof contrib.Refresh === "function") contrib.Refresh();
      if (globalContrib && typeof globalContrib.Refresh === "function") globalContrib.Refresh();
    } catch {
      // ignore
    }
  }

  function scheduleAnimation() {
    if (disposed) return;
    if (animTimer) clearTimeout(animTimer);
    const delay = currentAnimDelay();
    const kind = delay === IDLE_SLEEP_MS ? "sleep" : delay === BOOST_ANIM_MS ? "boost" : "active";
    animTimer = setTimeout(() => {
      animTimer = null;
      if (disposed) return;
      if (kind === "sleep") {
        // One gentle stir every 20 minutes: wake just one blob, not the whole bank.
        const n = blobPhysics.entities.length;
        if (n > 0) triggerWake(Math.floor(Math.random() * n));
      }
      animTick += 1;
      refreshAnimated();
      scheduleAnimation();
    }, delay);
  }

  scheduleAnimation();

  try {
    ctx.Disposing.Connect(() => {
      disposed = true;
      createGen += 1;
      clearColdStartTimer();
      if (embedId && Embeds) {
        try {
          Embeds.Close(embedId);
        } catch {
          // ignore
        }
        embedId = null;
      }
      if (pollTimer) clearInterval(pollTimer);
      if (animTimer) clearTimeout(animTimer);
      pollTimer = null;
      animTimer = null;
    });
  } catch {
    // Disposing signal optional
  }

  return contrib;
});
