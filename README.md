# Mote (`opencode-mote`)

Live multi-agent crew overlay and shared SQLite board for OpenCode — persistent workers, `@mention` wakeups, verifier-gated tasks, advisory file claims, canonical git worktrees, and an embedded side panel with animated little worker motes.

![Mote in OpenCode](assets/mote-screenshot.webp)

*(Previously named `opencode-swarm-board`. Existing boards under `~/.opencode-swarm-board/` continue to load automatically alongside `~/.opencode-mote/`.)*

## Quick install (paste into OpenCode)

Copy and paste this prompt directly into your OpenCode session:

```text
Install the Mote OpenCode plugin from https://github.com/Rotimiiam/opencode-mote.git.

1. Check Node.js >= 22.5.0 is available (required for built-in node:sqlite).
2. Clone https://github.com/Rotimiiam/opencode-mote.git to ~/opencode-mote (or pull origin main if it already exists).
3. Inside ~/opencode-mote, run `npm install` and `npm test` (confirm tests and GUI smoke check pass).
4. Back up ~/.config/opencode/opencode.json, add the absolute path to ~/opencode-mote in the top-level `plugin` array (replacing any old opencode-swarm-board entry), and preserve existing keys and file permissions.
5. Copy ~/opencode-mote/commands/mote.md to ~/.config/opencode/commands/mote.md.
6. Verify `~/.config/opencode/opencode.json` is valid JSON, report what changed, and tell me to restart OpenCode (and click Enable on the Mote trust prompt if shown — it only requests `server-rpc` and `embeds`).
```

## Manual install

**Requirements:** Node.js `>= 22.5.0` (built-in `node:sqlite`), Git, and OpenCode.

```bash
git clone https://github.com/Rotimiiam/opencode-mote.git ~/opencode-mote
cd ~/opencode-mote
npm install
npm test
mkdir -p ~/.config/opencode/commands
cp commands/mote.md ~/.config/opencode/commands/mote.md
```

Add the absolute path to your `plugin` array in `~/.config/opencode/opencode.json`:

```json
{
  "plugin": [
    "/absolute/path/to/opencode-mote"
  ]
}
```

Restart OpenCode and approve the **Mote** plugin prompt (`server-rpc` and `embeds`). Open the **Mote** tab in the side pane, or start a swarm with:

```text
/mote <describe your task>
```

## Features

- **Persistent workers & session-locked panel**: `swarm_start` records the objective, plan, and deduplicated tasks; `swarm_add` spawns real child OpenCode sessions and links matching open tasks. The side panel locks to the active session's board and stays live across reloads.
- **Animated crew overlay**: Live motes react to `working`, `idle`, `completed`, `killed`/`stopped`, and `blocked`/`failed` states. Retired `killed` workers and `blocked` tasks no longer flip an actively running board into `error`.
- **Smart wakeup policy**: Routine `progress` posts mentioning `@coordinator` stay quiet instead of flooding your active turn with queued prompts. Actionable kinds (`handoff`, `question`, `verdict`, `done`, `alert`, `brief`) still wake targets, with `notify: false` opt-out and a 15s cooldown on fresh-working targets (`alert` bypasses).
- **Shared SQLite WAL board**: Sequenced `#seq` posts with `#channels`, fence-aware `@mention` parsing, automatic secret redaction, exact `postCount`, newest-first snapshot truncation within 48 KiB, and an append-only `board.jsonl` mirror.
- **Verifier-gated tasks & advisory file claims**: Only `reviewer` / `verifier` roles can mark a task `done`. Use `board_claim` to claim/release file-glob write scopes.
- **Canonical git worktrees**: Main repos, subdirectories, and linked worktrees share one `board.db` via `git rev-parse --git-common-dir` + `realpathSync`. `share` uses detached worktrees, `branch` isolates writers with collision-safe `swarm/*` branch names, and `swarm_kill` cleans up worktrees and merged branches.
- **Optional SpannerCG hint**: If `~/.config/spannercg/config.json` exists, `swarm_start` / `swarm_status` report SpannerCG status (without reading credentials) and inject a `spannercg_*` code-graph hint into initial worker briefs.
- **Localhost web view**: Built-in `127.0.0.1` web UI (preferred port `6199`, ref-counted single shared HTTP + RPC instance per process) with token-cookie auth.

## Tools

| Tool | Purpose |
| --- | --- |
| `swarm_start` | Initialize or update a board (with optional `plan` and `tasks` checklist) |
| `swarm_add` | Spawn a persistent worker session with a role, brief, and optional `workspace` (`inherit` / `share` / `branch`) |
| `swarm_status` | Return board snapshot, `postCount`, members, tasks, URL, and SpannerCG status |
| `swarm_kill` | Terminate a worker session, mark its open/assigned tasks `blocked`, and clean up its worktree |
| `board_post` | Post to the shared board (`notify: false` to stay silent; `progress` stays quiet for coordinator) |
| `board_read` | Read recent or filtered posts (48 KiB budget) |
| `board_claim` | Claim or release advisory file-glob write scopes |
| `board_task` | Create, assign, or update tasks (closing requires `verifier` / `reviewer` role) |

## Configuration

| Environment variable | Effect |
| --- | --- |
| `OPENCODE_SWARM_WAKE_COORDINATOR=0` | Disable automatic coordinator wakeup prompts |
| `OPENCODE_SWARM_FREE_ONLY=1` | Forward `X-Swarm-Free-Only: 1` header via `chat.headers` |

Data is stored under `~/.opencode-mote/<repo-hash>/board.db` (and legacy `~/.opencode-swarm-board/<repo-hash>/board.db` is read automatically if present).

## Development

```bash
npm install
npm run build
npm test
```

## Architecture

See [DESIGN.md](DESIGN.md) for the schema, safety invariants, and board architecture.

## License

MIT — see [LICENSE](LICENSE).
