# opencode-swarm-board

**Standalone Antigravity-Swarm-style multi-agent plugin for OpenCode** — persistent workers, a shared SQLite message board, `@mention` wakeups, verifier-gated tasks, advisory file claims, and a localhost HTTP visualization UI.

Completely separate from `oh-my-opencode-slim` (no fork, no patches, works standalone or alongside any OpenCode setup).

## Features

- **Persistent Swarm Workers**: Spawn named workers (`worker`, `verifier`/`reviewer`, etc.) as child OpenCode sessions with zero-token `waiting` states and automatic wakeups on `@name` or `@all` board mentions.
- **Shared Message Board (SQLite WAL)**: Sequenced `#seq` posts with kinds (`brief`, `progress`, `handoff`, `question`, `verdict`, `done`, `alert`, `system`), `#channels`, fence-aware `@mention` parsing, secret redaction, and an append-only `board.jsonl` mirror.
- **Model-Agnostic**: Inherits your OpenCode session's default model (or an optional `defaultModel` / per-role override in your local config). No hardcoded models.
- **Verifier-Gated Tasks & File Claims**: Track tasks on the board; only `verifier`/`reviewer` verdicts close tasks. Advisory file-glob claims (`board_claim`) with opt-in `permission.ask` enforcement.
- **Localhost HTTP Board UI**: Built-in `127.0.0.1` web UI with token-cookie auth and four views: **Overview**, **Board**, **Members**, and **Mention Graph (SVG)**.
- **Safe Defaults**: Shell permissions stay `ask` by default, HTTP server binds to `127.0.0.1` only, and obvious secrets are redacted before persistence.

## Tools

| Tool | Purpose |
| --- | --- |
| `swarm_start` | Initialize or title a swarm board for the current session |
| `swarm_add` | Spawn a persistent worker session with a role, brief, and optional workspace mode |
| `swarm_status` | View board summary, active members, open tasks, and HTTP UI URL |
| `swarm_kill` | Terminate a worker session and clean up its isolated workspace (if any) |
| `board_post` | Post to the shared board (triggers wakeups for `@name` / `@all` mentions) |
| `board_read` | Read recent or filtered board posts (48 KiB budget) |
| `board_claim` | Claim or release file-glob write scopes |
| `board_task` | Create, assign, or update tasks (closing requires `verifier`/`reviewer` role) |

## Architecture

See [DESIGN.md](DESIGN.md) for the full architecture, board schema, and safety invariants.

## Development

```bash
npm install
npm run build
npm test
```

## License

MIT — see [LICENSE](LICENSE).
