---
name: setup-pstack
description: Run pstack diagnostics and configure the Codex model and reasoning effort for worker and continuation runs. Use for $pstack:setup-pstack, configuring pstack models, or checking which pstack features are ready.
---

# Setup pstack

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

Run the packaged environment diagnostic, `node <pstack>/runtime/doctor.mjs`, from the target repository. Identify the Codex CLI, configured model and reasoning effort, and any capability this task needs.

When the user asks to configure models, use the options available in their current Codex account. Follow the settings format in the [package README](../../README.md) and update the project's `.codex/pstack.json` while preserving other pstack settings. Use the Codex configuration defaults when there is no explicit choice. Run the diagnostic again and report any model, reasoning effort, or tool that could not be verified.
