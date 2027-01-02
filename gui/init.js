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
const BOOST_ANIM_MS = 33;
const BOOST_DURATION_MS = 5000;
const ACTIVE_ANIM_MS = 66;
const IDLE_ANIM_MS = 100;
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
  function tryLoadSvgImage(svg, path) {
    try {
      if (Images && typeof Images.FromSvg === "function") {
        const id = Images.FromSvg(svg);
        if (id) return id;
      }
      if (Images && typeof Images.Load === "function") return Images.Load(path) || null;
    } catch {
      // ignore
    }
    return null;
  }

  function ensureLogoImage() {
    if (logoTried) return logoImageId;
    logoTried = true;
    logoImageId = tryLoadSvgImage(MOTE_LOGO_SVG, "assets/mote-logo.svg");
    return logoImageId;
  }

  let wordmarkImageId = null;
  let wordmarkTried = false;
  function ensureWordmarkImage() {
    if (wordmarkTried) return wordmarkImageId;
    wordmarkTried = true;
    wordmarkImageId = tryLoadSvgImage(MOTE_WORDMARK_SVG, "assets/mote-wordmark.svg");
    return wordmarkImageId;
  }

  let panelActive = true;
  let lastPollSig = "";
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

  const embedState = {
    get embedId() { return embedId; },
    set embedId(v) { embedId = v; },
    get creating() { return creating; },
    set creating(v) { creating = v; },
    get createGen() { return createGen; },
    set createGen(v) { createGen = v; },
    get lastNavUrl() { return lastNavUrl; },
    set lastNavUrl(v) { lastNavUrl = v; },
    get reloadNonce() { return reloadNonce; },
    set reloadNonce(v) { reloadNonce = v; },
    get embedError() { return embedError; },
    set embedError(v) { embedError = v; },
    get coldStartTimer() { return coldStartTimer; },
    set coldStartTimer(v) { coldStartTimer = v; },
    get coldStartRetried() { return coldStartRetried; },
    set coldStartRetried(v) { coldStartRetried = v; },
    get disposed() { return disposed; },
    get info() { return info; },
    get preferNative() { return preferNative; },
    set preferNative(v) { preferNative = v; },
    Embeds, Browser, Layout, Theme,
    notify: () => notifyPanelChanged(),
    renderBoard: () => renderBoard(),
  };
  const { clearColdStartTimer, buildBoardUrl, currentBoardUrl, ensureEmbed, resetEmbed, computeEmbedViewState, renderFallback } = require("./lib/embed.js").createEmbed(embedState);

  function notifyPanelChanged() {
    if (contrib && typeof contrib.Refresh === "function") {
      try {
        contrib.Refresh();
      } catch {
        // ignore
      }
    }
  }

  function newestPostOf(snap) {
    const posts = snap && Array.isArray(snap.posts) ? snap.posts : [];
    let maxSeq = 0;
    let newest = null;
    for (const post of posts) {
      const seq = Number(post && post.boardSeq) || 0;
      if (seq > maxSeq) {
        maxSeq = seq;
        newest = post;
      }
    }
    return { newest, maxSeq };
  }

  function mentionedTarget(members, byName, newest, author) {
    const mentions = Array.isArray(newest.mentions) ? newest.mentions : [];
    const found = mentions
      .map((n) => String(n).toLowerCase())
      .find((n) => byName.has(n) && n !== author);
    return found || null;
  }

  function firstOtherMember(members, author) {
    const names = members.map((m) => String(m.name || "").toLowerCase());
    return names.find((n) => n && n !== author) || null;
  }

  function pickPulseTarget(snap, newest, author) {
    const members = Array.isArray(snap.members) ? snap.members : [];
    const byName = new Map(members.map((m) => [String(m.name || "").toLowerCase(), m]));
    const mentioned = mentionedTarget(members, byName, newest, author);
    if (mentioned) return mentioned;
    if (author !== "coordinator" && byName.has("coordinator")) return "coordinator";
    return firstOtherMember(members, author);
  }

  function shouldPulse(maxSeq, newest) {
    if (!(lastSeq > 0)) return false;
    if (!(maxSeq > lastSeq)) return false;
    return !!newest;
  }

  function noteSnapshot(snap) {
    try {
      const { newest, maxSeq } = newestPostOf(snap);
      if (shouldPulse(maxSeq, newest)) {
        const author = String(newest.authorName || "").toLowerCase();
        const target = pickPulseTarget(snap, newest, author);
        pulse = { author, target, start: Date.now(), until: Date.now() + PULSE_MS };
      }
      lastSeq = maxSeq;
    } catch {
      // ignore
    }
  }

  function firstPresentValue(obj, keys) {
    for (const key of keys) {
      if (obj && obj[key]) return obj[key];
    }
    return obj;
  }

  function nestedSnapshot(inner) {
    if (!inner) return inner;
    if (typeof inner !== "object") return inner;
    return inner.snapshot || inner;
  }

  function unwrapRpcSnapshot(res) {
    const out = res.json;
    const inner = firstPresentValue(out, ["snapshot", "output", "result", "data", "value"]);
    return { out, snap: nestedSnapshot(inner) };
  }

  function applyRpcSnapshot(snap) {
    if (!snap || typeof snap !== "object") return false;
    noteSnapshot(snap);
    info = { snapshot: snap, board: snap.board ?? null, url: snap.boardUrl || null };
    infoError = null;
    return true;
  }

  function isUsableRpcResult(res) {
    return !!(res && res.ok && res.json && typeof res.json === "object");
  }

  function rpcDiagText(sidTag, out, snap) {
    const keys = Object.keys(out).slice(0, 5).join(",");
    const boardTag = snap && snap.board ? " b=" + snap.board.id : " b=null" + (snap && snap.empty ? "(e)" : "");
    return "sid=" + sidTag + " k=" + keys + boardTag;
  }

  async function callRpcSnapshot() {
    try {
      const res = await Server.RpcAsync(
        "local.opencode-mote",
        "getSnapshot",
        panelSessionId ? { sessionID: panelSessionId } : {},
        {},
      );
      return { res, err: null };
    } catch (err) {
      return { res: null, err };
    }
  }

  function rpcErrorResult(err) {
    const detail = err && err.message ? String(err.message) : String(err);
    return { ok: false, err: "RPC error: " + detail };
  }

  function rpcFailureResult(res, sidTag) {
    lastRpcDiag = "sid=" + sidTag + " err=" + (res.status || 0);
    const detail = String(res.error || res.text || "failed").slice(0, 160);
    return { ok: false, err: "RPC " + (res.status || 0) + ": " + detail };
  }

  function rpcEmptyResult(sidTag) {
    lastRpcDiag = "sid=" + sidTag + " empty";
    return { ok: false, err: "RPC returned empty payload" };
  }

  function handleRpcSuccess(res, sidTag) {
    const { out, snap } = unwrapRpcSnapshot(res);
    lastRpcDiag = rpcDiagText(sidTag, out, snap);
    if (applyRpcSnapshot(snap)) return { ok: true };
    return rpcEmptyResult(sidTag);
  }

  async function pollViaRpc() {
    if (!Server || typeof Server.RpcAsync !== "function") {
      lastRpcDiag = "no-rpc";
      return { ok: false, err: "Server.RpcAsync unavailable" };
    }
    const sidTag = panelSessionId ? String(panelSessionId).slice(0, 12) : "null";
    const { res, err } = await callRpcSnapshot();
    if (err) return rpcErrorResult(err);
    if (isUsableRpcResult(res)) return handleRpcSuccess(res, sidTag);
    if (res && res.ok === false) return rpcFailureResult(res, sidTag);
    return rpcEmptyResult(sidTag);
  }

  function httpSnapshotUrl() {
    if (!panelSessionId) return GUI_INFO_URL;
    return GUI_INFO_URL + "?sessionID=" + encodeURIComponent(panelSessionId);
  }

  function httpErrorText(err, rpcErr) {
    if (rpcErr) return rpcErr;
    if (err && err.message) return String(err.message);
    return String(err);
  }

  async function pollViaHttp(rpcErr) {
    if (typeof fetch !== "function") return rpcErr || "Board server unreachable";
    try {
      const res = await fetch(httpSnapshotUrl());
      if (!res.ok) throw new Error("HTTP " + res.status);
      info = await res.json();
      infoError = null;
      return null;
    } catch (err) {
      return httpErrorText(err, rpcErr);
    }
  }

  function markPollFailure(errMsg) {
    consecutivePollFailures += 1;
    if (!info && consecutivePollFailures >= 3) infoError = errMsg;
    else if (info && consecutivePollFailures >= 5) infoError = errMsg;
  }

  async function poll() {
    if (disposed) return;
    const rpc = await pollViaRpc();
    let ok = rpc.ok;
    if (!ok) {
      const httpErr = await pollViaHttp(rpc.err);
      if (httpErr === null) {
        ok = true;
        consecutivePollFailures = 0;
      } else {
        markPollFailure(httpErr);
      }
    } else {
      consecutivePollFailures = 0;
    }
    let sig = "";
    try {
      sig = JSON.stringify((info && info.snapshot) || null) + "|" + String(infoError || "");
    } catch {
      sig = String(Date.now());
    }
    if (sig !== lastPollSig) {
      lastPollSig = sig;
      if (contrib && typeof contrib.Refresh === "function") {
        try {
          contrib.Refresh();
        } catch {
          // ignore refresh errors
        }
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
    get pulse() { return pulse; },
    get panelW() { return PANEL_W; },
    get panelH() { return PANEL_H; },
    get membersExpanded() { return membersExpanded; },
    set membersExpanded(v) { membersExpanded = v; },
    get tasksExpanded() { return tasksExpanded; },
    set tasksExpanded(v) { tasksExpanded = v; },
    poll: () => poll(),
  };
  const { renderBoard } = require("./lib/hive.js").createHive(hiveState);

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
  const physicsEnv = {
    blobPhysics,
    get globalW() { return globalW; },
    get globalH() { return globalH; },
    get panelW() { return PANEL_W; },
    get panelH() { return PANEL_H; },
    get reducedMotion() { return reducedMotion; },
    get paused() { return paused; },
    get info() { return info; },
    buildBlobRoster, blobModeFromSnapshot, pushBlobShape,
    notifyPanelChanged: () => notifyPanelChanged(),
    boostAnimation: (ms) => boostAnimation(ms),
  };
  const { triggerWake, triggerAllBlobs, buildGlobalOverlayShapes, syncAndStepBlobs, handleBlobPointerMove, handleBlobPointerDown } = require("./lib/physics.js").createPhysics(physicsEnv);
  const sections = require("./lib/render.js").createRenderSections({
    panelGlow, amoCard, amoStatTile, smallDarkBtn, blobCounts, buildBlobLayers, notifyPanelChanged,
    triggerWake: (i) => triggerWake(i), triggerAllBlobs: () => triggerAllBlobs(), poll: () => poll(),
    Images, ensureLogoImage, ensureWordmarkImage,
  });

  let globalContrib = null;
  let globalW = 1200;
  let globalH = 800;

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

  function buildLoadingPanel() {
    const label = infoError ? "Board server unreachable: " + infoError : "Connecting to swarm board…";
    return ui.col({ key: "sb-amo-root", w: "full", grow: 1, minH: 0, fill: AMO.bg, pad: 14, gap: 10 }, [
      ui.row({ key: "sb-amo-loading", gap: 8, align: "center" }, [
        ui.loader({ key: "sb-amo-loader", size: 16 }),
        ui.text(label, { key: "sb-amo-loading-text", size: 12, color: AMO.dim, wrap: true }),
      ]),
    ]);
  }

  function buildRenderContext(now) {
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
    const statsY0 = 60;
    const statsY1 = 112;
    const resetRefresh = () => {
      reloadNonce += 1;
      clearColdStartTimer();
      coldStartRetried = false;
      poll();
      notifyPanelChanged();
    };
    return {
      mode, cfg, now, tSec, snap, board, hasBoard, roster, panelRoster,
      posts, postCount, tasks, claims, members, doneTasks, failedTask, blockedTask, workingCount,
      externalUrl, blobPhysics, statsY0, statsY1, y: statsY1, panelW: PANEL_W, panelH: PANEL_H,
      get lastRpcDiag() { return lastRpcDiag; },
      get paused() { return paused; },
      set paused(v) { paused = v; panelState.paused = v; blobState.paused = v; },
      get membersExpanded() { return membersExpanded; },
      set membersExpanded(v) { membersExpanded = v; },
      get tasksExpanded() { return tasksExpanded; },
      set tasksExpanded(v) { tasksExpanded = v; },
      resetRefresh,
    };
  }

  function renderBlobsPanel() {
    const now = Date.now();
    if (!info) return buildLoadingPanel();
    const R = buildRenderContext(now);
    const header = sections.buildHeader(R);
    const stats = sections.buildStats(R);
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

  function sessionIdOf(props) {
    if (!props) return null;
    return props.sessionId || props.sessionID || null;
  }

  function finiteDim(value) {
    return Number.isFinite(value) && value > 0;
  }

  function syncPanelSession(props) {
    const nextSid = sessionIdOf(props);
    if (nextSid && nextSid !== panelSessionId) {
      panelSessionId = nextSid;
      lastSeq = 0;
      info = null;
      setTimeout(() => { if (!disposed) poll(); }, 0);
    }
  }

  function applyPanelActive(props) {
    if (!props) return;
    if (typeof props.active !== "boolean") return;
    panelActive = props.active;
  }

  function applyPanelWidth(props) {
    if (!props) return;
    if (!finiteDim(props.width)) return;
    PANEL_W = props.width;
    panelState.panelW = PANEL_W;
    blobState.panelW = PANEL_W;
  }

  function applyPanelHeight(props) {
    if (!props) return;
    if (!finiteDim(props.height)) return;
    PANEL_H = props.height;
    blobState.panelH = PANEL_H;
  }

  function syncPanelViewport(view, props) {
    reducedMotion = !!(view && view.reducedMotion);
    panelState.reducedMotion = reducedMotion; blobState.reducedMotion = reducedMotion;
    applyPanelActive(props);
    applyPanelWidth(props);
    applyPanelHeight(props);
  }

  function syncPanelProps(view, props) {
    syncPanelSession(props);
    syncPanelViewport(view, props);
  }

  function buildEmbedHeader(panelTitle) {
        /** @type {any[]} */
    return [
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
  }

  function expandButtonText() {
    if (expanded) return { icon: "collapse", label: "Restore panel width", help: "Restore panel width" };
    return { icon: "expand", label: "Expand panel width", help: "Expand panel width" };
  }

  function layoutResizeReady() {
    if (!Layout) return false;
    return typeof Layout.ResizeSide === "function";
  }

  function currentSideWidthOrDefault() {
    if (typeof Layout.SideWidth !== "function") return 480;
    const currentW = Number(Layout.SideWidth());
    if (!Number.isFinite(currentW)) return 480;
    return currentW > 0 ? currentW : 480;
  }

  function onExpandPress() {
    if (!layoutResizeReady()) return;
    if (!expanded) {
      savedSideWidth = currentSideWidthOrDefault();
      expanded = true;
      Layout.ResizeSide(Math.max(840, savedSideWidth + 320));
    } else {
      expanded = false;
      Layout.ResizeSide(savedSideWidth);
    }
    notifyPanelChanged();
  }

  function buildExpandButton(showExpand) {
    if (!showExpand) return null;
    const txt = expandButtonText();
    return ui.button({
      key: "swarm-expand",
      icon: txt.icon,
      label: txt.label,
      help: txt.help,
      size: "small",
      variant: "ghost",
      onPress: onExpandPress,
    });
  }

  function renderEmbedBody(embedReady, fallbackReason, view) {
    if (embedReady && embedId) {
      return ui.embed({ key: "swarm-board-embed", embed: embedId, w: "full", grow: 1 });
    }
    return renderFallback(view, fallbackReason);
  }

  function renderEmbedPanelInner(view) {
    const base = currentBoardUrl();
    const embedUrl = buildBoardUrl(base, true);
    const externalUrl = buildBoardUrl(base, false);
    if (embedUrl && !preferNative) ensureEmbed(embedUrl);
    const { embedReady, fallbackReason } = computeEmbedViewState(embedUrl);
    const snap = info && info.snapshot;
    const board = (snap && snap.board) || (info && info.board);
    const panelTitle = (board && board.title) || "Mote";
    const headerChildren = buildEmbedHeader(panelTitle);
    const expandBtn = buildExpandButton(!embedUrl || preferNative);
    if (expandBtn) headerChildren.push(expandBtn);
    const body = renderEmbedBody(embedUrl && !preferNative && embedReady, fallbackReason, view);
    void externalUrl;
    return ui.col({ key: "swarm-panel-root", w: "full", h: "full", fill: "bg-base" }, [
      ui.row({ key: "swarm-panel-header", w: "full", px: 8, py: 6, gap: 6, align: "center", wrap: true }, headerChildren),
      ui.divider({ key: "swarm-panel-divider" }),
      body,
    ]);
  }

  function renderEmbedPanel(view) {
    try {
      return renderEmbedPanelInner(view);
    } catch (err) {
      const detail = err && err.message ? err.message : String(err);
      return ui.text("Mote failed to render: " + detail, { key: "sb-error", size: 12, color: "text-weak", wrap: true });
    }
  }

  contrib = ctx.AddPanel({
    id: "swarm-board",
    title: "Mote",
    width: 480,
    mobile: { title: "Mote", order: 50, kind: "tab", cached: true },
    enabled: () => sidebarShow(),
    onFocus: (props) => {
      const nextSid = sessionIdOf(props);
      if (nextSid) panelSessionId = nextSid;
      boostAnimation(5000);
      poll();
    },
    render(view, props) {
      syncPanelProps(view, props);
      if (preferNative) return renderBlobsPanel();
      return renderEmbedPanel(view);
    },
  });

  function applyGlobalWidth(props) {
    if (!props) return;
    if (!finiteDim(props.width)) return;
    globalW = props.width;
    blobState.globalW = globalW;
  }

  function applyGlobalHeight(props) {
    if (!props) return;
    if (!finiteDim(props.height)) return;
    globalH = props.height;
    blobState.globalH = globalH;
  }

  function syncGlobalViewport(view, props) {
    reducedMotion = !!(view && view.reducedMotion);
    panelState.reducedMotion = reducedMotion; blobState.reducedMotion = reducedMotion;
    applyGlobalWidth(props);
    applyGlobalHeight(props);
  }

  function buildGlobalHits(hitPoints) {
    return hitPoints.map((h) =>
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
                })
    );
  }

  try {
    if (typeof ctx.AddSlot === "function") {
      globalContrib = ctx.AddSlot({
        id: "swarm-blobs-overlay",
        at: "window.overlay",
        order: 5,
        render(view, props) {
          try {
            syncGlobalViewport(view, props);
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
            const hits = buildGlobalHits(built.hitPoints || []);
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

  poll();
  pollTimer = setInterval(poll, POLL_INTERVAL_MS);

  function boostAnimation(ms) {
    if (reducedMotion || paused) return;
    const now = Date.now();
    lastInteractionAt = now;
    boostUntil = Math.max(boostUntil, now + (ms || BOOST_DURATION_MS));
    scheduleAnimation();
  }

  function animationFrozen() {
    if (reducedMotion) return true;
    return !!paused;
  }

  function isBoostActive() {
    return Date.now() < boostUntil;
  }

  function activeBoardMode() {
    try {
      return blobModeFromSnapshot((info && info.snapshot) || null, Date.now());
    } catch {
      return "idle";
    }
  }

  function idlePanelRecent() {
    if (!panelActive) return false;
    return Date.now() - lastInteractionAt < IDLE_SLEEP_AFTER_MS;
  }

  function currentAnimDelay() {
    if (animationFrozen()) return 5000;
    if (isBoostActive()) return BOOST_ANIM_MS;
    if (activeBoardMode() === "working") return ACTIVE_ANIM_MS;
    if (idlePanelRecent()) return IDLE_ANIM_MS;
    return IDLE_SLEEP_MS;
  }

  function refreshAnimated() {
    try {
      if (contrib && typeof contrib.Refresh === "function") contrib.Refresh();
      // The window overlay is a full-window canvas: refresh it every other tick
      // (and every tick only while a boost is active) to cut per-frame GPU work.
      const wantGlobal = isBoostActive() || animTick % 2 === 0;
      if (wantGlobal && globalContrib && typeof globalContrib.Refresh === "function") globalContrib.Refresh();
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
