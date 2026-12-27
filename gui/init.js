// @ts-check
"use strict";

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const BOARD_PORT = 6199;
const BOARD_URL = "http://127.0.0.1:" + BOARD_PORT + "/?embedded=1";

module.exports = plugin.defineWindow((ctx) => {
  let Embeds = null;
  let Layout = null;
  let System = null;
  let Store = null;
  try {
    Embeds = ctx.GetService("Embeds");
  } catch {
    Embeds = null;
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

  let embedId = null;
  let creating = false;
  let embedError = null;

  function ensureEmbed() {
    if (embedId || creating) return;
    if (!Embeds || typeof Embeds.CreateAsync !== "function") return;
    if (typeof Embeds.Available === "function" && !Embeds.Available()) {
      embedError = "Embedded web view is unavailable.";
      return;
    }
    creating = true;
    const sideW =
      Layout && typeof Layout.SideWidth === "function" ? Number(Layout.SideWidth()) : 480;
    const width = Number.isFinite(sideW) && sideW >= 320 ? Math.round(sideW) : 480;
    Embeds.CreateAsync({
      url: BOARD_URL,
      title: "Swarm Board",
      width,
      height: 640,
      backgroundColor: "bg-base",
    }).then(
      (id) => {
        creating = false;
        const resolved =
          typeof id === "string"
            ? id
            : id && typeof id === "object" && typeof id.id === "string"
              ? id.id
              : "";
        if (resolved) {
          embedId = resolved;
          embedError = null;
        }
      },
      (err) => {
        creating = false;
        embedError = err && err.message ? String(err.message) : String(err);
      },
    );
  }

  try {
    ctx.Disposing.Connect(() => {
      if (embedId && Embeds && typeof Embeds.Close === "function") {
        try {
          Embeds.Close(embedId);
        } catch {
          // Ignore close errors on dispose
        }
      }
      embedId = null;
    });
  } catch {
    // Disposing signal optional
  }

  const contrib = ctx.AddPanel({
    id: "swarm-board",
    title: "Swarm Board",
    width: 480,
    mobile: { title: "Swarm Board", order: 50, kind: "tab", cached: true },
    enabled: () => sidebarShow(),
    render() {
      if (embedId) {
        try {
          return ui.embed({ key: "swarm-board-embed", embed: embedId, w: "full", grow: 1 });
        } catch {
          // fall through to native renderer
        }
      }
      ensureEmbed();
      const children = [
        ui.text("Swarm Board", { key: "sb-title", size: 14, weight: "semibold" }),
        ui.text(
          embedError ||
            "Loading embedded board... Start one with /swarm-board in chat.",
          { key: "sb-hint", size: 12, color: "text-weak", wrap: true },
        ),
      ];
      if (System && typeof System.OpenExternal === "function") {
        children.push(
          ui.button({
            key: "sb-open",
            text: "Open Board in Browser",
            size: "small",
            variant: "outline",
            onPress: () => {
              try {
                System.OpenExternal(BOARD_URL);
              } catch {
                // Ignore
              }
            },
          }),
        );
      }
      return ui.col({ key: "swarm-board-native", w: "full", grow: 1, pad: 12, gap: 10 }, children);
    },
  });

  return contrib;
});
