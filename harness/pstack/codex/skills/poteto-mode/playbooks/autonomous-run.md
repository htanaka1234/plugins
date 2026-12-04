### Autonomous run

State the user-visible goal and an observable completion condition. Divide the work into bounded serial steps that share one worktree. Give each step its relevant playbook, task scope, and verification command or evidence requirement.

Run the Codex plan in the foreground using the [resumable local plan commands](../../../README.md#run-a-resumable-local-plan). Set attempt and time limits that fit the task. Use an independent provider review at a decision or verification stage when authorized and needed. Keep its run record alongside the checkpoint. If the user requests a pause, stop the foreground process and inspect the saved state before resuming.

For an event-driven task, use the available foreground watcher separately or report an unavailable wake mechanism. Keep external operations in the owning session. Report the exit condition, completed checkpoints, evidence, and pending or blocked steps.
