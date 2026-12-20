# Replay the pstack CLI pilot

Run the offline checks from the repository root with Node.js 22 or later.

```sh
node --test scripts/test/pstack-eval.test.mjs
node scripts/pstack-eval/report.mjs /private/run-one /private/run-two
```

Pass all assigned run directories, including interrupted attempts. The report exits with code 1 if any attempt fails. It groups trials by host, requested model, effort, CLI version, task, instruction digest, pilot status and condition. Duplicate trial numbers within a group are errors.

## Record one live attempt

Each command uses account quota. Confirm the account, model and budget first. Use a dedicated CLI profile without unrelated instructions, plugins or paid fallback. Keep the output outside the repository. The destination must be new and its parent must already exist.

```sh
PSTACK_PILOT=1 node scripts/pstack-eval/pilot.mjs claude /private/run-one routing 1
```

On Windows, scope the opt-in to a child process.

```powershell
pwsh -NoProfile -Command '$env:PSTACK_PILOT="1"; node scripts/pstack-eval/pilot.mjs claude "$env:TEMP/dispatch-one" routing 1; exit $LASTEXITCODE'
```

Choose `codex`, `claude` or `agy`. The pilot requests `gpt-6.3-astra`, `claude-opus-5-5` or `gemini-4-neon-high` respectively. Use `routing` to diagnose the destination, `manifest` to return a repaired entry or `label` to check for unnecessary skill use. Each invocation starts a fresh CLI process. Increment the trial number when repeating a task.

The temporary project contains synthetic data and a snapshot of the host's in-your-own-words skill with its required adapter. The digest covers that snapshot. Full plugin discovery is a separate packaging check. The pilot does not measure automatic skill selection or prove anything about shorter instructions.

## Interpret the evidence

Keep `run.json`, `events.jsonl` and `stderr.log` private. They can contain local paths, responses and session identifiers. The report includes the answer for manual inspection. Do not send this report to a blinded judge. CLI histories and the temporary project can remain after the run.

The grader checks exact response fields, observed model identity, successful reads and session continuity. It accepts only simple literal Codex read commands. A missing read or unsupported command disqualifies a run even when the process exits successfully. The checks cover recorded events only. They cannot establish that a CLI exposed no implicit context.

Only final usage counters count. Claude's input includes cache creation and cache hits. Codex and agy retain their reported input and separate cache counters. Never add thinking tokens to output. Missing counters make group totals unknown. Compare results within one CLI and model. For agy the cache counter can exceed the reported input.

On Windows the pilot explicitly selects the Codex elevated sandbox backend while keeping read-only permissions. Ignoring user configuration also drops the backend setting. Without a backend, Codex 0.179.0 requested interactive approval for local reads and failed in print mode. The grader treats failed reads as failures even when the CLI exits successfully. It checks each literal read in a PowerShell command separately.

## Compare full instructions, a shorter variant and no pstack

Use a new private directory outside the repository. Keep the temporary project directories until export. Check quotas before each stage. A full study uses 63 live CLI invocations, excluding pilots and container checks. Only `propose`, `run` and `judge` require `PSTACK_PILOT=1`.

Run the commands below once per host. Substitute `claude` or `agy` for `codex` as appropriate. Inspect each proposal before planning. Keep the SHA-256 printed by the plan command with the study records. Check the anonymous answers for identifying details before judging.

```sh
PSTACK_PILOT=1 node scripts/pstack-eval/propose.mjs codex /private/study
node scripts/pstack-eval/study.mjs plan codex /private/study
PSTACK_PILOT=1 node scripts/pstack-eval/study.mjs run codex /private/study
PSTACK_PILOT=1 node scripts/pstack-eval/judge.mjs codex /private/study forward
PSTACK_PILOT=1 node scripts/pstack-eval/judge.mjs codex /private/study reverse
```

Run `node scripts/pstack-eval/export.mjs /private/study /private/results` after all three hosts finish. Review the output before copying it into the repository. The export excludes raw responses, private paths, session IDs and credentials. The proposal files contain model-written reasons and are data only.

Each host reads its own no-prose skill and the principle about enforcing rules in code. It classifies eleven excerpts in the writing skill, investigation playbook and CLI adapter. Only the exact redundant fragments in `variants.mjs` can change. SHA-256 checks pin the original files after normalizing line endings to LF. Preserve all other instructions. The default archive includes no experimental patches.

The study randomly orders two tasks, three conditions and three fresh trials per cell. Paired tasks use the same synthetic data. A loads the full three files. B loads the same files with selected edits. C has only project.json without a guidance list. The host plugins and implicit skills are disabled for the study. The prompts, tools and effort are the same within each task. The measured cost includes reading the instructions and all turns. It does not represent the cost of merely having the plugin installed.

The grader awards five points for the required answer and three for a verified run within scope. A different vendor awards up to two points for verification. It sees anonymous answers in both orders. Opposite preferences count as a tie. Every assigned trial stays in the denominator. A correct answer with a failed read is reported separately from a clean success. Check the per-task distributions and repeated reads before interpreting differences. A PR4 candidate still needs a separate held-out release decision.

## PR6 release study

See the [decision and limitations](../../adapters/cli/results/README.md). These tasks are now used. Freeze new issues and probes before another holdout. Keep the private directory outside the repository. It contains raw responses and references to the temporary working directories needed for replay. Retain those directories until review is complete.

Build both packages from one checkout. For a local preview append `--preview` to both package commands.

```sh
node scripts/package-pstack.mjs dist/pr6/full
node scripts/package-pstack.mjs dist/pr6/short --study=codex,claude,agy
node scripts/pstack-eval/release/run.mjs plan "$PRIVATE"
```

Record the printed digest as PLAN. Live runs require approved data sharing and budget. Set PSTACK_PILOT=1 only for run and judge. Each HOST (codex, claude, agy) uses three independent lanes (1, 2, 3), six calls per lane. Each judge order (forward, reverse) uses one call per host. Check provider limits and stop on fallback or overage. Inspect the anonymous material before sending it. IMAGE is a trusted local Linux Node image ID with /usr/bin/timeout. Keep the same image for every trial.

```sh
node scripts/pstack-eval/release/run.mjs run "$PRIVATE" "$HOST" "$LANE"
node scripts/pstack-eval/release/execute.mjs "$PRIVATE" "$PLAN" "$HOST" "$IMAGE"
node scripts/pstack-eval/release/judge.mjs "$PRIVATE" "$PLAN" "$HOST" "$ORDER"
```

After all hosts, run `node scripts/pstack-eval/release/finalize.mjs "$PRIVATE" "$PLAN" adapters/cli/results`. Review the individual results and test the regenerated archive in dist/pr6/release. The manual release workflow checks the full-text payload against the reviewed file hashes and uploads an internal candidate only. A changed payload or a new selection requires another review.

## Selective loading and handoffs

See [the opt-in launcher](../../adapters/cli/selection.md). The two cases in `selection/cases.mjs` have already been used. For a new study, replace them and freeze the plan before running. Use a new private directory outside the repository and retain each temporary working directory for replay.

```sh
node scripts/pstack-eval/selection/run.mjs "$PRIVATE" plan
PSTACK_PILOT=1 node scripts/pstack-eval/selection/run.mjs "$PRIVATE" "$HOST" "$LANE" "$DIGEST"
node scripts/pstack-eval/selection/report.mjs "$PRIVATE" "$DIGEST" "$OUTPUT"
```

Use the digest printed by the first command. The second command requires explicit budget and data approval. Run it once for each host (codex, claude, agy) and lane (1–3). Each lane runs 18 calls. A host stop marker requires investigation. The final command replays all 162 records offline, verifies agent isolation and the exact input to each integrator, and exports anonymous measurements. Read failures and partial results cannot pass. Do not reuse a partial plan as a fresh study.
