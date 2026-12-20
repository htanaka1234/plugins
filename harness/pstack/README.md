# pstack harness tree

This folder is generated from `pstack/` and the adapter sources in `adapters/`. Do not edit it by hand.

Cursor uses `pstack/` directly. Claude Code installs `claude-code/` and Codex installs `codex/`. Each tree contains the skills and runtime files for its host. See the [Codex package README](codex/README.md) for install and compatibility details. The [CLI delegation guide](claude-code/docs/harness/cli-delegation.md) covers Claude Code and Antigravity CLI.

Antigravity installs [antigravity/](antigravity/docs/harness/antigravity.md) for the full skill set and session routing.

From the repository root, run `node scripts/generate-pstack-harness-trees.mjs` for Claude Code, `node scripts/generate-pstack-codex.mjs` for Codex or `node scripts/generate-pstack-antigravity.mjs` for Antigravity. Add `--check` to detect drift without writing files. Commit the generated changes.
