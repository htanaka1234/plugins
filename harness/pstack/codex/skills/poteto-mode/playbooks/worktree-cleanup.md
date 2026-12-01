### Worktree and simulator cleanup

**Codex:** Use `node <pstack>/runtime/pstack.mjs worktrees --cwd <repo>` to list worktrees. Inspect the intended worktree and recover changes before any cleanup. Leave dirty worktrees intact and use only Git's non-forced remove for an authorized, reviewed, clean worktree.

Inspect the worktree list and the target's Git status, branch, and evidence. Unknown session liveness leaves the worktree in place. Preserve tracked and untracked changes and recover them before cleanup.

When cleanup is authorized, use Git's non-forced worktree remove on the identified, clean worktree. If Git refuses, report its reason and leave that worktree intact.
