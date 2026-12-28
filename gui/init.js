// @ts-check
"use strict";

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const { C, ROLE_TITLES, ROLE_INITIALS, AMO, IDLE_CREW, BLOB_STYLE, MODE_CONFIG, BLOB_QUOTES, BLOB_FADE_MS, STALE_WORKING_MS } = require("./lib/constants.js");
const { alphaHex, roleTitle, roleInitials, toneFor, fmtTime, stopsOf, blobAlpha, hexAlpha2, fadeColor, applyFadeToShapes, lerpKeys, mixHex, canvasEllipse, starPoints } = require("./lib/util.js");
const { logoAnim, titleBarBgShapes, statusPingShapes } = require("./lib/titlebar.js");
const panelState = { bend: {}, reducedMotion: false, paused: false, panelW: 480 };
const { miniStatIcon, amoStatTile, amoCard, smallDarkBtn, panelGlow } = require("./lib/panels.js").createPanels(panelState);

const BOARD_PORT = 6199;
const GUI_INFO_URL = "http://127.0.0.1:" + BOARD_PORT + "/api/gui-info";
const BOARD_EMBED_URL = "http://127.0.0.1:" + BOARD_PORT + "/?embedded=1";
const POLL_INTERVAL_MS = 2000;
const BOOST_ANIM_MS = 16;
const BOOST_DURATION_MS = 5000;
const ACTIVE_ANIM_MS = 33;
const IDLE_ANIM_MS = 50;
const IDLE_SLEEP_AFTER_MS = 45000;
const IDLE_SLEEP_MS = 20 * 60 * 1000;
const PULSE_MS = 4200;
const BEE_RUN_MS = 1150;

// Logical canvas space for the hive graph (the host scales it to the panel width).
const MOTE_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="300 236 400 400" width="400" height="400">
  <!-- Blob Outline (amber #f59e0b) -->
  <path d="M 556 588 L 415 588 C 355 588 340 530 352 465 C 368 370 420 285 512 285 C 604 285 656 370 672 465 C 684 530 669 588 609 588 L 585 588" fill="none" stroke="#f59e0b" stroke-width="26" stroke-linecap="round" stroke-linejoin="round" />

  <!-- Eyes (white) -->
  <circle cx="456" cy="412" r="18" fill="#ffffff" />
  <circle cx="546" cy="412" r="18" fill="#ffffff" />

  <!-- Left Circuit Nodes (amber) -->
  <line x1="412" y1="494" x2="314" y2="430" stroke="#f59e0b" stroke-width="10" stroke-linecap="round" />
  <circle cx="314" cy="430" r="13" fill="#f59e0b" />
  <line x1="412" y1="494" x2="328" y2="570" stroke="#f59e0b" stroke-width="10" stroke-linecap="round" />
  <circle cx="328" cy="570" r="13" fill="#f59e0b" />
  <circle cx="412" cy="494" r="16" fill="#f59e0b" />

  <!-- Top-Right Circuit Node (amber) -->
  <line x1="576" y1="364" x2="652" y2="288" stroke="#f59e0b" stroke-width="10" stroke-linecap="round" />
  <circle cx="576" cy="364" r="15" fill="#f59e0b" />
  <circle cx="652" cy="288" r="15" fill="#f59e0b" />
  <circle cx="608" cy="282" r="7" fill="#f59e0b" />
  <circle cx="656" cy="336" r="7" fill="#f59e0b" />

  <!-- Right Circuit Node (white) -->
  <line x1="572" y1="518" x2="688" y2="404" stroke="#ffffff" stroke-width="10" stroke-linecap="round" />
  <circle cx="606" cy="484" r="14" fill="#ffffff" />
  <circle cx="688" cy="404" r="12" fill="#ffffff" />
  <circle cx="520" cy="520" r="8" fill="#ffffff" />
  <circle cx="608" cy="520" r="8" fill="#ffffff" />

  <!-- Bottom-Right Circuit Node (amber) -->
  <path d="M 556 588 C 566 588 570 578 570 564 L 570 520" fill="none" stroke="#f59e0b" stroke-width="10" stroke-linecap="round" />
  <circle cx="570" cy="520" r="15" fill="#f59e0b" />
  <circle cx="562" cy="472" r="7" fill="#f59e0b" />


</svg>
`;
const MOTE_WORDMARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="314 636 390 110" width="390" height="110">
  <!-- MOTE Wordmark -->
  <g transform="translate(0, 12)">
    <!-- M -->
    <path d="M 326 720 L 326 636 L 366 686 L 406 636 L 406 720" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="square" stroke-linejoin="miter" />
    <rect x="358" y="714" width="16" height="16" fill="#f59e0b" />

    <!-- O -->
    <circle cx="486" cy="678" r="42" fill="none" stroke="#ffffff" stroke-width="16" />

    <!-- T -->
    <path d="M 548 636 L 584 636 M 584 636 L 584 720" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="square" />
    <rect x="596" y="628" width="16" height="16" fill="#f59e0b" />

    <!-- E -->
    <path d="M 692 636 L 644 636 L 644 720 L 692 720 M 644 678 L 680 678" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="square" stroke-linejoin="miter" />
    <rect x="676" y="670" width="16" height="16" fill="#f59e0b" />
  </g>
</svg>
`;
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
  let Images = null;
  try {
    Images = ctx.GetService("Images");
  } catch {
    Images = null;
  }

  const settingsStore = Store ? Store.Value("settings", { sidebarShow: true }) : null;

  // Session the panel tab is routed to (PanelProps.sessionId). The board
  // lookup is locked to this session's board; the global overlay follows
  // the same snapshot via the shared poll.
  let panelSessionId = null;

  function sidebarShow() {
    try {
      const s = settingsStore ? settingsStore.Get() : null;
      return !s || s.sidebarShow !== false;
    } catch {
      return true;
    }
  }

  let logoImageId = null;
  let logoTried = false;
  function ensureLogoImage() {
    if (logoTried) return logoImageId;
    logoTried = true;
    try {
      if (Images && typeof Images.FromSvg === "function") logoImageId = Images.FromSvg(MOTE_LOGO_SVG) || null;
      if (!logoImageId && Images && typeof Images.Load === "function") logoImageId = Images.Load("assets/mote-logo.svg") || null;
    } catch {
      logoImageId = null;
    }
    return logoImageId;
  }

  let wordmarkImageId = null;
  let wordmarkTried = false;
  function ensureWordmarkImage() {
    if (wordmarkTried) return wordmarkImageId;
    wordmarkTried = true;
    try {
      if (Images && typeof Images.FromSvg === "function") wordmarkImageId = Images.FromSvg(MOTE_WORDMARK_SVG) || null;
      if (!wordmarkImageId && Images && typeof Images.Load === "function") wordmarkImageId = Images.Load("assets/mote-wordmark.svg") || null;
    } catch {
      wordmarkImageId = null;
    }
    return wordmarkImageId;
  }

  let panelActive = true;
  let info = null;
  let infoError = null;
  let lastRpcDiag = "";
  let consecutivePollFailures = 0;
  let pollTimer = null;
  let animTimer = null;
  let boostUntil = 0;
  let lastInteractionAt = Date.now();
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
        title: "Mote",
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
        const res = await Server.RpcAsync(
          "local.opencode-mote",
          "getSnapshot",
          panelSessionId ? { sessionID: panelSessionId } : {},
          {},
        );
        const sidTag = panelSessionId ? String(panelSessionId).slice(0, 12) : "null";
        if (res && res.ok && res.json && typeof res.json === "object") {
          const out = res.json;
          const inner = out.snapshot || out.output || out.result || out.data || out.value || out;
          const snap = inner && typeof inner === "object" && inner.snapshot ? inner.snapshot : inner;
          const keys = Object.keys(out).slice(0, 5).join(",");
          lastRpcDiag = "sid=" + sidTag + " k=" + keys + (snap && snap.board ? " b=" + snap.board.id : " b=null" + (snap && snap.empty ? "(e)" : ""));
          if (snap && typeof snap === "object") {
            noteSnapshot(snap);
            info = { snapshot: snap, board: snap.board ?? null, url: snap.boardUrl || null };
            infoError = null;
            ok = true;
          }
        } else if (res && res.ok === false) {
          rpcErr = "RPC " + (res.status || 0) + ": " + String(res.error || res.text || "failed").slice(0, 160);
          lastRpcDiag = "sid=" + sidTag + " err=" + (res.status || 0);
        } else {
          rpcErr = "RPC returned empty payload";
          lastRpcDiag = "sid=" + sidTag + " empty";
        }
      } else {
        rpcErr = "Server.RpcAsync unavailable";
        lastRpcDiag = "no-rpc";
      }
    } catch (err) {
      rpcErr = "RPC error: " + (err && err.message ? String(err.message) : String(err));
    }
    if (!ok) {
      consecutivePollFailures += 1;
      if (typeof fetch === "function") {
        try {
          const url = panelSessionId
            ? GUI_INFO_URL + "?sessionID=" + encodeURIComponent(panelSessionId)
            : GUI_INFO_URL;
          const res = await fetch(url);
          if (!res.ok) throw new Error("HTTP " + res.status);
          info = await res.json();
          infoError = null;
          consecutivePollFailures = 0;
          ok = true;
        } catch (err) {
          // Keep last valid board state across transient reload/RPC 400 bursts.
          const errMsg = rpcErr || (err && err.message ? String(err.message) : String(err));
          if (!info && consecutivePollFailures >= 3) {
            infoError = errMsg;
          } else if (info && consecutivePollFailures >= 5) {
            infoError = errMsg;
          }
        }
      } else {
        const errMsg = rpcErr || "Board server unreachable";
        if (!info && consecutivePollFailures >= 3) {
          infoError = errMsg;
        } else if (info && consecutivePollFailures >= 5) {
          infoError = errMsg;
        }
      }
    } else {
      consecutivePollFailures = 0;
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
  let paused = false;
  let membersExpanded = false;
  let tasksExpanded = false;
  let PANEL_W = 480;
  let PANEL_H = 820;
  const BLOB_FRACTIONS = [
    [0.78, 0.14],
    [0.9, 0.86],
    [0.1, 0.88],
    [0.2, 0.14],
    [0.74, 0.56],
    [0.32, 0.8],
    [0.6, 0.92],
  ];

  const hiveState = {
    get info() { return info; },
    get reducedMotion() { return reducedMotion; },
    get paused() { return paused; },
    get panelW() { return PANEL_W; },
    get panelH() { return PANEL_H; },
    get membersExpanded() { return membersExpanded; },
    set membersExpanded(v) { membersExpanded = v; },
    get tasksExpanded() { return tasksExpanded; },
    set tasksExpanded(v) { tasksExpanded = v; },
    poll: () => poll(),
  };
  const { renderBoard } = require("./lib/hive.js").createHive(hiveState);

  function blobHome(index) {
    const f = BLOB_FRACTIONS[index % BLOB_FRACTIONS.length];
    return [f[0] * globalW, f[1] * globalH];
  }

  let blobPhysics = {
    key: "",
    last: 0,
    entities: [],
    roles: [],
    pointer: { x: -9999, y: -9999, at: 0, inside: false },
    bubble: null,
  };
  const blobState = { globalW: 1200, globalH: 800, panelW: 480, panelH: 820, reducedMotion: false, paused: false, getPointer: () => blobPhysics.pointer };
  const { buildBlobRoster, blobModeFromSnapshot, blobCounts, buildBlobLayers, pushBlobShape } = require("./lib/blobs.js").createBlobs(blobState);
  const sections = require("./lib/render.js").createRenderSections({
    panelGlow, amoCard, amoStatTile, smallDarkBtn, blobCounts, buildBlobLayers, notifyPanelChanged,
    triggerWake: (i) => triggerWake(i),
  });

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
    const mode = blobModeFromSnapshot(snap, now);
    const roster = buildBlobRoster(snap, mode, now);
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
      // Sidebar-local copies are drawn by the Mote panel; global overlay draws the rest.
      if (b.x < sidebarLeft + 18) {
        pushBlobShape({ shapes, blob: b, idx, sec, animate, now });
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

  function pyFix(v) {
    return Number.isFinite(v) ? v : 0;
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

  // Stitch title-bar logo animations (moteLogoFloat / moteIdleFloat / logoCelebrateHop / errorLogoJitter).
  // Exact Stitch title-bar backgrounds (running / idle / completed / error).
  // Status pill dot: animate-ping (running/completed), idleDotPulse (idle), fast ping (error).

  function renderBlobsPanel() {
    const now = Date.now();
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
    const mode = blobModeFromSnapshot(snap, now);
    const cfg = MODE_CONFIG[mode] || MODE_CONFIG.idle;
    const roster = buildBlobRoster(snap, mode, now);
    syncAndStepBlobs(roster, now);
    const sidebarLeft = Math.max(0, globalW - PANEL_W);
    const panelRoster = roster
      .map((b, i) => ({ ...b, _idx: i, x: Number.isFinite(b.x) ? b.x - sidebarLeft : -9999, y: b.y }))
      .filter((b) => b.x > -70 && b.x < PANEL_W + 70);

    const posts = snap && Array.isArray(snap.posts) ? snap.posts : [];
    const postCount = snap && typeof snap.postCount === "number" ? snap.postCount : posts.length;
    const tasks = snap && Array.isArray(snap.tasks) ? snap.tasks : [];
    const claims = snap && Array.isArray(snap.claims) ? snap.claims : [];
    const members = snap && Array.isArray(snap.members) ? snap.members : [];
    const doneTasks = tasks.filter((t) => String(t && t.status).toLowerCase() === "done").length;
    const failedTask = tasks.find((t) => ["failed", "error"].includes(String(t && t.status).toLowerCase())) || null;
    const blockedTask = tasks.find((t) => String(t && t.status).toLowerCase() === "blocked") || null;
    const workingCount = roster.filter((b) => b.state === "working" || b.state === "done").length;
    const externalUrl = buildBoardUrl(currentBoardUrl(), false);

    const tSec = !reducedMotion && !paused ? now / 1000 : 0;
    const headerBorder =
      mode === "error"
        ? blobAlpha(AMO.red, 0.6)
        : mode === "idle"
          ? blobAlpha(AMO.amber, 0.4)
          : blobAlpha(AMO.emerald, 0.5);
    const pillColor = mode === "error" ? AMO.red : mode === "idle" ? AMO.amber : AMO.emerald;
    const pillBorder =
      mode === "error" ? blobAlpha(AMO.red, 0.7) : mode === "idle" ? blobAlpha(AMO.amber, 0.6) : pillColor;
    const pillFill = mode === "error" ? "#0A0A0AE6" : "#000000D9";
    const logoImage = ensureLogoImage();
    if (logoImage && Images && typeof Images.State === "function") {
      try { Images.State(logoImage); } catch { /* ignore */ }
    }
    const wordmarkImage = ensureWordmarkImage();
    if (wordmarkImage && Images && typeof Images.State === "function") {
      try { Images.State(wordmarkImage); } catch { /* ignore */ }
    }
    const titleNode = wordmarkImage
      ? ui.image({ key: "sb-amo-title-img", image: wordmarkImage, w: 57, h: 16, fit: "contain" })
      : ui.text("Mote", { key: "sb-amo-title", size: 18, weight: 700, color: "#FFFFFF" });
    const logoNode = logoImage
      ? ui.image({ key: "sb-amo-logo-img", image: logoImage, w: 26, h: 26, fit: "cover" })
      : ui.image({ key: "sb-amo-logo-img", src: "assets/mote-logo.svg", w: 26, h: 26, fit: "cover" });
    const logoA = logoAnim(mode, tSec);
    const header = ui.box(
      {
        key: "sb-amo-head",
        w: "full",
        h: 44,
        radius: 8,
        clip: true,
        fill: mode === "idle" ? "#09060E" : "#000000",
        border: headerBorder,
      },
      [
        ui.canvas({
          key: "sb-amo-head-bg",
          w: "full",
          h: "full",
          pin: { left: 0, top: 0, right: 0, bottom: 0 },
          viewBox: [400, 44],
          shapes: titleBarBgShapes(mode, tSec),
          role: "presentation",
        }),
        ui.row(
          {
            key: "sb-amo-head-fg",
            w: "full",
            h: "full",
            pin: { left: 0, top: 0, right: 0, bottom: 0 },
            px: 12,
            gap: 10,
            align: "center",
          },
          [
            ui.box(
              {
                key: "sb-amo-logo-frame",
                w: 28,
                h: 28,
                align: "center",
                justify: "center",
                offset: { x: logoA.x, y: logoA.y },
                scale: logoA.scale,
                rotate: logoA.rotate,
              },
              [
                logoNode,
              ],
            ),
            titleNode,
            ui.spacer({ key: "sb-amo-title-spacer", grow: 1 }),
            ui.row(
              {
                key: "sb-amo-status-pill",
                gap: 8,
                align: "center",
                px: 10,
                py: 4,
                fill: pillFill,
                border: pillBorder,
                radius: 6,
              },
              [
                ui.canvas({
                  key: "sb-amo-status-ping",
                  w: 16,
                  h: 16,
                  viewBox: [16, 16],
                  shapes: statusPingShapes(pillColor, mode, tSec),
                  role: "presentation",
                }),
                ui.text(cfg.status, { key: "sb-amo-status-text", size: 11, weight: 600, color: pillColor, mono: true }),
              ],
            ),
          ],
        ),
      ],
    );

    const activeMembers = hasBoard
      ? members.filter((m) => !["killed", "stopped"].includes(String(m && m.state).toLowerCase()))
      : members;
    const memberCount = hasBoard ? activeMembers.length : roster.length;
    const statW = Math.max(60, (PANEL_W - 20 - 18) / 4);
    const statDefs = [
      ["sb-amo-stat-members", "MEMBERS", memberCount, undefined, mode === "idle" ? AMO.amber : undefined, "outline-pair"],
      ["sb-amo-stat-posts", "POSTS", postCount, undefined, undefined, "speech-bubble"],
      ["sb-amo-stat-tasks", "TASKS", doneTasks + "/" + tasks.length, mode === "error" ? AMO.red : undefined, mode === "error" ? AMO.red : undefined, "circle-check"],
      ["sb-amo-stat-claims", "CLAIMS", claims.length, undefined, undefined, "flag"],
    ];
    const statsY0 = 60;
    const statsY1 = 112;
    const stats = ui.row({ key: "sb-amo-stats", w: "full", gap: 6 }, statDefs.map((d, idx) => {
      const xL = 10 + idx * (statW + 6);
      const glow = panelGlow({ key: "stat-" + idx, y0: statsY0, y1: statsY1, roster: panelRoster, mode, xL, xR: xL + statW });
      return amoStatTile({ key: d[0], label: d[1], value: d[2], accent: d[3], highlight: d[4], glow, iconName: d[5] });
    }));

    const resetRefresh = () => {
      reloadNonce += 1;
      clearColdStartTimer();
      coldStartRetried = false;
      poll();
      notifyPanelChanged();
    };
    const R = {
      mode, cfg, now, tSec, snap, board, hasBoard, roster, panelRoster,
      posts, postCount, tasks, claims, members, doneTasks, failedTask, blockedTask, workingCount,
      externalUrl, blobPhysics, y: statsY1, panelW: PANEL_W, panelH: PANEL_H,
      get lastRpcDiag() { return lastRpcDiag; },
      get paused() { return paused; },
      set paused(v) { paused = v; panelState.paused = v; blobState.paused = v; },
      get membersExpanded() { return membersExpanded; },
      set membersExpanded(v) { membersExpanded = v; },
      get tasksExpanded() { return tasksExpanded; },
      set tasksExpanded(v) { tasksExpanded = v; },
      resetRefresh,
    };
    const workHub = sections.buildWorkHub(R);
    const objective = sections.buildObjective(R);
    const membersCard = sections.buildMembers(R);
    const tasksCard = sections.buildTasks(R);
    const postsCard = sections.buildPosts(R);
    const footerActions = sections.buildFooter(R);
    return sections.buildChrome(R, { header, stats, workHub, objective, membersCard, tasksCard, postsCard, footerActions, pinnedBubble: R.pinnedBubble });
  }

  function animateNeeded() {
    return !reducedMotion;
  }

  contrib = ctx.AddPanel({
    id: "swarm-board",
    title: "Mote",
    width: 480,
    mobile: { title: "Mote", order: 50, kind: "tab", cached: true },
    enabled: () => sidebarShow(),
    onFocus: (props) => {
      const nextSid = props && (props.sessionId || props.sessionID);
      if (nextSid) panelSessionId = nextSid;
      boostAnimation(5000);
      poll();
    },
    render(view, props) {
      try {
        const nextSid = props && (props.sessionId || props.sessionID);
        if (nextSid && nextSid !== panelSessionId) {
          panelSessionId = nextSid;
          lastSeq = 0;
          info = null;
          setTimeout(() => { if (!disposed) poll(); }, 0);
        }
        reducedMotion = !!(view && view.reducedMotion);
        panelState.reducedMotion = reducedMotion; blobState.reducedMotion = reducedMotion;
        if (props && typeof props.active === "boolean") panelActive = props.active;
        if (props && Number.isFinite(props.width) && props.width > 0) { PANEL_W = props.width; panelState.panelW = PANEL_W; blobState.panelW = PANEL_W; }
        if (props && Number.isFinite(props.height) && props.height > 0) { PANEL_H = props.height; blobState.panelH = PANEL_H; }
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
          fallbackReason = "Starting embedded Mote view...";
        }

        const snap = info && info.snapshot;
        const board = (snap && snap.board) || (info && info.board);
        const panelTitle = (board && board.title) || "Mote";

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
            help: "Refresh Mote",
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

        let body;
        if (embedUrl && !preferNative && embedReady && embedId) {
          body = ui.embed({
            key: "swarm-board-embed",
            embed: embedId,
            w: "full",
            grow: 1,
          });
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
        return ui.text("Mote failed to render: " + (err && err.message ? err.message : String(err)), {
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
            panelState.reducedMotion = reducedMotion; blobState.reducedMotion = reducedMotion;
        panelState.reducedMotion = reducedMotion; blobState.reducedMotion = reducedMotion;
            if (props && Number.isFinite(props.width) && props.width > 0) { globalW = props.width; blobState.globalW = globalW; }
            if (props && Number.isFinite(props.height) && props.height > 0) { globalH = props.height; blobState.globalH = globalH; }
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
    lastInteractionAt = now;
    boostUntil = Math.max(boostUntil, now + (ms || BOOST_DURATION_MS));
    scheduleAnimation();
  }

  function currentAnimDelay() {
    if (reducedMotion || paused) return 5000;
    if (Date.now() < boostUntil) return BOOST_ANIM_MS;
    let mode = "idle";
    try {
      mode = blobModeFromSnapshot((info && info.snapshot) || null, Date.now());
    } catch {
      mode = "idle";
    }
    if (mode === "working") return ACTIVE_ANIM_MS;
    if (panelActive && Date.now() - lastInteractionAt < IDLE_SLEEP_AFTER_MS) return IDLE_ANIM_MS;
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
