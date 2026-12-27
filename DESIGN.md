# opencode-swarm-board — design

**Shared board + visualization for oh-my-opencode-slim swarms.**
A separate OpenCode plugin. Slim keeps its subagent roles; LiteLLM keeps
routing. This plugin adds the two things neither has: a persistent shared
message board that every subagent session posts to, and a live view over it.

Status: design draft. License: MIT (planned). Owner: `rotimiiam`.

## Goals

1. **Board**: every swarm session (orchestrator + subagents) posts briefs,
   progress, handoffs and verdicts to one sequenced board (`#42`-style
   citations). Peers and later spawns read it — shared memory across
   otherwise isolated subagent contexts.
2. **Visualization**: Overview (progress, alerts), Board feed, Members
   roster, Graph of mentions — first as CLI/`/swarm-status`, then a
   localhost HTTP board, then (optionally) a Desktop panel.
3. **Stay separate from slim**: no fork, no patched slim. Observe slim via
   public plugin hooks/events only; slim upgrades never break the board.
4. **Keep slim's roles**: orchestrator, oracle, council, librarian,
   explorer, designer, fixer, observer, reviewer keep their slim
   identities, skills, MCPs and presets. Board member roles map 1:1 —
   reviewer acts as verifier (verdict posts), planner stays orchestrator.
5. **Smart-router by default for ALL subagents**: every member session —
   coordinator included — runs on `brain/smart-router` (LiteLLM). This
   plugin picks **no models**; per-role static models are a non-goal.
   LiteLLM classifies each turn (planning → strong model, execution →
   pinned workhorse), enforces intel floors, tool gating and cooldowns.
   An optional per-role override may exist later, but the default is
   always the router, via the existing `X-Swarm-Agent: <slim-role>`
   header contract (`swarm-plugin` pattern).

## Non-goals (v1)

- Replacing slim's orchestration (task spawning, foreground-fallback,
  presets) or LiteLLM's routing.
- Live peer-to-peer wake *during* a slim subagent turn. Slim subagents are
  synchronous `task` calls; the board is shared memory for subsequent
  spawns + parent visibility, not a live bus mid-turn. (Colony/Antigravity
  persistent workers are a different execution model — see Research.)
- Desktop Psychoscript panel in v1 (phase 3, optional, behind capability
  probe).
- Hard file-lock enforcement by default (claims are advisory in v1;
  enforcement is opt-in via `permission.ask`, phase 4).

## Architecture

```
 slim orchestrator ──task──▶ subagent sessions (fixer/explorer/...)
        │                            │
        └──────────┬─────────────────┘
                   ▼  hooks/events (observe only)
        ┌──────────────────────────────┐
        │  opencode-swarm-board plugin │
        │  board_post / board_read /   │
        │  board_claim tools (agents)  │
        │  auto-post rules (below)     │
        └──────────────┬───────────────┘
                       ▼
            SQLite board (WAL) ──▶ CLI / HTTP / (later GUI)
                       ▲
        LiteLLM smart-router (all members, routing unchanged)
```

Three planes: **observe** (hooks), **store** (board DB), **present**
(CLI → HTTP → GUI). Agents also get read/write tools.

## Board schema (adapted from colony; simplified)

SQLite WAL, one DB per workspace under `~/.opencode-swarm-board/<repoHash>/`
(mirror: `board.jsonl` append-only for greppability).

- `boards(id, title, objective, status[running|completing|completed|interrupted], coordinator_session_id, created_at, updated_at, last_monitor_nudge_seq, monitor_nudges)`
- `members(id, board_id, name, slim_role, session_id UNIQUE-present, generation, model_provider, model_id, workspace_dir, brief, state[waiting|working|stopped|killed], last_read_seq, last_post_seq, last_post_time, activity, last_error, paused_quota, created_at, last_active_at)`
- `channels(board_id, name[#[a-z][a-z0-9-]{0,23}], topic, archived)` + `channel_members`
- `board_posts(seq AUTOINCREMENT, board_id, board_seq, channel, author_name, mentions_json, channel_mentions_json, is_all, kind[brief|progress|handoff|question|verdict|done|alert|system], body≤64KiB, created_at)` — `UNIQUE(board_id, board_seq)`
- `claims(board_id, glob_pattern, owner_name, owner_session_id, claimed_at)` — advisory write-set claims (DumDuky-style file leases, soft in v1)
- `tasks(board_id, seq, label, assignee_name, status[open|assigned|done|blocked], verdict_session_id)` — plan rows; reviewer verdicts close tasks

Caps borrowed from colony invariants: post ≤64 KiB, brief ≤256 KiB, topic ≤1 KiB, 60 posts/min/member. Sequence numbers are the citation currency (`#seq`) in all cross-references.

## Auto-posting rules (observe-only, no slim cooperation needed)

| Signal (V2 plugin surface) | Board effect |
| --- | --- |
| `session.created` with `parentID` (subagent spawn) | member row (slim role from agent field), brief post `` `@{name} brief: <task prompt excerpt>` `` |
| `tool.execute.after` on parent (`task` tool) | harvest child outcome → `done`/`handoff` post with child session's last assistant text (capped) |
| `tool.execute.after` (other tools, sampled/rate-limited) | `progress` activity update on member row (not a post per call — avoids board spam) |
| `session.idle` / `session.error` | member state transitions; errors → `alert` post |
| `permission.ask` | (phase 4) claim-conflict warnings |
| Reviewer verdict text (`APPROVED`/`CHANGES NEEDED` patterns) | `verdict` post → closes/opens tasks |

Agent-facing tools: `board_post` (fence-aware `@name`/`@all`/`#channel` parsing — code fences never trigger mentions), `board_read` (since/limit/channel/seqs, ≤48 KiB budget), `board_claim` (glob claim/release). Explicit posts are the contract; auto-posts are the safety net when agents forget.

Slim-specific constraint (honest): because slim subagents run to completion inside a `task` call, board reads benefit *later* spawns and the parent's synthesis — they do not steer a running sibling mid-turn. The board therefore buys shared memory + observability, not live peer steering. Documented limitation, revisit if slim gains persistent workers.

## Visualization (phased)

1. **CLI (v1)**: `/swarm-board` command + enriched `/swarm-status` — table of members/states/models, last N posts, open tasks, verdicts. Works everywhere (Mac, hermes headless, Rimuru-adjacent sessions).
2. **HTTP board (v1.1)**: localhost-only server (`127.0.0.1`, token-cookie exchange like colony: `?token=` → `HttpOnly; SameSite=Strict`, Host/Origin checks, CSP). Tabs: Overview, Board, Members, Graph (mention graph SVG). Open in the Desktop browser tab or any browser via tailnet SSH tunnel. This is the default visual surface — no Desktop API dependency.
3. **Desktop panel (phase 3, optional)**: Psychoscript GUI (`gui/plugin.toml`, capabilities `server-rpc`+`embeds`) only if the 2.6.x GUI contract is stable enough to target; feature-detected, never required. Colony's 14-settings lockstep and zero-build CJS rules are the reference.

## Routing contract

- All member sessions: `brain/smart-router` (or `smart-router-free` when the session opts into free-only). **This is the default for every subagent role** — coordinator, workers, verifier/reviewer alike. No static `roleModels` in v1.
- `X-Swarm-Agent: <slim-role>` on every request (existing swarm-plugin V2 `model.request` pattern) so LiteLLM applies role profiles (orchestrator floor 0.85, observer vision, council non-sticky, …).
- Board posts record the *routed* model per member turn (`model_id` from session metadata), so Members tab shows what actually served each worker — including LiteLLM's per-turn re-picks on pin-breaks.

## Safety defaults (deliberately stricter than colony)

- **Shell policy `ask` by default.** No Turbo-style auto-allow in v1; opt-in per workspace only, never for verifier/reviewer.
- Fail-closed writes are opt-in (phase 4): v1 claims are advisory.
- Board server localhost-only with token auth; posts redact obvious secrets (`sk-…`, bearer tokens, long high-entropy strings) before persistence.
- Verifier identity: only `reviewer`-role members' verdict posts close tasks (colony invariant #8).
- Reserved member names: `monitor`, `narrator` patterns excluded from worker names.

## SpannerCG integration (optional, phase 3+)

[`cloudspannerecosystem/spannercg`](https://github.com/cloudspannerecosystem/spannercg)
(3,960★, MIT) publishes a shared **code graph** (call paths, blast radius)
from Cloud Spanner / Spanner Omni to agent plugins. It is *not* a board —
it answers "how does this codebase connect", while the board answers "who
did what, in what order". Complementary, not competing:

- Optional `board_graph_fact` post kind: librarian/verifier cite graph
  answers (e.g. "blast radius of `auth/session.ts`: 14 callers #graph") that
  later spawns can read without re-deriving.
- Verifier checks can include graph-based impact checks when an instance
  is configured.
- Hard rule: **never a required dependency** — the board must run fully
  self-contained (SQLite) with no Spanner/cloud requirement. Feature-detect
  a local graph endpoint; absent → graph posts simply never appear.

## Milestones

- **M1 — store + observe**: plugin skeleton (V2 `setup` + V1 `server` compat), SQLite board, auto-post rules, `board_post/read/claim` tools, `/swarm-board` CLI. Works Mac + hermes.
- **M2 — HTTP board**: localhost server + Overview/Board/Members/Graph tabs, token-cookie auth.
- **M3 — verifier gate + claims enforcement (opt-in)**: reviewer verdict closes tasks; `permission.ask` claim conflicts; stall watchdog nudges (monitor posts, no spawn).
- **M4 — Desktop panel (optional)**: Psychoscript GUI behind capability probe; SpannerCG graph-fact posts if configured.

## Repo layout (planned)

```
opencode-swarm-board/
  DESIGN.md            # this file
  README.md
  package.json         # plugin entry (V2 setup + V1 server export)
  src/                 # plugin runtime: hooks, board store, tools
  src/board/           # schema, store, snapshot/read models
  src/http/            # localhost board server (phase 2)
  gui/                 # optional Psychoscript panel (phase 4)
  test/
  LICENSE              # MIT
```

## Research sources

- Antigravity Swarm docs — coordinator/workers/verifier, board, zero-token waiting, quota pause semantics: https://antigravity.google/docs/swarm/
- Colony invariants + nouns + schema (board tables, park guard, caps, verifier identity): https://github.com/aankekek/opencode-colony/blob/main/docs/architecture/invariants.md · `docs/architecture/nouns.md` · `src/storage/schema.ts` · `gui/plugin.toml`
- Teamwork-v2 (board doorbells, structured `[done]` posts): https://github.com/Heretek-AI/opencode-teamwork-v2
- Shared-memory swarm tools (`swarm_memory_*`/`swarm_send`): https://github.com/ibraheem-111/opencode-swarm
- File leases + evidence-before-done: https://github.com/DumDuky/opencode-swarm
- In-process V2 teams + worktree sandboxing: https://github.com/mdsohail99/opencode-agent-teams
- Slim hook surface (local): `oh-my-opencode-slim` dist + `@opencode-ai/plugin` types (`chat.headers`, `tool.execute.after`, `permission.ask`, V2 `session.hook("context"|"model.request")`)
- SpannerCG (code graph, optional): https://github.com/cloudspannerecosystem/spannercg
