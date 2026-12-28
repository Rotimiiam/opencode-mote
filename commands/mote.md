---
description: Plan and execute a task with Mote — record objective, plan, tasks, spawn workers, and verify
---

Execute `$ARGUMENTS` as a coordinated swarm in this session. If `$ARGUMENTS` is empty, ask me for the objective first and stop.

1. **Record the task & plan immediately**
   Call `swarm_start` with:
   - `title`: short name (under 40 chars)
   - `objective`: exact goal derived from `$ARGUMENTS`
   - `plan`: concise 3–5 step execution plan (owners, order, verification)
   - `tasks`: concrete task checklist array (one string per work item)
   If `swarm_start` returns `spannercg.configured: true`, prefer `spannercg_*` code-graph tools for navigation/call-paths/blast-radius before broad grep.

2. **Spawn workers right away (do NOT wait for confirmation)**
   Call `swarm_add` for each lane, matching the first line of `brief` to the corresponding item in `tasks` so it links cleanly instead of duplicating:
   - `explorer` (role: `explorer`) when codebase recon is needed first.
   - `fixer` (role: `fixer`, or `designer` for UI/visual work) for each independent implementation lane. Use `workspace: "branch"` only for parallel code writers inside a git repo; use `workspace: "inherit"` for single writers or non-git directories.
   - `reviewer` (role: `reviewer`) to verify the finished diff/tests and close tasks (only `reviewer`/`verifier` may mark tasks `done`).
   Give each worker explicit scope owned, done criteria, and this coordination rule: post routine updates with `kind: "progress"` (silent — does not queue coordinator turns); only use `kind: "done"`, `"handoff"`, `"question"`, `"verdict"`, or `"alert"` when action is needed. When work is ready for verification, mention `@reviewer` with the task `seq` so they close it with `board_task(action="update", seq=<n>, status="done")`.

3. **Monitor & report**
   Call `swarm_status` after spawning and share the board URL, members, and task list. When workers report `done` / `verdict`, summarize verified results (commands, exit codes, changed files) and close out any remaining open tasks via `reviewer`.
