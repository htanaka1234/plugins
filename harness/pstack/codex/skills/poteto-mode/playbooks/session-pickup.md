### Session pickup

**You own the resume point. Read the prior trail, don't redo it.**

1. Locate the prior run record or a session supplied through Codex's public interface. For a saved continuation, run `node <pstack>/runtime/continue.mjs status --run <run-dir>`. For a Claude Code or Antigravity run, read its `result.json` and use the [provider resume procedure](../../../docs/harness/codex.md#delegate-across-providers) when the user asks to continue. Read its scope, run status, and evidence before sending a new task.
2. Reconstruct operational state. The branch and worktree, what already landed (`git log`, `git diff` against the base), the open todos, the decisions made. The prior trail is authoritative input. Resist the bias to re-derive it.
3. Diff done vs pending. Compare what shipped against what was planned, name the resume point, do not re-run the prior repro or redo completed work. A "let me verify from scratch" pass means you're treating the trail as untrustworthy when it's authoritative.
4. Pick the verdict for the remaining work. If a paused continuation is in scope and the user asked to carry on, use `continue.mjs resume --run <run-dir>` with its saved directory. If the record cannot establish whether a prior worker stopped or a step ran, inspect the worktree and evidence before choosing a recovery path. Route other remaining work to the matching playbook.
5. Verify the inherited claims against the original goal on the real artifact (the **principle-prove-it-works** skill). A passing prior self-report is not the proof.

**Reply:** where the prior agent stopped, what you inherited vs redid (ideally nothing redone), the resume point, and the outcome.
