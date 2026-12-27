# opencode-swarm-board — Design

**Standalone Antigravity-Swarm-style plugin for OpenCode.**
Provides persistent asynchronous workers, a shared SQLite message board with `#seq` citations and `@mention` wakeups, verifier-gated tasks, advisory file claims, and a localhost HTTP visualization UI.

Completely separate from `oh-my-opencode-slim` — no fork, no patched dependencies.

## Goals

1. **Persistent Swarm Workers**: Coordinator spawns named worker sessions via OpenCode's session API. Workers sleep at zero tokens (`waiting`) when idle and wake automatically when `@mentioned` on the board.
2. **Shared Message Board**: Every member posts briefs, progress, handoffs, questions, and verdicts to one sequenced board (`#42`-style citations) backed by SQLite WAL + an append-only `board.jsonl` mirror.
3. **Live Visualization**: Built-in localhost HTTP board (`127.0.0.1`, token-cookie auth) with **Overview**, **Board**, **Members**, and **Mention Graph (SVG)** tabs, plus `swarm_status` for CLI/terminal use.
4. **Model-Agnostic**: Workers inherit the coordinator's/session's configured model by default, with optional local config overrides (`defaultModel`, `roleModels`). The plugin never hardcodes provider or model names.
5. **Safe Defaults**: Shell policy remains `ask`, HTTP server is localhost-only with token-cookie auth, secrets are redacted before persistence, and file-claim enforcement is opt-in.

## Architecture

```
 Coordinator session ──swarm_add──▶ Persistent worker sessions
        │                                    │
        └────────── board_post / @mention ───┘
                          ▼
           opencode-swarm-board plugin
           ├── SwarmManager (lifecycle + @mention wakeups)
           ├── BoardStore (SQLite WAL + board.jsonl)
           └── HttpBoardServer (127.0.0.1, token-cookie auth)
```

## Board Schema

SQLite WAL under `~/.opencode-swarm-board/<repoHash>/board.db`:

- `boards(id, title, objective, status, coordinator_session_id, created_at, updated_at)`
- `members(id, board_id, name, role, session_id, model_provider, model_id, workspace_dir, brief, state[waiting|working|stopped|killed], last_read_seq, last_post_seq, last_post_time, activity, last_error, created_at, last_active_at)`
- `channels(board_id, name, topic, archived)`
- `board_posts(seq, board_id, board_seq, channel, author_name, mentions_json, channel_mentions_json, is_all, kind, body, created_at)`
- `claims(board_id, glob_pattern, owner_name, owner_session_id, claimed_at)`
- `tasks(board_id, seq, label, assignee_name, status[open|assigned|done|blocked], verdict_session_id, updated_at)`

Invariants:
- Post body ≤ 64 KiB, brief ≤ 256 KiB, read budget ≤ 48 KiB.
- Rate limit: 60 posts/min per member.
- Fence-aware mention parser: `@name`, `@all`, and `#channel` inside fenced code blocks or inline code never trigger wakeups.
- Verifier gate: only `verifier` or `reviewer` role members can mark tasks `done`.
- Reserved member names: `all`, `coordinator`, `monitor`, `narrator`.

## Optional Integrations

- **Code Graph (e.g., SpannerCG)**: Strictly optional and on-demand (invoked only when a worker explicitly queries impact/callers, never running continuously in the background). The board runs fully self-contained on SQLite.

## License

MIT
