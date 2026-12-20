---
name: delegate
description: Run a scoped task in another CLI through pstack. Use only when the user explicitly requests a Codex, Claude Code, or Antigravity CLI delegate.
disable-model-invocation: true
---

# Delegate across CLIs

In Antigravity, first read [the Antigravity adapter](../../docs/harness/antigravity.md). Its host mappings override Cursor instructions below.

Run this skill in the parent session. A pstack delegate is terminal. If the current session is itself a pstack delegate, report the boundary to its parent.

1. Confirm the destination CLI and the user's approval to share the brief and exact file scope with that provider, including when the destination is Codex. The provider IDs are `codex`, `claude`, and `agy`. Use a provider other than the current host. An invocation alone does not authorize sharing.
2. Use the absolute path to the trusted `runtime/pstack.mjs` supplied by the user or configured in their `PSTACK_RUNTIME` environment variable. Check that the path is absolute and the file exists. If neither source provides a valid path, report the missing prerequisite. Run `node "<absolute-runtime>" --help` if you need to check the runtime's interface.
3. Prepare a UTF-8 Markdown brief with the objective, constraints, deliverable, and verification criteria. Use a JSON array of literal repository-relative paths for the scope. Use `[]` for a review that shares no source. A worker needs a nonempty scope. Check the brief and every shared version for secrets. Reviews include HEAD and any differing staged and working copies. Workers start from HEAD.
4. Use `review` for read-only advice or findings and `worker` for isolated changes. Substitute the chosen provider, kind, and absolute paths in the command below. Keep the host's shell approval requirements in force.

```text
node "<absolute-runtime>" run --cwd "<checkout>" --kind <review-or-worker> --skill poteto-mode --provider <provider> --task-file "<brief.md>" --scope-file "<scope.json>" --allow-external --external-access scoped
```

For an Antigravity review, add `--agy-container <profile>` only when the user explicitly selects a registered container profile and approves that route. If a run is blocked or its dispatch is uncertain, report the error and stop. Any replacement run needs fresh authorization.

Read the JSON output. Report the status, actual provider, model and receipt path (`artifacts.result`) when available. If startup fails before JSON output, report the error from stderr. For a worker, inspect the scope-checked patch named by `artifacts.diff` when present. Verify the result in the parent before applying any approved changes.
