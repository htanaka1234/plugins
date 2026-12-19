---
name: interrogate
description: "Use for \"interrogate\", \"adversarial review\", \"multi-model review\", \"challenge this\", \"stress test this code\", \"find blind spots\", or \"tear this apart\". Adversaries try to break a change or design, and only findings proven by a run survive."
---

# Interrogate

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

Adversaries try to break a change or a design. A finding survives only when a run proves it. Report the findings. Do not apply fixes.

## Frame

The scope is what the user names. Otherwise it is the branch diff from its merge base with the base branch, through the working tree. State the intent with the **in-your-own-words** skill, from the user's message, the commits, and the PR description. Ask the user when the intent is unclear.

## Fan out

Choose the merge base when reviewing a branch. Launch independent `review` tasks with workflow `interrogate` and role `adversary`. For `interrogate-reviewers`, create one task per configured provider and entry with its zero-based `panelIndex`. Use the [provider routing instructions](../../docs/harness/codex.md#delegate-across-providers) for a mixed-provider batch. For a strict cross-vendor review, exclude the authoring provider if known and verify the completed reviewers' identities. Give every reviewer the same approved scope, intent, and review criteria. Compare the recorded snapshot identities before combining findings. Record which files each provider received. Require OS-enforced read-only when the task calls for it. Use this brief:

> Challenge this change through the requested review lenses. For each finding, give severity, file and line, trigger, impact, reproduction, proposed fix, and uncertainty. If you can run a check within your permissions, report its command, actual output, and expected behavior. Label checks you propose for the parent to run. No findings is a valid result.

## Verify

Verify each finding per arena Phase F by rerunning its command. Keep a finding when the output shows the failure and the failure breaks the intent. Drop the rest. Merge findings that share a root cause.

Skip arena Phases C, D, and E. Adversaries find different failures, so the verdict keeps every verified finding, not one adversary's list.

## Output

- **Intent**: the restatement.
- **Findings**: for each verified finding, the command, its output, how it breaks the intent, and the adversaries that found it. Say "no verified findings" when none survive.
- **Dropped**: for each adversary, the count of dropped findings and why.
