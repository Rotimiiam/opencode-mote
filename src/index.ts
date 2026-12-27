import { z } from "zod";
import { BoardStore } from "./store.js";
import { HttpBoardServer } from "./http.js";
import { SessionClient, SwarmManager } from "./manager.js";
import { SwarmBoardConfig } from "./types.js";

export * from "./types.js";
export * from "./parser.js";
export * from "./store.js";
export * from "./http.js";
export * from "./manager.js";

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
  const httpServer = new HttpBoardServer(store, () => manager.getActiveBoardId());

  let boardUrl: string | null = null;
  if (config.httpEnabled !== false) {
    try {
      boardUrl = await httpServer.start(config.httpPort ?? 0);
    } catch {
      boardUrl = null;
    }
  }

  return {
    tool: {
      swarm_start: {
        description: "Initialize or update the swarm board for the current session.",
        args: {
          title: z.string().min(1).max(120).optional().describe("Short title for the swarm"),
          objective: z.string().max(4000).optional().describe("High-level goal of the swarm"),
        },
        async execute(args: { title?: string; objective?: string }, ctx: ToolContextLike) {
          const { board } = manager.ensureBoard(ctx.sessionID, args.title, args.objective);
          return JSON.stringify(
            {
              boardId: board.id,
              title: board.title,
              objective: board.objective,
              url: boardUrl,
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
          role: z.string().default("worker").describe("Worker role (e.g. worker, verifier, reviewer, explorer)"),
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
          const { member, post } = await manager.spawnWorker({
            boardId: board.id,
            coordinatorSessionId: board.coordinatorSessionId,
            name: args.name,
            role: args.role ?? "worker",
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
          const snapshot = store.getSnapshot(board.id, args.limit ?? 20);
          return JSON.stringify({ url: boardUrl, ...snapshot }, null, 2);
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
          "Post a message to the shared swarm board. Mentioning @name or @all outside code fences automatically wakes those workers.",
        args: {
          body: z.string().min(1).describe("Post body (max 64 KiB; secrets are automatically redacted)"),
          kind: z
            .enum(["brief", "progress", "handoff", "question", "verdict", "done", "alert", "system"])
            .optional()
            .describe("Post kind (default: progress)"),
          channel: z.string().optional().describe("Channel name (default: #general)"),
        },
        async execute(
          args: {
            body: string;
            kind?: "brief" | "progress" | "handoff" | "question" | "verdict" | "done" | "alert" | "system";
            channel?: string;
          },
          ctx: ToolContextLike,
        ) {
          const { post, woken } = await manager.postAndNotify({
            sessionId: ctx.sessionID,
            body: args.body,
            kind: args.kind,
            channel: args.channel,
          });
          return JSON.stringify(
            {
              seq: post.boardSeq,
              channel: post.channel,
              author: post.authorName,
              mentions: post.mentions,
              woken,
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
      await httpServer.stop();
      store.close();
    },
  };
}

export const server = swarmBoardPlugin;
export default swarmBoardPlugin;
