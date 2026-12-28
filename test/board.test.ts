import test from "node:test";
import assert from "node:assert/strict";
import { parseMentions, redactSecrets, validateMemberName, matchGlob } from "../src/parser.js";
import { BoardStore } from "../src/store.js";
import { HttpBoardServer } from "../src/http.js";
import { SessionClient, SwarmManager } from "../src/manager.js";

test("parser: fence-aware mentions and channels", () => {
  const body = [
    "Hey @alice and @bob, check #backend.",
    "```ts",
    "// @ignored and @all and #fake",
    "```",
    "Also ignore `@inline` but ping @all.",
  ].join("\n");

  const parsed = parseMentions(body);
  assert.deepEqual(parsed.mentions, ["alice", "bob"]);
  assert.deepEqual(parsed.channelMentions, ["#backend"]);
  assert.equal(parsed.isAll, true);
});

test("parser: secret redaction", () => {
  const raw = "key=sk-1234567890abcdefghijklmnop token=ghp_1234567890abcdefghij1234";
  const clean = redactSecrets(raw);
  assert.ok(!clean.includes("sk-1234"));
  assert.ok(!clean.includes("ghp_1234"));
  assert.ok(clean.includes("[REDACTED_API_KEY]"));
  assert.ok(clean.includes("[REDACTED_GH_TOKEN]"));
});

test("parser: member name validation and glob matching", () => {
  assert.equal(validateMemberName("worker-1").ok, true);
  assert.equal(validateMemberName("coordinator").ok, false);
  assert.equal(validateMemberName("all").ok, false);
  assert.equal(validateMemberName("BadName").ok, false);

  assert.equal(matchGlob("src/auth/**", "src/auth/login.ts"), true);
  assert.equal(matchGlob("src/auth/**", "src/ui/button.ts"), false);
  assert.equal(matchGlob("*.md", "README.md"), true);
});

test("store: board, posts, claims, and verifier gate", () => {
  const store = new BoardStore(":memory:");
  try {
    const board = store.getOrCreateBoard("ses_coord", "Test Swarm", "Ship feature");
    const w1 = store.addMember({ boardId: board.id, name: "alice", role: "worker", sessionId: "ses_a" });
    const v1 = store.addMember({ boardId: board.id, name: "check", role: "verifier", sessionId: "ses_v" });
    assert.equal(w1.state, "waiting");
    assert.equal(v1.role, "verifier");

    const p1 = store.createPost({ boardId: board.id, authorName: "coordinator", body: "@alice please build auth" });
    assert.equal(p1.boardSeq, 1);
    assert.deepEqual(p1.mentions, ["alice"]);

    const task = store.createTask(board.id, "Implement auth", "alice");
    assert.equal(task.status, "assigned");

    assert.throws(() => {
      store.updateTask({ boardId: board.id, seq: task.seq, status: "done", actorRole: "worker" });
    }, /Verifier gate/);

    const closed = store.updateTask({
      boardId: board.id,
      seq: task.seq,
      status: "done",
      actorRole: "verifier",
      actorSessionId: "ses_v",
    });
    assert.equal(closed.status, "done");
    assert.equal(closed.verdictSessionId, "ses_v");

    store.claimGlob(board.id, "src/auth/**", "alice", "ses_a");
    assert.equal(store.findClaimConflicts(board.id, "src/auth/jwt.ts", "bob").length, 1);
    assert.equal(store.findClaimConflicts(board.id, "src/auth/jwt.ts", "alice").length, 0);
  } finally {
    store.close();
  }
});

test("manager: spawn worker, @mention wakeup, and kill", async () => {
  const store = new BoardStore(":memory:");
  const prompts: Array<{ id: string; text: string }> = [];
  const aborted: string[] = [];
  let seq = 1;

  const mockClient: SessionClient = {
    session: {
      async create() {
        return { data: { id: `ses_worker_${seq++}` } };
      },
      async promptAsync(input) {
        prompts.push({ id: input.path.id, text: input.body.parts[0].text });
      },
      async abort(input) {
        aborted.push(input.path.id);
      },
    },
  };

  try {
    const mgr = new SwarmManager(store, mockClient, "/tmp");
    const { board } = mgr.ensureBoard("ses_coord", "Demo");
    const { member } = await mgr.spawnWorker({
      boardId: board.id,
      coordinatorSessionId: "ses_coord",
      name: "alice",
      role: "worker",
      brief: "Build the parser",
    });
    assert.equal(member.sessionId, "ses_worker_1");
    assert.equal(prompts.length, 1);

    mgr.onSessionIdle("ses_worker_1");
    assert.equal(store.getMemberByName(board.id, "alice")?.state, "waiting");

    const { woken } = await mgr.postAndNotify({
      sessionId: "ses_coord",
      body: "@alice also add tests",
      kind: "handoff",
    });
    assert.deepEqual(woken, ["alice"]);
    assert.equal(prompts.length, 2);

    await mgr.killWorker(board.id, "alice");
    assert.deepEqual(aborted, ["ses_worker_1"]);
    assert.equal(store.getMemberByName(board.id, "alice")?.state, "killed");
  } finally {
    store.close();
  }
});

test("store: non-string worktree (V2 ctx object) does not crash", () => {
  const store = new BoardStore({ directory: "/tmp/swarm-board-test-wt" } as any);
  try {
    assert.ok(store.getLatestBoard() === null);
  } finally {
    store.close();
  }
  const store2 = new BoardStore(undefined as any);
  try {
    assert.ok(store2.getLatestBoard() === null);
  } finally {
    store2.close();
  }
});

test("http: token auth and snapshot endpoint", async () => {
  const store = new BoardStore(":memory:");
  const board = store.getOrCreateBoard("ses_coord", "HTTP Test");
  const server = new HttpBoardServer(store, () => board.id);
  try {
    const authedUrl = await server.start(0);
    const baseUrl = server.getBaseUrl();

    const unauth = await fetch(`${baseUrl}/api/snapshot`);
    assert.equal(unauth.status, 401);

    const exchange = await fetch(authedUrl, { redirect: "manual" });
    assert.equal(exchange.status, 302);
    const cookie = exchange.headers.get("set-cookie");
    assert.ok(cookie && cookie.includes("HttpOnly"));

    const snapRes = await fetch(`${baseUrl}/api/snapshot`, {
      headers: { Cookie: cookie.split(";")[0] },
    });
    assert.equal(snapRes.status, 200);
    const snap = (await snapRes.json()) as any;
    assert.equal(snap.board.title, "HTTP Test");

    // GUI discovery endpoint: no auth required (loopback bind only)
    const guiInfoRes = await fetch(`${baseUrl}/api/gui-info`);
    assert.equal(guiInfoRes.status, 200);
    const guiInfo = (await guiInfoRes.json()) as any;
    assert.equal(guiInfo.ok, true);
    assert.equal(guiInfo.board.title, "HTTP Test");
    assert.ok(guiInfo.url.includes("token="));

    // Embedded (sidebar) access: ?embedded=1 exchanges for auth cookie
    const embeddedRes = await fetch(`${baseUrl}/?embedded=1`, { redirect: "manual" });
    assert.equal(embeddedRes.status, 302);
    const embeddedCookie = embeddedRes.headers.get("set-cookie");
    assert.ok(embeddedCookie && embeddedCookie.includes("HttpOnly"));
  } finally {
    await server.stop();
    store.close();
  }
});

test("manager: forwards OpenCode agent name for role and explicit override", async () => {
  const store = new BoardStore(":memory:");
  const createdBodies: Array<{ title?: string; agent?: string }> = [];
  const promptAgents: Array<string | undefined> = [];
  let seq = 1;

  const mockClient: SessionClient = {
    session: {
      async create(input) {
        createdBodies.push({ title: input.body?.title, agent: input.body?.agent });
        return { data: { id: `ses_agent_${seq++}` } };
      },
      async promptAsync(input) {
        promptAgents.push(input.body.agent);
      },
    },
  };

  try {
    const mgr = new SwarmManager(store, mockClient, "/tmp");
    const { board } = mgr.ensureBoard("ses_coord", "Agents Demo");

    // Non-worker role defaults agent to role.
    await mgr.spawnWorker({
      boardId: board.id,
      coordinatorSessionId: "ses_coord",
      name: "fix1",
      role: "fixer",
      brief: "Fix the bug",
    });
    // Explicit agent override wins over role.
    await mgr.spawnWorker({
      boardId: board.id,
      coordinatorSessionId: "ses_coord",
      name: "scout1",
      role: "worker",
      agent: "explore",
      brief: "Explore the codebase",
    });
    // Plain worker without override omits agent.
    await mgr.spawnWorker({
      boardId: board.id,
      coordinatorSessionId: "ses_coord",
      name: "gen1",
      role: "worker",
      brief: "General task",
    });

    assert.equal(createdBodies[0].agent, "fixer");
    assert.equal(createdBodies[1].agent, "explore");
    assert.equal(createdBodies[2].agent, undefined);
    assert.equal(promptAgents[0], "fixer");
    assert.equal(promptAgents[1], undefined);
    assert.equal(promptAgents[2], undefined);
  } finally {
    store.close();
  }
});

test("manager: ensureBoard posts a start brief exactly once", () => {
  const store = new BoardStore(":memory:");
  const mockClient: SessionClient = {
    session: {
      async create() {
        return { data: { id: "ses_unused" } };
      },
      async promptAsync() {},
    },
  };
  try {
    const mgr = new SwarmManager(store, mockClient, "/tmp");
    const { board } = mgr.ensureBoard("ses_coord", "Start Demo", "Ship the thing");
    let snap = store.getSnapshot(board.id, 10);
    assert.equal(snap?.posts.length, 1);
    assert.equal(snap?.posts[0].kind, "brief");
    assert.match(snap?.posts[0].body ?? "", /Ship the thing/);

    // Re-ensuring with an objective must not spam another brief.
    mgr.ensureBoard("ses_coord", "Start Demo", "Ship the thing");
    snap = store.getSnapshot(board.id, 10);
    assert.equal(snap?.posts.length, 1);
  } finally {
    store.close();
  }
});

test("manager: spawnWorker creates an assigned task and killWorker marks it blocked", async () => {
  const store = new BoardStore(":memory:");
  let seq = 1;
  const mockClient: SessionClient = {
    session: {
      async create() {
        return { data: { id: `ses_w_${seq++}` } };
      },
      async promptAsync() {},
    },
  };
  try {
    const mgr = new SwarmManager(store, mockClient, "/tmp");
    const { board } = mgr.ensureBoard("ses_coord", "Tasks Demo", "Build board");
    const { task } = await mgr.spawnWorker({
      boardId: board.id,
      coordinatorSessionId: "ses_coord",
      name: "alpha",
      role: "fixer",
      brief: "Fix the broken task counter\nAdditional details on line two.",
    });

    assert.equal(task.seq, 1);
    assert.equal(task.label, "Fix the broken task counter");
    assert.equal(task.assigneeName, "alpha");
    assert.equal(task.status, "assigned");

    let snap = store.getSnapshot(board.id, 10);
    assert.equal(snap?.tasks.length, 1);

    await mgr.killWorker(board.id, "alpha");
    snap = store.getSnapshot(board.id, 10);
    assert.equal(snap?.tasks[0].status, "blocked");
  } finally {
    store.close();
  }
});
