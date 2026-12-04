---
name: setup-pstack
description: Run pstack diagnostics and configure the Codex model and reasoning effort, external providers, and role or workflow routing. Use for $pstack:setup-pstack, configuring pstack models, or checking which pstack features are ready.
---

# Setup pstack

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

Run the packaged environment diagnostic, `node <pstack>/runtime/doctor.mjs --cwd <repo> --json`. Check the CLI, authentication status where supported, and the capability needed for the task. An available CLI does not establish model access.

When asked to configure models, update `.codex/pstack.json` using the [package README](../../README.md) and preserve unrelated choices. Use model IDs and efforts accepted by the selected provider. External providers also need trusted authorization to receive the task and scoped files. Keep the existing Codex settings when external providers are disabled. Run the diagnostic again and report missing CLIs, sign-in, permissions, unsupported options, and model access that remains unverified.
