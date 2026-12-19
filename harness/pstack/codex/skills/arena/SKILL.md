---
name: arena
description: "Spawn N parallel candidates at the same task, pick a base, graft the strongest parts of the losers into it. Use for $pstack:arena, 'arena this', 'throw it in the arena', or when one attempt at a non-trivial artifact would lock in the wrong shape."
---

# Arena

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

Open a todolist with one entry per phase (Frame, Fan out, Cross-judge, Pick, Graft, Verify) before launching anything.

## Phase A: Frame

Every candidate gets the same prompt, so the prompt is the contract.

1. State the artifact each candidate is producing.
2. Write the same observable acceptance criteria in every candidate brief. Derive the judge's rubric from those criteria before launching candidates.
3. Use `arena-runners` from `role-models` when configured, with a single unpinned batch template or one task per eligible `panelIndex`. Pick at least two independent candidates from the configured Codex, Claude Code, or Antigravity selections. Record the requested and actual providers and models. Check the capabilities required by the candidate tasks.
4. Pin the same base and approved grounding for all candidates. Give every implementation candidate a separate worktree.

## Phase B: Fan out

Use a bounded `batch` with workflow `arena`, role `architect` for designs or `implementer` for implementations, and one task per candidate. Give each the same goal, grounding, constraints, and output contract. Keep other candidate outputs out of the brief. See the [provider routing instructions](../../docs/harness/codex.md#delegate-across-providers).

If a candidate produces no output, proceed with N-1 and note the dropout.

## Phase C: Cross-judge

After all candidates finish, prepare judge briefs with the rubric and neutral labels. Remove provider names, run paths, and model markers from evidence provided to the judges. Keep a local map of labels to authoring CLIs and observed model vendors.

Select eligible judges from `arena-cross-judge-pool` when configured. Use one batch template for automatic exclusion filtering or list all eligible original `panelIndex` values. Check `missingPanelTasks`. Keep this pool separate from runners. Run `review` tasks with role `judge`. Exclude each authoring CLI with `--exclude-provider` and each observed model vendor with `--exclude-vendor`. The batch fields are `excludeProviders` and `excludeVendors`. An unknown author vendor leaves the strict gate open. If no single judge qualifies for all candidates, use separate tasks with the same rubric. Check the recorded judge model vendor before accepting a judgment.

## Phase D: Pick a base

Read every candidate end to end before picking. Score each against the rubric criterion by criterion, not on holistic feel, and compare with the cross-judge when Phase C ran one. Agreement on the base confirms the pick. Disagreement means one of you is biased or the rubric was ambiguous. Read both rationales before deciding.

Pick the base a future maintainer can extend most easily without breaking invariants. When two feel tied, prefer the cleaner boundary or smaller API, per the Laziness Protocol.

## Phase E: Graft

Walk each losing candidate once more for what is worth porting into the base, usually one or two things per candidate, not most of it. Fold each graft in by hand, per the **redesign-from-first-principles** principle skill, so the result stays coherent under one mental model. Don't paste mechanically.

If the candidates converge on one shape, that is strong agreement. Note it and ship the consensus shape. No graft is needed. If they wildly diverge, Phase A was under-specified. Reframe and re-run rather than averaging the divergence.

## Phase F: Verify

Verify the synthesized artifact like any other output, per the **prove-it-works** principle skill. If verification finds a problem the arena missed, either Phase A was wrong (re-frame and re-run) or a candidate caught it and you missed the graft (go back to Phase E). Don't paper over it.

## Outputs

One synthesized artifact, with a short synthesis note alongside naming the base and why, the cross-judge's verdict or that Phase C skipped the judge, each graft with its source candidate, what was rejected and why, any convergence or dropouts, and the verification result.
