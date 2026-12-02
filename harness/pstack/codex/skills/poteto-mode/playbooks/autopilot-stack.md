### Autopilot-stack

Use a [resumable local plan](../../../README.md#run-a-resumable-local-plan) for the part of the work that fits one isolated worktree and serial checkpoints. Give each checkpoint a verifiable goal. Save the run directory and retain evidence for the commit and diff actually checked. An independent review belongs in a separate read-only session.

Use the [GitHub watcher](../../../README.md#watch-a-github-pull-request) to inspect a specific PR in the foreground when requested. The local plan ends with a worktree, verification evidence, and remaining gates for the owning session. Publishing, restacking, rebasing remote PRs, pushing, and merging are separate actions, with scope determined by the user's authorization. Report any unavailable remote coordination explicitly.
