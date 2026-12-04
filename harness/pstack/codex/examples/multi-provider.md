# Delegate work across providers

Use a disposable version of the [threshold filter fixture](bug-fix.md). Run `node "<pstack>/runtime/doctor.mjs" --cwd "<repo>" --json` to check the installed CLIs. Sign in through the official CLI if needed. Run the examples only after authorizing the provider to receive the brief and scoped evidence. Replace the placeholders before running a command.

Save this list as `scope.json` next to the UTF-8 Markdown briefs. Use literal paths relative to the fixture root.

```json
["filter.mjs", "filter.test.mjs"]
```

## Configure models and roles

Save this example as `.codex/pstack.json` at the repository root. Replace the model IDs with choices supported by the corresponding CLI and account. You can omit a provider's model and effort to use the CLI defaults. `sonnet` is a Claude Code model alias.

```json
{
  "model": "your-codex-model",
  "effort": "medium",
  "external": true,
  "providers": {
    "claude": {"enabled": true, "model": "sonnet", "effort": "medium"},
    "agy": {"enabled": true, "model": "your-agy-model", "effort": "high"}
  },
  "roles": {
    "implementer": {"provider": "claude", "effort": "high"},
    "reviewer": {"provider": "claude"},
    "debugger": {"provider": "agy", "effort": "medium"}
  },
  "workflows": {
    "arena": {"roles": {"judge": {"provider": "agy", "effort": "high"}}}
  },
  "budget": {"concurrency": 2, "perProvider": {"claude": 1, "agy": 1}, "maxCalls": 8, "maxRetries": 0, "timeoutSeconds": 420, "workerTimeoutSeconds": 180},
  "fallback": "none"
}
```

The workflow's `judge` route uses the configured Antigravity model and effort unless a task overrides the selection. The two external providers each have one concurrent slot. The configuration enables routing. The command still needs trusted host approval or `--allow-external`.

## Get an independent Claude Code review

In `review.md`, give the intended threshold behavior and review scope. Ask for severity, file and line, trigger, impact, a reproducer, a proposed fix, and uncertainty. The runtime includes scoped content at the base, in the index, and in the working tree.

```text
node "<pstack>/runtime/pstack.mjs" run --cwd "<repo>" --kind review --skill interrogate --role reviewer --provider claude --task-file "<briefs>/review.md" --scope-file "<briefs>/scope.json" --allow-external --external-access scoped
```

Read the result and run the reproducer locally. The provider receives scoped context and does not run the test.

## Ask Antigravity to investigate

In `investigate.md`, describe the observed result and ask why an input equal to the minimum disappears. Ask for a falsifiable hypothesis and the smallest local check.

```text
node "<pstack>/runtime/pstack.mjs" run --cwd "<repo>" --kind review --skill delegate --role debugger --provider agy --task-file "<briefs>/investigate.md" --scope-file "<briefs>/scope.json" --allow-external --external-access scoped
```

Check the result's session ID and run the proposed check in the fixture. Investigate a failed initialization before requesting another run.

## Run two independent reviewers

Save `review-plan.json` beside the common `review.md` and `scope.json`. Keep the source checkout still until the batch captures it. Use the same base and evidence for both reviewers. Omitting `base` uses `HEAD`.

```json
{
  "workflow": "interrogate",
  "requireDistinctProviders": 2,
  "tasks": [
    {"id": "review-a", "kind": "review", "skill": "interrogate", "role": "adversary", "provider": "claude", "taskFile": "review.md", "scopeFile": "scope.json"},
    {"id": "review-b", "kind": "review", "skill": "interrogate", "role": "adversary", "provider": "agy", "taskFile": "review.md", "scopeFile": "scope.json"}
  ]
}
```

```text
node "<pstack>/runtime/pstack.mjs" batch --cwd "<repo>" --plan "<briefs>/review-plan.json" --allow-external --external-access scoped
```

Compare their snapshot identities. Retain results from completed tasks if another provider fails. The two-provider requirement is satisfied only when two eligible providers complete the review. Verify and deduplicate the findings before reporting them.

## Compare designs from all three providers

Save `design.md` with one brief for every candidate. For example, ask for a way to expose inclusive and exclusive thresholds without breaking existing callers. Give each candidate the same fixture, constraints, and output format. Use a clean checkout and commit the shared fixture first.

```json
{
  "workflow": "arena",
  "requireDistinctProviders": 3,
  "tasks": [
    {"id": "design-a", "kind": "review", "skill": "architect", "role": "architect", "provider": "codex", "taskFile": "design.md", "scopeFile": "scope.json"},
    {"id": "design-b", "kind": "review", "skill": "architect", "role": "architect", "provider": "claude", "taskFile": "design.md", "scopeFile": "scope.json"},
    {"id": "design-c", "kind": "review", "skill": "architect", "role": "architect", "provider": "agy", "taskFile": "design.md", "scopeFile": "scope.json"}
  ]
}
```

```text
node "<pstack>/runtime/pstack.mjs" batch --cwd "<repo>" --plan "<briefs>/design-plan.json" --allow-external --external-access scoped
```

Give the judge neutral labels, the proposed design, and a rubric for feasibility, compatibility, simplicity, and verification. Keep the author mapping in the parent. The configured Antigravity judge can evaluate the Claude Code design. Save the anonymized design and rubric in `score-b.md`. If the brief contains all the material needed, put `[]` in `no-source.json`.

```text
node "<pstack>/runtime/pstack.mjs" run --cwd "<repo>" --kind review --skill arena --workflow arena --role judge --exclude-provider claude --exclude-vendor anthropic --task-file "<briefs>/score-b.md" --scope-file "<briefs>/no-source.json" --allow-external --external-access scoped
```

Use the same rubric for the other designs. For the design authored by Antigravity, explicitly choose Codex or Claude Code as judge and exclude `agy`. Compare the judgments with the fixture and retain the final decision in Codex.

## Delegate an implementation patch

In `fix.md`, ask the worker to keep rows equal to the threshold and leave a patch in its scoped checkout. Include `node --test filter.test.mjs` as the parent's acceptance check. Leave the fixture checkout clean when starting the worker.

```text
node "<pstack>/runtime/pstack.mjs" run --cwd "<repo>" --kind worker --skill delegate --role implementer --provider claude --task-file "<briefs>/fix.md" --scope-file "<briefs>/scope.json" --allow-external --external-access scoped
```

You can select `--provider agy` if the Antigravity installation supports the requested permissions. Review the patch and compare its base and paths against the task. Use `git apply --check` in the target checkout before applying it. Rerun the acceptance command against the integrated changes.

## Continue a saved session

Read the original result and inspect the worker artifacts. Save the follow-up in `follow-up.md`. For example, ask the worker to explain how its proposal handles an empty input. The run directory determines the provider and original workspace.

```text
node "<pstack>/runtime/pstack.mjs" resume --cwd "<repo>" --run "<run-directory>" --task-file "<briefs>/follow-up.md" --allow-external --external-access scoped
```

Check the resumed result and verify the provider and session identity. Start a new task if the work needs a different provider or scope.

## Return to Codex-only operation

For one task, pass `--provider codex` and omit the external flags. To switch the repository back to Codex-only, set `external` to `false` and remove or replace role and workflow routes that choose an external provider. A legacy configuration with only `model` and `effort` also works.

```text
node "<pstack>/runtime/pstack.mjs" run --cwd "<repo>" --kind review --skill interrogate --provider codex --task-file "<briefs>/review.md"
```

Check the result's actual provider and review sandbox. The [adapter workflow guide](../docs/harness/codex.md#delegate-across-providers) covers how to compare evidence and handle unavailable providers.
