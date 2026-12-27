# opencode-swarm-board

**Shared board + visualization for [oh-my-opencode-slim](https://github.com/alvinunreal/oh-my-opencode-slim) swarms.**

A separate OpenCode plugin — slim keeps its subagent roles, LiteLLM keeps
routing, and this adds the shared message board every subagent posts to
(briefs, progress, handoffs, verdicts — sequenced and citable as `#42`)
plus a live view over it (CLI → localhost HTTP board → desktop panel).

- **All subagents default to the smart router** (`brain/smart-router`):
  no static per-role models. LiteLLM classifies each turn, so planning
  turns land on strong models and execution turns stick to a pinned
  workhorse, with tool gating and quota cooldowns handled centrally.
- Observe-only integration with slim via public plugin hooks/events —
  no fork, survives slim upgrades.
- Inspired by Antigravity Swarm Mode and
  [opencode-colony](https://github.com/aankekek/opencode-colony)'s board
  design; deliberately stricter defaults (shell `ask`, localhost-only
  board server, opt-in enforcement).

> Status: **design phase** — see [DESIGN.md](DESIGN.md) for the full
> architecture, board schema, milestones, and research sources.

## Planned milestones

1. Board store (SQLite) + auto-posting from slim session/tool events +
   `board_post` / `board_read` / `board_claim` tools + `/swarm-board` CLI
2. Localhost HTTP board (Overview / Board / Members / Graph)
3. Verifier gate + opt-in claim enforcement + stall watchdog
4. Optional Desktop panel; optional SpannerCG code-graph fact posts

## License

MIT — see [LICENSE](LICENSE).
