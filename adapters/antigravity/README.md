# Live Antigravity tests

Run these tests from the repository root with Node.js 22 or later and a signed-in `agy` on PATH. The tests use real model quota for three parent prompts and two built-in subagents. They run only when you set `PSTACK_AGY_LIVE=1`. Regular CI uses the offline tests in `scripts/test/pstack-antigravity.test.mjs`.

Check the generated harness first. If it has drifted, run the generator without `--check` and review the changes.

```sh
node scripts/generate-pstack-antigravity.mjs --check
```

On PowerShell, scope the opt-in to a child process.

```powershell
pwsh -NoProfile -Command '$env:PSTACK_AGY_LIVE="1"; node --test adapters/antigravity/tests/agy-integration.mjs; exit $LASTEXITCODE'
```

On Linux or macOS, set the variable for the test command.

```sh
PSTACK_AGY_LIVE=1 node --test adapters/antigravity/tests/agy-integration.mjs
```

Each test copies the generated harness into a temporary workspace under `.agents/` and disables the pstack session hook for the CLI process. The tests leave the installed plugin alone and remove their temporary workspaces. Normal Antigravity session history may remain.

- **Delegation.** Two random codes exist only in separate input files. The test checks the built-in types, each child's file read and message to the parent, and both codes in the parent's answer. It reads the child transcripts identified by the CLI's local log URIs.
- **Long skill.** A control prompt forbids tools and must see only the early marker. The execution prompt must trigger a full disk read and return the random value specified beyond byte 24,000.

The assertions use the stream events and transcript format of agy 1.6.1. If the loader starts delivering the entire skill automatically, the control fails because it can no longer demonstrate clipping. Check the CLI version and session output before changing the test.
