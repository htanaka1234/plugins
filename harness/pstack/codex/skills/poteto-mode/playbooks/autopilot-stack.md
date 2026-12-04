### Autopilot-stack

Use a [resumable local plan](../../../README.md#run-a-resumable-local-plan) for Codex work in one isolated worktree and serial checkpoints. Give each checkpoint a verifiable goal. Save the run directory and retain evidence for the commit and diff actually checked. Route an authorized independent verification stage through the `verifier` or `reviewer` role when the impact warrants it. Retain its separate run and bind its evidence to the checkpoint. Apply the required read-only guarantee before launching it.

Use the [GitHub watcher](../../../README.md#watch-a-github-pull-request) to inspect a specific PR in the foreground when requested. The local plan ends with a worktree, verification evidence, and remaining gates for the owning session. Publishing, restacking, rebasing remote PRs, pushing, and merging are separate actions, with scope determined by the user's authorization. Report any unavailable remote coordination explicitly.
