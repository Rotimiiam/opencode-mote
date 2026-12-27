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

  function statTile(key, label, value) {
    return ui.col({ key, gap: 2, pad: 8, fill: "surface-1", border: "border-weak", radius: 6, grow: 1 }, [
      ui.text(label.toUpperCase(), { key: key + "-label", size: 10, color: "text-weak" }),
      ui.text(String(value), { key: key + "-value", size: 16, weight: "semibold", color: "text-strong" }),
    ]);
  }

  function renderBoard() {
    const snap = info && info.snapshot;
    const board = (snap && snap.board) || (info && info.board);
    const title = (board && board.title) || "Swarm Board";
    const children = [
      ui.row({ key: "sb-head", gap: 8, align: "center" }, [
        ui.text(title, { key: "sb-title", size: 13, weight: "semibold", color: "text-strong", grow: 1 }),
        ui.text(board && board.status ? String(board.status) : "", {
          key: "sb-status",
          size: 11,
          color: "text-weak",
        }),
      ]),
    ];

    if (!info) {
      children.push(
        ui.row({ key: "sb-loading", gap: 8, align: "center" }, [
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
        ui.text("No active swarm board yet. Run /swarm-board in chat to start one.", {
          key: "sb-empty",
          size: 12,
          color: "text-weak",
          wrap: true,
        }),
      );
    } else {
      const members = Array.isArray(snap.members) ? snap.members : [];
      const posts = Array.isArray(snap.posts) ? snap.posts : [];
      const tasks = Array.isArray(snap.tasks) ? snap.tasks : [];
      const claims = Array.isArray(snap.claims) ? snap.claims : [];
      const doneTasks = tasks.filter((t) => t.status === "done").length;
      children.push(
        ui.row({ key: "sb-stats", gap: 8 }, [
          statTile("sb-stat-members", "Members", members.filter((m) => m.state !== "killed").length),
          statTile("sb-stat-posts", "Posts", posts.length),
          statTile("sb-stat-tasks", "Tasks", doneTasks + "/" + tasks.length),
          statTile("sb-stat-claims", "Claims", claims.length),
        ]),
      );
      if (board && board.objective) {
        children.push(
          ui.text(String(board.objective), { key: "sb-objective", size: 12, color: "text-weak", wrap: true }),
        );
      }
      if (members.length > 0) {
        children.push(
          ui.col({ key: "sb-members", gap: 4 }, [
            ui.text("Members", { key: "sb-members-title", size: 12, weight: "semibold", color: "text-strong" }),
            ...members.map((m) =>
              ui.text(
                m.name + "  ·  " + (m.role || "worker") + "  ·  " + (m.state || "") + (m.modelId ? "  ·  " + m.modelId : ""),
                { key: "sb-member-" + m.name, size: 12, color: "text-weak", wrap: true },
              ),
            ),
          ]),
        );
      }
      if (tasks.length > 0) {
        children.push(
          ui.col({ key: "sb-tasks", gap: 4 }, [
            ui.text("Tasks", { key: "sb-tasks-title", size: 12, weight: "semibold", color: "text-strong" }),
            ...tasks.map((t) =>
              ui.text(
                "#" + t.seq + "  " + (t.label || "") + "  ·  " + (t.assigneeName || "-") + "  ·  " + (t.status || ""),
                { key: "sb-task-" + t.seq, size: 12, color: "text-weak", wrap: true },
              ),
            ),
          ]),
        );
      }
      if (posts.length > 0) {
        children.push(
          ui.col({ key: "sb-posts", gap: 6 }, [
            ui.text("Recent posts", { key: "sb-posts-title", size: 12, weight: "semibold", color: "text-strong" }),
            ...posts
              .slice(-8)
              .reverse()
              .map((p) =>
                ui.text(
                  "#" + p.boardSeq + " @" + p.authorName + ": " + String(p.body || "").slice(0, 160),
                  { key: "sb-post-" + p.boardSeq, size: 12, color: "text-weak", wrap: true },
                ),
              ),
          ]),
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
    children.push(ui.row({ key: "sb-actions", gap: 6, align: "center" }, actions));

    return ui.col(
      { key: "swarm-board-native", w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12 },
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
