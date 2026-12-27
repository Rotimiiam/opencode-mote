// @ts-check
"use strict";

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const BOARD_PORT = 6199;
const GUI_INFO_URL = "http://127.0.0.1:" + BOARD_PORT + "/api/gui-info";
const BOARD_EMBED_URL = "http://127.0.0.1:" + BOARD_PORT + "/?embedded=1";
const POLL_INTERVAL_MS = 2000;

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
  let disposed = false;
  let contrib = null;

  async function poll() {
    if (disposed) return;
    let ok = false;
    // Primary: server RPC to the plugin (Psychoscript has no fetch global).
    try {
      if (Server && typeof Server.RpcAsync === "function") {
        const res = await Server.RpcAsync("local.opencode-swarm-board", "getSnapshot", {}, {});
        const out = (res && (res.json ?? res.output)) ?? res;
        const snap = out && out.snapshot ? out.snapshot : out;
        if (snap && typeof snap === "object") {
          info = { snapshot: snap, board: snap.board ?? null, url: snap.boardUrl || null };
          infoError = null;
          ok = true;
        }
      }
    } catch {
      // fall through to fetch fallback
    }
    if (!ok) {
      try {
        const res = await fetch(GUI_INFO_URL);
        if (!res.ok) throw new Error("HTTP " + res.status);
        info = await res.json();
        infoError = null;
        ok = true;
      } catch (err) {
        infoError = err && err.message ? String(err.message) : String(err);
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

  // Warm-beehive visual language: honeytone washes over theme surfaces,
  // semantic status/kind shown through text color rather than pill chrome.
  const C = {
    honey: "#C99A45",
    honeyBright: "#E3B564",
    line: "#D7A14426",
    card: "#D7A1440D",
    cardLine: "#D7A1441F",
    ok: "#A9B98B",
    err: "#CF7C62",
    muted: "#8F8070",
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
    } else if (!snap || snap.empty) {
      children.push(
        ui.col({ key: "sb-empty", gap: 4, mt: 8 }, [
          ui.text("No active board", { key: "sb-empty-title", size: 13, weight: 650, color: "text-strong" }),
          ui.text("Run /swarm-board in chat to start one. The panel fills in as the swarm begins working.", {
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
      children.push(
        ui.row({ key: "sb-stats", gap: 6 }, [
          statTile("sb-stat-members", "Members", members.filter((m) => m.state !== "killed").length),
          statTile("sb-stat-posts", "Posts", posts.length),
          statTile("sb-stat-tasks", "Tasks", doneTasks + "/" + tasks.length),
          statTile("sb-stat-claims", "Claims", claims.length),
        ]),
      );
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

  contrib = ctx.AddPanel({
    id: "swarm-board",
    title: "Swarm Board",
    width: 480,
    mobile: { title: "Swarm Board", order: 50, kind: "tab", cached: true },
    enabled: () => sidebarShow(),
    onFocus: () => {
      poll();
    },
    render() {
      try {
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

  try {
    ctx.Disposing.Connect(() => {
      disposed = true;
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
    });
  } catch {
    // Disposing signal optional
  }

  return contrib;
});
