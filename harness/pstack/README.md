# pstack harness tree

This folder is generated from `pstack/` and the adapter sources in `adapters/`. Do not edit it by hand.

Cursor uses `pstack/` directly. Claude Code installs `claude-code/` and Codex installs `codex/`. Each tree contains the skills and runtime files for its host. See the [Codex package README](codex/README.md) for install and compatibility details. The [CLI delegation guide](claude-code/docs/harness/cli-delegation.md) covers Claude Code and Antigravity CLI.

From the repository root, run `node scripts/generate-pstack-harness-trees.mjs` for Claude Code or `node scripts/generate-pstack-codex.mjs` for Codex. Commit the generated changes.
