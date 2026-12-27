import * as http from "node:http";
import * as crypto from "node:crypto";
import { BoardStore } from "./store.js";

const COOKIE_NAME = "swarm_board_token";

export class HttpBoardServer {
  private server: http.Server | null = null;
  private token: string;
  private port = 0;
  private store: BoardStore;
  private getActiveBoardId: () => string | null;

  constructor(store: BoardStore, getActiveBoardId: () => string | null) {
    this.store = store;
    this.getActiveBoardId = getActiveBoardId;
    this.token = crypto.randomBytes(24).toString("hex");
  }

  async start(preferredPort = 0): Promise<string> {
    if (this.server) return this.getUrl();

    const tryListen = (port: number) =>
      new Promise<void>((resolve, reject) => {
        const srv = http.createServer((req, res) => this.handleRequest(req, res));
        srv.once("error", reject);
        srv.listen(port, "127.0.0.1", () => {
          srv.removeAllListeners("error");
          this.server = srv;
          const addr = srv.address();
          if (addr && typeof addr === "object") {
            this.port = addr.port;
          }
          resolve();
        });
      });

    try {
      await tryListen(preferredPort);
    } catch (err: any) {
      if (preferredPort !== 0 && err?.code === "EADDRINUSE") {
        await tryListen(0);
      } else {
        throw err;
      }
    }
    return this.getUrl();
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
    const queryToken = url.searchParams.get("token");
    if (queryToken && this.timingSafeEqual(queryToken, this.token)) return true;

    const cookieHeader = req.headers.cookie || "";
    for (const part of cookieHeader.split(";")) {
      const [k, v] = part.trim().split("=");
      if (k === COOKIE_NAME && v && this.timingSafeEqual(v, this.token)) return true;
    }
    return false;
  }

  private timingSafeEqual(a: string, b: string): boolean {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const host = req.headers.host || "";
    if (!host.startsWith("127.0.0.1:") && !host.startsWith("localhost:")) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden host");
      return;
    }

    const url = new URL(req.url || "/", `http://${host}`);

    // GUI discovery endpoint (loopback bind only): panel learns port/token/board here.
    if (url.pathname === "/api/gui-info") {
      const latest = this.store.getLatestBoard();
      const snapshot = latest ? this.store.getSnapshot(latest.id, 50) : null;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          port: this.port,
          url: this.getUrl(),
          board: latest ? { id: latest.id, title: latest.title, status: latest.status } : null,
          snapshot: snapshot ?? { empty: true },
        }),
      );
      return;
    }

    // Embedded sidebar view: loopback bind already restricts reachability;
    // exchange embedded=1 for the auth cookie so the Desktop webview can load.
    if (url.searchParams.get("embedded") === "1") {
      res.writeHead(302, {
        Location: url.pathname || "/",
        "Set-Cookie": `${COOKIE_NAME}=${this.token}; HttpOnly; SameSite=Strict; Path=/`,
      });
      res.end();
      return;
    }

    // Token query -> HttpOnly SameSite=Strict cookie exchange
    const queryToken = url.searchParams.get("token");
    if (queryToken && this.timingSafeEqual(queryToken, this.token)) {
      res.writeHead(302, {
        Location: url.pathname || "/",
        "Set-Cookie": `${COOKIE_NAME}=${this.token}; HttpOnly; SameSite=Strict; Path=/`,
      });
      res.end();
      return;
    }

    if (!this.isAuthorized(req, url)) {
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end("Unauthorized. Open the URL with ?token= from swarm_status.");
      return;
    }

    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:",
    );

    if (url.pathname === "/api/snapshot") {
      const boardId = url.searchParams.get("boardId") || this.getActiveBoardId() || this.store.getLatestBoard()?.id;
      if (!boardId) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ empty: true }));
        return;
      }
      const snapshot = this.store.getSnapshot(boardId, 200);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(snapshot ?? { empty: true }));
      return;
    }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(renderHtml());
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  }
}

function renderHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>OpenCode Swarm Board</title>
<style>
  :root { --bg:#0d1117; --card:#161b22; --border:#30363d; --text:#e6edf3; --muted:#8b949e; --accent:#58a6ff; --ok:#3fb950; --warn:#d29922; --err:#f85149; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; background:var(--bg); color:var(--text); }
  header { display:flex; align-items:center; justify-content:space-between; padding:12px 20px; border-bottom:1px solid var(--border); background:var(--card); }
  header h1 { margin:0; font-size:16px; }
  .tabs { display:flex; gap:8px; padding:10px 20px; border-bottom:1px solid var(--border); }
  .tab { background:transparent; color:var(--muted); border:1px solid var(--border); padding:6px 12px; border-radius:6px; cursor:pointer; font-size:13px; }
  .tab.active { background:var(--accent); color:#0d1117; border-color:var(--accent); font-weight:600; }
  main { padding:20px; max-width:1100px; margin:0 auto; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:12px; margin-bottom:16px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:8px; padding:14px; }
  .card h3 { margin:0 0 8px 0; font-size:13px; color:var(--muted); text-transform:uppercase; }
  .stat { font-size:24px; font-weight:700; }
  .post { background:var(--card); border:1px solid var(--border); border-radius:8px; padding:12px; margin-bottom:10px; }
  .post-head { display:flex; gap:8px; align-items:center; font-size:12px; color:var(--muted); margin-bottom:6px; }
  .badge { padding:2px 6px; border-radius:4px; font-size:11px; background:#21262d; color:var(--text); }
  .badge.working { background:#1f6feb33; color:var(--accent); }
  .badge.waiting { background:#3fb95022; color:var(--ok); }
  .badge.killed,.badge.alert { background:#f8514922; color:var(--err); }
  .badge.verdict,.badge.done { background:#3fb95033; color:var(--ok); }
  pre { white-space:pre-wrap; word-break:break-word; margin:0; font-family:ui-monospace,SFMono-Regular,monospace; font-size:13px; }
  table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--border); border-radius:8px; overflow:hidden; }
  th,td { text-align:left; padding:10px 12px; border-bottom:1px solid var(--border); font-size:13px; }
  th { color:var(--muted); font-weight:600; }
  svg { width:100%; height:420px; background:var(--card); border:1px solid var(--border); border-radius:8px; }
</style>
</head>
<body>
<header>
  <h1 id="title">OpenCode Swarm Board</h1>
  <span id="status" class="badge">loading...</span>
</header>
<div class="tabs">
  <button class="tab active" data-tab="overview">Overview</button>
  <button class="tab" data-tab="board">Board</button>
  <button class="tab" data-tab="members">Members</button>
  <button class="tab" data-tab="graph">Graph</button>
</div>
<main id="app">Loading board...</main>
<script>
let activeTab = 'overview';
let snapshot = null;

document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeTab = btn.dataset.tab;
    render();
  });
});

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

function render() {
  const app = document.getElementById('app');
  if (!snapshot || snapshot.empty) { app.innerHTML = '<div class="card">No active swarm board yet. Call <code>swarm_start</code> or <code>swarm_add</code> to begin.</div>'; return; }
  document.getElementById('title').textContent = snapshot.board.title + ' (' + snapshot.board.id + ')';
  document.getElementById('status').textContent = snapshot.board.status;

  if (activeTab === 'overview') {
    const openTasks = snapshot.tasks.filter(t => t.status !== 'done').length;
    const doneTasks = snapshot.tasks.filter(t => t.status === 'done').length;
    const activeMembers = snapshot.members.filter(m => m.state !== 'killed').length;
    app.innerHTML = '<div class="grid">' +
      '<div class="card"><h3>Members</h3><div class="stat">' + activeMembers + '</div></div>' +
      '<div class="card"><h3>Posts</h3><div class="stat">' + snapshot.posts.length + '</div></div>' +
      '<div class="card"><h3>Tasks</h3><div class="stat">' + doneTasks + '/' + (openTasks + doneTasks) + '</div></div>' +
      '<div class="card"><h3>Claims</h3><div class="stat">' + snapshot.claims.length + '</div></div>' +
      '</div>' +
      '<div class="card"><h3>Objective</h3><p>' + esc(snapshot.board.objective || 'No objective set.') + '</p></div>' +
      '<h3 style="margin-top:16px">Tasks</h3>' +
      '<table><thead><tr><th>#</th><th>Label</th><th>Assignee</th><th>Status</th></tr></thead><tbody>' +
      (snapshot.tasks.map(t => '<tr><td>#' + t.seq + '</td><td>' + esc(t.label) + '</td><td>' + esc(t.assigneeName || '-') + '</td><td><span class="badge ' + esc(t.status) + '">' + esc(t.status) + '</span></td></tr>').join('') || '<tr><td colspan="4">No tasks</td></tr>') +
      '</tbody></table>';
  } else if (activeTab === 'board') {
    app.innerHTML = snapshot.posts.slice().reverse().map(p =>
      '<div class="post"><div class="post-head"><strong>#' + p.boardSeq + '</strong><span>' + esc(p.authorName) + '</span><span>' + esc(p.channel) + '</span><span class="badge ' + esc(p.kind) + '">' + esc(p.kind) + '</span><span>' + new Date(p.createdAt).toLocaleTimeString() + '</span></div><pre>' + esc(p.body) + '</pre></div>'
    ).join('') || '<div class="card">No posts yet.</div>';
  } else if (activeTab === 'members') {
    app.innerHTML = '<table><thead><tr><th>Name</th><th>Role</th><th>State</th><th>Model</th><th>Activity</th></tr></thead><tbody>' +
      snapshot.members.map(m => '<tr><td>' + esc(m.name) + '</td><td>' + esc(m.role) + '</td><td><span class="badge ' + esc(m.state) + '">' + esc(m.state) + '</span></td><td>' + esc(m.modelId || 'inherited') + '</td><td>' + esc(m.activity || '-') + '</td></tr>').join('') +
      '</tbody></table>';
  } else if (activeTab === 'graph') {
    const nodes = snapshot.members.map(m => m.name);
    const cx = 450, cy = 210, r = Math.min(150, 40 + nodes.length * 18);
    const pos = {};
    nodes.forEach((n, i) => {
      const a = (2 * Math.PI * i) / Math.max(1, nodes.length);
      pos[n] = { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    });
    const edges = snapshot.graph.filter(e => pos[e.from] && pos[e.to]).map(e =>
      '<line x1="' + pos[e.from].x + '" y1="' + pos[e.from].y + '" x2="' + pos[e.to].x + '" y2="' + pos[e.to].y + '" stroke="#58a6ff" stroke-width="' + Math.min(6, 1 + e.count) + '" opacity="0.7" />'
    ).join('');
    const circles = nodes.map(n =>
      '<g><circle cx="' + pos[n].x + '" cy="' + pos[n].y + '" r="24" fill="#21262d" stroke="#58a6ff" stroke-width="2" />' +
      '<text x="' + pos[n].x + '" y="' + (pos[n].y + 4) + '" text-anchor="middle" fill="#e6edf3" font-size="11">' + esc(n) + '</text></g>'
    ).join('');
    app.innerHTML = '<svg viewBox="0 0 900 420">' + edges + circles + '</svg>';
  }
}

async function poll() {
  try {
    const r = await fetch('/api/snapshot');
    if (r.ok) { snapshot = await r.json(); render(); }
  } catch {}
}
poll();
setInterval(poll, 2000);
</script>
</body>
</html>`;
}
