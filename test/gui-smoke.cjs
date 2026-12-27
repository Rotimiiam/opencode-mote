// Smoke test for the native Psychoscript panel (gui/init.js).
// Stubs @opencode/plugin and @opencode/ui, drives one poll + render cycle,
// then posts a new board message and checks the hive graph animates.
"use strict";

const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

const calls = { canvas: [] };

function node(kind, props, children) {
  return { kind, props: props || {}, children: children || [] };
}

const fakeUi = {
  text: (text, props) => node("text", props || {}, [text]),
  row: (props, children) => node("row", props, children),
  col: (props, children) => node("col", props, children),
  box: (props, children) => node("box", props, children),
  button: (props) => node("button", props),
  loader: (props) => node("loader", props),
  canvas: (props, children) => {
    calls.canvas.push(props);
    return node("canvas", props, children);
  },
  embed: (props) => node("embed", props),
  divider: (props) => node("divider", props),
  badge: (props) => node("badge", props),
};

const origLoad = Module._load;
Module._load = function (request) {
  if (request === "@opencode/plugin") {
    return { defineWindow: (fn) => fn };
  }
  if (request === "@opencode/ui") return fakeUi;
  return origLoad.apply(this, arguments);
};

const setup = require(path.join(__dirname, "..", "gui", "init.js"));

function walk(n, pred, out) {
  out = out || [];
  if (!n || typeof n !== "object") return out;
  if (pred(n)) out.push(n);
  for (const c of n.children || []) walk(c, pred, out);
  return out;
}

const baseMembers = [
  { name: "coordinator", role: "coordinator", state: "working", activity: "planning" },
  { name: "alice", role: "worker", state: "working" },
  { name: "bob", role: "verifier", state: "waiting" },
];

let snapshot = {
  board: { id: "b1", title: "Hive test", objective: "Build the hive", status: "active" },
  members: baseMembers,
  posts: [
    { boardSeq: 1, authorName: "coordinator", mentions: ["alice"], kind: "brief", body: "@alice start on the graph", createdAt: 1750000000000 },
  ],
  tasks: [{ seq: 1, label: "Build graph", assigneeName: "alice", status: "assigned" }],
  claims: [],
  graph: [{ from: "coordinator", to: "alice", count: 1 }],
  boardUrl: "http://127.0.0.1:6199/",
};

let refreshCount = 0;
let spec = null;

let embedState = { status: "ready", loading: false, url: "http://127.0.0.1:6199/" };
let embedClosed = 0;
const EmbedsMock = {
  Available: () => true,
  CreateAsync: async () => "embed-42",
  State: () => embedState,
  Navigate() {},
  Close() { embedClosed += 1; },
  PostMessage() {},
  Changed: { Connect() {} },
};

const ctx = {
  GetService(name) {
    if (name === "Server") {
      return {
        RpcAsync: async () => ({ ok: true, json: snapshot }),
      };
    }
    if (name === "System") return { OpenExternal() {} };
    if (name === "Store") return { Value: () => ({ Get: () => ({ sidebarShow: true }) }) };
    if (name === "Embeds") return EmbedsMock;
    if (name === "Browser") return { Engine: () => ({ state: "ok" }), Prepare() {} };
    if (name === "Theme") return { IsDark: () => true, Resolve: () => "#000", Font: () => "sans" };
    if (name === "Layout") return { SideWidth: () => 480, ResizeSide() {} };
    return {};
  },
  AddPanel(s) {
    spec = s;
    return {
      Refresh() {
        refreshCount += 1;
      },
    };
  },
  Disposing: { Connect() {} },
};

setup(ctx);
assert.ok(spec, "AddPanel was called");

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

(async () => {
  await wait(60); // initial poll
  const loadingTree = spec.render({ reducedMotion: false }); // triggers embed creation
  const loadingText = walk(loadingTree, (n) => n.kind === "text" && String(n.children && n.children[0]).includes("Loading Swarm Board"));
  assert.equal(loadingText.length, 1, "loading state shown while embed starts");
  await wait(20);
  const embedTree = spec.render({ reducedMotion: false });
  const embedded = walk(embedTree, (n) => n.kind === "embed");
  assert.equal(embedded.length, 1, "Colony-style embedded board view rendered");
  assert.equal(embedded[0].props.embed, "embed-42", "embed id wired");
  assert.ok(walk(embedTree, (n) => n.kind === "button" && n.props.key === "swarm-view-toggle").length === 1, "Web/Native toggle present");

  // Switch to native fallback view for the rest of the assertions.
  const toggle = walk(embedTree, (n) => n.kind === "button" && n.props.key === "swarm-view-toggle")[0];
  toggle.props.onPress();
  const tree1 = spec.render({ reducedMotion: false });
  const canvases1 = walk(tree1, (n) => n.kind === "canvas");
  assert.equal(canvases1.length, 1, "one hive canvas rendered");
  assert.deepEqual(canvases1[0].props.viewBox, [450, 300], "viewBox is [width, height] per opencode.d.ts");
  const shapes1 = canvases1[0].props.shapes;
  assert.ok(Array.isArray(shapes1) && shapes1.length > 20, "canvas has backdrop, honeycomb, nectar cells, bees, and graph shapes");
  assert.ok(shapes1[0].kind === "rect" && shapes1[0].gradient && shapes1[0].gradient.kind === "radial", "cozy beeswax gradient backdrop rect rendered");
  const combPath = shapes1.find((s) => s.kind === "path" && !Array.isArray(s.dash) && typeof s.d === "string" && s.d.length > 200);
  assert.ok(combPath && combPath.stroke && !combPath.fill, "honeycomb uses stroke not fill");

  const polys = shapes1.filter((s) => s.kind === "polygon");
  assert.ok(polys.length >= 60, "outer comb + ring cells + queen cell + bees rendered (polys=" + polys.length + ")");
  const gradients = shapes1.filter((s) => s.gradient && s.gradient.kind === "radial");
  assert.ok(gradients.length >= 12, "honey gradients applied to cells and bees (gradients=" + gradients.length + ")");
  const dashed = shapes1.filter((s) => s.kind === "path" && Array.isArray(s.dash));
  assert.equal(dashed.length, 1, "one animated mention edge");
  assert.ok(typeof dashed[0].strokeWidth === "number" && dashed[0].width === undefined, "dashed path uses strokeWidth");
  assert.ok(dashed[0].dashOffset < 0, "dashOffset is negative (flowing)");

  // New post arrives -> pulse + fluttering bee on second render.
  snapshot = {
    ...snapshot,
    posts: [
      ...snapshot.posts,
      { boardSeq: 2, authorName: "alice", mentions: ["bob"], kind: "handoff", body: "@bob verify the graph", createdAt: 1750000001000 },
    ],
    graph: [
      ...snapshot.graph,
      { from: "alice", to: "bob", count: 1 },
    ],
  };
  const btn = walk(tree1, (n) => n.kind === "button" && n.props.key === "sb-refresh")[0];
  assert.ok(btn, "refresh button present");
  btn.props.onPress();
  await wait(60);

  calls.canvas.length = 0;
  const tree2 = spec.render({ reducedMotion: false });
  const canvases2 = walk(tree2, (n) => n.kind === "canvas");
  assert.equal(canvases2.length, 1);
  const shapes2 = canvases2[0].props.shapes;
  const dashed2 = shapes2.filter((s) => s.kind === "path" && Array.isArray(s.dash));
  assert.equal(dashed2.length, 2, "two animated mention edges after second post");
  const brightEdge = dashed2.some((s) => s.stroke === "#E3B564");
  assert.ok(brightEdge, "pulse highlights the fresh edge");
  const halos = shapes2.filter((s) => s.kind === "circle" && s.stroke === "#E3B564");
  assert.equal(halos.length, 1, "pulse halo on the new author node");
  const wingPolys = shapes2.filter((s) => s.kind === "polygon" && s.gradient && s.gradient.kind === "linear");
  assert.ok(wingPolys.length >= 6, "bees with translucent wing gradients rendered (wings=" + wingPolys.length + ")");

  // Reduced motion: no dashes animation (dashOffset 0).
  const tree3 = spec.render({ reducedMotion: true });
  const shapes3 = walk(tree3, (n) => n.kind === "canvas")[0].props.shapes;
  const d3 = shapes3.filter((s) => s.kind === "path" && Array.isArray(s.dash));
  assert.ok(d3.every((s) => s.dashOffset === 0), "reduced motion freezes dashes");

  // Empty/idle board still renders the living cozy hive diorama.
  snapshot = { board: null, empty: true, members: [], posts: [], tasks: [], claims: [], graph: [], boardUrl: "" };
  btn.props.onPress();
  await wait(60);
  const treeIdle = spec.render({ reducedMotion: false });
  const idleCanvases = walk(treeIdle, (n) => n.kind === "canvas" && n.props.key === "sb-hive-idle-canvas");
  assert.equal(idleCanvases.length, 1, "idle hive diorama canvas rendered when no board");
  assert.deepEqual(idleCanvases[0].props.viewBox, [450, 300], "idle canvas viewBox is [width, height]");
  assert.ok(idleCanvases[0].props.shapes.length > 60, "idle hive has backdrop, comb cells, queen, and ambient bees");

  assert.ok(refreshCount >= 2, "contrib.Refresh called after polls");
  console.log("GUI_SMOKE_OK canvases=" + calls.canvas.length + " shapes=" + shapes1.length + "/" + shapes2.length);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
