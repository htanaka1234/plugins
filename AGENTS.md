# Pstack adapter

| Rule | Enforcement |
| --- | --- |
| Choose a runtime group in `adapters/codex/docs/capability-matrix.json` whose classification and acceptance steps apply to the file. | `node scripts/generate-pstack-codex.mjs --check` requires one runtime entry per file. `adapters/codex/tests/capability-matrix.test.mjs` checks classifications, evidence references and package paths. |
