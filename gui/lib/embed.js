const ui = require("@opencode/ui");

const BOARD_PORT = 6199;

function createEmbed(S) {
  function clearColdStartTimer() {
    if (S.coldStartTimer) {
      clearTimeout(S.coldStartTimer);
      S.coldStartTimer = null;
    }
  }

  const DROPPED_QUERY_KEYS = new Set(["token", "embedded", "_r", "boardId"]);

  function isDroppedQueryKey(dk) {
    return DROPPED_QUERY_KEYS.has(dk);
  }

  function isFailedEmbedStatus(status) {
    return status === "error" || status === "unavailable";
  }

  function isClosedEmbedStatus(status) {
    return status === "closed";
  }

  function isReadyEmbedState(est) {
    if (!est || est.status !== "ready") return false;
    return !est.loading && isLoopbackBoardUrl(est.url);
  }

  function hasInfoUrl(info) {
    return !!(info && typeof info.url === "string" && info.url);
  }

  function infoPort(info) {
    if (!info) return BOARD_PORT;
    const port = Number(info.port);
    return Number.isFinite(port) && port > 0 ? port : BOARD_PORT;
  }

  function canCheckEmbedState(embedUrl) {
    if (!embedUrl || S.preferNative) return false;
    return !!(S.embedId && S.Embeds);
  }

  function embedsAvailable() {
    if (!S.Embeds || typeof S.Embeds.Available !== "function") return false;
    return S.Embeds.Available();
  }

  function canCreateEmbed() {
    if (S.embedId || S.creating) return false;
    return !S.embedError;
  }

  function isEngineUnsupported(engine) {
    if (!engine) return false;
    return engine.state === "missing" || engine.state === "unsupported";
  }

  function isLoopbackBoardUrl(u) {
    return typeof u === "string" && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(u);
  }

  function splitBaseUrl(base) {
    const hashIdx = base.indexOf("#");
    const hash = hashIdx >= 0 ? base.slice(hashIdx) : "";
    const withoutHash = hashIdx >= 0 ? base.slice(0, hashIdx) : base;
    const qIdx = withoutHash.indexOf("?");
    return {
      hash,
      pathPart: qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash,
      rawQuery: qIdx >= 0 ? withoutHash.slice(qIdx + 1) : "",
    };
  }

  function decodedQueryKey(part) {
    const eq = part.indexOf("=");
    const key = eq >= 0 ? part.slice(0, eq) : part;
    try {
      return decodeURIComponent(key.replace(/\+/g, " "));
    } catch {
      return key;
    }
  }

  function keptQueryParams(rawQuery) {
    const params = [];
    if (!rawQuery) return params;
    for (const part of rawQuery.split("&")) {
      if (!part) continue;
      const dk = decodedQueryKey(part);
      if (isDroppedQueryKey(dk)) continue;
      params.push(part);
    }
    return params;
  }

  function buildBoardUrl(base, embedded) {
    if (!base) return "";
    const { hash, pathPart, rawQuery } = splitBaseUrl(base);
    const params = keptQueryParams(rawQuery);
    if (embedded === true) params.push("embedded=1");
    if (S.reloadNonce > 0) params.push("_r=" + encodeURIComponent(String(S.reloadNonce)));
    return pathPart + (params.length ? "?" + params.join("&") : "") + hash;
  }

  function currentBoardUrl() {
    if (hasInfoUrl(S.info)) return S.info.url;
    return "http://127.0.0.1:" + infoPort(S.info) + "/";
  }

  function embedStateBlocksRetry(est) {
    if (!est) return true;
    if (isFailedEmbedStatus(est.status) || isClosedEmbedStatus(est.status)) return true;
    return isReadyEmbedState(est);
  }

  function retryColdStartEmbed(id) {
    S.coldStartRetried = true;
    if (!S.lastNavUrl) return;
    try {
      S.Embeds.Navigate(id, S.lastNavUrl);
    } catch {
      // ignore
    }
  }

  function watchdogStale(id) {
    if (S.disposed || S.embedId !== id) return true;
    return S.preferNative || !S.Embeds;
  }

  function onColdStartWatchdog(id) {
    S.coldStartTimer = null;
    if (watchdogStale(id)) return;
    try {
      const est = S.Embeds.State(id);
      if (embedStateBlocksRetry(est)) return;
      retryColdStartEmbed(id);
      S.notify();
    } catch {
      // ignore
    }
  }

  function scheduleColdStartWatchdog(id) {
    clearColdStartTimer();
    if (S.disposed || S.coldStartRetried) return;
    S.coldStartTimer = setTimeout(() => onColdStartWatchdog(id), 1800);
  }

  function addFontTokens(tokens) {
    if (!S.Theme || typeof S.Theme.Font !== "function") return;
    const sans = S.Theme.Font("sans");
    const mono = S.Theme.Font("mono");
    if (sans) tokens["--font-family"] = sans;
    if (mono) tokens["--editor-font-family"] = mono;
  }

  function buildThemeTokens(map) {
    const tokens = {};
    if (S.Theme && typeof S.Theme.Resolve === "function") {
      for (const [dest, src] of map) {
        const val = S.Theme.Resolve(src);
        if (val) tokens[dest] = val;
      }
    }
    addFontTokens(tokens);
    return tokens;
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
      const tokens = buildThemeTokens(map);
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
        if (isEngineUnsupported(engine)) {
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

  function applyEmbedState(resolvedId) {
    try {
      const st = S.Embeds.State(resolvedId);
      if (isReadyEmbedState(st)) {
        syncThemeToEmbed();
      } else if (st && isFailedEmbedStatus(st.status)) {
        S.embedError = st.error || "Embedded web engine is unavailable";
      } else if (st && isClosedEmbedStatus(st.status)) {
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
    applyEmbedState(resolvedId);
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
    if (!embedsAvailable()) {
      S.embedError = "Embedded web view is unavailable in this build.";
      return;
    }
    const engineErr = embedEngineError();
    if (engineErr) {
      S.embedError = engineErr;
      return;
    }
    if (canCreateEmbed()) {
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
        if (isReadyEmbedState(st)) {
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

  function closedEmbedViewState(est) {
    clearColdStartTimer();
    S.embedId = null;
    S.lastNavUrl = "";
    S.embedError = est.error || "Embedded web view closed.";
    return { embedReady: false, fallbackReason: S.embedError };
  }

  function embedViewStateFromState(est, fallbackReason) {
    if (!est) return { embedReady: false, fallbackReason };
    if (isFailedEmbedStatus(est.status)) {
      return { embedReady: false, fallbackReason: est.error || "Embedded web engine is unavailable" };
    }
    if (isClosedEmbedStatus(est.status)) return closedEmbedViewState(est);
    return { embedReady: true, fallbackReason: null };
  }

  function computeEmbedViewState(embedUrl) {
    let fallbackReason = S.embedError;
    if (canCheckEmbedState(embedUrl)) {
      try {
        const est = S.Embeds.State(S.embedId);
        return embedViewStateFromState(est, fallbackReason);
      } catch {
        return { embedReady: false, fallbackReason };
      }
    }
    if (embedUrl && !S.preferNative && S.creating && !fallbackReason) {
      fallbackReason = "Starting embedded Mote view...";
    }
    return { embedReady: false, fallbackReason };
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
