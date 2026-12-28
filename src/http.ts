import * as http from "node:http";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { BoardStore } from "./store.js";
import type { Board, BoardPost, BoardTask, Member } from "./types.js";

const ASSET_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "assets", "colony_board");
// Host-token preloader for the copied Colony board page (dark by default).
const PRELOAD_JS = `(() => {
  const root = document.documentElement;
  const applyDark = () => {
    root.dataset.theme = 'dark';
    root.style.colorScheme = 'dark';
    root.style.setProperty('--background', '#141413');
    root.style.setProperty('--foreground', '#ededec');
    root.style.setProperty('--secondary-foreground', '#b5b4b0');
    root.style.setProperty('--card', '#1d1d1c');
    root.style.setProperty('--secondary', '#262625');
    root.style.setProperty('--muted', '#1a1a19');
    root.style.setProperty('--border', '#2f2f2d');
    root.style.setProperty('--card-border', '#2f2f2d');
    root.style.setProperty('--primary', '#4a90e2');
    root.style.setProperty('--muted-foreground', '#8a8984');
    root.style.setProperty('--sw-success', '#2cc28c');
    root.style.setProperty('--sw-warning', '#f0b429');
    root.style.setProperty('--sw-error', '#e05252');
  };
  applyDark();
  const applyThemeMode = (mode) => {
    if (mode !== 'light' && mode !== 'dark') return;
    root.dataset.theme = mode;
    root.style.colorScheme = mode;
  };
  const isThemeTokenKey = (k) => typeof k === 'string' && k.startsWith('--');
  const isThemeTokenValue = (v) => typeof v === 'string' && v.trim() !== '';
  const applyThemeToken = (k, v) => {
    if (!isThemeTokenKey(k)) return;
    if (!isThemeTokenValue(v)) return;
    root.style.setProperty(k, v.trim());
  };
  const applyThemeTokens = (tokens) => {
    if (!tokens || typeof tokens !== 'object') return;
    for (const [k, v] of Object.entries(tokens)) applyThemeToken(k, v);
  };
  const applyThemeMessage = (data) => {
    if (!data) return;
    if (data.type !== 'colony:theme') return;
    applyThemeMode(data.mode);
    applyThemeTokens(data.tokens);
  };
  window.addEventListener('opencode:message', (event) => {
    applyThemeMessage(event && event.detail);
  });
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent && event.source !== window.opener) return;
    applyThemeMessage(event && event.data);
  });
})();`;

const ASSET_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
};

const COOKIE_NAME = "swarm_board_token";

const CSP_HEADER =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src blob:; frame-src 'none'; child-src 'none'";
const NO_STORE_HEADERS: Record<string, string> = { "Cache-Control": "no-store" };

export interface HttpResolveResult {
  store: BoardStore;
  activeBoardId: string | null;
}

function isLoopbackHost(host: string): boolean {
  return host.startsWith("127.0.0.1:") || host.startsWith("localhost:");
}

function serverPort(srv: http.Server): number | null {
  const addr = srv.address();
  if (!addr || typeof addr !== "object") return null;
  return addr.port;
}

function sendPlain(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "Content-Type": "text/plain" });
  res.end(body);
}

function sendJson(res: http.ServerResponse, payload: unknown, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(200, { "Content-Type": "application/json", ...extraHeaders });
  res.end(JSON.stringify(payload));
}

function pickSessionParam(url: URL): string | null {
  const sessionId = url.searchParams.get("sessionID");
  if (sessionId) return sessionId;
  return url.searchParams.get("sessionId") || null;
}

function pickGuiInfoBoard(target: HttpResolveResult, reqBoardId: string | null, reqSid: string | null): Board | null {
  if (reqBoardId) return target.store.getBoard(reqBoardId);
  if (target.activeBoardId) return target.store.getBoard(target.activeBoardId);
  if (reqSid) return null;
  return target.store.getLatestBoard();
}

function pickSnapshotBoardId(
  target: HttpResolveResult,
  reqBoardId: string | null,
  reqSid: string | null,
): string | null {
  if (reqBoardId) return reqBoardId;
  if (target.activeBoardId) return target.activeBoardId;
  if (reqSid) return null;
  return target.store.getLatestBoard()?.id ?? null;
}

function pickColonyBoardId(target: HttpResolveResult, reqBoardId: string | null): string {
  if (reqBoardId) return reqBoardId;
  if (target.activeBoardId) return target.activeBoardId;
  return target.store.getLatestBoard()?.id || "";
}

function resolveColonyBoard(target: HttpResolveResult, reqBoardId: string | null): Board | null {
  const boardId = pickColonyBoardId(target, reqBoardId);
  if (boardId) return target.store.getBoard(boardId);
  return target.store.getLatestBoard();
}

function staticRelFor(pathname: string): string {
  if (pathname === "/") return "index.html";
  if (pathname === "/index.html") return "index.html";
  return pathname.replace(/^\/+/, "");
}

function staticAssetPath(pathname: string): string | null {
  const staticRel = staticRelFor(pathname);
  if (!/^[A-Za-z0-9._-]+$/.test(staticRel)) return null;
  if (!ASSET_MIME[path.extname(staticRel)]) return null;
  return staticRel;
}

export class HttpBoardServer {
  private server: http.Server | null = null;
  private token: string;
  private port = 0;
  private store: BoardStore;
  private getActiveBoardId: () => string | null;
  private resolveRuntime?: (opts?: { boardId?: string | null; sessionID?: string | null }) => HttpResolveResult;

  constructor(
    store: BoardStore,
    getActiveBoardId: () => string | null,
    resolveRuntime?: (opts?: { boardId?: string | null; sessionID?: string | null }) => HttpResolveResult,
  ) {
    this.store = store;
    this.getActiveBoardId = getActiveBoardId;
    this.resolveRuntime = resolveRuntime;
    this.token = crypto.randomBytes(24).toString("hex");
  }

  private pickTarget(opts?: { boardId?: string | null; sessionID?: string | null }): HttpResolveResult {
    if (this.resolveRuntime) {
      try {
        return this.resolveRuntime(opts);
      } catch {
        // fall through to bound store
      }
    }
    return { store: this.store, activeBoardId: this.getActiveBoardId() };
  }

  async start(preferredPort = 0): Promise<string> {
    if (this.server) return this.getUrl();

    try {
      await this.listenOn(preferredPort);
    } catch (err: any) {
      if (preferredPort === 0) throw err;
      if (err?.code !== "EADDRINUSE") throw err;
      await this.listenOn(0);
    }
    return this.getUrl();
  }

  private listenOn(port: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const srv = http.createServer((req, res) => this.handleRequest(req, res));
      srv.once("error", reject);
      srv.listen(port, "127.0.0.1", () => this.onListening(srv, resolve));
    });
  }

  private onListening(srv: http.Server, resolve: () => void): void {
    srv.removeAllListeners("error");
    this.server = srv;
    const boundPort = serverPort(srv);
    if (boundPort !== null) this.port = boundPort;
    resolve();
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  getUrl(): string {
    return `http://127.0.0.1:${this.port}/?token=${this.token}`;
  }

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  private isAuthorized(req: http.IncomingMessage, url: URL): boolean {
    if (this.hasValidQueryToken(url)) return true;
    const cookieHeader = req.headers.cookie || "";
    return cookieHeader.split(";").some((part) => this.isTokenCookie(part));
  }

  private isTokenCookie(part: string): boolean {
    const [key, value] = part.trim().split("=");
    if (key !== COOKIE_NAME) return false;
    if (!value) return false;
    return this.timingSafeEqual(value, this.token);
  }

  private timingSafeEqual(a: string, b: string): boolean {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const host = req.headers.host || "";
    if (!isLoopbackHost(host)) {
      sendPlain(res, 403, "Forbidden host");
      return;
    }

    const url = new URL(req.url || "/", `http://${host}`);

    // Liveness and GUI discovery endpoints (loopback bind only, no auth).
    if (this.handlePublicRoute(res, url)) return;

    // Cookie exchange and authorization gate.
    if (this.handleAuthGate(req, res, url)) return;

    res.setHeader("Content-Security-Policy", CSP_HEADER);
    this.handleAuthorizedRoute(res, url);
  }

  private handlePublicRoute(res: http.ServerResponse, url: URL): boolean {
    if (url.pathname === "/api/health") {
      this.handleHealth(res);
      return true;
    }
    if (url.pathname === "/api/gui-info") {
      this.handleGuiInfo(res, url);
      return true;
    }
    return false;
  }

  private handleHealth(res: http.ServerResponse): void {
    sendJson(res, { ok: true, port: this.port });
  }

  /** GUI discovery endpoint (loopback bind only): panel learns port/token/board here. */
  private handleGuiInfo(res: http.ServerResponse, url: URL): void {
    const reqSid = pickSessionParam(url);
    const reqBoardId = url.searchParams.get("boardId") || null;
    const target = this.pickTarget({ sessionID: reqSid, boardId: reqBoardId });
    const latest = pickGuiInfoBoard(target, reqBoardId, reqSid);
    const snapshot = latest ? target.store.getSnapshot(latest.id, 50) : null;
    sendJson(res, {
      ok: true,
      port: this.port,
      url: this.getUrl(),
      board: latest ? { id: latest.id, title: latest.title, status: latest.status } : null,
      snapshot: snapshot ?? { empty: true },
    });
  }

  /** Embedded sidebar (`?embedded=1`) and `?token=` both exchange for the auth cookie.
   *  Anything still unauthorized gets a 401. Returns true when the response is done. */
  private handleAuthGate(req: http.IncomingMessage, res: http.ServerResponse, url: URL): boolean {
    if (url.searchParams.get("embedded") === "1") {
      this.sendCookieRedirect(res, url);
      return true;
    }
    if (this.hasValidQueryToken(url)) {
      this.sendCookieRedirect(res, url);
      return true;
    }
    if (this.isAuthorized(req, url)) return false;
    sendPlain(res, 401, "Unauthorized. Open the URL with ?token= from swarm_status.");
    return true;
  }

  private hasValidQueryToken(url: URL): boolean {
    const queryToken = url.searchParams.get("token");
    if (!queryToken) return false;
    return this.timingSafeEqual(queryToken, this.token);
  }

  private sendCookieRedirect(res: http.ServerResponse, url: URL): void {
    res.writeHead(302, {
      Location: url.pathname || "/",
      "Set-Cookie": `${COOKIE_NAME}=${this.token}; HttpOnly; SameSite=Strict; Path=/`,
    });
    res.end();
  }

  private handleAuthorizedRoute(res: http.ServerResponse, url: URL): void {
    if (this.handleApiRoute(res, url)) return;
    if (url.pathname === "/preload.js") {
      this.sendPreload(res);
      return;
    }
    if (this.tryServeStatic(res, url)) return;
    sendPlain(res, 404, "Not found");
  }

  private handleApiRoute(res: http.ServerResponse, url: URL): boolean {
    if (url.pathname === "/api/snapshot") {
      this.handleSnapshot(res, url);
      return true;
    }
    if (url.pathname === "/api/colony") {
      this.handleColony(res, url);
      return true;
    }
    if (url.pathname === "/api/colony/raw") {
      this.handleColonyRaw(res, url);
      return true;
    }
    if (url.pathname === "/api/colony/messages") {
      this.handleColonyMessages(res);
      return true;
    }
    return false;
  }

  private handleSnapshot(res: http.ServerResponse, url: URL): void {
    const reqBoardId = url.searchParams.get("boardId") || null;
    const reqSid = pickSessionParam(url);
    const target = this.pickTarget({ boardId: reqBoardId, sessionID: reqSid });
    const boardId = pickSnapshotBoardId(target, reqBoardId, reqSid);
    if (!boardId) {
      sendJson(res, { empty: true });
      return;
    }
    const snapshot = target.store.getSnapshot(boardId, 200);
    sendJson(res, snapshot ?? { empty: true });
  }

  /** Colony-compatible adapter API used by the copied Colony board assets. */
  private handleColony(res: http.ServerResponse, url: URL): void {
    const reqBoardId = url.searchParams.get("colonyId") || null;
    const target = this.pickTarget({ boardId: reqBoardId });
    const board = resolveColonyBoard(target, reqBoardId);
    if (!board) {
      sendJson(res, { colony: null });
      return;
    }
    const payload = buildColonyPayload(target.store, board.id, url.searchParams.get("conversationId") || "");
    const etag = crypto.createHash("sha1").update(JSON.stringify(payload)).digest("hex").slice(0, 12);
    const etagParam = url.searchParams.get("etag");
    if (etagParam && etagParam === etag) {
      sendJson(res, { colony: board.id, unchanged: true, etag, member: null }, NO_STORE_HEADERS);
      return;
    }
    sendJson(res, { ...payload, etag }, NO_STORE_HEADERS);
  }

  private handleColonyRaw(res: http.ServerResponse, url: URL): void {
    const reqBoardId = url.searchParams.get("colonyId") || null;
    const target = this.pickTarget({ boardId: reqBoardId });
    const boardId = pickColonyBoardId(target, reqBoardId);
    sendJson(res, { colony: boardId || null, raw: { board: "", members: "", view: "" } }, NO_STORE_HEADERS);
  }

  private handleColonyMessages(res: http.ServerResponse): void {
    sendJson(res, { messages: [], hasMore: false }, NO_STORE_HEADERS);
  }

  private sendPreload(res: http.ServerResponse): void {
    res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
    res.end(PRELOAD_JS);
  }

  /** Static Colony board assets (copied verbatim into assets/colony_board). */
  private tryServeStatic(res: http.ServerResponse, url: URL): boolean {
    const staticRel = staticAssetPath(url.pathname);
    if (!staticRel) return false;
    const fp = path.join(ASSET_DIR, staticRel);
    if (!fs.existsSync(fp)) return false;
    res.writeHead(200, {
      "Content-Type": ASSET_MIME[path.extname(staticRel)],
      "Cache-Control": "no-store",
    });
    res.end(fs.readFileSync(fp));
    return true;
  }
}

function countPostsByAuthor(posts: BoardPost[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of posts) counts.set(p.authorName, (counts.get(p.authorName) || 0) + 1);
  return counts;
}

function headOfPosts(posts: BoardPost[]): number {
  let head = 0;
  for (const p of posts) if (p.boardSeq > head) head = p.boardSeq;
  return head;
}

function colonyModelLabel(member: Member): string | null {
  if (!member.modelId) return null;
  if (!member.modelProvider) return member.modelId;
  return member.modelProvider + "/" + member.modelId;
}

function buildColonyMember(
  member: Member,
  postCounts: Map<string, number>,
  tasks: BoardTask[],
): Record<string, unknown> {
  return {
    id: member.id,
    name: member.name,
    role: member.role,
    addedBy: "coordinator",
    status: member.state,
    state: member.state,
    killed: member.state === "killed",
    conversation_id: member.sessionId,
    local: true,
    pausedQuota: false,
    lastError: member.lastError,
    model: colonyModelLabel(member),
    variant: null,
    workspaceMode: member.workspaceMode,
    workspace_mode: member.workspaceMode,
    workspaceDir: member.workspaceDir,
    workspace: member.workspaceDir,
    channels: [],
    wakeMode: "mention",
    steps: 0,
    posts: postCounts.get(member.name) || 0,
    activity: member.activity,
    activityKind: null,
    wait_since: null,
    brief: member.brief,
    assignedTasks: tasks.filter((t) => t.assigneeName === member.name).map((t) => t.label),
    unread: 0,
    lastReadSeq: member.lastReadSeq,
    last_read_seq: member.lastReadSeq,
    lastPostSeq: member.lastPostSeq,
  };
}

function colonyMessageChannel(channel: string | undefined): string {
  const ch = String(channel || "main").replace(/^#/, "");
  if (ch === "general" || ch === "") return "main";
  return ch;
}

function buildColonyMessage(post: BoardPost): Record<string, unknown> {
  const ts = post.createdAt || Date.now();
  const channelMentions = Array.isArray(post.channelMentions) ? post.channelMentions : [];
  return {
    seq: post.boardSeq,
    channel: colonyMessageChannel(post.channel),
    agent: post.authorName,
    author: post.authorName,
    mentions: Array.isArray(post.mentions) ? post.mentions : [],
    via_channel: [],
    channelMentions,
    channel_mentions: channelMentions,
    all: !!post.isAll,
    isAll: !!post.isAll,
    control: null,
    text: post.body || "",
    ts,
    time: new Date(ts).toISOString(),
  };
}

/** Build a Colony-board snapshot payload from our swarm board store. */
function buildColonyPayload(store: BoardStore, boardId: string, conversationId: string): Record<string, unknown> {
  const snap = store.getSnapshot(boardId, 500);
  if (!snap) return { colony: null } as Record<string, unknown>;
  const board = snap.board;
  const members = snap.members || [];
  const posts = snap.posts || [];
  const tasks = snap.tasks || [];
  const postCounts = countPostsByAuthor(posts);

  const edges = (snap.graph || []).map((e) => ({
    from: e.from,
    to: e.to,
    count: e.count,
    viaAll: false,
  }));

  const colonyTasks = tasks.map((t) => ({
    id: t.id,
    seq: t.seq,
    label: t.label,
    title: t.label,
    status: t.status,
    assignee: t.assigneeName,
    assigneeName: t.assigneeName,
  }));

  return {
    conversationId,
    member: null,
    colony: board.id,
    id: board.id,
    title: board.title,
    objective: board.objective,
    status: board.status || "running",
    head: headOfPosts(posts),
    hasMore: false,
    unseen: [],
    graphTab: true,
    rawTab: true,
    builtinOverview: false,
    systemAttention: [],
    channels: [],
    tasks: colonyTasks,
    members: members.map((m) => buildColonyMember(m, postCounts, tasks)),
    messages: posts.map((p) => buildColonyMessage(p)),
    edges,
    view: {
      exists: false,
      dir: "",
      source: "colony",
      json: null,
      jsonMtime: 0,
      jsonError: "",
      html: null,
      htmlKey: "",
      htmlMtime: 0,
      htmlError: "",
    },
    plan: null,
    dir: "",
    raw: null,
    urlHosts: [],
    frames: [],
    availableModels: [],
    roleModels: {},
  };
}

function renderHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>OpenCode Mote</title>
<style>
  :root {
    --bg: #16120e;
    --panel: #1e1913;
    --panel-2: #241d16;
    --line: #332b21;
    --line-soft: #282119;
    --ink: #f2e9db;
    --ink-dim: #b9ab95;
    --ink-faint: #9c8e78;
    --honey: #d7a144;
    --honey-bright: #ecc06a;
    --honey-wash: rgba(215, 161, 68, 0.09);
    --ok: #a9b98b;
    --err: #cf7c62;
    --serif: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, ui-serif, serif;
    --sans: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Segoe UI", sans-serif;
    --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  html { background: var(--bg); }
  body {
    margin: 0;
    background-color: var(--bg);
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='49' viewBox='0 0 28 49'%3E%3Cpath d='M13.99 9.25l13 7.5v15l-13 7.5L1 31.75v-15l12.99-7.5zM3 17.9v12.7l10.99 6.34 11-6.35V17.9l-11-6.34L3 17.9zM0 15l12.98-7.5V0h-2v6.35L0 12.69v2.3zm0 18.5L12.98 41v8h-2v-6.85L0 35.81v-2.3zM15 0v7.5L27.99 15H28v-2.31h-.01L17 6.35V0h-2zm0 49v-8l12.99-7.5H28v2.31h-.01L17 42.15V49h-2z' fill='%23d7a144' fill-opacity='0.055' fill-rule='evenodd'/%3E%3C/svg%3E");
    color: var(--ink);
    font-family: var(--sans);
    font-size: 14px;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  .shell { max-width: 1080px; margin: 0 auto; padding: 0 32px 56px; }
  .masthead { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 40px 0 26px; animation: rise 0.5s cubic-bezier(0.2, 0.7, 0.2, 1) both; }
  .brand { display: flex; align-items: center; gap: 16px; min-width: 0; }
  .mark { flex: none; color: var(--honey); }
  .brand-text { min-width: 0; }
  #title { margin: 0; font-family: var(--serif); font-size: 30px; line-height: 1.15; font-weight: 500; letter-spacing: -0.012em; color: var(--ink); overflow-wrap: anywhere; }
  .meta { display: block; margin-top: 5px; font-family: var(--mono); font-size: 11px; letter-spacing: 0.06em; color: var(--ink-faint); }
  .pill { display: inline-flex; align-items: center; gap: 8px; flex: none; padding: 5px 13px 5px 11px; border: 1px solid var(--line); border-radius: 999px; font-size: 10.5px; letter-spacing: 0.13em; text-transform: uppercase; color: var(--ink-dim); white-space: nowrap; }
  .pill .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-faint); }
  .pill.status-active .dot, .pill.status-running .dot { background: var(--honey); }
  .pill.status-done .dot, .pill.status-complete .dot, .pill.status-closed .dot { background: var(--ok); }
  .pill.status-archived .dot, .pill.status-paused .dot { background: var(--err); }
  .tabs { display: flex; gap: 30px; border-bottom: 1px solid var(--line); overflow-x: auto; animation: rise 0.5s cubic-bezier(0.2, 0.7, 0.2, 1) 0.06s both; }
  .tab { position: relative; appearance: none; background: none; border: 0; padding: 12px 0 14px; margin: 0; font-family: var(--sans); font-size: 11px; font-weight: 500; letter-spacing: 0.15em; text-transform: uppercase; color: var(--ink-faint); cursor: pointer; white-space: nowrap; transition: color 0.18s ease; }
  .tab:hover { color: var(--ink-dim); }
  .tab.active { color: var(--ink); }
  .tab.active::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: var(--honey); }
  .tab:focus-visible { outline: 2px solid var(--honey); outline-offset: 4px; border-radius: 2px; }
  main { padding-top: 34px; animation: rise 0.5s cubic-bezier(0.2, 0.7, 0.2, 1) 0.12s both; }
  .foot { display: flex; justify-content: space-between; gap: 16px; margin-top: 64px; padding-top: 16px; border-top: 1px solid var(--line-soft); font-family: var(--mono); font-size: 10.5px; letter-spacing: 0.08em; color: var(--ink-faint); }
  .eyebrow { display: block; margin: 0 0 14px; font-size: 10.5px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; color: var(--ink-faint); }
  .eyebrow::before { content: ""; display: inline-block; width: 5px; height: 5px; margin-right: 9px; background: var(--honey); transform: rotate(45deg) translateY(-1px); opacity: 0.85; }
  .block { margin-top: 40px; }
  .statband { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line-soft); }
  .stat { padding: 16px 20px 20px 0; }
  .stat + .stat { padding-left: 22px; border-left: 1px solid var(--line-soft); }
  .stat .label { font-size: 10px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; color: var(--ink-faint); }
  .stat .num { margin-top: 8px; font-family: var(--serif); font-size: 38px; line-height: 1.05; font-weight: 500; color: var(--ink); letter-spacing: -0.01em; }
  .stat .num .of { font-size: 20px; color: var(--ink-faint); letter-spacing: 0; }
  .objective { margin: 0; max-width: 68ch; padding-left: 18px; border-left: 2px solid var(--honey); font-family: var(--serif); font-size: 20px; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
  code { font-family: var(--mono); font-size: 12px; padding: 1px 5px; border-radius: 3px; background: var(--panel-2); color: var(--honey-bright); }
  table { width: 100%; border-collapse: collapse; }
  thead th { padding: 0 16px 10px 0; text-align: left; font-size: 10px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ink-faint); border-bottom: 1px solid var(--line); }
  tbody td { padding: 13px 16px 13px 0; text-align: left; vertical-align: top; font-size: 13.5px; color: var(--ink); border-bottom: 1px solid var(--line-soft); overflow-wrap: anywhere; }
  tbody tr { transition: background 0.18s ease; }
  tbody tr:hover { background: rgba(255, 255, 255, 0.018); }
  td.mono { font-family: var(--mono); font-size: 12px; }
  td.seq { color: var(--honey); }
  td.dim { color: var(--ink-dim); }
  td.strong { font-weight: 600; }
  td.small { font-family: var(--mono); font-size: 11.5px; color: var(--ink-dim); }
  .badge { display: inline-flex; align-items: center; gap: 7px; font-size: 10.5px; font-weight: 600; letter-spacing: 0.11em; text-transform: uppercase; color: var(--ink-dim); }
  .badge::before { content: ""; flex: none; width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: 0.9; }
  .badge.working, .badge.assigned, .badge.question { color: var(--honey-bright); }
  .badge.waiting, .badge.done, .badge.verdict, .badge.handoff, .badge.complete { color: var(--ok); }
  .badge.killed, .badge.blocked, .badge.alert, .badge.failed { color: var(--err); }
  .badge.brief, .badge.progress, .badge.open, .badge.stopped { color: var(--ink-dim); }
  .feed { border-top: 1px solid var(--line); }
  .post { padding: 18px 0 20px 18px; border-bottom: 1px solid var(--line-soft); border-left: 2px solid transparent; transition: border-color 0.25s ease, background 0.25s ease; }
  .post.fresh { border-left-color: var(--honey); background: var(--honey-wash); animation: freshIn 2.2s ease-out both; }
  .post-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin-bottom: 9px; }
  .post-seq { font-family: var(--mono); font-size: 12px; color: var(--honey); }
  .post-author { font-size: 13px; font-weight: 600; color: var(--ink); }
  .post-channel { font-family: var(--mono); font-size: 11.5px; color: var(--ink-faint); }
  .post-time { margin-left: auto; font-family: var(--mono); font-size: 10.5px; letter-spacing: 0.04em; color: var(--ink-faint); }
  .post-body { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: var(--sans); font-size: 14px; line-height: 1.65; color: var(--ink); }
  .empty { padding: 44px 0 32px; border-top: 1px solid var(--line); }
  .empty p { margin: 0; max-width: 52ch; font-family: var(--serif); font-size: 19px; line-height: 1.5; color: var(--ink-dim); }
  .graph-frame { background: var(--panel); border: 1px solid var(--line); border-radius: 5px; overflow: hidden; }
  svg.graph { display: block; width: 100%; height: auto; }
  .edge { fill: none; stroke: var(--honey); stroke-linecap: round; stroke-dasharray: 1 8; animation: flow 1.5s linear infinite; transition: stroke 0.25s ease, opacity 0.25s ease; }
  .node-hex { fill: var(--panel-2); stroke: #463a2a; stroke-width: 1.25; transition: stroke 0.25s ease, fill 0.25s ease; }
  .node-hex.is-working { stroke: var(--honey); fill: #2a2015; }
  .node-label { fill: var(--ink); font-family: var(--sans); font-size: 11px; letter-spacing: 0.01em; }
  .graph.pulse .edge { stroke: var(--honey-bright); opacity: 1 !important; animation-duration: 0.45s; }
  .graph.pulse .node-hex { stroke: var(--honey); fill: #2b2114; }
  .graph.pulse .node-hex.is-working { stroke: var(--honey-bright); }
  @keyframes flow { to { stroke-dashoffset: -18; } }
  @keyframes rise { from { opacity: 0; transform: translateY(7px); } to { opacity: 1; transform: none; } }
  @keyframes freshIn { from { background: rgba(215, 161, 68, 0.18); } to { background: var(--honey-wash); } }
  @media (max-width: 720px) {
    .shell { padding: 0 20px 40px; }
    .masthead { padding: 28px 0 20px; flex-wrap: wrap; }
    #title { font-size: 24px; }
    .tabs { gap: 22px; }
    .statband { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .stat { padding: 14px 14px 16px 0; }
    .stat + .stat { padding-left: 14px; }
    .stat:nth-child(3) { border-left: 0; padding-left: 0; border-top: 1px solid var(--line-soft); }
    .stat:nth-child(4) { border-top: 1px solid var(--line-soft); }
    .stat .num { font-size: 30px; }
    .post-time { margin-left: 0; }
    .foot { flex-direction: column; gap: 6px; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
  }
</style>
</head>
<body>
<div class="shell">
  <header class="masthead">
    <div class="brand">
      <svg class="mark" width="32" height="34" viewBox="0 0 34 36" aria-hidden="true">
        <g fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round">
          <path d="M17 2.5 29 9.5v14l-12 7-12-7v-14z" />
          <path d="M5 9.5 17 16.5l12-7" />
          <path d="M17 16.5v14" />
        </g>
      </svg>
      <div class="brand-text">
        <h1 id="title">OpenCode Mote</h1>
        <span id="meta" class="meta">awaiting board</span>
      </div>
    </div>
    <span id="status" class="pill"><i class="dot"></i><span id="status-text">loading</span></span>
  </header>
  <nav class="tabs" role="tablist" aria-label="Board views">
    <button class="tab active" role="tab" aria-selected="true" data-tab="overview">Overview</button>
    <button class="tab" role="tab" aria-selected="false" data-tab="board">Board</button>
    <button class="tab" role="tab" aria-selected="false" data-tab="members">Members</button>
    <button class="tab" role="tab" aria-selected="false" data-tab="graph">Graph</button>
  </nav>
  <main id="app" role="tabpanel">Loading board…</main>
  <footer class="foot">
    <span>OpenCode Swarm · local board</span>
    <span>127.0.0.1 · refreshes every 2s</span>
  </footer>
</div>
<script>
let activeTab = 'overview';
let snapshot = null;
let lastKey = '';
let lastBoardId = null;
let lastMaxSeq = null;
let freshAbove = null;
let pulseUntil = 0;

document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(b => {
      const on = b === btn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    activeTab = btn.dataset.tab;
    render();
  });
});

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function badgeClass(v) { return 'badge ' + String(v || '').toLowerCase().replace(/[^a-z0-9_-]/g, ''); }
function fmtTime(ts) {
  const d = new Date(ts);
  return isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function stat(label, value) {
  return '<div class="stat"><div class="label">' + esc(label) + '</div><div class="num">' + value + '</div></div>';
}
function setHeader() {
  const titleEl = document.getElementById('title');
  const metaEl = document.getElementById('meta');
  const statusEl = document.getElementById('status');
  const statusText = document.getElementById('status-text');
  if (!snapshot || snapshot.empty) {
    titleEl.textContent = 'OpenCode Mote';
    metaEl.textContent = 'no active board';
    statusText.textContent = 'idle';
    statusEl.className = 'pill';
    return;
  }
  const board = snapshot.board || {};
  titleEl.textContent = board.title || 'Mote';
  metaEl.textContent = board.id || '';
  const st = String(board.status || 'active');
  statusText.textContent = st;
  statusEl.className = 'pill status-' + st.toLowerCase().replace(/[^a-z0-9_-]/g, '');
}

function renderOverview() {
  const tasks = snapshot.tasks || [];
  const members = snapshot.members || [];
  const openTasks = tasks.filter(t => t.status !== 'done').length;
  const doneTasks = tasks.filter(t => t.status === 'done').length;
  const activeMembers = members.filter(m => m.state !== 'killed').length;
  const rows = tasks.map(t =>
    '<tr><td class="mono seq">#' + esc(t.seq) + '</td><td>' + esc(t.label) + '</td><td class="dim">' + esc(t.assigneeName || '—') + '</td><td><span class="' + badgeClass(t.status) + '">' + esc(t.status) + '</span></td></tr>'
  ).join('') || '<tr><td colspan="4" class="dim">No tasks yet.</td></tr>';
  return '<section class="statband">' +
    stat('Members', activeMembers) +
    stat('Posts', (snapshot.posts || []).length) +
    stat('Tasks done', doneTasks + '<span class="of"> / ' + (openTasks + doneTasks) + '</span>') +
    stat('Claims', (snapshot.claims || []).length) +
    '</section>' +
    '<section class="block"><span class="eyebrow">Objective</span><p class="objective">' + esc(snapshot.board.objective || 'No objective set.') + '</p></section>' +
    '<section class="block"><span class="eyebrow">Tasks</span><table><thead><tr><th>Seq</th><th>Task</th><th>Assignee</th><th>Status</th></tr></thead><tbody>' + rows + '</tbody></table></section>';
}

function renderBoard() {
  const posts = (snapshot.posts || []).slice().reverse();
  if (!posts.length) {
    return '<div class="empty"><span class="eyebrow">Board</span><p>No posts yet. Briefs, handoffs and verdicts will appear here as the swarm works.</p></div>';
  }
  return '<section class="feed">' + posts.map(p => {
    const fresh = freshAbove !== null && (p.boardSeq || 0) > freshAbove;
    return '<article class="post' + (fresh ? ' fresh' : '') + '">' +
      '<div class="post-head">' +
        '<span class="post-seq">#' + esc(p.boardSeq) + '</span>' +
        '<span class="post-author">' + esc(p.authorName) + '</span>' +
        '<span class="post-channel">#' + esc(p.channel) + '</span>' +
        '<span class="' + badgeClass(p.kind) + '">' + esc(p.kind) + '</span>' +
        '<span class="post-time">' + esc(fmtTime(p.createdAt)) + '</span>' +
      '</div>' +
      '<pre class="post-body">' + esc(p.body) + '</pre>' +
    '</article>';
  }).join('') + '</section>';
}

function renderMembers() {
  const members = snapshot.members || [];
  if (!members.length) {
    return '<div class="empty"><span class="eyebrow">Members</span><p>No members on this board yet.</p></div>';
  }
  return '<table><thead><tr><th>Name</th><th>Role</th><th>State</th><th>Model</th><th>Activity</th></tr></thead><tbody>' +
    members.map(m =>
      '<tr><td class="strong">' + esc(m.name) + '</td><td class="dim">' + esc(m.role) + '</td><td><span class="' + badgeClass(m.state) + '">' + esc(m.state) + '</span></td><td class="small">' + esc(m.modelId || 'inherited') + '</td><td class="dim">' + esc(m.activity || '—') + '</td></tr>'
    ).join('') + '</tbody></table>';
}

function renderGraph() {
  const members = snapshot.members || [];
  if (!members.length) {
    return '<div class="empty"><span class="eyebrow">Mention graph</span><p>No members on this board yet. The graph fills in as the swarm is assembled.</p></div>';
  }
  const cx = 450, cy = 210;
  const r = Math.min(160, 60 + members.length * 15);
  const pos = {};
  members.forEach((m, i) => {
    const a = (2 * Math.PI * i) / Math.max(1, members.length) - Math.PI / 2;
    pos[m.name] = { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
  const pulsing = Date.now() < pulseUntil;
  const edges = (snapshot.graph || []).filter(e => pos[e.from] && pos[e.to]).map((e, i) => {
    const a = pos[e.from], b = pos[e.to];
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const qx = mx + (cx - mx) * 0.22, qy = my + (cy - my) * 0.22;
    const d = 'M ' + a.x.toFixed(1) + ' ' + a.y.toFixed(1) + ' Q ' + qx.toFixed(1) + ' ' + qy.toFixed(1) + ' ' + b.x.toFixed(1) + ' ' + b.y.toFixed(1);
    const w = Math.min(3.2, 1 + (e.count || 0) * 0.5).toFixed(2);
    const op = Math.min(0.85, 0.35 + (e.count || 0) * 0.08).toFixed(2);
    return '<path class="edge" d="' + d + '" stroke-width="' + w + '" opacity="' + op + '" style="animation-delay:-' + ((i % 5) * 0.3).toFixed(1) + 's" />';
  }).join('');
  const hexes = members.map(m => {
    const p = pos[m.name];
    const pts = [];
    for (let k = 0; k < 6; k++) {
      const ang = Math.PI / 3 * k - Math.PI / 2;
      pts.push((p.x + 28 * Math.cos(ang)).toFixed(1) + ',' + (p.y + 28 * Math.sin(ang)).toFixed(1));
    }
    const label = m.name.length > 9 ? m.name.slice(0, 8) + '…' : m.name;
    const working = m.state === 'working' ? ' is-working' : '';
    return '<g class="node">' +
      '<title>' + esc(m.name + ' · ' + (m.role || 'worker') + ' · ' + (m.state || '')) + '</title>' +
      '<polygon class="node-hex' + working + '" points="' + pts.join(' ') + '" />' +
      '<text class="node-label" x="' + p.x.toFixed(1) + '" y="' + (p.y + 3.8).toFixed(1) + '" text-anchor="middle">' + esc(label) + '</text>' +
    '</g>';
  }).join('');
  return '<div class="graph-frame"><svg class="graph' + (pulsing ? ' pulse' : '') + '" viewBox="0 0 900 420" role="img" aria-label="Member mention graph">' +
    '<defs><pattern id="hexgrid" width="28" height="49" patternUnits="userSpaceOnUse">' +
    '<path d="M13.99 9.25l13 7.5v15l-13 7.5L1 31.75v-15l12.99-7.5zM3 17.9v12.7l10.99 6.34 11-6.35V17.9l-11-6.34L3 17.9zM0 15l12.98-7.5V0h-2v6.35L0 12.69v2.3zm0 18.5L12.98 41v8h-2v-6.85L0 35.81v-2.3zM15 0v7.5L27.99 15H28v-2.31h-.01L17 6.35V0h-2zm0 49v-8l12.99-7.5H28v2.31h-.01L17 42.15V49h-2z" fill="#d7a144" fill-opacity="0.05" fill-rule="evenodd" />' +
    '</pattern></defs>' +
    '<rect width="900" height="420" fill="url(#hexgrid)" />' +
    edges + hexes + '</svg></div>';
}

function render() {
  if (Date.now() >= pulseUntil) freshAbove = null;
  setHeader();
  const app = document.getElementById('app');
  if (!snapshot || snapshot.empty) {
    app.innerHTML = '<div class="empty"><span class="eyebrow">Swarm board</span><p>No active swarm board yet. Call <code>swarm_start</code> or <code>swarm_add</code> to begin.</p></div>';
    return;
  }
  if (activeTab === 'overview') app.innerHTML = renderOverview();
  else if (activeTab === 'board') app.innerHTML = renderBoard();
  else if (activeTab === 'members') app.innerHTML = renderMembers();
  else if (activeTab === 'graph') app.innerHTML = renderGraph();
}

async function poll() {
  try {
    const r = await fetch('/api/snapshot');
    if (!r.ok) return;
    const next = await r.json();
    const key = JSON.stringify(next);
    if (key === lastKey) return;
    lastKey = key;
    snapshot = next;
    if (!next || next.empty) {
      lastBoardId = null;
      lastMaxSeq = null;
      freshAbove = null;
      render();
      return;
    }
    const boardId = next.board ? next.board.id : null;
    if (boardId !== lastBoardId) {
      lastBoardId = boardId;
      lastMaxSeq = null;
      freshAbove = null;
    }
    const posts = next.posts || [];
    const maxSeq = posts.reduce((m, p) => Math.max(m, p.boardSeq || 0), 0);
    if (lastMaxSeq !== null && maxSeq > lastMaxSeq) {
      pulseUntil = Date.now() + 2200;
      freshAbove = lastMaxSeq;
      setTimeout(render, 2300);
    }
    lastMaxSeq = maxSeq;
    render();
  } catch {}
}
poll();
setInterval(poll, 2000);
</script>
</body>
</html>`;
}
