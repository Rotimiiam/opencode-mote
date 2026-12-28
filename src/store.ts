import { DatabaseSync } from "node:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import * as os from "node:os";
import {
  Board,
  BoardPost,
  BoardSnapshot,
  BoardStatus,
  BoardTask,
  Claim,
  Member,
  MemberState,
  MentionEdge,
  PostKind,
  TaskStatus,
  WorkspaceMode,
} from "./types.js";
import {
  MAX_BRIEF_BYTES,
  MAX_POST_BYTES,
  MAX_READ_BYTES,
  RATE_LIMIT_POSTS_PER_MIN,
  isVerifierRole,
  matchGlob,
  normalizeChannel,
  parseMentions,
  redactSecrets,
  validateMemberName,
} from "./parser.js";

export interface CreatePostInput {
  boardId: string;
  authorName: string;
  body: string;
  kind?: PostKind;
  channel?: string;
}

export interface ReadPostsOptions {
  boardId: string;
  since?: number;
  limit?: number;
  channel?: string;
  seqs?: number[];
  maxBytes?: number;
}

/**
 * Resolves a git working tree or linked worktree to its canonical main repository
 * root via `git rev-parse --git-common-dir`, so every worktree and subdirectory
 * shares one board.db instead of creating fragmented per-worktree databases.
 * Falls back to `path.resolve(dirPath)` outside git repositories.
 */
function safeRealpath(target: string): string {
  const abs = path.resolve(target);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

export function resolveCanonicalRepoRoot(dirPath: string): string {
  const abs = safeRealpath(dirPath || process.cwd());
  try {
    const rawCommon = execFileSync("git", ["-C", abs, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    if (rawCommon) {
      const commonDir = safeRealpath(path.resolve(abs, rawCommon));
      if (path.basename(commonDir) === ".git") {
        return path.dirname(commonDir);
      }
    }
    const topLevel = execFileSync("git", ["-C", abs, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    if (topLevel) return safeRealpath(topLevel);
  } catch {
    // Not a git repo (or git unavailable): fall back to the resolved path.
  }
  return abs;
}

export class BoardStore {
  private db: DatabaseSync;
  private jsonlPath: string;
  public readonly dbPath: string;

  constructor(worktreeOrDbPath: any, dataDir?: string) {
    const resolvedPath: string =
      typeof worktreeOrDbPath === "string"
        ? worktreeOrDbPath
        : typeof worktreeOrDbPath?.directory === "string"
          ? worktreeOrDbPath.directory
          : typeof worktreeOrDbPath?.path === "string"
            ? worktreeOrDbPath.path
            : process.cwd();
    if (resolvedPath === ":memory:" || resolvedPath.endsWith(".db")) {
      this.dbPath = resolvedPath;
      if (resolvedPath !== ":memory:") {
        fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
        this.jsonlPath = path.join(path.dirname(resolvedPath), "board.jsonl");
      } else {
        this.jsonlPath = "";
      }
    } else {
      const canonical = resolveCanonicalRepoRoot(resolvedPath);
      const hash = crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 16);
      const defaultBase = path.join(os.homedir(), ".opencode-mote");
      const legacyDir = path.join(os.homedir(), ".opencode-swarm-board", hash);
      const base = dataDir ?? defaultBase;
      const dir =
        !dataDir &&
        !fs.existsSync(path.join(defaultBase, hash, "board.db")) &&
        fs.existsSync(path.join(legacyDir, "board.db"))
          ? legacyDir
          : path.join(base, hash);
      fs.mkdirSync(dir, { recursive: true });
      this.dbPath = path.join(dir, "board.db");
      this.jsonlPath = path.join(dir, "board.jsonl");
    }

    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS boards (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        objective TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'running',
        coordinator_session_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS members (
        id TEXT PRIMARY KEY,
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        session_id TEXT,
        model_provider TEXT,
        model_id TEXT,
        workspace_dir TEXT,
        workspace_mode TEXT NOT NULL DEFAULT 'inherit',
        brief TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'waiting',
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        last_post_seq INTEGER NOT NULL DEFAULT 0,
        last_post_time INTEGER NOT NULL DEFAULT 0,
        activity TEXT,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        last_active_at INTEGER NOT NULL,
        UNIQUE(board_id, name)
      );

      CREATE INDEX IF NOT EXISTS idx_members_session ON members(session_id);

      CREATE TABLE IF NOT EXISTS channels (
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        topic TEXT NOT NULL DEFAULT '',
        archived INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (board_id, name)
      );

      CREATE TABLE IF NOT EXISTS board_posts (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        board_seq INTEGER NOT NULL,
        channel TEXT NOT NULL DEFAULT '#general',
        author_name TEXT NOT NULL,
        mentions_json TEXT NOT NULL DEFAULT '[]',
        channel_mentions_json TEXT NOT NULL DEFAULT '[]',
        is_all INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'progress',
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(board_id, board_seq)
      );

      CREATE TABLE IF NOT EXISTS claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        glob_pattern TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        owner_session_id TEXT,
        claimed_at INTEGER NOT NULL,
        UNIQUE(board_id, glob_pattern, owner_name)
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        label TEXT NOT NULL,
        assignee_name TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        verdict_session_id TEXT,
        updated_at INTEGER NOT NULL,
        UNIQUE(board_id, seq)
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  getOrCreateBoard(coordinatorSessionId: string, title = "Mote", objective = ""): Board {
    const existing = this.getBoardByCoordinator(coordinatorSessionId);
    if (existing) {
      if (title !== "Mote" || objective !== "") {
        const now = Date.now();
        this.db
          .prepare("UPDATE boards SET title = ?, objective = ?, updated_at = ? WHERE id = ?")
          .run(title || existing.title, objective || existing.objective, now, existing.id);
        return this.getBoard(existing.id)!;
      }
      return existing;
    }

    const id = crypto.randomUUID().slice(0, 12);
    const now = Date.now();
    this.db
      .prepare(
        "INSERT INTO boards (id, title, objective, status, coordinator_session_id, created_at, updated_at) VALUES (?, ?, ?, 'running', ?, ?, ?)",
      )
      .run(id, title, objective, coordinatorSessionId, now, now);

    this.db
      .prepare("INSERT OR IGNORE INTO channels (board_id, name, topic) VALUES (?, '#general', 'Default swarm channel')")
      .run(id);

    // Register coordinator as a member
    this.db
      .prepare(
        `INSERT INTO members (id, board_id, name, role, session_id, workspace_mode, brief, state, created_at, last_active_at)
         VALUES (?, ?, 'coordinator', 'coordinator', ?, 'inherit', '', 'working', ?, ?)`,
      )
      .run(crypto.randomUUID().slice(0, 12), id, coordinatorSessionId, now, now);

    return this.getBoard(id)!;
  }

  getBoard(boardId: string): Board | null {
    const row = this.db.prepare("SELECT * FROM boards WHERE id = ?").get(boardId) as Record<string, any> | undefined;
    return row ? this.mapBoard(row) : null;
  }

  getBoardByCoordinator(coordinatorSessionId: string): Board | null {
    const row = this.db
      .prepare("SELECT * FROM boards WHERE coordinator_session_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(coordinatorSessionId) as Record<string, any> | undefined;
    return row ? this.mapBoard(row) : null;
  }

  getLatestBoard(): Board | null {
    const row = this.db.prepare("SELECT * FROM boards ORDER BY updated_at DESC LIMIT 1").get() as
      | Record<string, any>
      | undefined;
    return row ? this.mapBoard(row) : null;
  }

  resolveBoardForSession(sessionId: string): { board: Board; member: Member } | null {
    const memberRow = this.db.prepare("SELECT * FROM members WHERE session_id = ? LIMIT 1").get(sessionId) as
      | Record<string, any>
      | undefined;
    if (!memberRow) return null;
    const member = this.mapMember(memberRow);
    const board = this.getBoard(member.boardId);
    if (!board) return null;
    return { board, member };
  }

  setBoardStatus(boardId: string, status: BoardStatus): void {
    this.db.prepare("UPDATE boards SET status = ?, updated_at = ? WHERE id = ?").run(status, Date.now(), boardId);
  }

  addMember(input: {
    boardId: string;
    name: string;
    role: string;
    sessionId?: string | null;
    modelProvider?: string | null;
    modelId?: string | null;
    workspaceDir?: string | null;
    workspaceMode?: WorkspaceMode;
    brief?: string;
  }): Member {
    const check = validateMemberName(input.name);
    if (!check.ok) throw new Error(check.error);

    const brief = input.brief ?? "";
    if (Buffer.byteLength(brief, "utf8") > MAX_BRIEF_BYTES) {
      throw new Error(`Brief exceeds ${MAX_BRIEF_BYTES} bytes.`);
    }

    const now = Date.now();
    const id = crypto.randomUUID().slice(0, 12);
    this.db
      .prepare(
        `INSERT INTO members (
           id, board_id, name, role, session_id, model_provider, model_id,
           workspace_dir, workspace_mode, brief, state, created_at, last_active_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
      )
      .run(
        id,
        input.boardId,
        input.name,
        input.role,
        input.sessionId ?? null,
        input.modelProvider ?? null,
        input.modelId ?? null,
        input.workspaceDir ?? null,
        input.workspaceMode ?? "inherit",
        brief,
        now,
        now,
      );

    return this.getMemberByName(input.boardId, input.name)!;
  }

  getMemberByName(boardId: string, name: string): Member | null {
    const row = this.db
      .prepare("SELECT * FROM members WHERE board_id = ? AND name = ?")
      .get(boardId, name) as Record<string, any> | undefined;
    return row ? this.mapMember(row) : null;
  }

  getMemberBySession(sessionId: string): Member | null {
    const row = this.db.prepare("SELECT * FROM members WHERE session_id = ?").get(sessionId) as
      | Record<string, any>
      | undefined;
    return row ? this.mapMember(row) : null;
  }

  listMembers(boardId: string): Member[] {
    const rows = this.db
      .prepare("SELECT * FROM members WHERE board_id = ? ORDER BY created_at ASC")
      .all(boardId) as Record<string, any>[];
    return rows.map((r) => this.mapMember(r));
  }

  updateMemberState(
    boardId: string,
    name: string,
    state: MemberState,
    opts?: { activity?: string | null; lastError?: string | null; modelProvider?: string; modelId?: string },
  ): void {
    const now = Date.now();
    const current = this.getMemberByName(boardId, name);
    if (!current) return;
    this.db
      .prepare(
        `UPDATE members
         SET state = ?, activity = ?, last_error = ?, model_provider = ?, model_id = ?, last_active_at = ?
         WHERE board_id = ? AND name = ?`,
      )
      .run(
        state,
        opts?.activity !== undefined ? opts.activity : current.activity,
        opts?.lastError !== undefined ? opts.lastError : current.lastError,
        opts?.modelProvider ?? current.modelProvider,
        opts?.modelId ?? current.modelId,
        now,
        boardId,
        name,
      );
  }

  createPost(input: CreatePostInput): BoardPost {
    const bodyBytes = Buffer.byteLength(input.body, "utf8");
    if (bodyBytes > MAX_POST_BYTES) {
      throw new Error(`Post body exceeds ${MAX_POST_BYTES} bytes (got ${bodyBytes}).`);
    }

    const now = Date.now();
    const windowStart = now - 60_000;
    const countRow = this.db
      .prepare("SELECT COUNT(*) as c FROM board_posts WHERE board_id = ? AND author_name = ? AND created_at >= ?")
      .get(input.boardId, input.authorName, windowStart) as { c: number };
    if (countRow.c >= RATE_LIMIT_POSTS_PER_MIN) {
      throw new Error(`Rate limit exceeded for ${input.authorName} (${RATE_LIMIT_POSTS_PER_MIN} posts/min).`);
    }

    const channel = normalizeChannel(input.channel);
    this.db.prepare("INSERT OR IGNORE INTO channels (board_id, name, topic) VALUES (?, ?, '')").run(input.boardId, channel);

    const cleanBody = redactSecrets(input.body);
    const parsed = parseMentions(cleanBody);
    const kind: PostKind = input.kind ?? "progress";

    const seqRow = this.db
      .prepare("SELECT COALESCE(MAX(board_seq), 0) as max_seq FROM board_posts WHERE board_id = ?")
      .get(input.boardId) as { max_seq: number };
    const boardSeq = seqRow.max_seq + 1;

    const res = this.db
      .prepare(
        `INSERT INTO board_posts (
           board_id, board_seq, channel, author_name, mentions_json, channel_mentions_json, is_all, kind, body, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.boardId,
        boardSeq,
        channel,
        input.authorName,
        JSON.stringify(parsed.mentions),
        JSON.stringify(parsed.channelMentions),
        parsed.isAll ? 1 : 0,
        kind,
        cleanBody,
        now,
      );

    this.db
      .prepare("UPDATE members SET last_post_seq = ?, last_post_time = ?, last_active_at = ? WHERE board_id = ? AND name = ?")
      .run(boardSeq, now, now, input.boardId, input.authorName);
    this.db.prepare("UPDATE boards SET updated_at = ? WHERE id = ?").run(now, input.boardId);

    const post: BoardPost = {
      seq: Number(res.lastInsertRowid),
      boardId: input.boardId,
      boardSeq,
      channel,
      authorName: input.authorName,
      mentions: parsed.mentions,
      channelMentions: parsed.channelMentions,
      isAll: parsed.isAll,
      kind,
      body: cleanBody,
      createdAt: now,
    };

    if (this.jsonlPath) {
      try {
        fs.appendFileSync(this.jsonlPath, JSON.stringify(post) + "\n", "utf8");
      } catch {
        // Non-fatal mirror write
      }
    }

    return post;
  }

  readPosts(opts: ReadPostsOptions): { posts: BoardPost[]; truncated: boolean } {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const maxBytes = Math.min(opts.maxBytes ?? MAX_READ_BYTES, MAX_READ_BYTES);
    let rows: Record<string, any>[];

    if (opts.seqs && opts.seqs.length > 0) {
      const placeholders = opts.seqs.map(() => "?").join(",");
      rows = this.db
        .prepare(`SELECT * FROM board_posts WHERE board_id = ? AND board_seq IN (${placeholders}) ORDER BY board_seq ASC`)
        .all(opts.boardId, ...opts.seqs) as Record<string, any>[];
    } else if (opts.channel) {
      const ch = normalizeChannel(opts.channel);
      rows = this.db
        .prepare("SELECT * FROM board_posts WHERE board_id = ? AND channel = ? AND board_seq > ? ORDER BY board_seq ASC LIMIT ?")
        .all(opts.boardId, ch, opts.since ?? 0, limit) as Record<string, any>[];
    } else {
      rows = this.db
        .prepare("SELECT * FROM board_posts WHERE board_id = ? AND board_seq > ? ORDER BY board_seq ASC LIMIT ?")
        .all(opts.boardId, opts.since ?? 0, limit) as Record<string, any>[];
    }

    const posts: BoardPost[] = [];
    let usedBytes = 0;
    let truncated = false;
    for (const r of rows) {
      const p = this.mapPost(r);
      const size = Buffer.byteLength(p.body, "utf8") + 128;
      if (posts.length > 0 && usedBytes + size > maxBytes) {
        truncated = true;
        break;
      }
      usedBytes += size;
      posts.push(p);
    }
    return { posts, truncated };
  }

  claimGlob(boardId: string, globPattern: string, ownerName: string, ownerSessionId?: string | null): Claim {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO claims (board_id, glob_pattern, owner_name, owner_session_id, claimed_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(boardId, globPattern, ownerName, ownerSessionId ?? null, now);
    const row = this.db
      .prepare("SELECT * FROM claims WHERE board_id = ? AND glob_pattern = ? AND owner_name = ?")
      .get(boardId, globPattern, ownerName) as Record<string, any>;
    return this.mapClaim(row);
  }

  releaseGlob(boardId: string, globPattern: string, ownerName: string): boolean {
    const res = this.db
      .prepare("DELETE FROM claims WHERE board_id = ? AND glob_pattern = ? AND owner_name = ?")
      .run(boardId, globPattern, ownerName);
    return Number(res.changes) > 0;
  }

  listClaims(boardId: string): Claim[] {
    const rows = this.db.prepare("SELECT * FROM claims WHERE board_id = ? ORDER BY claimed_at ASC").all(boardId) as Record<
      string,
      any
    >[];
    return rows.map((r) => this.mapClaim(r));
  }

  findClaimConflicts(boardId: string, filePath: string, actorName: string): Claim[] {
    return this.listClaims(boardId).filter(
      (c) => c.ownerName !== actorName && matchGlob(c.globPattern, filePath),
    );
  }

  createTask(boardId: string, label: string, assigneeName?: string | null): BoardTask {
    const seqRow = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) as max_seq FROM tasks WHERE board_id = ?")
      .get(boardId) as { max_seq: number };
    const seq = seqRow.max_seq + 1;
    const now = Date.now();
    const status: TaskStatus = assigneeName ? "assigned" : "open";
    this.db
      .prepare(
        "INSERT INTO tasks (board_id, seq, label, assignee_name, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(boardId, seq, label, assigneeName ?? null, status, now);
    return this.getTask(boardId, seq)!;
  }

  updateTask(input: {
    boardId: string;
    seq: number;
    status?: TaskStatus;
    assigneeName?: string | null;
    actorRole: string;
    actorSessionId?: string | null;
  }): BoardTask {
    const existing = this.getTask(input.boardId, input.seq);
    if (!existing) throw new Error(`Task #${input.seq} not found.`);

    if (input.status === "done" && !isVerifierRole(input.actorRole)) {
      throw new Error(
        `Verifier gate: only members with role 'verifier' or 'reviewer' may close tasks (actor role: '${input.actorRole}').`,
      );
    }

    const nextStatus = input.status ?? existing.status;
    const nextAssignee = input.assigneeName !== undefined ? input.assigneeName : existing.assigneeName;
    const verdictSessionId = input.status === "done" ? (input.actorSessionId ?? null) : existing.verdictSessionId;

    this.db
      .prepare(
        "UPDATE tasks SET status = ?, assignee_name = ?, verdict_session_id = ?, updated_at = ? WHERE board_id = ? AND seq = ?",
      )
      .run(nextStatus, nextAssignee, verdictSessionId, Date.now(), input.boardId, input.seq);
    return this.getTask(input.boardId, input.seq)!;
  }

  getTask(boardId: string, seq: number): BoardTask | null {
    const row = this.db.prepare("SELECT * FROM tasks WHERE board_id = ? AND seq = ?").get(boardId, seq) as
      | Record<string, any>
      | undefined;
    return row ? this.mapTask(row) : null;
  }

  listTasks(boardId: string): BoardTask[] {
    const rows = this.db.prepare("SELECT * FROM tasks WHERE board_id = ? ORDER BY seq ASC").all(boardId) as Record<
      string,
      any
    >[];
    return rows.map((r) => this.mapTask(r));
  }

  listBoards(): Board[] {
    const rows = this.db.prepare("SELECT * FROM boards ORDER BY updated_at DESC").all() as Record<string, any>[];
    return rows.map((r) => this.mapBoard(r));
  }

  /** Auto-close open/assigned tasks owned by a member (called when a worker posts kind="done"). */
  closeTasksForAssignee(boardId: string, assigneeName: string, sessionId?: string | null): BoardTask[] {
    const closed: BoardTask[] = [];
    const now = Date.now();
    for (const t of this.listTasks(boardId)) {
      if (t.assigneeName !== assigneeName) continue;
      if (t.status !== "open" && t.status !== "assigned") continue;
      this.db
        .prepare(
          "UPDATE tasks SET status = 'done', verdict_session_id = ?, updated_at = ? WHERE board_id = ? AND seq = ?",
        )
        .run(sessionId ?? null, now, boardId, t.seq);
      const updated = this.getTask(boardId, t.seq);
      if (updated) closed.push(updated);
    }
    return closed;
  }

  getMentionGraph(boardId: string): MentionEdge[] {
    const rows = this.db
      .prepare("SELECT author_name, mentions_json FROM board_posts WHERE board_id = ?")
      .all(boardId) as Array<{ author_name: string; mentions_json: string }>;
    const counts = new Map<string, number>();
    for (const r of rows) {
      let mentions: string[] = [];
      try {
        mentions = JSON.parse(r.mentions_json);
      } catch {
        continue;
      }
      for (const target of mentions) {
        const key = `${r.author_name}->${target}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return [...counts.entries()].map(([key, count]) => {
      const [from, to] = key.split("->");
      return { from, to, count };
    });
  }

  readLatestPosts(boardId: string, limit = 50, maxBytes = MAX_READ_BYTES): { posts: BoardPost[]; total: number; truncated: boolean } {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const safeMaxBytes = Math.min(maxBytes, MAX_READ_BYTES);
    const totalRow = this.db
      .prepare("SELECT COUNT(*) as c FROM board_posts WHERE board_id = ?")
      .get(boardId) as { c: number };
    const total = Number(totalRow?.c ?? 0);
    const rows = this.db
      .prepare("SELECT * FROM board_posts WHERE board_id = ? ORDER BY board_seq DESC LIMIT ?")
      .all(boardId, safeLimit) as Record<string, any>[];

    const newestFirst: BoardPost[] = [];
    let usedBytes = 0;
    let truncated = rows.length < total;
    for (const r of rows) {
      const p = this.mapPost(r);
      const size = Buffer.byteLength(p.body, "utf8") + 128;
      if (newestFirst.length > 0 && usedBytes + size > safeMaxBytes) {
        truncated = true;
        break;
      }
      usedBytes += size;
      newestFirst.push(p);
    }
    return { posts: newestFirst.reverse(), total, truncated };
  }

  getSnapshot(boardId: string, postLimit = 100): BoardSnapshot | null {
    const board = this.getBoard(boardId);
    if (!board) return null;
    const members = this.listMembers(boardId);
    const { posts, total } = this.readLatestPosts(boardId, postLimit);
    const claims = this.listClaims(boardId);
    const tasks = this.listTasks(boardId);
    const graph = this.getMentionGraph(boardId);
    return { board, members, posts, postCount: total, claims, tasks, graph };
  }

  private mapBoard(r: Record<string, any>): Board {
    return {
      id: r.id,
      title: r.title,
      objective: r.objective,
      status: r.status,
      coordinatorSessionId: r.coordinator_session_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private mapMember(r: Record<string, any>): Member {
    return {
      id: r.id,
      boardId: r.board_id,
      name: r.name,
      role: r.role,
      sessionId: r.session_id,
      modelProvider: r.model_provider,
      modelId: r.model_id,
      workspaceDir: r.workspace_dir,
      workspaceMode: r.workspace_mode,
      brief: r.brief,
      state: r.state,
      lastReadSeq: r.last_read_seq,
      lastPostSeq: r.last_post_seq,
      lastPostTime: r.last_post_time,
      activity: r.activity,
      lastError: r.last_error,
      createdAt: r.created_at,
      lastActiveAt: r.last_active_at,
    };
  }

  private mapPost(r: Record<string, any>): BoardPost {
    return {
      seq: r.seq,
      boardId: r.board_id,
      boardSeq: r.board_seq,
      channel: r.channel,
      authorName: r.author_name,
      mentions: JSON.parse(r.mentions_json || "[]"),
      channelMentions: JSON.parse(r.channel_mentions_json || "[]"),
      isAll: Boolean(r.is_all),
      kind: r.kind,
      body: r.body,
      createdAt: r.created_at,
    };
  }

  private mapClaim(r: Record<string, any>): Claim {
    return {
      id: r.id,
      boardId: r.board_id,
      globPattern: r.glob_pattern,
      ownerName: r.owner_name,
      ownerSessionId: r.owner_session_id,
      claimedAt: r.claimed_at,
    };
  }

  private mapTask(r: Record<string, any>): BoardTask {
    return {
      id: r.id,
      boardId: r.board_id,
      seq: r.seq,
      label: r.label,
      assigneeName: r.assignee_name,
      status: r.status,
      verdictSessionId: r.verdict_session_id,
      updatedAt: r.updated_at,
    };
  }
}
