export type BoardStatus = "running" | "completing" | "completed" | "interrupted";

export type MemberState = "waiting" | "working" | "stopped" | "killed";

export type PostKind =
  | "brief"
  | "progress"
  | "handoff"
  | "question"
  | "verdict"
  | "done"
  | "alert"
  | "system";

export type TaskStatus = "open" | "assigned" | "done" | "blocked";

export type WorkspaceMode = "inherit" | "share" | "branch";

export interface Board {
  id: string;
  title: string;
  objective: string;
  status: BoardStatus;
  coordinatorSessionId: string;
  createdAt: number;
  updatedAt: number;
}

export interface Member {
  id: string;
  boardId: string;
  name: string;
  role: string;
  sessionId: string | null;
  modelProvider: string | null;
  modelId: string | null;
  workspaceDir: string | null;
  workspaceMode: WorkspaceMode;
  brief: string;
  state: MemberState;
  lastReadSeq: number;
  lastPostSeq: number;
  lastPostTime: number;
  activity: string | null;
  lastError: string | null;
  createdAt: number;
  lastActiveAt: number;
}

export interface BoardPost {
  seq: number;
  boardId: string;
  boardSeq: number;
  channel: string;
  authorName: string;
  mentions: string[];
  channelMentions: string[];
  isAll: boolean;
  kind: PostKind;
  body: string;
  createdAt: number;
}

export interface Claim {
  id: number;
  boardId: string;
  globPattern: string;
  ownerName: string;
  ownerSessionId: string | null;
  claimedAt: number;
}

export interface BoardTask {
  id: number;
  boardId: string;
  seq: number;
  label: string;
  assigneeName: string | null;
  status: TaskStatus;
  verdictSessionId: string | null;
  updatedAt: number;
}

export interface MentionEdge {
  from: string;
  to: string;
  count: number;
}

export interface BoardSnapshot {
  board: Board;
  members: Member[];
  posts: BoardPost[];
  postCount?: number;
  claims: Claim[];
  tasks: BoardTask[];
  graph: MentionEdge[];
}

export interface ModelRef {
  providerID: string;
  modelID: string;
}

export interface SwarmBoardConfig {
  /** Base directory for SQLite board DBs. Defaults to ~/.opencode-mote (reads legacy ~/.opencode-swarm-board). */
  dataDir?: string;
  /** Optional default model for spawned workers; omit to inherit coordinator/session default */
  defaultModel?: ModelRef;
  /** Optional per-role model overrides */
  roleModels?: Record<string, ModelRef>;
  /** Enforce file claims in permission.ask (default: false, advisory only) */
  enforceClaims?: boolean;
  /** Start localhost HTTP board UI automatically (default: true) */
  httpEnabled?: boolean;
  /** Port for localhost HTTP board UI (default: 0 = ephemeral) */
  httpPort?: number;
}
