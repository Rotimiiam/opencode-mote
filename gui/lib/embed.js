const ui = require("@opencode/ui");

const BOARD_PORT = 6199;

function createEmbed(S) {
  function clearColdStartTimer() {
    if (S.coldStartTimer) {
      clearTimeout(S.coldStartTimer);
      S.coldStartTimer = null;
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
    if (S.reloadNonce > 0) params.push("_r=" + encodeURIComponent(String(S.reloadNonce)));
    return pathPart + (params.length ? "?" + params.join("&") : "") + hash;
  }

  function currentBoardUrl() {
    if (S.info && typeof S.info.url === "string" && S.info.url) return S.info.url;
    const port = S.info && Number.isFinite(Number(S.info.port)) && Number(S.info.port) > 0 ? Number(S.info.port) : BOARD_PORT;
    return "http://127.0.0.1:" + port + "/";
  }

  function scheduleColdStartWatchdog(id) {
    clearColdStartTimer();
    if (S.disposed || S.coldStartRetried) return;
    S.coldStartTimer = setTimeout(() => {
      S.coldStartTimer = null;
      if (S.disposed || S.embedId !== id || S.preferNative || !S.Embeds) return;
      try {
        const est = S.Embeds.State(id);
        if (!est || est.status === "error" || est.status === "unavailable" || est.status === "closed") return;
        if (est.status === "ready" && !est.loading && isLoopbackBoardUrl(est.url)) return;
        S.coldStartRetried = true;
        if (S.lastNavUrl) {
          try {
            S.Embeds.Navigate(id, S.lastNavUrl);
          } catch {
            // ignore
          }
        }
        S.notify();
      } catch {
        // ignore
      }
    }, 1800);
  }

  function syncThemeToEmbed() {
    if (!S.embedId || !S.Embeds) return;
    try {
      const mode = S.Theme && typeof S.Theme.IsDark === "function" && S.Theme.IsDark() ? "dark" : "dark";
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
      if (S.Theme && typeof S.Theme.Resolve === "function") {
        for (const [dest, src] of map) {
          const val = S.Theme.Resolve(src);
          if (val) tokens[dest] = val;
        }
      }
      if (S.Theme && typeof S.Theme.Font === "function") {
        const sans = S.Theme.Font("sans");
        const mono = S.Theme.Font("mono");
        if (sans) tokens["--font-family"] = sans;
        if (mono) tokens["--editor-font-family"] = mono;
      }
      if (typeof S.Embeds.PostMessage === "function") {
        S.Embeds.PostMessage(S.embedId, { type: "colony:theme", mode, tokens });
      }
    } catch {
      // ignore
    }
  }

  function resetEmbed() {
    S.createGen += 1;
    clearColdStartTimer();
    S.coldStartRetried = false;
    if (S.embedId && S.Embeds) {
      try {
        S.Embeds.Close(S.embedId);
      } catch {
        // ignore
      }
    }
    S.embedId = null;
    S.creating = false;
    S.lastNavUrl = "";
    S.embedError = null;
    S.reloadNonce += 1;
    S.notify();
  }

  function embedEngineError() {
    if (S.Browser && typeof S.Browser.Engine === "function") {
      try {
        const engine = S.Browser.Engine();
        if (engine && (engine.state === "missing" || engine.state === "unsupported")) {
          return engine.message || "Embedded web engine is " + engine.state + ".";
        }
      } catch {
        // proceed
      }
    }
    return null;
  }

  function prepareEmbedCreate(targetUrl) {
    if (S.Browser && typeof S.Browser.Prepare === "function") {
      try {
        S.Browser.Prepare(15);
      } catch {
        // ignore
      }
    }
    const sideW = S.Layout && typeof S.Layout.SideWidth === "function" ? Number(S.Layout.SideWidth()) : 480;
    S.creating = true;
    S.embedError = null;
    S.lastNavUrl = targetUrl;
    return { width: Number.isFinite(sideW) && sideW >= 320 ? Math.round(sideW) : 480, gen: ++S.createGen };
  }

  function onEmbedCreated(id, targetUrl, gen) {
    const resolvedId = typeof id === "string" ? id : id && typeof id === "object" && typeof (/** @type {any} */ (id).id) === "string" ? /** @type {any} */ (id).id : "";
    if (S.disposed || gen !== S.createGen) {
      if (resolvedId && S.Embeds) {
        try {
          S.Embeds.Close(resolvedId);
        } catch {
          // ignore
        }
      }
      return;
    }
    S.creating = false;
    if (!resolvedId) {
      S.notify();
      return;
    }
    S.embedId = resolvedId;
    S.lastNavUrl = targetUrl;
    S.embedError = null;
    S.coldStartRetried = false;
    try {
      const st = S.Embeds.State(resolvedId);
      if (st && st.status === "ready" && !st.loading && isLoopbackBoardUrl(st.url)) {
        syncThemeToEmbed();
      } else if (st && (st.status === "error" || st.status === "unavailable")) {
        S.embedError = st.error || "Embedded web engine is unavailable";
      } else if (st && st.status === "closed") {
        clearColdStartTimer();
        S.embedId = null;
        S.lastNavUrl = "";
        S.embedError = st.error || "Embedded web view closed.";
      } else {
        scheduleColdStartWatchdog(resolvedId);
      }
    } catch {
      scheduleColdStartWatchdog(resolvedId);
    }
    S.notify();
  }

  function onEmbedCreateError(err, gen) {
    if (S.disposed || gen !== S.createGen) return;
    S.creating = false;
    S.embedError = err instanceof Error ? err.message : String(err || "Failed to create embed");
    S.notify();
  }

  function navigateEmbed(targetUrl) {
    if (!S.embedId || targetUrl === S.lastNavUrl) return;
    S.lastNavUrl = targetUrl;
    try {
      S.Embeds.Navigate(S.embedId, targetUrl);
    } catch (err) {
      S.embedError = err instanceof Error ? err.message : String(err || "Navigation failed");
    }
  }

  function ensureEmbed(targetUrl) {
    if (!targetUrl || S.disposed) return;
    if (!S.Embeds || typeof S.Embeds.Available !== "function" || !S.Embeds.Available()) {
      S.embedError = "Embedded web view is unavailable in this build.";
      return;
    }
    const engineErr = embedEngineError();
    if (engineErr) {
      S.embedError = engineErr;
      return;
    }
    if (!S.embedId && !S.creating && !S.embedError) {
      const { width, gen } = prepareEmbedCreate(targetUrl);
      S.Embeds.CreateAsync({ url: targetUrl, title: "Mote", width, height: 640, backgroundColor: "bg-base" }).then(
        (id) => onEmbedCreated(id, targetUrl, gen),
        (err) => onEmbedCreateError(err, gen),
      );
      return;
    }
    navigateEmbed(targetUrl);
  }

  if (S.Theme && S.Theme.Changed && typeof S.Theme.Changed.Connect === "function") {
    S.Theme.Changed.Connect(() => syncThemeToEmbed());
  }

  if (S.Embeds && S.Embeds.Changed && typeof S.Embeds.Changed.Connect === "function") {
    S.Embeds.Changed.Connect((id) => {
      if (id !== S.embedId) return;
      try {
        const st = S.Embeds.State(id);
        if (st && st.status === "ready" && !st.loading && isLoopbackBoardUrl(st.url)) {
          clearColdStartTimer();
          S.embedError = null;
          syncThemeToEmbed();
        }
        if (st && (st.status === "error" || st.status === "unavailable")) {
          clearColdStartTimer();
          S.embedError = st.error || "Embedded web engine is unavailable";
        }
        if (st && st.status === "closed") {
          clearColdStartTimer();
          S.embedId = null;
          S.lastNavUrl = "";
          S.embedError = st.error || "Embedded web view closed.";
        }
      } catch {
        // ignore
      }
      S.notify();
    });
  }

  function computeEmbedViewState(embedUrl) {
    let embedReady = false;
    let fallbackReason = S.embedError;
    if (embedUrl && !S.preferNative && S.embedId && S.Embeds) {
      try {
        const est = S.Embeds.State(S.embedId);
        if (est && est.status !== "error" && est.status !== "unavailable" && est.status !== "closed") {
          embedReady = true;
          fallbackReason = null;
        } else if (est && (est.status === "error" || est.status === "unavailable")) {
          fallbackReason = est.error || "Embedded web engine is unavailable";
        } else if (est && est.status === "closed") {
          clearColdStartTimer();
          S.embedId = null;
          S.lastNavUrl = "";
          S.embedError = est.error || "Embedded web view closed.";
          fallbackReason = S.embedError;
        }
      } catch {
        embedReady = false;
      }
    } else if (embedUrl && !S.preferNative && S.creating && !fallbackReason) {
      fallbackReason = "Starting embedded Mote view...";
    }
    return { embedReady, fallbackReason };
  }

  function renderFallback(view, reason) {
    const native = S.renderBoard();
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
              S.preferNative = false;
              resetEmbed();
            },
          }),
        ]),
      ]),
      native,
    ]);
  }

  return { clearColdStartTimer, buildBoardUrl, currentBoardUrl, ensureEmbed, resetEmbed, computeEmbedViewState, renderFallback };
}

module.exports = { createEmbed };
