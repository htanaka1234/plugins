---
name: swarm
description: "Fan out N parallel workers, drain them, and return one report. Use for $pstack:swarm, 'swarm this', or parallel coverage, races, gauntlets, and exploration."
---

# Swarm

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

## Start

Open a todolist with one entry per phase before launching anything.

1. Frame
2. Fan out
3. Aggregate
4. Report

## Phase A: Frame

1. State the done predicate and the artifact or report the swarm must return.
2. Choose the shape. Partition into slices, race N workers on identical briefs, or mix both. For a race or mixed shape, declare `first pass`, `rank all`, or `best-of` before spawning.
3. Use `swarm-workers` for the selected provider when configured. Otherwise resolve each worker's model from the task or the `swarm` settings. State the provider and model for each race arm. For implementation, split permitted paths by worker and sequence tasks that must edit the same path.
4. Give each worker its own writable output when it writes. When workers verify or measure commits, each brief names the exact SHAs. A measurement brief also names the method (sample count, what one sample is, order). The worker records both in its result.

## Phase B: Fan out

Use the configured provider for disjoint read-only exploration. Only Codex models may use native subagents. For isolated implementation, use a bounded `batch` with workflow `swarm` and role `implementer`. Give each writer its own worktree and pin its base. Collect successful and partial artifacts. Follow the [provider routing instructions](../../docs/harness/codex.md#delegate-across-providers).

Every brief stands alone. Include the goal, scope, exact slice or race arm, how to verify, and what to report. Reports use `PASS`, `ISSUES`, or `BLOCKED` with evidence. A worker that can prove a defect reports `ISSUES` and lists every issue it can prove, not only the first.

If a worker drops out, proceed with N-1 and note it.

## Phase C: Aggregate

Read the terminal results and check that the base and method match the brief. Preserve each failed worker's usable artifacts and record missing slices. Apply the declared selection rule for a race. Inspect each diff for scope and overlap before Codex integrates it. Run the regression checks against the integrated checkout. Follow the run budget and inspect the original worktree and session before retrying a failed task.

## Phase D: Report

Return one consolidated in-chat report with a result table, issue one-liners, gaps or dropouts, and the race rule when used.
