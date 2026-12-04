---
name: delegate
description: Delegate a specific task to Claude Code or Antigravity, resume an existing CLI run, or obtain explicitly approved Gemini Web advice in Chrome. Use for $pstack:delegate or explicit external delegation.
---

# Delegate

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

Use the [provider routing instructions](../../docs/harness/codex.md#delegate-across-providers). Confirm which provider the user chose, what information it may receive, and what permission level the task needs.

For explicit Gemini Web delegation in Chrome, including as an alternative to unavailable `agy`, follow the [Gemini browser skill](../gemini-browser/SKILL.md). Confirm Gemini Web sharing consent and preserve any earlier CLI run receipt. Use the browser route for a new answer or review.

For CLI delegation, check the environment with `runtime/doctor.mjs --cwd <repo> --json` when readiness is unknown.

1. Write a UTF-8 task file with the objective, role, constraints, deliverable, and verification criteria. Prepare a JSON list of the exact repository-relative files approved for the provider. Check the task and files for secrets before launch.
2. Run `runtime/pstack.mjs run` with the chosen `--provider` and `--role`. Use `--kind review` for design, debugging, or review advice and `--kind worker` for file changes. For a resumed session, use `runtime/pstack.mjs resume` with the original run directory and a new task file. Apply the host's required approvals.
3. Inspect the run result and retained artifacts. Verify claims against the checkout and inspect any patch before integrating it. Report the actual provider, execution status, artifacts, and outstanding checks. Keep Codex responsible for the final decision.
