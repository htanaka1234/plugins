---
name: architect
description: "Sketch types, signatures, and module structure before code, then stay in the loop while implementation fills in. Use for $pstack:architect, 'architect this', 'design this', or non-trivial work where jumping to code would lock in the wrong shape."
---

# Architect

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

Before writing code, trace every system the change touches, then sketch two different shapes for it (types, signatures, module boundaries) and pick the one where each piece of state has one owner, each task has one way to do it, and callers need to know least. Redesign instead of patching if workarounds repeat.

For a large or contested design, run the **arena** skill. When one independent opinion is sufficient, use the configured `architect` role with `--kind review --workflow architect --role architect`. Send the same constraints and ask for an independent design, tradeoffs, and a way to verify it. Compare the proposals on feasibility, fit with existing code, complexity, maintenance, and verification. Codex owns the decision.
