# Pstack adapter

| Rule | Enforcement |
| --- | --- |
| Choose a runtime group in `adapters/codex/docs/capability-matrix.json` whose classification and acceptance steps apply to the file. | `node scripts/generate-pstack-codex.mjs --check` requires one runtime entry per file. `adapters/codex/tests/capability-matrix.test.mjs` checks classifications, evidence references and package paths. |
| Edit the shared delegation guide in `adapters/cli/README.md` and regenerate both hosts with `node scripts/generate-pstack-harness-trees.mjs`. | The same command with `--check` compares both installed copies with the source in validation, sync and release CI. |
| Use absolute URLs for guide references outside the two installed trees. | `node scripts/generate-pstack-harness-trees.mjs --check` checks relative inline Markdown links in the delegation guide against both trees. |
