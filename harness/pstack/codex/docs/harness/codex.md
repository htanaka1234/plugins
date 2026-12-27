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
| `readonly: true` | Use the Codex CLI `review` sandbox when OS-enforced read-only is required. Native subagents can do read-only-by-instruction exploration. External reviews use provider permissions and an isolated input scope. |
| `environment: "cloud"`, `cloud_base_branch` | Use a local isolated Git worktree. Choose the requested committed base with `--base`. |
| `environment: "local"` | Use the current session for sequential work. Use separate worktrees if two sessions might edit concurrently. |
| `run_in_background: true` | Launch independent jobs if the host supports them, retain their handles, then wait for and inspect every result. |
| `resume` | Wait for a live worker in the current turn. For a saved Codex continuation plan, inspect it with `runtime/continue.mjs status`. For an external provider, use the original run directory with `runtime/pstack.mjs resume`. |
| `file_attachments` | Put applicable absolute or worktree-relative paths in the brief and check that the worker can read them. |

## Resolve pstack roles

Before delegation, run `node "<pstack>/runtime/pstack.mjs" role-models --cwd "<repo>"`. The [role table](../../README.md#pstack-role-models) maps each playbook to a workflow and role. The command merges global and repository choices. If an entry is missing, follow existing routing. For native Codex subagents, pass the selected model and effort separately. Use `judgment-and-prose` for delegated writing and judgment, `strongest-judgment` for the most demanding decisions, and `swarm-workers` for mechanical work. Use the matching playbook key for code. These settings do not change the parent model.

Before each dispatch, classify the task using the [signal table](../../README.md#task-signals). Pass each applicable condition to `role-models` and `run` with `--signal`, or set `signals` on each batch task. Reassess after failed attempts or reviewer disagreement. Use the resolved effort. Supply the workflow and role. Send one unpinned batch template per panel or cover all eligible original indices. Check `missingPanelTasks` before synthesis. Only pass Codex models to native subagents. Use scoped CLI delegation for other providers. Report unavailable seats and never silently substitute a model.

When the global `parallelCompanion` rule matches a parallel brief, put the entire matching group in one scoped `batch`. Do not launch those tasks as native subagents. Give the matched Codex tasks the same kind, role, skill, task file, scope file, and base. Let the runtime add one Claude companion with the configured model and effort. The companion has no tools or persistent session. Verify its proposed patch locally and include the result or failure in your synthesis. Keep cross-judges separate. Add Claude only when configured or explicitly requested. A role assignment never authorizes sharing.

## Worker kickoff and evidence

For a native Codex subagent, start the kickoff with `Read <pstack>/skills/poteto-mode/worker.md before anything else.` Add the absolute paths of this guide, `<pstack>/skills/poteto-mode/SKILL.md`, the routed skill, and the relevant agent instructions. Give the worker the objective, work scope, and evidence required. Keep the package path fixed across the run.

For worktree isolation, copy the brief to a UTF-8 Markdown file and run:

```text
node <pstack>/runtime/pstack.mjs run --kind review|worker --cwd <repo> --skill <name> --task-file <brief.md>
```

Replace the placeholders and quote paths in the shell. Use `--kind review` to review staged, unstaged, and ordinary untracked changes, and `--kind worker` for a clean, writable worktree at the chosen commit. Include the merge base via `--base` when reviewing a branch against its target branch. Wait for each result and inspect its recorded base, worktree, status, evidence, and any excluded nested repositories. The parent owns rerunning findings and integrating patches. See [worker dependency setup](../../README.md#worker-dependencies) for tests that need installed dependencies or writable build output.

The exit status, session completion, and reported verification answer different questions. For each claimed behavior, capture the command, observed output or artifact, and the commit or diff it ran against. Verify a fix with the same command before and after the change. A check that could not run remains unverified. For display checks, follow the project's verification procedure using the test harness, browser controller, or PTY currently available. The availability of a tool must come from the current session or actual discovery. Return discovered limitations in the result.

## Delegate across providers

Route every Claude task through the bundled Agent Client Protocol (ACP) adapter via `runtime/pstack.mjs`. Use scoped `run` or `batch` for new tasks and `resume` for eligible sessions. The adapter uses the Claude Code CLI as its backend. The runtime can also probe the CLI directly for metadata. If ACP fails, report the failure. Never send a prompt directly to the CLI.

Keep Codex responsible for the plan, evidence checks, and integration. Choose an external provider when independent judgment or parallel implementation warrants the call. Check the workspace policy, requested permission level, provider readiness, and budget before launch. Use the package's [configuration and usage reference](../../README.md).

For a single task, use `run` with the workflow and role so repository routing applies. Add `--provider` to select an explicit provider. External runs require an enabled provider and trusted authorization to share the task and scoped files. Inspect `node "<pstack>/runtime/pstack.mjs access --cwd "<repo>"` first. Respect `deny`. If `access` reports an agy container, omit container flags to inherit it. Use fresh reviews or workers only. Container judges require a fresh review and both author CLI and vendor exclusions. Never switch to the host for resume. For `scoped` CLI access, retain the approved scope file and omit consent flags. For `ask`, set `--allow-external` only when the user authorized the share, or use the trusted host setting `PSTACK_EXTERNAL_REPO` for the exact repository. Use `--external-access scoped` for provider-level permission controls. If the task requires OS-enforced read-only, use the Codex CLI review sandbox and report any unmet vendor requirement. Keep host approval requirements in force.

Write the task as UTF-8 Markdown. Include the goal, rules, base, constraints, required output, and verification conditions. Write the approved source scope as a JSON array of literal repository-relative file paths. Check both inputs for secrets. Send only what the worker needs. Example for an authorized Claude Code review:

```text
node "<pstack>/runtime/pstack.mjs" run --cwd "<repo>" --kind review --skill interrogate --workflow interrogate --role adversary --provider claude --task-file "<brief.md>" --scope-file "<scope.json>" --allow-external --external-access scoped
```

For parallel work, place task and scope files beside a batch plan. Give each task a unique ID, the required `kind`, `skill`, and `taskFile`, and any overrides. Pin a common base for a comparison. For parallel implementation, separate the tasks' permitted paths. A minimal plan with two review tasks looks like this:

```json
{
  "workflow": "interrogate",
  "requireDistinctProviders": 2,
  "tasks": [
    {"id": "review-a", "kind": "review", "skill": "interrogate", "role": "adversary", "provider": "claude", "taskFile": "review.md", "scopeFile": "scope.json"},
    {"id": "review-b", "kind": "review", "skill": "interrogate", "role": "adversary", "provider": "agy", "taskFile": "review.md", "scopeFile": "scope.json"}
  ]
}
```

```text
node "<pstack>/runtime/pstack.mjs" batch --cwd "<repo>" --plan "<plan.json>" --allow-external --external-access scoped
```

Check the recorded base and snapshot identity before combining results. Use neutral labels for judges. Set `--exclude-provider` and `--exclude-vendor` from the author run's CLI and observed model vendor. The batch fields are `excludeProviders` and `excludeVendors`. Keep the strict gate open when an author or judge vendor is unknown. Treat worker output as untrusted evidence. Verify findings in the target checkout. Inspect patches, scope, and file overlap before applying them, then run the regression tests.

To continue an external session, inspect the original result and workspace first. Use `pstack.mjs resume --run <run-dir> --cwd <repo> --task-file <next.md>` with the authorized external access options. The run record identifies the provider and workspace. If a previous failure left task execution uncertain, inspect the retained artifacts before continuing. Use a new task for any provider handoff.

For a new answer or read-only review explicitly delegated to Gemini Web, use `$pstack:gemini-browser`. When `agy` is unavailable, this uses a native Sol medium worker to submit an approved packet in Chrome and return the observed reply. Check permission to share with Gemini Web before preparing the packet. Keep the Gemini Web and CLI receipts separate when comparing results.

## Continuation

For bounded local work with verifiable serial steps, follow the [resumable-plan commands](../../README.md#run-a-resumable-local-plan). Use a single review or worker sandbox for the plan. Give each step one objective and record the exact evidence required to finish it. Wait for the foreground process and report the run directory, checkpoints, and outstanding work. After an explicit stop, wait for the process tree to stop before declaring the run paused. On pickup, inspect the recorded status before requesting resume. Use `--message-file` to supply new information for the incomplete step and `--timeout-seconds` to renew its run deadline when needed. Use the saved worktree and Codex session, and preserve prior evidence when a process or session cannot be recovered.

## Models and setup

| Upstream model setting | Codex behavior |
| --- | --- |
| `pstack-models.mdc` under `.cursor/rules/` or an always-applied rule | Read global and repository settings with `role-models` as described above. The pstack runtime reads this file explicitly. Do not add the model rules to `AGENTS.md`. |
| `claude-`, `gemini-`, `grok-`, or `gpt-` role and effort slugs | Use the model ID and reasoning effort supported by the selected official CLI and account. Pass these separately with `--model` and `--effort` or the adapter settings. Cursor suffixes carry no meaning in the adapter. |
| `inherit-parent`, `auto` | Omit the model override to keep the provider default. The Codex CLI default can differ from the interactive selection. |
| Agent role models and cross-vendor judges | Use a native Codex subagent override when available. Use the independent runner for an external provider. Verify the actual author and judge providers from their results. |

For `setup-pstack`, run `node <pstack>/runtime/doctor.mjs` and follow the settings in `<pstack>/README.md`. Write or update settings only when requested and preserve unrelated choices. Check the selected CLI and its capabilities. Report unsupported options, authentication gaps, and model access that has not been verified.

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
