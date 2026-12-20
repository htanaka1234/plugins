# Autonomous repair experiments

The issues and external contracts here have already been used. See [results](../../../adapters/cli/results/autonomy.md) for the scope of the comparisons. Replace the fixtures before a new holdout.

## Protocol

One plan assigns four issues to all three leads, each in three conditions twice. Each block rotates the order of the three conditions from a random offset across three lanes. A lane runs its own sessions serially. The runner starts nine lanes concurrently. Each attempt uses two lead calls and zero to two optional peer calls. A separate follow-up uses two additional issues with one replication. Its results must stay separate from the main study.

A model receives a fresh read-only working directory. The first lead chooses its vendors and briefs, possibly none, and submits a complete replacement module. A local broker writes the module inside an ephemeral Linux guest, compares outputs to a host-side oracle and shares public regression failures only. Peers receive the lead's draft, public examples, their assignment and the same instruction condition for their own CLI. Only peers see the requested partner contracts. They cannot delegate further. The same lead model receives the anonymous contributions and public feedback and can revise the implementation or keep it. All calls use fresh contexts. A failed handoff does not expose the original response to another provider.

The evaluator uses the pinned local Node image in test.mjs. The guest runs unprivileged with no network, capabilities or host mount, a read-only root and a small writable tmpfs. Do not execute generated modules on the host. No tests or expected outputs are loaded into the agent workspace other than public feedback. A final pass requires correct results and no observed input mutation in every case. The stricter operational outcome also requires a valid initial response and delegation plan, successful scoped calls and delivery of every requested reply. Report both. Keep interrupted and rejected trials in the denominator.

## Running and replay

Use a new private directory outside the checkout. Keep all temporary workspaces until replay finishes. The private files may contain raw CLI records and machine identifiers. Do not publish them. Live execution requires authorization for the provider scope, a call limit and confirmed non-metered CLI access. The workflow uses existing accounts. Local checks cannot enforce the provider's billing settings.

```sh
node scripts/pstack-eval/autonomy/run.mjs "$BASE" plan
PSTACK_PILOT=1 node scripts/pstack-eval/autonomy/run.mjs "$BASE" all "$HASH"
node scripts/pstack-eval/autonomy/report.mjs "$BASE" "$HASH" "$RESULT" --retest
```

HASH is printed when the plan is frozen. The last command verifies session metadata, original inputs, handoffs, test feedback and source hashes. The optional --retest repeats Docker execution without model calls. Inspect the anonymous export before sharing. A stop marker means the provider state or an operation needs investigation. Never retry a dispatch of unknown status. Do not start two runners against the same plan.

The optional partner study uses a separate directory and digest. It checks that 72 calls are already unused in completed base trials. Do not create duplicate follow-ups against the same allowance.

```sh
node scripts/pstack-eval/autonomy/run.mjs "$EXTRA" plan-partner
PSTACK_BASE_STUDY="$BASE" PSTACK_BASE_HASH="$HASH" PSTACK_PILOT=1 node scripts/pstack-eval/autonomy/run.mjs "$EXTRA" all "$EXTRA_HASH"
node scripts/pstack-eval/autonomy/report.mjs "$EXTRA" "$EXTRA_HASH" "$EXTRA_RESULT" --retest
```

Check the offline contracts with `node --test scripts/test/pstack-autonomy.test.mjs`. The descriptive interval enumerates all equally weighted draws with replacement of whole tasks, preserving the matched leads and replications. It is unstable for four tasks and especially for two. Do not use the number of individual probes or CLI calls as the number of independent development issues.

## Recovering from a confirmed quota refusal

Stop both runners and inspect the provider receipts before retrying. Only after approval to retry, run `node scripts/pstack-eval/autonomy/recover.mjs prepare "$ORIGINAL" "$NEW" "$HASH"` once per affected plan. Use the same digest. The tool copies the original successful calls and keeps other non-quota failures unchanged. It prints a conservative bound on new calls. Verify the combined bound against the remaining allowance. Never use a second follow-up to replace an already completed one.

After quota resets use the new directories for `run.mjs` and `report.mjs`. When the lead already finished without a peer, `recover.mjs late` with the same three arguments obtains that peer response separately. It requires the live opt-in. Late answers never replace the input to a completed lead. The report counts recovered calls in the logical trials, lists any late answers separately and adds the original refusals to the total dispatch count. Token summaries describe the logical trial records only. Matched results exclude the entire host/task/trial triplet when a quota error or interruption remains in any arm.
