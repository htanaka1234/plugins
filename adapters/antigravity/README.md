# Live Antigravity tests

Run these tests from the repository root with Node.js 22 or later and a signed-in `agy` on PATH. A full run uses real model quota for seven parent prompts and six built-in subagent calls. The tests run only when you set `PSTACK_AGY_LIVE=1`. Regular CI uses the offline tests in `scripts/test/pstack-antigravity.test.mjs`.

Check the generated harness first. If it has drifted, run the generator without `--check` and review the changes.

```sh
node scripts/generate-pstack-harness-trees.mjs --check
```

The SessionStart tests need the generated plugin installed and enabled at `~/.gemini/config/plugins/pstack/`. For a fresh install, run `agy plugin install ./harness/pstack/antigravity`. Check `agy plugin list --json` for `pstack-routing`. The tests compare the installed hook and routing files with the generated copies before sending prompts.

On PowerShell, scope the opt-in to a child process.

```powershell
pwsh -NoProfile -Command '$env:PSTACK_AGY_LIVE="1"; node --test adapters/antigravity/tests/agy-integration.mjs; exit $LASTEXITCODE'
```

On Linux or macOS, set the variable for the test command.

```sh
PSTACK_AGY_LIVE=1 node --test adapters/antigravity/tests/agy-integration.mjs
```

To run just the automatic selection test, insert `--test-name-pattern="SessionStart selects"` after `--test`. Use `--test-name-pattern="SessionStart delegates"` for named delegation or `--test-name-pattern=SessionStart` for all three routing tests. Each test uses temporary workspaces and removes them afterwards. The tests leave the installed plugin alone. Normal Antigravity session history may remain.

- **SessionStart.** Two fresh sessions receive the same plain code investigation request without a slash command or workspace skills. The control sets `PSTACK_SESSION_HOOK=off`. The second session sets it to `on`. The test checks the hook message in the session transcript under `~/.gemini/antigravity-cli/brain/` and verifies that only the second session reads the adapter, poteto-mode and the investigation playbook in order before inspecting the source.
- **SessionStart with delegation.** A plain investigation request assigns separate reports to `self` and `research` without naming a skill. The same parent session must receive the hook, read the routing files before the first dispatch, receive both messages with matching sender IDs and random codes, and report both codes. The parent cannot read the reports directly.
- **Automatic selection.** A feature request asks for two independent workers without naming a skill or agent type. The parent must follow the feature playbook, choose `research` for read-only inspection of `RELEASE.md` and `self` to create `manifest.json` from `BUILD`. Only this test runs in `accept-edits` mode. It checks the generated JSON and both random IDs against the parent and child transcripts.
- **Explicit delegation.** This test invokes `/poteto-mode` directly. All delegation tests verify the built-in types, each child's file read and the message sent to the parent using the child transcripts identified by the CLI's local log URIs.
- **Long skill.** A control prompt forbids tools and must see only the early marker. The execution prompt must trigger a full disk read and return the random value specified beyond byte 24,000.

The explicit delegation and long skill tests disable the session hook and use a temporary copy of the generated harness under `.agents/`.

The assertions use the stream events and transcript format of agy 1.6.1. If the loader starts delivering the entire skill automatically, the control fails because it can no longer demonstrate clipping. Check the CLI version and session output before changing the test.

## Weekly and release candidate checks

Run `node scripts/pstack-live.mjs` from a trusted checkout with Node.js 22 or later and signed-in `claude` and `agy` executables on PATH. This command spends quota on both services. It loads the candidate Claude Code plugin and checks that a child returns a random code to the parent. Antigravity runs the explicit delegation test above. Both checks use temporary workspaces. A missing, skipped or failed check returns a nonzero exit status.

The [candidate workflow](../../.github/workflows/pstack-release.yml) runs on separate GitHub-hosted Ubuntu runners. Set the repository variable `PSTACK_LIVE=1` and add dedicated Actions secrets `ANTHROPIC_API_KEY` and `GEMINI_API_KEY`. Each CLI receives only its own key for the delegation step. Antigravity uses the Gemini API provider. These calls can incur API charges.

Every Monday at 04:27 UTC the default branch checks both plugins. Each CLI automatically runs delegation when its key is present. A missing key produces a warning and a load-only result for that CLI in the job summary. Plugin load errors, authentication failures and failed or skipped delegation tests with a configured key fail the check.

Select `weekly_check` on the default branch to repeat this check without packaging. Select `load_only` to skip all credentials and model calls even if both options are selected. Normal manual candidate runs with `PSTACK_LIVE=1` require both keys and successful delegation before packaging. When `PSTACK_LIVE` is disabled, normal manual builds warn that they are offline only.
