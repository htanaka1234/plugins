---
name: poteto-help
description: Guides users through pstack setup, $pstack:poteto-mode, and picking the skill, playbook, or principle for a task. Type $pstack:poteto-help with a question.
---

# Poteto help

In Codex, first read [the Codex adapter](../../docs/harness/codex.md) from this package. Its host mappings govern the workflow below.

If these instructions were clipped, read the entire file at `<pstack>/skills/poteto-help/SKILL.md`.

**Codex:** Use the package README for Codex installation and model setup. This catalog and its linked upstream guide use Cursor as their original host. Apply the Codex guide when they describe installation, tools, or background features.

Answer the user's question about pstack, hand them a prompt they can send, and link the file the answer came from. For a help question, don't start the work. The user asked how, and a pstack run spends real tokens, so let them send the prompt.

A message that asks for work, such as "use pstack to fix this bug", is not a help question. Read [`poteto-mode`](../poteto-mode/SKILL.md), do the work under it.

This file maps questions to the skills and guide pages that hold the answers. Those files own the details. Read the file you route to before you quote it, and trust it when it disagrees with this map. Cite a bundled source by its path relative to the Codex package root. For unchanged pstack sources, append the original path relative to `pstack/` to `https://github.com/cursor/plugins/blob/eae858f3b0c8f6feb1cc2b37095d13133261fc58/pstack/`. For an external source, reuse its existing URL.

## Find out what they need

Infer the need from the message and the conversation. A named situation, such as "which skill reviews a PR?", goes straight to its section. If the need is still unclear, ask one multiple-choice question with these options, then answer only the section they pick:

- Get set up
- Start a task with `$pstack:poteto-mode`
- Pick a skill for a situation
- Fix a run that went wrong
- Make pstack my own

Check the state that changes the answer, and mention it only when it does:

- Without a `.codex/pstack.json` override, independent runs use the Codex configuration default.
- No `verify-*` skill or other app harness in the project means agents have no scripted way to drive the app. Mention `$pstack:create-verification-skill` when the question is about proving a change works.
- No formal verification skill in the project means no property is checked past what tests reach. Mention `$pstack:create-formal-verification-skill` when the question is about a race, an invariant, or another case tests rarely hit. When one exists and the code it covers changed after the commit it records as last in sync, mention `$pstack:maintain-formal-verification-skill` if the question touches that code.

When the model rule is missing and it matters, ask whether the user wants to pick a model for each role and a reasoning budget now. It matters when the user is new, the question is about setup or cost, or the answer depends on which models run. Ask at most once per chat. If the need is also unclear, ask both questions together. Offer two choices:

- Now: give them `$pstack:setup-pstack` to type, and answer their question too.
- Later: answer their question, and add one line saying every role keeps its default model until they run `$pstack:setup-pstack`.

## Get set up

Follow the [Codex package README](../../README.md) to install pstack. Run `$pstack:setup-pstack` for diagnostics and model settings. In the CLI, type `$` and select the skill from pstack, or give a worker the skill's absolute path. For a new task, select `$pstack:poteto-mode` if you want to use the workflow.

## Pick a skill

Read the [skill catalog](references/skill-catalog.md) to route a request to the right skill.

## Playbooks and principles

Read [Playbooks, principles, and troubleshooting](references/workflows.md) for task routing, run problems, or customizing pstack.

## Reply

Lead with the answer. Give at most one example prompt in a code block, adapted from [`references/recipes.md`](references/recipes.md) when one fits, then the link to that file. Keep it short unless the user asked for the whole map.
