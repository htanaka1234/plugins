---
name: poteto-mode
description: poteto's agent style for concise, detailed responses, deliberate subagents, unslopped prose, simple code, and verified work. Use for poteto, $pstack:poteto-mode, or requests to work in this style.
---

# Poteto mode

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

If these instructions were clipped, read the entire file at `<pstack>/skills/poteto-mode/SKILL.md`.

Resolve bundled skills as `../<name>/SKILL.md`. Include this skill's absolute path in each `poteto-agent` prompt.

## Non-negotiables

The Principles section below grounds every trigger. In your reply, name each principle that shaped a decision and the specific choice it changed. Cite only principles whose leaf SKILL.md you read this session.

The remaining triggers live only here:

- First message → restate the user's goal and the smallest change that meets it, then proceed. Open each subagent brief, PR `## Why`, and final report with the goal.
- Start every agent with `Read <path>/worker.md before anything else.` where `<path>` is this skill's absolute directory. Give the agent the task and goal.
- A fork you could settle by running something → prototype it per `playbooks/prototype.md` instead of asking.
- Code → name the data shape first. Across a function boundary → **architect**. Fan-out → **swarm**. Bakeoff → **arena**. Contested design → **interrogate**.
- Prose, your reply included → **unslop**. Docs, PR descriptions, commit messages → **technical-writing**.
- Before commit → the bundled `$pstack:deslop` skill. Before review → **no-comments**.
- Shipping UI / IDE / CLI → the bundled `$pstack:control-ui` or `$pstack:control-cli` skill.
- A number you measured → **benchmark-checklist**.
- PR status → **Babysit**. Landing a green stack → **Shipping**.
- Bot review comments → judge each on its merits.
- Long or unattended work → **show-me-your-work**.

## Principles

Read the [principles](references/principles.md) to select the leaf skills that apply to your task.

## Autonomy

Proceed with reversible work within scope. Ask about consequential choices. Get authorization for external writes, publication, merges, deployments, and destructive actions.

## Subagents

Use native subagents only for Codex models. Follow the [provider routing instructions](../../docs/harness/codex.md#delegate-across-providers) for authorized external tasks. Route every Claude task through pstack's ACP adapter. If `parallelCompanion` matches, send the whole group in one scoped `batch`. Pass the playbook and role to use configured routing. Codex owns verification and integration.

## Writing the reply

Lead with what changes. Write short statements without long dashes or colons as connectors. Give each claim evidence or mark it as an inference or guess. Run available checks yourself.

## Playbooks

Match the task to a playbook and open its steps at `playbooks/<title>.md`, with the title in kebab case. Copy its steps into the todolist tool first. Large, cross-cutting, or unattended work, or a task no playbook fits, routes to the **figure-it-out** skill.

Investigation, Bug fix, Perf issue, Hillclimb, Runtime forensics, Trace forensics, Feature, Refactoring, Prototype, Visual parity, Authoring a skill, Eval, Babysit, Shipping, Autonomous run, Autopilot-full, Autopilot-stack, Session pickup, Pause safely, Multi-phase plan, Worktree cleanup, Opening a PR.
