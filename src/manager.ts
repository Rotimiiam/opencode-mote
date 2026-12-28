import * as path from "node:path";
import * as os from "node:os";
import * as fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { BoardStore } from "./store.js";
import { detectSpannerCG, spannerCGBriefHint } from "./spannercg.js";
import { Board, BoardPost, BoardTask, Member, ModelRef, PostKind, SwarmBoardConfig, WorkspaceMode } from "./types.js";

const execFileAsync = promisify(execFile);

const COORDINATOR_WAKE_KINDS = new Set<PostKind>(["handoff", "question", "verdict", "done", "alert", "brief"]);
const WAKE_COOLDOWN_MS = 15_000;
const FRESH_WORKING_MS = 5 * 60 * 1000;
const DEFAULT_IDLE_RETIRE_MS = 15 * 60 * 1000;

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
  private lastWakeAt = new Map<string, number>();

  constructor(store: BoardStore, client: SessionClient, worktree: string, config: SwarmBoardConfig = {}) {
    this.store = store;
    this.client = client;
    this.worktree = worktree;
    this.config = config;
  }

  getActiveBoardId(): string | null {
    return this.activeBoardId;
  }

  ensureBoard(
    sessionId: string,
    title?: string,
    objective?: string,
    options?: { plan?: string; tasks?: string[] },
  ): { board: Board; member: Member; tasks: BoardTask[] } {
    const resolved = this.store.resolveBoardForSession(sessionId);
    let board: Board;
    let member: Member;
    if (resolved) {
      this.activeBoardId = resolved.board.id;
      if (title || objective) {
        board = this.store.getOrCreateBoard(resolved.board.coordinatorSessionId, title, objective);
        member = resolved.member;
        this.maybePostStartBrief(board, options?.plan);
      } else {
        board = resolved.board;
        member = resolved.member;
      }
    } else {
      board = this.store.getOrCreateBoard(sessionId, title, objective);
      this.activeBoardId = board.id;
      member = this.store.getMemberByName(board.id, "coordinator")!;
      this.maybePostStartBrief(board, options?.plan);
    }

    if (options?.tasks && options.tasks.length > 0) {
      const existing = new Set(this.store.listTasks(board.id).map((t) => t.label.trim().toLowerCase()));
      for (const raw of options.tasks) {
        const label = String(raw || "").trim();
        if (!label) continue;
        const clipped = label.length > 120 ? label.slice(0, 117).trimEnd() + "..." : label;
        const key = clipped.toLowerCase();
        if (existing.has(key)) continue;
        existing.add(key);
        this.store.createTask(board.id, clipped, null);
      }
    }

    return { board, member, tasks: this.store.listTasks(board.id) };
  }

  /** Post a visible `brief` the first time a board starts, so `swarm_start`
   *  never leaves an apparently-empty board (0 posts) behind. */
  private maybePostStartBrief(board: Board, plan?: string): void {
    try {
      const snap = this.store.getSnapshot(board.id, 1);
      if (snap && snap.posts.length > 0) return;
      const lines = [
        board.objective
          ? `Swarm started: ${board.title}. ${board.objective}`
          : `Swarm board "${board.title}" started. Coordinator ready — spawn workers with swarm_add.`,
      ];
      if (plan && plan.trim()) {
        lines.push("", "Plan:", plan.trim());
      }
      this.store.createPost({ boardId: board.id, authorName: "coordinator", kind: "brief", body: lines.join("\n") });
    } catch {
      // A start-brief is best-effort; never fail ensureBoard because of it.
    }
  }

  async spawnWorker(input: SpawnWorkerInput): Promise<{ member: Member; post: BoardPost; task: BoardTask }> {
    const workspaceMode: WorkspaceMode = input.workspaceMode ?? "inherit";
    let workspaceDir = this.worktree;

    if (workspaceMode === "share" || workspaceMode === "branch") {
      workspaceDir = await this.createWorktree(input.boardId, input.name, workspaceMode);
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
    const taskLabel = rawLabel.length > 120 ? rawLabel.slice(0, 117).trimEnd() + "..." : rawLabel;
    // Reuse an existing open unassigned task matching this worker's brief to avoid duplicates.
    const existingOpen = this.store
      .listTasks(input.boardId)
      .find(
        (t) =>
          t.status === "open" &&
          !t.assigneeName &&
          t.label.trim().toLowerCase() === taskLabel.trim().toLowerCase(),
      );
    const task = existingOpen
      ? this.store.updateTask({
          boardId: input.boardId,
          seq: existingOpen.seq,
          status: "assigned",
          assigneeName: input.name,
          actorRole: "coordinator",
        })
      : this.store.createTask(input.boardId, taskLabel, input.name);

    await this.wakeMember(member, post, true);
    return { member, post, task };
  }

  async postAndNotify(input: {
    sessionId: string;
    body: string;
    kind?: PostKind;
    channel?: string;
    notify?: boolean;
  }): Promise<{ post: BoardPost; woken: string[]; skipped: string[] }> {
    const { board, member } = this.ensureBoard(input.sessionId);
    const post = this.store.createPost({
      boardId: board.id,
      authorName: member.name,
      body: input.body,
      kind: input.kind,
      channel: input.channel,
    });
    if (member.state !== "killed") {
      this.store.updateMemberState(board.id, member.name, "working", {
        activity: `posted #${post.boardSeq} (${post.kind})`,
      });
    }

    // A worker that posts done/verdict has finished: close its open tasks and retire it.
    if (member.role !== "coordinator" && (post.kind === "done" || post.kind === "verdict")) {
      const closed = this.store.closeTasksForAssignee(board.id, member.name, member.sessionId);
      this.store.updateMemberState(board.id, member.name, "stopped", {
        activity: closed.length > 0 ? `finished · closed ${closed.length} task(s)` : "finished",
      });
    }

    const woken: string[] = [];
    const skipped: string[] = [];
    if (input.notify === false) {
      return { post, woken, skipped: ["notify_disabled"] };
    }

    const targets = this.resolveWakeTargets(board.id, post);
    const now = Date.now();
    const wakeCoordinator = process.env.OPENCODE_SWARM_WAKE_COORDINATOR !== "0";

    for (const target of targets) {
      if (target.name === member.name) continue;
      if (target.state === "killed") continue;
      if (target.role === "coordinator") {
        if (!wakeCoordinator) {
          skipped.push(`${target.name}:disabled`);
          continue;
        }
        if (!COORDINATOR_WAKE_KINDS.has(post.kind)) {
          skipped.push(`${target.name}:non_actionable_kind`);
          continue;
        }
      }
      const wakeKey = `${board.id}:${target.name}`;
      const lastWake = this.lastWakeAt.get(wakeKey) ?? 0;
      const isFreshWorking =
        target.state === "working" && target.lastActiveAt > 0 && now - target.lastActiveAt < FRESH_WORKING_MS;
      if (lastWake > 0 && now - lastWake < WAKE_COOLDOWN_MS && isFreshWorking && post.kind !== "alert") {
        skipped.push(`${target.name}:cooldown`);
        continue;
      }
      await this.wakeMember(target, post, false);
      woken.push(target.name);
    }
    return { post, woken, skipped };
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

  /** Retire non-coordinator members that have sat idle (waiting/stale working) beyond the idle window. */
  sweepIdleWorkers(maxIdleMs: number = DEFAULT_IDLE_RETIRE_MS): string[] {
    const retired: string[] = [];
    const now = Date.now();
    let boards: Board[] = [];
    try {
      boards = this.store.listBoards();
    } catch {
      boards = [];
    }
    for (const board of boards) {
      for (const m of this.store.listMembers(board.id)) {
        if (m.name === "coordinator") continue;
        const st = String(m.state || "").toLowerCase();
        if (st === "killed" || st === "stopped") continue;
        if (st !== "waiting" && st !== "working") continue;
        const age = now - (m.lastActiveAt || 0);
        if (age > maxIdleMs) {
          this.store.updateMemberState(board.id, m.name, "stopped", { activity: null });
          retired.push(m.name);
        }
      }
    }
    return retired;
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
    this.lastWakeAt.set(`${member.boardId}:${member.name}`, Date.now());
    this.store.updateMemberState(member.boardId, member.name, "working", {
      activity: isInitial ? "starting brief" : `reading #${post.boardSeq}`,
    });

    const spannerHint = isInitial ? spannerCGBriefHint(detectSpannerCG(member.workspaceDir ?? this.worktree)) : null;
    const promptText = isInitial
      ? [
          `You are swarm worker "${member.name}" (role: ${member.role}) on board ${member.boardId}.`,
          `Workspace: ${member.workspaceDir ?? this.worktree}`,
          `Use board_post / board_read / board_claim / board_task to coordinate with peers and the coordinator.`,
          `Post routine progress with kind="progress" (or notify=false) so you don't queue interruptions.`,
          ...(member.role === "reviewer" || member.role === "verifier"
            ? [`After verifying work, call board_task(action="update", seq=<n>, status="done") so the board tracks completed tasks.`]
            : [`When your work is ready for verification, mention @reviewer with the task seq so they can close it via board_task.`]),
          ...(spannerHint ? [spannerHint] : []),
          `When finished or blocked, post a summary (kind="done" or "alert") mentioning @coordinator and stop (you will sleep at zero tokens until @mentioned again).`,
          ``,
          `Brief (#${post.boardSeq}):`,
          member.brief,
        ].join("\n")
      : [
          `[Mote #${post.boardSeq} in ${post.channel} from @${post.authorName} (${post.kind})]`,
          post.body,
          ``,
          `Use board_read for earlier context and board_post to reply (use kind="progress" for silent updates).`,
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

  private async getGitRoot(dir: string): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync("git", ["-C", dir, "rev-parse", "--show-toplevel"]);
      const root = stdout.trim();
      return root ? path.resolve(root) : null;
    } catch {
      return null;
    }
  }

  private async branchExists(repoRoot: string, branch: string): Promise<boolean> {
    try {
      await execFileAsync("git", ["-C", repoRoot, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
      return true;
    } catch {
      return false;
    }
  }

  private async createWorktree(boardId: string, workerName: string, mode: "share" | "branch"): Promise<string> {
    const repoRoot = await this.getGitRoot(this.worktree);
    if (!repoRoot) {
      throw new Error(
        `Cannot create git worktree for workspace="${mode}" because "${this.worktree}" is not a git repository. Use workspace="inherit" or run inside a git repo.`,
      );
    }

    const base = path.join(os.tmpdir(), "opencode-swarm-worktrees", boardId, workerName);
    fs.mkdirSync(path.dirname(base), { recursive: true });
    try {
      await execFileAsync("git", ["-C", repoRoot, "worktree", "prune"]);
    } catch {
      // best-effort prune
    }
    if (fs.existsSync(base)) {
      await this.removeWorktree(base);
    }

    if (mode === "share") {
      await execFileAsync("git", ["-C", repoRoot, "worktree", "add", "--detach", base, "HEAD"]);
      return base;
    }

    const baseBranch = `swarm/${boardId}/${workerName}`;
    let branch = baseBranch;
    for (let n = 2; n <= 50 && (await this.branchExists(repoRoot, branch)); n++) {
      branch = `${baseBranch}-${n}`;
    }
    await execFileAsync("git", ["-C", repoRoot, "worktree", "add", "-b", branch, base, "HEAD"]);
    return base;
  }

  private async removeWorktree(dir: string): Promise<void> {
    const repoRoot = (await this.getGitRoot(this.worktree)) ?? this.worktree;
    let checkedOutBranch: string | null = null;
    try {
      const { stdout } = await execFileAsync("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"]);
      const b = stdout.trim();
      if (b && b !== "HEAD" && b.startsWith("swarm/")) {
        checkedOutBranch = b;
      }
    } catch {
      // directory may already be gone or detached
    }
    try {
      await execFileAsync("git", ["-C", repoRoot, "worktree", "remove", "--force", dir]);
    } catch {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    try {
      await execFileAsync("git", ["-C", repoRoot, "worktree", "prune"]);
    } catch {
      // best-effort prune
    }
    if (checkedOutBranch) {
      // Only delete if cleanly merged (-d, never -D) so unmerged worker commits are preserved.
      try {
        await execFileAsync("git", ["-C", repoRoot, "branch", "-d", checkedOutBranch]);
      } catch {
        // branch has unmerged commits; keep it intentionally
      }
    }
  }
}
