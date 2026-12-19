---
name: setup-pstack
description: Run pstack diagnostics and configure the Codex model and reasoning effort, external providers, and role or workflow routing. Use for $pstack:setup-pstack, configuring pstack models, or checking which pstack features are ready.
---

# Setup pstack

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

Inside a repository, run the packaged environment diagnostic, `node <pstack>/runtime/doctor.mjs --cwd <repo> --json`. Check the CLI, authentication status where supported, and the capability needed for the task. An available CLI does not establish model access.

For [external access](../../README.md#external-access), inspect `node <pstack>/runtime/pstack.mjs access --global` and, inside Git, `access --cwd <repo>` before and after editing. Treat enablement and sharing as separate choices per provider. Set standing scoped consent only when the user authorizes it for that provider and scope. Store global defaults in providers and checkout-specific grants in repositories under the exact repo path returned by access, both in the user file. Configure providers.agy.container only in the user file, with an unversioned profile name and engine. For an existing registration under a different name, set registration to its original name. Verify the target using access. Remove the container setting only when the user requests direct CLI routing. Repository files may restrict sharing. Preserve other providers and settings. Report the effective access without dispatching a task.

When configuring models, read the [role settings](../../README.md#pstack-role-models). Use `$CODEX_HOME/pstack.json` (default `~/.codex/pstack.json`) for global choices and `.codex/pstack.json` in the Git root for repository overrides. Default to repository scope unless the user specifies global. Never write model settings to AGENTS.md.

1. Read both files if present. Show the requested scope and the effective choices with `node <pstack>/runtime/pstack.mjs role-models --cwd <repo>`. Use `--global` instead of `--cwd <repo>` to inspect only global choices, even outside Git.
2. For a full setup, offer provider, model, modelDefaults, promotions by task signal, role effort and ordered panels. Configure parallelCompanion only in the global file. Use base model IDs for Gemini Neon and Helium. Check CLI support before promising a level. Accept a supplied mapping directly. Split "feature, refactoring" into two entries. Keep Arena runners, cross-judges and Interrogate reviewers independent. Allow an effort per model. On a partial edit, preserve all other keys, seat order and individual overrides. Remove an override to inherit. Check for local overrides that mask a global change.
3. Write only the selected file. Use `roleModels` for pstack choices. Keep legacy model settings repository-local. A model choice never authorizes external sharing. If a file is invalid, report the error and preserve the contents unless asked to repair it.
4. Preview each changed promotion with the corresponding --signal. Rerun the applicable role-models command and compare the resolved models, order and efforts with the request. Run the diagnostic again in the repository. Report any shadowed choices or unverified model access. Outside Git, skip repository checks.
