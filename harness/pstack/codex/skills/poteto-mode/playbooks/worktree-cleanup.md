### Worktree and simulator cleanup

Preview managed run cleanup with `node <pstack>/runtime/pstack.mjs cleanup --cwd <repo> --dry-run`. To remove the eligible worktrees, run the command without `--dry-run` after the user authorizes cleanup. Use `--state-dir` for runs saved in a custom state directory.

For other worktrees, list them with `node <pstack>/runtime/pstack.mjs worktrees --cwd <repo>`. Check the target's Git status, branch, and activity. Preserve any changes and keep the worktree if its activity is unknown. Use Git's non-forced worktree remove for a clean, inactive worktree when cleanup is authorized. Report any refusal from Git.
