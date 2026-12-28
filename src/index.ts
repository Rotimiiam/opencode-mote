import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { z } from "zod";
import { BoardStore } from "./store.js";
import { HttpBoardServer, HttpResolveResult } from "./http.js";
import { SessionClient, SwarmManager } from "./manager.js";
import { detectSpannerCG } from "./spannercg.js";
import { SwarmBoardConfig } from "./types.js";

export * from "./types.js";
export * from "./parser.js";
export * from "./store.js";
export * from "./http.js";
export * from "./manager.js";
export * from "./spannercg.js";

interface PluginInputLike {
  client: SessionClient;
  directory: string;
  worktree: string;
}

interface ToolContextLike {
  sessionID: string;
  agent: string;
  directory: string;
  worktree: string;
}

export async function swarmBoardPlugin(input: PluginInputLike, options?: SwarmBoardConfig) {
  const config: SwarmBoardConfig = options ?? {};
  const worktree = input.worktree || input.directory;
  const store = new BoardStore(worktree, config.dataDir);
  const manager = new SwarmManager(store, input.client, worktree, config);
  publishSharedRuntime(store, manager);

  let boardUrl: string | null = null;
  let holdsHttp = false;
  if (config.httpEnabled !== false) {
    boardUrl = await acquireSharedHttpServer(config.httpPort ?? 6199, store, manager);
    holdsHttp = boardUrl !== null;
  }

  let holdsRpc = false;
  try {
    holdsRpc = await acquireSharedRpc((input as any)?.rpc);
  } catch {
    // RPC registration is optional; GUI falls back to HTTP gui-info.
  }

  return {
    tool: {
      swarm_start: {
        description: "Initialize or update the swarm board for the current session (optionally recording a plan and task list).",
        args: {
          title: z.string().min(1).max(120).optional().describe("Short title for the swarm"),
          objective: z.string().max(4000).optional().describe("High-level goal of the swarm"),
          plan: z.string().max(8000).optional().describe("Concise execution plan posted with the opening brief"),
          tasks: z.array(z.string().min(1).max(200)).max(40).optional().describe("Initial tasks to create on the board"),
        },
        async execute(
          args: { title?: string; objective?: string; plan?: string; tasks?: string[] },
          ctx: ToolContextLike,
        ) {
          const { board, tasks } = manager.ensureBoard(ctx.sessionID, args.title, args.objective, {
            plan: args.plan,
            tasks: args.tasks,
          });
          return JSON.stringify(
            {
              boardId: board.id,
              title: board.title,
              objective: board.objective,
              tasks: tasks.map((t) => ({ seq: t.seq, label: t.label, assignee: t.assigneeName, status: t.status })),
              spannercg: detectSpannerCG(worktree),
              url: boardUrl ?? sharedBoardUrl,
            },
            null,
            2,
          );
        },
      },

      swarm_add: {
        description:
          "Spawn a persistent swarm worker session with a roster name, role, and brief. Workers sleep at zero tokens when idle and wake automatically on @name or @all board mentions.",
        args: {
          name: z.string().describe("Lowercase roster name (1-24 chars: a-z, 0-9, -, _)"),
          role: z.string().default("worker").describe("Worker role / OpenCode agent name (e.g. fixer, explorer, explore, designer, oracle, librarian, reviewer, verifier, worker)"),
          agent: z.string().optional().describe("Optional explicit OpenCode agent name to run as (defaults to role when role is not 'worker')"),
          brief: z.string().min(1).describe("Assignment: what the worker owns and what done looks like"),
          workspace: z
            .enum(["inherit", "share", "branch"])
            .optional()
            .describe("Workspace mode: inherit (default), share/branch (isolated git worktree)"),
          providerID: z.string().optional().describe("Optional model provider override"),
          modelID: z.string().optional().describe("Optional model ID override"),
        },
        async execute(
          args: {
            name: string;
            role?: string;
            agent?: string;
            brief: string;
            workspace?: "inherit" | "share" | "branch";
            providerID?: string;
            modelID?: string;
          },
          ctx: ToolContextLike,
        ) {
          const { board } = manager.ensureBoard(ctx.sessionID);
          const model =
            args.providerID && args.modelID ? { providerID: args.providerID, modelID: args.modelID } : undefined;
          const { member, post, task } = await manager.spawnWorker({
            boardId: board.id,
            coordinatorSessionId: board.coordinatorSessionId,
            name: args.name,
            role: args.role ?? "worker",
            agent: args.agent,
            brief: args.brief,
            workspaceMode: args.workspace,
            model,
          });
          return JSON.stringify(
            {
              member: {
                name: member.name,
                role: member.role,
                sessionId: member.sessionId,
                state: member.state,
                workspaceDir: member.workspaceDir,
              },
              task: {
                seq: task.seq,
                label: task.label,
                assignee: task.assigneeName,
                status: task.status,
              },
              briefPostSeq: post.boardSeq,
              url: boardUrl,
            },
            null,
            2,
          );
        },
      },

      swarm_status: {
        description: "Show current swarm board status, members, tasks, recent posts, and HTTP board URL.",
        args: {
          limit: z.number().int().min(1).max(100).optional().describe("Number of recent posts to include"),
        },
        async execute(args: { limit?: number }, ctx: ToolContextLike) {
          const { board } = manager.ensureBoard(ctx.sessionID);
          try {
            manager.sweepIdleWorkers();
          } catch {
            // best-effort sweep
          }
          const snapshot = store.getSnapshot(board.id, args.limit ?? 20);
          return JSON.stringify(
            { url: boardUrl ?? sharedBoardUrl, spannercg: detectSpannerCG(worktree), ...snapshot },
            null,
            2,
          );
        },
      },

      swarm_kill: {
        description: "Terminate a swarm worker session and remove its isolated worktree if any.",
        args: {
          name: z.string().describe("Roster name of the worker to kill"),
        },
        async execute(args: { name: string }, ctx: ToolContextLike) {
          const { board } = manager.ensureBoard(ctx.sessionID);
          const member = await manager.killWorker(board.id, args.name);
          return JSON.stringify({ killed: member.name, state: member.state }, null, 2);
        },
      },

      board_post: {
        description:
          "Post a message to the shared swarm board. Actionable mentions (@name/@all) wake idle workers; routine progress posts stay quiet for the coordinator unless notify=true.",
        args: {
          body: z.string().min(1).describe("Post body (max 64 KiB; secrets are automatically redacted)"),
          kind: z
            .enum(["brief", "progress", "handoff", "question", "verdict", "done", "alert", "system"])
            .optional()
            .describe("Post kind (default: progress)"),
          channel: z.string().optional().describe("Channel name (default: #general)"),
          notify: z.boolean().optional().describe("Set false to post without queueing wakeup prompts"),
        },
        async execute(
          args: {
            body: string;
            kind?: "brief" | "progress" | "handoff" | "question" | "verdict" | "done" | "alert" | "system";
            channel?: string;
            notify?: boolean;
          },
          ctx: ToolContextLike,
        ) {
          const { post, woken, skipped } = await manager.postAndNotify({
            sessionId: ctx.sessionID,
            body: args.body,
            kind: args.kind,
            channel: args.channel,
            notify: args.notify,
          });
          return JSON.stringify(
            {
              seq: post.boardSeq,
              channel: post.channel,
              author: post.authorName,
              mentions: post.mentions,
              woken,
              skipped,
            },
            null,
            2,
          );
        },
      },

      board_read: {
        description: "Read posts from the shared swarm board (capped at 48 KiB per read).",
        args: {
          since: z.number().int().min(0).optional().describe("Return posts with boardSeq > since"),
          limit: z.number().int().min(1).max(200).optional().describe("Max posts to return"),
          channel: z.string().optional().describe("Filter by channel (e.g. #general)"),
          seqs: z.array(z.number().int().min(1)).optional().describe("Specific post sequence numbers to fetch"),
        },
        async execute(
          args: { since?: number; limit?: number; channel?: string; seqs?: number[] },
          ctx: ToolContextLike,
        ) {
          const { board } = manager.ensureBoard(ctx.sessionID);
          const result = store.readPosts({
            boardId: board.id,
            since: args.since,
            limit: args.limit,
            channel: args.channel,
            seqs: args.seqs,
          });
          return JSON.stringify(result, null, 2);
        },
      },

      board_claim: {
        description: "Claim or release an advisory file-glob write scope on the swarm board.",
        args: {
          action: z.enum(["claim", "release", "list"]).describe("Action to perform"),
          glob: z.string().optional().describe("Glob pattern (e.g. src/auth/**), required for claim/release"),
        },
        async execute(args: { action: "claim" | "release" | "list"; glob?: string }, ctx: ToolContextLike) {
          const { board, member } = manager.ensureBoard(ctx.sessionID);
          if (args.action === "list") {
            return JSON.stringify({ claims: store.listClaims(board.id) }, null, 2);
          }
          if (!args.glob) throw new Error("glob is required for claim/release.");
          if (args.action === "claim") {
            const claim = store.claimGlob(board.id, args.glob, member.name, ctx.sessionID);
            return JSON.stringify({ claimed: claim }, null, 2);
          }
          const released = store.releaseGlob(board.id, args.glob, member.name);
          return JSON.stringify({ released, glob: args.glob }, null, 2);
        },
      },

      board_task: {
        description: "Create, assign, list, or update tasks on the swarm board. Closing a task requires verifier/reviewer role.",
        args: {
          action: z.enum(["create", "update", "list"]).describe("Task action"),
          label: z.string().optional().describe("Task description (for create)"),
          seq: z.number().int().min(1).optional().describe("Task #seq (for update)"),
          assignee: z.string().optional().describe("Member name to assign"),
          status: z.enum(["open", "assigned", "done", "blocked"]).optional().describe("New status (for update)"),
        },
        async execute(
          args: {
            action: "create" | "update" | "list";
            label?: string;
            seq?: number;
            assignee?: string;
            status?: "open" | "assigned" | "done" | "blocked";
          },
          ctx: ToolContextLike,
        ) {
          const { board, member } = manager.ensureBoard(ctx.sessionID);
          if (args.action === "list") {
            return JSON.stringify({ tasks: store.listTasks(board.id) }, null, 2);
          }
          if (args.action === "create") {
            if (!args.label) throw new Error("label is required for create.");
            const task = store.createTask(board.id, args.label, args.assignee ?? null);
            return JSON.stringify({ task }, null, 2);
          }
          if (!args.seq) throw new Error("seq is required for update.");
          const task = store.updateTask({
            boardId: board.id,
            seq: args.seq,
            status: args.status,
            assigneeName: args.assignee,
            actorRole: member.role,
            actorSessionId: ctx.sessionID,
          });
          return JSON.stringify({ task }, null, 2);
        },
      },
    },

    event: async ({ event }: { event: { type?: string; properties?: Record<string, any> } }) => {
      const type = event?.type;
      const props = event?.properties ?? {};
      const sessionId = props.sessionID ?? props.sessionId ?? props.info?.id;
      if (!sessionId) return;

      if (type === "session.idle") {
        manager.onSessionIdle(sessionId);
      } else if (type === "session.error") {
        const errMsg = props.error?.message ?? props.message ?? "Unknown session error";
        manager.onSessionError(sessionId, String(errMsg));
      }
    },

    "chat.headers": async (
      input: { sessionID?: string; agent?: string },
      output: { headers: Record<string, string> },
    ) => {
      if (!output.headers) output.headers = {};
      const sessionId = input?.sessionID;
      if (sessionId) output.headers["X-Session-Id"] = String(sessionId);
      const role = normalizeRole(input?.agent);
      if (role) output.headers["X-Swarm-Agent"] = role;
      if (process.env.OPENCODE_SWARM_FREE_ONLY === "1") {
        output.headers["X-Swarm-Free-Only"] = "1";
      }
    },

    "tool.execute.after": async (input: { tool: string; sessionID: string }) => {
      if (input.tool.startsWith("board_") || input.tool.startsWith("swarm_")) return;
      manager.onToolActivity(input.sessionID, input.tool);
    },

    "permission.ask": async (
      input: { sessionID?: string; type?: string; pattern?: string | string[] },
      output: { status: "ask" | "deny" | "allow" },
    ) => {
      if (!config.enforceClaims || !input.sessionID) return;
      if (input.type !== "edit" && input.type !== "write") return;
      const resolved = store.resolveBoardForSession(input.sessionID);
      if (!resolved) return;
      const patterns = Array.isArray(input.pattern) ? input.pattern : input.pattern ? [input.pattern] : [];
      for (const p of patterns) {
        const conflicts = store.findClaimConflicts(resolved.board.id, p, resolved.member.name);
        if (conflicts.length > 0) {
          output.status = "deny";
          return;
        }
      }
    },

    dispose: async () => {
      if (holdsRpc) await releaseSharedRpc();
      if (holdsHttp) await releaseSharedHttpServer();
      unpublishSharedRuntime(store, manager);
      try {
        store.close();
      } catch {
        // ignore close errors
      }
    },
  };
}

export const server = swarmBoardPlugin;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function standardSchema<T>(validate: (value: unknown) => string | null) {
  return {
    "~standard": {
      version: 1 as const,
      vendor: "opencode-mote",
      validate(value: unknown): { value: T } | { issues: readonly { message: string }[] } {
        const issue = validate(value);
        return issue ? { issues: [{ message: issue }] } : { value: value as T };
      },
    },
  };
}

export const SWARM_RPC_DEF = {
  id: "local.opencode-mote",
  events: {},
  methods: {
    getSnapshot: {
      input: standardSchema<Record<string, unknown>>((v) => (isPlainObject(v) ? null : "input must be an object")),
      output: standardSchema<Record<string, unknown>>((v) => (isPlainObject(v) ? null : "output must be an object")),
    },
    getBoardInfo: {
      input: standardSchema<Record<string, unknown>>((v) => (isPlainObject(v) ? null : "input must be an object")),
      output: standardSchema<Record<string, unknown>>((v) => (isPlainObject(v) ? null : "output must be an object")),
    },
  },
};

interface SharedRuntime {
  store: BoardStore;
  manager: SwarmManager;
}

const sharedRuntimes: SharedRuntime[] = [];
let sharedStore: BoardStore | null = null;
let sharedManager: SwarmManager | null = null;
let sharedBoardUrl: string | null = null;
let sharedHttpServer: HttpBoardServer | null = null;
let sharedHttpRefs = 0;
let sharedHttpInit: Promise<string | null> | null = null;
let sharedRpcCleanup: (() => void | Promise<void>) | null = null;
let sharedRpcRefs = 0;
let sharedRpcRegistered = false;
let sharedRpcInit: Promise<boolean> | null = null;

function resolveHttpTarget(opts?: { boardId?: string | null; sessionID?: string | null }): HttpResolveResult {
  if (opts?.boardId) {
    scanDiskRuntimes();
    for (const rt of sharedRuntimes) {
      try {
        if (rt.store.getBoard(opts.boardId)) {
          return { store: rt.store, activeBoardId: opts.boardId };
        }
      } catch {
        // skip closed/unreadable store
      }
    }
  }
  const picked = pickBestRuntime(opts?.sessionID ?? null);
  return { store: picked.store, activeBoardId: picked.boardId };
}

async function acquireSharedHttpServer(
  preferredPort: number,
  fallbackStore: BoardStore,
  fallbackManager: SwarmManager,
): Promise<string | null> {
  sharedHttpRefs += 1;
  if (sharedHttpServer && sharedBoardUrl) return sharedBoardUrl;
  if (sharedHttpInit) return sharedHttpInit;
  sharedHttpInit = (async () => {
    try {
      const srv = new HttpBoardServer(
        fallbackStore,
        () => fallbackManager.getActiveBoardId(),
        resolveHttpTarget,
      );
      const url = await srv.start(preferredPort);
      sharedHttpServer = srv;
      sharedBoardUrl = url;
      return url;
    } catch {
      return null;
    } finally {
      sharedHttpInit = null;
    }
  })();
  const url = await sharedHttpInit;
  if (!url) sharedHttpRefs = Math.max(0, sharedHttpRefs - 1);
  return url;
}

async function releaseSharedHttpServer(): Promise<void> {
  sharedHttpRefs = Math.max(0, sharedHttpRefs - 1);
  if (sharedHttpRefs > 0 || !sharedHttpServer) return;
  const srv = sharedHttpServer;
  sharedHttpServer = null;
  sharedBoardUrl = null;
  try {
    await srv.stop();
  } catch {
    // ignore stop errors
  }
}

async function acquireSharedRpc(rpcApi: any): Promise<boolean> {
  if (!rpcApi || typeof rpcApi.register !== "function") return false;
  if (sharedRpcRegistered) {
    sharedRpcRefs += 1;
    return true;
  }
  if (sharedRpcInit) {
    const ok = await sharedRpcInit;
    if (ok) sharedRpcRefs += 1;
    return ok;
  }
  sharedRpcInit = (async () => {
    try {
      const rpcReg = await rpcApi.register(SWARM_RPC_DEF, rpcHandlers);
      sharedRpcRegistered = true;
      if (rpcReg && typeof rpcReg === "object" && typeof rpcReg.dispose === "function") {
        sharedRpcCleanup = () => rpcReg.dispose();
      }
      return true;
    } catch {
      return false;
    } finally {
      sharedRpcInit = null;
    }
  })();
  const ok = await sharedRpcInit;
  if (ok) sharedRpcRefs += 1;
  return ok;
}

async function releaseSharedRpc(): Promise<void> {
  sharedRpcRefs = Math.max(0, sharedRpcRefs - 1);
  if (sharedRpcRefs > 0) return;
  sharedRpcRegistered = false;
  const cleanup = sharedRpcCleanup;
  sharedRpcCleanup = null;
  if (cleanup) {
    try {
      await cleanup();
    } catch {
      // ignore RPC cleanup errors
    }
  }
}

function unpublishSharedRuntime(store: BoardStore, manager: SwarmManager) {
  for (let i = sharedRuntimes.length - 1; i >= 0; i--) {
    if (sharedRuntimes[i]!.store === store && sharedRuntimes[i]!.manager === manager) {
      sharedRuntimes.splice(i, 1);
    }
  }
  if (store.dbPath && store.dbPath !== ":memory:") {
    scannedDbPaths.delete(store.dbPath);
  }
  if (sharedStore === store) {
    const next = sharedRuntimes[sharedRuntimes.length - 1] ?? null;
    sharedStore = next?.store ?? null;
    sharedManager = next?.manager ?? null;
  }
}

function ensureSharedRuntime(worktreeHint?: string): SharedRuntime {
  if (sharedRuntimes.length === 0 && !sharedStore) {
    const hint =
      typeof worktreeHint === "string" && worktreeHint ? worktreeHint : process.cwd();
    sharedStore = new BoardStore(hint);
    sharedManager = new SwarmManager(sharedStore, {
      session: {
        async create() {
          throw new Error("session client unavailable in RPC runtime");
        },
      },
    } as SessionClient, hint);
    sharedRuntimes.push({ store: sharedStore, manager: sharedManager });
  }
  if (sharedRuntimes.length === 0 && sharedStore && sharedManager) {
    sharedRuntimes.push({ store: sharedStore, manager: sharedManager });
  }
  return sharedRuntimes[sharedRuntimes.length - 1]!;
}

/**
 * Picks the runtime that owns the most recently updated board (preferring
 * an active board), so an empty location booting later never shadows a
 * populated board DB.
 */
const scannedDbPaths = new Set<string>();

/**
 * Registers runtimes for every on-disk store under ~/.opencode-mote (and legacy
 * ~/.opencode-swarm-board so existing boards keep resolving seamlessly).
 * not just stores booted in this process. A board created from a session in
 * one worktree (home dir, repo dir, …) must be visible to the panel of a
 * session booted under a different worktree hash.
 */
function scanDiskRuntimes(): void {
  const bases = new Set<string>([
    path.join(os.homedir(), ".opencode-mote"),
    path.join(os.homedir(), ".opencode-swarm-board"),
  ]);
  for (const rt of sharedRuntimes) {
    const p = rt.store.dbPath;
    if (p && p !== ":memory:") bases.add(path.dirname(path.dirname(p)));
  }
  for (const base of bases) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(base);
    } catch {
      continue;
    }
    for (const entry of entries.sort()) {
      if (!/^[0-9a-f]{16}$/.test(entry)) continue;
      const dbPath = path.join(base, entry, "board.db");
      if (scannedDbPaths.has(dbPath)) continue;
      if (sharedRuntimes.some((r) => r.store.dbPath === dbPath)) {
        scannedDbPaths.add(dbPath);
        continue;
      }
      if (!fs.existsSync(dbPath)) continue;
      scannedDbPaths.add(dbPath);
      try {
        const store = new BoardStore(dbPath);
        const manager = new SwarmManager(store, {
          session: {
            async create() {
              throw new Error("session client unavailable in scanned runtime");
            },
          },
        } as SessionClient, base);
        sharedRuntimes.push({ store, manager });
      } catch {
        // skip unreadable store
      }
    }
  }
}

export function pickBestRuntime(sessionId?: string | null): { store: BoardStore; manager: SwarmManager; boardId: string | null } {
  ensureSharedRuntime();
  scanDiskRuntimes();
  if (sessionId) {
    // Session-locked lookup: coordinator match first, then any member.
    for (const wantCoordinator of [true, false]) {
      for (const rt of sharedRuntimes) {
        try {
          const resolved = rt.store.resolveBoardForSession(sessionId);
          if (resolved && (!wantCoordinator || resolved.member.role === "coordinator")) {
            return { store: rt.store, manager: rt.manager, boardId: resolved.board.id };
          }
        } catch {
          // skip unreadable runtime
        }
      }
    }
    const fallback = sharedRuntimes[0]!;
    return { store: fallback.store, manager: fallback.manager, boardId: null };
  }
  let best: { store: BoardStore; manager: SwarmManager; boardId: string; updatedAt: number; active: boolean } | null =
    null;
  for (const rt of sharedRuntimes) {
    try {
      const activeId = rt.manager.getActiveBoardId();
      const board = activeId ? rt.store.getBoard(activeId) : rt.store.getLatestBoard();
      if (!board) continue;
      const isActive = Boolean(activeId && board.id === activeId);
      if (
        !best ||
        (isActive && !best.active) ||
        (isActive === best.active && board.updatedAt > best.updatedAt)
      ) {
        best = {
          store: rt.store,
          manager: rt.manager,
          boardId: board.id,
          updatedAt: board.updatedAt ?? 0,
          active: isActive,
        };
      }
    } catch {
      // skip unreadable runtime
    }
  }
  if (best) {
    return { store: best.store, manager: best.manager, boardId: best.boardId };
  }
  const fallback = sharedRuntimes[0]!;
  return { store: fallback.store, manager: fallback.manager, boardId: null };
}

/**
 * Publishes a live server runtime (created during setup with the real
 * worktree path and session client) so RPC handlers — which run without
 * setup context — can find the populated board DB across all booted locations.
 */
function publishSharedRuntime(store: BoardStore, manager: SwarmManager) {
  if (!sharedRuntimes.some((r) => r.store === store && r.manager === manager)) {
    sharedRuntimes.push({ store, manager });
  }
  sharedStore = store;
  sharedManager = manager;
}

function sessionIdFromRpcInput(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const v = o.sessionID ?? o.sessionId ?? o.session_id;
  return typeof v === "string" && v ? v : null;
}

const rpcHandlers = {
  getSnapshot: async (input: unknown) => {
    try {
      const { store, manager, boardId } = pickBestRuntime(sessionIdFromRpcInput(input));
      try {
        manager.sweepIdleWorkers();
      } catch {
        // best-effort sweep
      }
      if (!boardId) {
        return { board: null, empty: true, boardUrl: sharedBoardUrl ?? "", members: [], posts: [], tasks: [], claims: [], graph: [] };
      }
      const snap = store.getSnapshot(boardId, 50);
      return { ...(snap ?? {}), boardUrl: sharedBoardUrl ?? "" };
    } catch {
      return { board: null, empty: true, boardUrl: sharedBoardUrl ?? "", members: [], posts: [], tasks: [], claims: [], graph: [] };
    }
  },
  getBoardInfo: async (input: unknown) => {
    try {
      const { store, boardId } = pickBestRuntime(sessionIdFromRpcInput(input));
      const latest = boardId ? store.getBoard(boardId) : store.getLatestBoard();
      return {
        url: sharedBoardUrl ?? "",
        token: "",
        boardId: latest?.id ?? "",
        title: latest?.title ?? "",
        status: latest?.status ?? "",
      };
    } catch {
      return { url: sharedBoardUrl ?? "", token: "", boardId: "", title: "", status: "" };
    }
  },
};

const KNOWN_ROLES = new Set([
  "explorer",
  "librarian",
  "fixer",
  "designer",
  "observer",
  "oracle",
  "reviewer",
  "orchestrator",
  "council",
]);

function normalizeRole(agentName: unknown): string | null {
  if (!agentName || typeof agentName !== "string") return null;
  const cleaned = agentName.trim().toLowerCase().replace(/^@/, "");
  if (cleaned === "swarm") return "orchestrator";
  if (KNOWN_ROLES.has(cleaned)) return cleaned;
  for (const role of KNOWN_ROLES) {
    if (cleaned.includes(role)) return role;
  }
  return null;
}

const KIND_ENUM = ["brief", "progress", "handoff", "question", "verdict", "done", "alert", "system"];

/** Extracts a usable absolute directory string from a V2 ctx.worktree object or string. */
function normalizeWorktreePath(value: any): string {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (value && typeof value === "object") {
    if (typeof value.directory === "string" && value.directory.trim() !== "") return value.directory;
    if (typeof value.path === "string" && value.path.trim() !== "") return value.path;
  }
  return process.cwd();
}

/**
 * Adapts the V2 runtime's native `ctx.session` API (Colony-shaped:
 * create/prompt/interrupt with flat args) into the SDK-shaped SessionClient
 * that SwarmManager expects, so worker spawning works on desktop V2.
 */
function createV2SessionClient(ctx: any, fallbackDir: string): SessionClient | null {
  const s = ctx?.session;
  if (!s || typeof s !== "object") return null;
  const hasAny = [s.create, s.prompt, s.promptAsync, s.interrupt].some((fn) => typeof fn === "function");
  if (!hasAny) return null;
  const client: SessionClient = {
    session: {
      async create(input) {
        if (typeof s.create !== "function") throw new Error("ctx.session.create unavailable in this runtime.");
        const body = input?.body ?? {};
        const created = await s.create({
          ...(body.parentID ? { parentID: body.parentID } : {}),
          ...(body.title ? { title: body.title } : {}),
          ...(body.agent ? { agent: body.agent } : {}),
          location: { directory: input?.query?.directory ?? fallbackDir },
          ...(body.model
            ? { model: { providerID: body.model.providerID, id: body.model.modelID } }
            : {}),
        });
        const id = created?.id ?? created?.data?.id;
        return { data: id ? { id } : undefined, id };
      },
      async promptAsync(input) {
        if (typeof s.prompt !== "function") throw new Error("ctx.session.prompt unavailable in this runtime.");
        const textPart = (input?.body?.parts ?? []).find((p) => p?.type === "text");
        return s.prompt({
          sessionID: input.path.id,
          text: textPart?.text ?? "",
          ...(input?.body?.agent ? { agent: input.body.agent } : {}),
          delivery: "queue",
        });
      },
      async abort(input) {
        if (typeof s.interrupt === "function") {
          return s.interrupt({ sessionID: input.path.id });
        }
        return undefined;
      },
    },
  };
  return client;
}

async function setupV2(ctx: any) {
  const registrations: Array<{ dispose?: () => void }> = [];
  const sessionAgents = new Map<string, string>();
  const worktree: string = normalizeWorktreePath(ctx?.worktree ?? ctx?.directory);
  const config: SwarmBoardConfig = {};
  const store = new BoardStore(worktree, config.dataDir);
  const stubClient: SessionClient = {
    session: {
      async create() {
        throw new Error("swarm_add requires a session client (available on V1 server runtime)");
      },
    },
  };
  const client: SessionClient =
    createV2SessionClient(ctx, worktree) ?? (ctx?.client as SessionClient | undefined) ?? stubClient;
  const manager = new SwarmManager(store, client, worktree, config);
  publishSharedRuntime(store, manager);
  let boardUrl: string | null = null;
  let holdsHttp = false;
  boardUrl = await acquireSharedHttpServer(6199, store, manager);
  holdsHttp = boardUrl !== null;

  let holdsRpc = false;
  try {
    holdsRpc = await acquireSharedRpc(ctx?.rpc);
  } catch (err) {
    console.warn("[swarm-board] rpc register failed", String((err as any)?.message ?? err));
  }

  const runTool = async (name: string, input: any, tctx: any): Promise<string> => {
    const sessionId = String(tctx?.sessionID ?? tctx?.sessionId ?? input?.sessionID ?? "");
    if (!sessionId) throw new Error(`Tool ${name} requires a sessionID in context.`);
    if (name !== "swarm_start") {
      try {
        manager.onToolActivity(sessionId, name);
      } catch {
        // best-effort heartbeat
      }
    }
    switch (name) {
      case "swarm_start": {
        const { board, tasks } = manager.ensureBoard(sessionId, input?.title, input?.objective, {
          plan: input?.plan,
          tasks: Array.isArray(input?.tasks) ? input.tasks : undefined,
        });
        return JSON.stringify(
          {
            boardId: board.id,
            title: board.title,
            objective: board.objective,
            tasks: tasks.map((t) => ({ seq: t.seq, label: t.label, assignee: t.assigneeName, status: t.status })),
            spannercg: detectSpannerCG(worktree),
            url: boardUrl ?? sharedBoardUrl,
          },
          null,
          2,
        );
      }
      case "swarm_add": {
        const { board } = manager.ensureBoard(sessionId);
        const { member, post, task } = await manager.spawnWorker({
          boardId: board.id,
          coordinatorSessionId: board.coordinatorSessionId,
          name: input.name,
          role: input.role ?? "worker",
          agent: input.agent,
          brief: input.brief,
          workspaceMode: input.workspace,
          model:
            input.providerID && input.modelID
              ? { providerID: input.providerID, modelID: input.modelID }
              : undefined,
        });
        return JSON.stringify(
          {
            member: { name: member.name, role: member.role, sessionId: member.sessionId, state: member.state },
            task: { seq: task.seq, label: task.label, assignee: task.assigneeName, status: task.status },
            briefPostSeq: post.boardSeq,
            url: boardUrl,
          },
          null,
          2,
        );
      }
      case "swarm_status": {
        const { board } = manager.ensureBoard(sessionId);
        try {
          manager.sweepIdleWorkers();
        } catch {
          // best-effort sweep
        }
        return JSON.stringify(
          { url: boardUrl ?? sharedBoardUrl, spannercg: detectSpannerCG(worktree), ...store.getSnapshot(board.id, input?.limit ?? 20) },
          null,
          2,
        );
      }
      case "swarm_kill": {
        const { board } = manager.ensureBoard(sessionId);
        const member = await manager.killWorker(board.id, input.name);
        return JSON.stringify({ killed: member.name, state: member.state }, null, 2);
      }
      case "board_post": {
        const { post, woken, skipped } = await manager.postAndNotify({
          sessionId,
          body: input.body,
          kind: input.kind,
          channel: input.channel,
          notify: input.notify,
        });
        return JSON.stringify(
          { seq: post.boardSeq, channel: post.channel, author: post.authorName, mentions: post.mentions, woken, skipped },
          null,
          2,
        );
      }
      case "board_read": {
        const { board } = manager.ensureBoard(sessionId);
        return JSON.stringify(store.readPosts({ boardId: board.id, since: input?.since, limit: input?.limit, channel: input?.channel, seqs: input?.seqs }), null, 2);
      }
      case "board_claim": {
        const { board, member } = manager.ensureBoard(sessionId);
        if (input.action === "list") return JSON.stringify({ claims: store.listClaims(board.id) }, null, 2);
        if (!input.glob) throw new Error("glob is required for claim/release.");
        if (input.action === "claim") {
          return JSON.stringify({ claimed: store.claimGlob(board.id, input.glob, member.name, sessionId) }, null, 2);
        }
        return JSON.stringify({ released: store.releaseGlob(board.id, input.glob, member.name), glob: input.glob }, null, 2);
      }
      case "board_task": {
        const { board, member } = manager.ensureBoard(sessionId);
        if (input.action === "list") return JSON.stringify({ tasks: store.listTasks(board.id) }, null, 2);
        if (input.action === "create") {
          if (!input.label) throw new Error("label is required for create.");
          return JSON.stringify({ task: store.createTask(board.id, input.label, input.assignee ?? null) }, null, 2);
        }
        if (!input.seq) throw new Error("seq is required for update.");
        return JSON.stringify(
          {
            task: store.updateTask({
              boardId: board.id,
              seq: input.seq,
              status: input.status,
              assigneeName: input.assignee,
              actorRole: member.role,
              actorSessionId: sessionId,
            }),
          },
          null,
          2,
        );
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  };

  const toolDefs: Array<{ name: string; description: string; input: Record<string, any> }> = [
    {
      name: "swarm_start",
      description: "Initialize or update the swarm board for the current session (optionally recording a plan and task list).",
      input: {
        type: "object",
        properties: {
          title: { type: "string" },
          objective: { type: "string" },
          plan: { type: "string" },
          tasks: { type: "array", items: { type: "string" } },
        },
      },
    },
    {
      name: "swarm_add",
      description: "Spawn a persistent swarm worker session with a roster name, role, and brief.",
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          role: { type: "string", default: "worker" },
          agent: { type: "string" },
          brief: { type: "string" },
          workspace: { type: "string", enum: ["inherit", "share", "branch"] },
          providerID: { type: "string" },
          modelID: { type: "string" },
        },
        required: ["name", "brief"],
      },
    },
    {
      name: "swarm_status",
      description: "Show current swarm board status, members, tasks, recent posts, and HTTP board URL.",
      input: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 100 } } },
    },
    {
      name: "swarm_kill",
      description: "Terminate a swarm worker session and clean up its isolated workspace.",
      input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
    {
      name: "board_post",
      description: "Post to the shared swarm board; actionable @mentions wake idle workers without flooding the coordinator on progress posts.",
      input: {
        type: "object",
        properties: {
          body: { type: "string" },
          kind: { type: "string", enum: KIND_ENUM },
          channel: { type: "string" },
          notify: { type: "boolean" },
        },
        required: ["body"],
      },
    },
    {
      name: "board_read",
      description: "Read posts from the shared swarm board (48 KiB cap).",
      input: {
        type: "object",
        properties: {
          since: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 200 },
          channel: { type: "string" },
          seqs: { type: "array", items: { type: "integer", minimum: 1 } },
        },
      },
    },
    {
      name: "board_claim",
      description: "Claim or release an advisory file-glob write scope.",
      input: {
        type: "object",
        properties: { action: { type: "string", enum: ["claim", "release", "list"] }, glob: { type: "string" } },
        required: ["action"],
      },
    },
    {
      name: "board_task",
      description: "Create, assign, list, or update board tasks (closing requires verifier/reviewer).",
      input: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "update", "list"] },
          label: { type: "string" },
          seq: { type: "integer", minimum: 1 },
          assignee: { type: "string" },
          status: { type: "string", enum: ["open", "assigned", "done", "blocked"] },
        },
        required: ["action"],
      },
    },
  ];

  if (ctx?.tool?.transform) {
    registrations.push(
      await ctx.tool.transform((editor: any) => {
        for (const def of toolDefs) {
          editor.add({
            name: def.name,
            description: def.description,
            input: def.input,
            options: { codemode: false },
            execute: async (input: any, tctx: any) => ({ content: await runTool(def.name, input, tctx) }),
          });
        }
      }),
    );
  }

  if (ctx?.session?.hook) {
    registrations.push(
      await ctx.session.hook("context", async (event: any) => {
        const sid = event?.sessionID;
        const agent = event?.agent;
        if (sid && typeof agent === "string" && agent.trim()) {
          sessionAgents.set(String(sid), agent.trim());
          if (sessionAgents.size > 2000) {
            const firstKey = sessionAgents.keys().next().value;
            if (firstKey !== undefined) sessionAgents.delete(firstKey);
          }
        }
      }),
    );
    registrations.push(
      await ctx.session.hook("model.request", async (event: any) => {
        if (!event?.headers) return;
        const providerID = String(event?.model?.providerID || "").toLowerCase();
        if (providerID && providerID !== "brain") return;
        const sid = event?.sessionID;
        if (sid) event.headers["X-Session-Id"] = String(sid);
        const rawAgent = (sid && sessionAgents.get(String(sid))) || event?.agent;
        const role = normalizeRole(rawAgent);
        if (role) event.headers["X-Swarm-Agent"] = role;
        if (process.env.OPENCODE_SWARM_FREE_ONLY === "1") {
          event.headers["X-Swarm-Free-Only"] = "1";
        }
      }),
    );
  }

  return () => {
    for (const reg of registrations) {
      try {
        reg?.dispose?.();
      } catch {
        // ignore cleanup errors
      }
    }
    if (holdsRpc) void releaseSharedRpc();
    if (holdsHttp) void releaseSharedHttpServer();
    unpublishSharedRuntime(store, manager);
    try {
      store.close();
    } catch {
      // ignore
    }
  };
}

const plugin = {
  id: "opencode-mote",
  setup: (context: any) => setupV2(context),
  server: (input: any, options: any) => swarmBoardPlugin(input, options),
  rpc: rpcHandlers,
};

export default plugin;
