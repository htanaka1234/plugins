# pstack in Codex

Read this file before following a pstack workflow in Codex. Its mappings take precedence over Cursor-specific commands, tool arguments, model choices, and paths in the upstream instructions. `<pstack>` means the absolute path of the loaded plugin, two directories above that skill's `SKILL.md`. Give child sessions the same absolute path. Follow the current repository's instructions and the task's permissions.

## Tools and agents

| Cursor | Codex |
| --- | --- |
| `Task`, `generalPurpose` | Use Codex subagents for exploration and other read-only-by-instruction work with separate context. Use an independent session in a Git worktree for simultaneous edits or enforced read-only review. |
| `AskQuestion` | Ask a short question in the active Codex chat when a consequential choice needs the user. A non-interactive worker reports a blocker to its parent. |
| todolist | Use the plan tool if the current session supplies one. Track phase completion in the parent session. |
| Run another pstack skill | Read `<pstack>/skills/<name>/SKILL.md` and follow it. In the CLI, select `$pstack:<name>`, such as `$pstack:poteto-mode`. For `deslop`, `control-cli`, and `control-ui`, use the bundled copies at the same path. |
| `Grep`, `Glob`, `Read`, `Bash` | Use the available shell and file tools. Prefer `rg` and `rg --files` for search. Use PowerShell on Windows and the distro's shell on WSL or Linux. |
| `poteto-agent`, `comment-sicko` | These are instruction files under `<pstack>/agents/`. Include the applicable file in the kickoff. The plugin manifest does not register named Codex agent types. |
| `readonly: true` | Use an independent `review` session for an enforced read-only sandbox. Other read-only delegated work can use a native subagent with an explicit no-edit instruction. |
| `environment: "cloud"`, `cloud_base_branch` | Use a local isolated Git worktree. Choose the requested committed base with `--base`. |
| `environment: "local"` | Use the current session for sequential work. Use separate worktrees if two sessions might edit concurrently. |
| `run_in_background: true` | Launch independent jobs if the host supports them, retain their handles, then wait for and inspect every result. |
| `resume` | Wait for a live worker in the current turn. For a saved continuation plan, use `runtime/continue.mjs status --run <run-dir>` to inspect it, then `resume --run <run-dir>` when the task calls for continuing. A standalone worker result can serve as evidence in a new brief. |
| `file_attachments` | Put applicable absolute or worktree-relative paths in the brief and check that the worker can read them. |

## Worker kickoff and evidence

For a native Codex subagent, start the kickoff with `Read <pstack>/skills/poteto-mode/worker.md before anything else.` Add the absolute paths of this guide, `<pstack>/skills/poteto-mode/SKILL.md`, the routed skill, and the relevant agent instructions. Give the worker the objective, work scope, and evidence required. Keep the package path fixed across the run.

For worktree isolation, copy the brief to a UTF-8 Markdown file and run:

```text
node <pstack>/runtime/pstack.mjs run --kind review|worker --cwd <repo> --skill <name> --task-file <brief.md>
```

Replace the placeholders and quote paths in the shell. Use `--kind review` to review staged, unstaged, and ordinary untracked changes, and `--kind worker` for a clean, writable worktree at the chosen commit. Include the merge base via `--base` when reviewing a branch against its target branch. Wait for each result and inspect its recorded base, worktree, status, evidence, and any excluded nested repositories. The parent owns rerunning findings and integrating patches. See [worker dependency setup](../../README.md#worker-dependencies) for tests that need installed dependencies or writable build output.

The exit status, session completion, and reported verification answer different questions. For each claimed behavior, capture the command, observed output or artifact, and the commit or diff it ran against. Verify a fix with the same command before and after the change. A check that could not run remains unverified. For display checks, follow the project's verification procedure using the test harness, browser controller, or PTY currently available. The availability of a tool must come from the current session or actual discovery. Return discovered limitations in the result.

## Continuation

For bounded local work with verifiable serial steps, follow the [resumable-plan commands](../../README.md#run-a-resumable-local-plan). Use a single review or worker sandbox for the plan. Give each step one objective and record the exact evidence required to finish it. Wait for the foreground process and report the run directory, checkpoints, and outstanding work. After an explicit stop, wait for the process tree to stop before declaring the run paused. On pickup, inspect the recorded status before requesting resume. Use `--message-file` to supply new information for the incomplete step and `--timeout-seconds` to renew its run deadline when needed. Use the saved worktree and Codex session, and preserve prior evidence when a process or session cannot be recovered.

## Models and setup

| Upstream model setting | Codex behavior |
| --- | --- |
| `pstack-models.mdc` under `.cursor/rules/` or an always-applied rule | Read `.codex/pstack.json` in the target Git repository. The pstack runtime reads this file explicitly. Do not add the model rules to `AGENTS.md`. |
| `claude-`, `gemini-`, `grok-`, or `gpt-` role and effort slugs | Use a model ID and reasoning effort supported by the current Codex account and provider. Pass each independently, with `--model` and `--effort` or the adapter settings. Cursor model suffixes carry no meaning in Codex. |
| `inherit-parent`, `auto` | Omit the adapter model override to use the configured Codex default. This may differ from the interactive selection. |
| Agent role models and cross-vendor judges | Use a native subagent override only if the current tool offers that field. Independent Codex runs can compare outputs from distinct contexts and selected Codex models. If the task requires another model vendor, report that requirement as unfulfilled. |

For `setup-pstack`, run `node <pstack>/runtime/doctor.mjs` and use the project's model selection as documented in `<pstack>/README.md`. Write or update the adapter settings only when requested, preserving existing choices outside the request. Report invalid IDs, unavailable models, and unsupported effort levels. If a run fails because of model access, surface the failure and make a new selection only when authorized.

## Paths and optional tools

| Upstream path or dependency | Codex equivalent |
| --- | --- |
| `.cursor/skills/`, `~/.cursor/skills/` | `.agents/skills/`, `~/.agents/skills/`. The bundled skills live at `<pstack>/skills/`. |
| `~/.cursor/plugins/`, `.cursor-plugin/plugin.json` | Use the path of the skill already selected by Codex and the package's root `plugin.json`. |
| `.cursor/rules/*.mdc` | Use the repository's `AGENTS.md` for project instructions and the adapter settings above for model choices. |
| Links to the pstack source on GitHub | Read the bundled skill, playbook, guide, or script. Use a fixed-commit link for source that was left outside the package. |
| Cursor's `create-skill` | Use `$skill-creator` if it is available, or follow the project's skill authoring instructions. |
| `control-cli` | On native Windows use the project's ConPTY harness or a Codex shell session with `tty: true` and controllable stdin when available. On WSL use a PTY or `tmux` inside the distro and run the target there with Linux paths. Run `node "<pstack>/runtime/tty-probe.mjs"` in that session and confirm the `PTY_INPUT` round trip, then verify the actual target. |
| `control-ui` | Prefer the project's browser or Electron harness. Use a supported Codex browser or Playwright controller when available. Native Windows UI needs a separate driver. |
| Built-in PR tool | For an authorized PR task, use the connected GitHub plugin if it supports the operation, or an authenticated `gh` CLI. Opening, posting, or merging requires user authorization. |
| `watch-pr` | For GitHub, use `node <pstack>/runtime/watch-pr.mjs`. Prepare it explicitly with `setup`, then start `run --cwd <checkout> --` followed by the watcher flags. See the [GitHub watcher guide](../../README.md#watch-a-github-pull-request) for status and polling. |
| Cursor's `/loop` | Use a foreground [resumable local plan](../../README.md#run-a-resumable-local-plan) for bounded work, or the GitHub watcher for PR status. |

## Cursor-only features

If a workflow needs an unavailable capability, name the step and the missing capability. Continue independent steps and report blocked dependents. Preserve the workflow's verification criteria.

| Feature | Behavior of this adapter |
| --- | --- |
| Cursor Automations, routines, Benny, `make-bot-ui`, `SendToUser` | Requires the Cursor service or a future Codex implementation. |
| Bugbot | Existing PR comments can be read as GitHub review evidence. Starting or waiting for Bugbot requires that service. |
| Cursor's `agent-transcripts`, `recall`, and session pickup | Use this run's result and evidence files or a session supplied through Codex's public interface. The adapter does not scan account-wide transcript stores. |
| Persistent autonomous runs and autopilot | Bound local steps with the continuation runner and resume from a saved run directory. Event-driven wakeups, scheduler hooks, and remote PR orchestration require a separate service. |
| Worktree cleanup | Inspect the runtime's worktree list and use Git's non-forced remove on a reviewed, clean, inactive worktree. Keep worktrees with unknown activity or unrecovered changes. |
| TLA+, Lean, diagram rendering, and video | Conditional on the corresponding toolchain being installed and an applicable verification command actually running. |
