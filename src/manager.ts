import * as path from "node:path";
import * as os from "node:os";
import * as fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { BoardStore } from "./store.js";
import { Board, BoardPost, BoardTask, Member, ModelRef, PostKind, SwarmBoardConfig, WorkspaceMode } from "./types.js";

const execFileAsync = promisify(execFile);

/** Minimal subset of OpenCode's session client used by SwarmManager. */
export interface SessionClient {
  session: {
    create(input: {
      body?: {
        parentID?: string;
        title?: string;
        agent?: string;
        model?: { providerID: string; modelID: string };
      };
      query?: { directory?: string };
    }): Promise<{
      data?: { id: string };
      id?: string;
    }>;
    promptAsync?(input: {
      path: { id: string };
      body: { parts: Array<{ type: "text"; text: string }>; agent?: string; model?: ModelRef; system?: string };
      query?: { directory?: string };
    }): Promise<unknown>;
    prompt?(input: {
      path: { id: string };
      body: { parts: Array<{ type: "text"; text: string }>; agent?: string; model?: ModelRef; system?: string };
      query?: { directory?: string };
    }): Promise<unknown>;
    abort?(input: { path: { id: string }; query?: { directory?: string } }): Promise<unknown>;
  };
}

export interface SpawnWorkerInput {
  boardId: string;
  coordinatorSessionId: string;
  name: string;
  role: string;
  /** Optional explicit OpenCode agent name (defaults to role when role is not "worker"). */
  agent?: string;
  brief: string;
  workspaceMode?: WorkspaceMode;
  model?: ModelRef;
}

export class SwarmManager {
  private store: BoardStore;
  private client: SessionClient;
  private worktree: string;
  private config: SwarmBoardConfig;
  private activeBoardId: string | null = null;

  constructor(store: BoardStore, client: SessionClient, worktree: string, config: SwarmBoardConfig = {}) {
    this.store = store;
    this.client = client;
    this.worktree = worktree;
    this.config = config;
  }

  getActiveBoardId(): string | null {
    return this.activeBoardId;
  }

  ensureBoard(sessionId: string, title?: string, objective?: string): { board: Board; member: Member } {
    const resolved = this.store.resolveBoardForSession(sessionId);
    if (resolved) {
      this.activeBoardId = resolved.board.id;
      if (title || objective) {
        const updated = this.store.getOrCreateBoard(resolved.board.coordinatorSessionId, title, objective);
        this.maybePostStartBrief(updated);
        return { board: updated, member: resolved.member };
      }
      return resolved;
    }
    const board = this.store.getOrCreateBoard(sessionId, title, objective);
    this.activeBoardId = board.id;
    const member = this.store.getMemberByName(board.id, "coordinator")!;
    this.maybePostStartBrief(board);
    return { board, member };
  }

  /** Post a visible `brief` the first time a board starts, so `swarm_start`
   *  never leaves an apparently-empty board (0 posts) behind. */
  private maybePostStartBrief(board: Board): void {
    try {
      const snap = this.store.getSnapshot(board.id, 1);
      if (snap && snap.posts.length > 0) return;
      const body = board.objective
        ? `Swarm started: ${board.title}. ${board.objective}`
        : `Swarm board "${board.title}" started. Coordinator ready — spawn workers with swarm_add.`;
      this.store.createPost({ boardId: board.id, authorName: "coordinator", kind: "brief", body });
    } catch {
      // A start-brief is best-effort; never fail ensureBoard because of it.
    }
  }

  async spawnWorker(input: SpawnWorkerInput): Promise<{ member: Member; post: BoardPost; task: BoardTask }> {
    const workspaceMode: WorkspaceMode = input.workspaceMode ?? "inherit";
    let workspaceDir = this.worktree;

    if (workspaceMode === "share" || workspaceMode === "branch") {
      workspaceDir = await this.createWorktree(input.boardId, input.name);
    }

    const model = input.model ?? this.config.roleModels?.[input.role] ?? this.config.defaultModel;
    const explicitAgent = input.agent?.trim() || (input.role && input.role !== "worker" ? input.role.trim() : undefined);

    const created = await this.client.session.create({
      body: {
        parentID: input.coordinatorSessionId,
        title: `swarm:${input.name} (${input.role})`,
        ...(explicitAgent ? { agent: explicitAgent } : {}),
        ...(model ? { model: { providerID: model.providerID, modelID: model.modelID } } : {}),
      },
      query: { directory: workspaceDir },
    });

    const childSessionId = created.data?.id ?? created.id;
    if (!childSessionId) {
      throw new Error(`Failed to create OpenCode session for worker "${input.name}".`);
    }

    const member = this.store.addMember({
      boardId: input.boardId,
      name: input.name,
      role: input.role,
      sessionId: childSessionId,
      modelProvider: model?.providerID ?? null,
      modelId: model?.modelID ?? null,
      workspaceDir,
      workspaceMode,
      brief: input.brief,
    });

    const post = this.store.createPost({
      boardId: input.boardId,
      authorName: "coordinator",
      kind: "brief",
      body: `@${input.name} (${input.role}): ${input.brief}`,
    });

    const firstLine = (input.brief || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0);
    const rawLabel = firstLine || `${input.name} (${input.role})`;
    const taskLabel = rawLabel.length > 80 ? rawLabel.slice(0, 77).trimEnd() + "..." : rawLabel;
    const task = this.store.createTask(input.boardId, taskLabel, input.name);

    await this.wakeMember(member, post, true);
    return { member, post, task };
  }

  async postAndNotify(input: {
    sessionId: string;
    body: string;
    kind?: PostKind;
    channel?: string;
  }): Promise<{ post: BoardPost; woken: string[] }> {
    const { board, member } = this.ensureBoard(input.sessionId);
    const post = this.store.createPost({
      boardId: board.id,
      authorName: member.name,
      body: input.body,
      kind: input.kind,
      channel: input.channel,
    });

    const targets = this.resolveWakeTargets(board.id, post);
    const woken: string[] = [];
    for (const target of targets) {
      if (target.name === member.name) continue;
      if (target.state === "killed") continue;
      await this.wakeMember(target, post, false);
      woken.push(target.name);
    }
    return { post, woken };
  }

  async killWorker(boardId: string, name: string): Promise<Member> {
    const member = this.store.getMemberByName(boardId, name);
    if (!member) throw new Error(`Worker "${name}" not found on board ${boardId}.`);
    if (member.name === "coordinator") throw new Error("Cannot kill the coordinator.");

    if (member.sessionId && this.client.session.abort) {
      try {
        await this.client.session.abort({
          path: { id: member.sessionId },
          query: { directory: member.workspaceDir ?? this.worktree },
        });
      } catch {
        // Best-effort abort
      }
    }

    if (
      (member.workspaceMode === "share" || member.workspaceMode === "branch") &&
      member.workspaceDir &&
      member.workspaceDir !== this.worktree
    ) {
      await this.removeWorktree(member.workspaceDir);
    }

    this.store.updateMemberState(boardId, name, "killed", { activity: null });
    for (const t of this.store.listTasks(boardId)) {
      if (t.assigneeName === name && (t.status === "open" || t.status === "assigned")) {
        this.store.updateTask({
          boardId,
          seq: t.seq,
          status: "blocked",
          actorRole: "coordinator",
        });
      }
    }
    this.store.createPost({
      boardId,
      authorName: "coordinator",
      kind: "system",
      body: `Worker @${name} terminated.`,
    });
    return this.store.getMemberByName(boardId, name)!;
  }

  onSessionIdle(sessionId: string): void {
    const resolved = this.store.resolveBoardForSession(sessionId);
    if (!resolved || resolved.member.state === "killed") return;
    this.store.updateMemberState(resolved.board.id, resolved.member.name, "waiting", { activity: null });
  }

  onSessionError(sessionId: string, errorMessage: string): void {
    const resolved = this.store.resolveBoardForSession(sessionId);
    if (!resolved || resolved.member.state === "killed") return;
    this.store.updateMemberState(resolved.board.id, resolved.member.name, "stopped", {
      lastError: errorMessage,
      activity: null,
    });
    this.store.createPost({
      boardId: resolved.board.id,
      authorName: resolved.member.name,
      kind: "alert",
      body: `Session error: ${errorMessage}`,
    });
  }

  onToolActivity(sessionId: string, toolName: string): void {
    const resolved = this.store.resolveBoardForSession(sessionId);
    if (!resolved || resolved.member.state === "killed") return;
    this.store.updateMemberState(resolved.board.id, resolved.member.name, "working", {
      activity: `tool:${toolName}`,
    });
  }

  private resolveWakeTargets(boardId: string, post: BoardPost): Member[] {
    const all = this.store.listMembers(boardId);
    if (post.isAll) {
      return all.filter((m) => m.name !== "coordinator" && m.state !== "killed");
    }
    const mentioned = new Set(post.mentions);
    return all.filter((m) => mentioned.has(m.name) && m.state !== "killed");
  }

  private async wakeMember(member: Member, post: BoardPost, isInitial: boolean): Promise<void> {
    if (!member.sessionId) return;
    this.store.updateMemberState(member.boardId, member.name, "working", {
      activity: isInitial ? "starting brief" : `reading #${post.boardSeq}`,
    });

    const promptText = isInitial
      ? [
          `You are swarm worker "${member.name}" (role: ${member.role}) on board ${member.boardId}.`,
          `Workspace: ${member.workspaceDir ?? this.worktree}`,
          `Use board_post / board_read / board_claim / board_task to coordinate with peers and the coordinator.`,
          `When finished or blocked, post a summary with @coordinator and stop (you will sleep at zero tokens until @mentioned again).`,
          ``,
          `Brief (#${post.boardSeq}):`,
          member.brief,
        ].join("\n")
      : [
          `[Swarm Board #${post.boardSeq} in ${post.channel} from @${post.authorName} (${post.kind})]`,
          post.body,
          ``,
          `Use board_read for earlier context and board_post to reply.`,
        ].join("\n");

    const model: ModelRef | undefined =
      member.modelProvider && member.modelId
        ? { providerID: member.modelProvider, modelID: member.modelId }
        : undefined;
    const agent = member.role && member.role !== "worker" && member.role !== "coordinator" ? member.role : undefined;

    const payload = {
      path: { id: member.sessionId },
      body: {
        parts: [{ type: "text" as const, text: promptText }],
        ...(agent ? { agent } : {}),
        ...(model ? { model } : {}),
      },
      query: { directory: member.workspaceDir ?? this.worktree },
    };

    if (this.client.session.promptAsync) {
      await this.client.session.promptAsync(payload);
    } else if (this.client.session.prompt) {
      // Fire-and-forget fallback if promptAsync is unavailable
      void this.client.session.prompt(payload).catch((err) => {
        this.onSessionError(member.sessionId!, String(err));
      });
    }
  }

  private async createWorktree(boardId: string, workerName: string): Promise<string> {
    const base = path.join(os.tmpdir(), "opencode-swarm-worktrees", boardId, workerName);
    fs.mkdirSync(path.dirname(base), { recursive: true });
    const branch = `swarm/${boardId}/${workerName}`;
    await execFileAsync("git", ["worktree", "add", "-b", branch, base, "HEAD"], { cwd: this.worktree });
    return base;
  }

  private async removeWorktree(dir: string): Promise<void> {
    try {
      await execFileAsync("git", ["worktree", "remove", "--force", dir], { cwd: this.worktree });
    } catch {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
