# Playbooks and principles

Playbooks are step lists inside `$pstack:poteto-mode`, not skills, so they have no slash command. Inside `$pstack:poteto-mode`, describing the task picks one, and these phrases name one directly:

- "babysit this pr" or "check on pr 123" runs Babysit. It drives the PR to merge-ready and stops there. It doesn't merge unless the user asks to merge, land, or ship.
- "land the stack" runs Shipping.
- "take over this branch" runs Session pickup.
- "pause safely" runs Pause safely.
- "full autopilot on this queue" runs Autopilot-full. "autopilot, don't merge" runs Autopilot-stack.
- "run the eval playbook" runs Eval.

Select `$pstack:poteto-mode` before asking to babysit a PR. Its [Playbooks section](../../poteto-mode/SKILL.md#playbooks) lists every playbook. [Guide page 6](../../../docs/guide/06-verify-and-ship.md) covers opening, babysitting, and landing a PR.

For work that spans phases or stacked PRs, ask `$pstack:poteto-mode` for a plan using the [Multi-phase plan playbook](../../poteto-mode/playbooks/multi-phase-plan.md). That playbook writes the plan. For a design question, use the Prototype playbook or `$pstack:architect` to settle it in code.

Principles are one-rule skills that `$pstack:poteto-mode` reads and cites in its replies. The user rarely invokes one. They steer with the names instead, as in "apply prove it works. show me the real output." Select `$pstack:principle-<name>` to load one explicitly. [Guide page 8](../../../docs/guide/08-principles.md) lists them.

## Fix a run that went wrong

| Symptom | Fix |
|---|---|
| The workflow stopped applying | Select `$pstack:poteto-mode` at the start of the task. |
| A question got treated as the next step of the last task | Say "new task", or say the turn doesn't need the mode. |
| A new model choice had no effect | Check the target project's `.codex/pstack.json` and the settings accepted by the run. |
| Runs cost more than expected | Check the actual model and reasoning effort used by each worker. |
| A skill didn't load on its own | Select the skill explicitly from the `$` menu. |
| Parallel agents overwrote each other | Give each writer its own Git worktree. |
| An overnight run moved but finished nothing | Give each step in a [resumable local plan](../../../README.md#run-a-resumable-local-plan) a concrete completion check. |
| The reply claims success from a green build | Ask for the real command, flow, stored value, or profile. That's the prove-it-works principle. |

For a run that drifts, [`references/prompting.md`](prompting.md) has one-line steers. [Guide page 10](../../../docs/guide/10-recipes-and-pitfalls.md) has more pitfalls and the recipes worth copying.

## Make pstack my own

- [`$pstack:automate-me`](../../automate-me/SKILL.md) drafts a personal mode skill from the user's own history, to use alongside `$pstack:poteto-mode`.
- [`$pstack:reflect`](../../reflect/SKILL.md) after a session turns its lessons into skill edits the user approves.
- `$pstack:poteto-mode write a skill for <workflow>` runs the authoring playbook. The eval playbook tests a skill change blind.
- Fix a misbehaving skill in its own PR, not inside the feature work where it went wrong.

[Guide page 9](../../../docs/guide/09-make-it-yours.md) covers each of these.
