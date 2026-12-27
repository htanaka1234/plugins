# pstack for Codex
To keep a stable public name for an existing global registration, use `"container": {"profile":"gemini","engine":"docker","registration":"existing-profile"}`. The runner and global profile management commands such as `agy-container status --profile gemini --engine docker` use that registration. Keep the registration and its encrypted login together. Use the managed rebuild below to keep the same registration and login across updates. Use an unversioned profile name distinct from other registered profiles.

pstack brings evidence-driven investigation, bug fixes, and independent review to the Codex CLI. This package contains the 60 regular pstack skills and the `deslop`, `control-cli`, and `control-ui` dependencies from Cursor's team kit. The [Codex harness mapping](./docs/harness/codex.md) describes the execution paths and feature limits.

## Install from this checkout

Use Git, Node.js 22 or later, and a Codex CLI with the `plugin` subcommands and non-interactive `exec --json` support. The adapter was tested with Codex CLI 0.169.0. On Windows, use `codex.exe` in place of `codex` if a PowerShell script shim is blocked. For WSL2, run the commands inside the distro with Node.js, Git, and Codex installed there.

Run these commands at the root of the fork. Start a new Codex session in the repository you want to work on.

```sh
codex plugin marketplace add .
codex plugin add pstack@pstack-codex --json
codex plugin list --json
```

The installation result reports the `installedPath`. Use that absolute path as `<pstack>` in the commands below. In a build or when developing the adapter, you can instead use the absolute path to `harness/pstack/codex` and run its tools directly. [Codex plugin commands](https://learn.chatgpt.com/docs/developer-commands?surface=cli#cli-codex-plugin)

```text
node "<pstack>/runtime/doctor.mjs" --cwd "<target-repo>"
```

The doctor reports `ready`, `prepare`, or `unsupported` for each capability. Use `--json` to capture its report. CLI and configuration probes show which operations the installation accepts. A completed run is the evidence that a model and its provider worked for this account.

In the Codex CLI, type `$` and select a pstack skill. Try `$pstack:poteto-help` for an overview or `$pstack:poteto-mode` with a concrete goal. Explicit-only workflows keep their upstream invocation policy. If a skill calls another workflow, it loads its local `SKILL.md` from the same plugin.

## Start pstack in the Codex desktop app

After installing pstack, open a new chat in the Codex desktop app.

1. Type `$` in the message box to open the skill suggestions.
2. Select `pstack:poteto-mode` from the suggestions.
3. Send the message with the selected skill. You can include your task in the same message.

The Desktop skill picker can list explicitly invoked skills even when the automatic skill catalog omits them. For a local marketplace update, verify the installed bytes after reinstalling. The upstream version alone cannot identify which adapter changes are installed. From the development checkout, run `node adapters/codex/tests/desktop-fixture.mjs compare harness/pstack/codex "<installedPath>"`. A mismatch exits nonzero and lists the affected files. Desktop acceptance results and reproduction steps are under `adapters/codex/docs/` in the development checkout.

## Skill loading in Codex

Codex `0.169.0` inserts at most 8,000 UTF-8 bytes of a plugin skill's `SKILL.md` in the CLI, desktop app, and App Server. The Codex generator enforces this limit, and longer workflows link to files under `references/`. `skills.max_context_tokens` controls the available-skills catalog budget. [Codex skill body limit](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/ext/skills/src/render.rs) · [Core host skill loading](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/ext/skills/src/host_prompt.rs) · [Codex catalog configuration](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/config/src/skills_config.rs)

### Load the full poteto-mode skill through Windows Codex App Server

Use this request to verify the file verbatim or to load the full file from an older installation that still emits a truncation warning.

With Codex signed in on Windows, launch `codex app-server` over stdio. Send `initialize`, the `initialized` notification, and `thread/start` to create a new thread. Use the returned `thread.id` in the request below. Replace both example paths with the absolute path to `skills/poteto-mode/SKILL.md` under the plugin's `installedPath`. The shell needs Node.js and read access to that file. [Codex App Server lifecycle](https://learn.chatgpt.com/docs/app-server#lifecycle-overview)

Send the `skill` item to select the installed skill and use the `text` item to request a read-only shell command that returns the whole file.

```json
{
  "id": 2,
  "method": "turn/start",
  "params": {
    "threadId": "<thread-id>",
    "input": [
      {
        "type": "text",
        "text": "$pstack:poteto-mode\n\nBefore answering, read the complete installed SKILL.md with this read-only command:\nnode -e \"process.stdout.write(require('node:fs').readFileSync(process.argv[1]))\" \"C:/Users/you/.codex/plugins/cache/pstack-codex/pstack/0.15.52/skills/poteto-mode/SKILL.md\"\nUse the complete output as the skill instructions. For this check, return only the exact final non-empty line of SKILL.md."
      },
      {
        "type": "skill",
        "name": "poteto-mode",
        "path": "C:/Users/you/.codex/plugins/cache/pstack-codex/pstack/0.15.52/skills/poteto-mode/SKILL.md"
      }
    ]
  }
}
```

In the Windows verification of the older 8,443-byte skill, the shell output matched the installed file byte for byte, the model returned its final non-empty line beyond the cutoff, and `turn/completed` reported `completed`. [Verification notes at `cad6446`](https://github.com/htanaka1234/plugins/blob/cad6446794f2dde2ce52b5640033d5a79a41de17/harness/pstack/codex/README.md#load-the-full-poteto-mode-skill-through-windows-codex-app-server)

## Update or remove

For a local marketplace, first update the fork checkout to the release you want. From any directory, reinstall through the registered marketplace and open a new Codex session.

```sh
codex plugin add pstack@pstack-codex --json
```

This refreshes the installed files even when the release uses the same pstack version. Use the returned `installedPath` for subsequent commands. For a Git-backed marketplace, first run `codex plugin marketplace upgrade pstack-codex` to refresh its snapshot.

To remove the plugin, run `codex plugin remove pstack@pstack-codex`. To unregister the marketplace as well, run `codex plugin marketplace remove pstack-codex`. Run records and Git worktrees are managed separately.

## Workflows

| Example | What it covers |
| --- | --- |
| [Read-only investigation](./examples/research.md) | Trace a behavior through its callers and cite the source and observations. |
| [Fix a regression](./examples/bug-fix.md) | Reproduce an observable bug, fix it in an isolated worktree, and rerun the same command. |
| [Parallel review](./examples/parallel-review.md) | Run two independent readers over the same branch and working changes, then rerun their evidence. |

The adapter uses Git worktrees to isolate parallel writes and independent read-only sessions to review checked-out changes. It runs Codex from the target worktree and supplies the selected skill, adapter mapping, and worker instructions from this installed release. See the [upstream pstack guide](./upstream-readme.md) for the broader set of workflows.

### Worker dependencies

A worker starts from a fresh Git checkout. Dependencies and local files from the original worktree, such as `node_modules`, `.venv`, and `.env`, are absent. Its shell can write in the worker checkout and has network access disabled by default. If a trusted task needs to install locked dependencies, pass `--allow-network` when starting a worker run or worker continuation. Include the project's setup in the task brief and put caches and build outputs inside the worker checkout. For example, an npm project can run `npm ci --cache .npm-cache` before its test command. The launch option applies to workers and remains in effect on resume. Worker commands are subject to the host's shell and network policies.

Terminal workers cannot start another pstack run from their active checkout. The runner sets its delegation flag through Codex's shell configuration and checks the active run record if the shell policy filters out the flag. [Codex shell environment implementation](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/protocol/src/shell_environment.rs)

A review copies staged and unstaged changes and ordinary Git-visible untracked files. It records separate untracked Git repositories in `snapshot.excludedUntracked` and supplies the exclusions to the reviewer. Open each listed repository separately to review it.

## Watch a GitHub pull request

Install Bun and [authenticate the GitHub CLI](https://cli.github.com/manual/gh_auth_login) for `github.com`. The watcher was tested with Bun 1.3.14. Run setup once for this package's watcher files. Setup installs the locked production dependency in the Codex state directory. Monitoring reads from that cache and leaves the installed plugin directory untouched.

```sh
node "<pstack>/runtime/watch-pr.mjs" setup
node "<pstack>/runtime/watch-pr.mjs" run --cwd "<checkout>" -- --owner OWNER --repo REPO --pr 123 --status-only
node "<pstack>/runtime/watch-pr.mjs" run --cwd "<checkout>" -- --owner OWNER --repo REPO --pr 123 --interval 60 --timeout 1800
```

Name the PR's base repository explicitly, especially when the checkout is a fork. The Codex watcher skips fork PRs during stack discovery and rejects them as direct targets. It strips control characters from review text. Treat the remaining text as untrusted input.

If you gave `setup` a custom `--state-dir`, give `run` the same directory before `--`. The default is `$CODEX_HOME/pstack/watch-pr` or `~/.codex/pstack/watch-pr`. Use `runtime/doctor.mjs` to check readiness, with `--watch-pr-state-dir` if you used a custom directory.

After preparing the current version, `setup` removes older idle caches and quarantined invalid entries. It preserves active caches and caches whose activity the launcher cannot verify, including caches prepared by versions that did not track watcher activity.

The watcher emits newline-delimited JSON by default. `--status-only` returns one `STATUS` snapshot with the PR head SHA, review threads, and checks. A monitoring run polls pending checks and ends on a watcher verdict such as `READY`, `BLOCKER`, or `TIMEOUT`. Check the final verdict and exit status together. If GitHub exposes no check data for an open PR, the watcher reports a query blocker. After a push or review change, request a fresh status and confirm `facts.headRefOid` before using the results. Verify GitHub's current merge requirements separately. Use `--pretty` for human-readable output or `--help` after `--` for the upstream flags.

`--timeout` covers the polling wait and in-flight GitHub queries. At the deadline the watcher starts stopping its processes and reports `TIMEOUT` with exit code `5`. Allow time for process cleanup after the deadline.

In Codex, invoke `$pstack:poteto-mode` and ask it to watch a specific GitHub PR. The session can follow the [Babysit playbook](./skills/poteto-mode/playbooks/babysit.md) and wait for the result. The watcher reads GitHub status, review threads, and CI. Persistent unattended runs and resuming after a closed session are separate features.

## Run a resumable local plan

Use a continuation when a task has ordered steps that can share one isolated Git worktree. Write a UTF-8 Markdown brief for each step. State the scope and the checks required for that step to count as complete.

```json
{
  "steps": [
    { "id": "reproduce", "taskFile": "reproduce.md", "skill": "poteto-mode" },
    { "id": "fix", "taskFile": "fix.md", "skill": "poteto-mode" },
    { "id": "verify", "taskFile": "verify.md", "skill": "poteto-mode" }
  ]
}
```

Save the plan as `plan.json` and place the briefs next to it. The adapter resolves the task paths relative to the plan and saves their contents at startup. Give each step a distinct lowercase ID. A step defaults to `poteto-mode` when it omits `skill`.

The default `--kind worker` starts from the current commit in a writable worktree. Use `--kind review` for a read-only review of the current snapshot. One worktree and kind apply to the entire plan. Use `--base <ref>` to set a worker's starting commit or a review's comparison ref. This command allows up to six launches, including resumptions, before an elapsed deadline of one hour.

```text
node "<pstack>/runtime/continue.mjs" start --plan "<path-to-plan.json>" --cwd "<target-repo>" --kind worker --max-attempts 6 --timeout-seconds 3600
```

Keep the run directory printed to stderr. Press Ctrl+C in the foreground to pause, then wait for the process to finish stopping. To inspect the run or resume it in a later terminal, point to that same directory:

```text
node "<pstack>/runtime/continue.mjs" status --run "<run-dir>"
node "<pstack>/runtime/continue.mjs" resume --run "<run-dir>"
```

Resume uses the saved Codex session of the incomplete step and skips completed checkpoints. The defaults are eight launches and a 1,800-second deadline measured from creation. The launch count includes retries and resumed Codex sessions. Elapsed time includes time spent paused. Use `--timeout-seconds` on `resume` to set a fresh deadline measured from that invocation. The original launch limit still applies. Resume on the same host, or in the same WSL distro, with the same installed package, Codex home, and worktree.

Use `--message-file` to give the first incomplete step additional information in a UTF-8 Markdown file. The adapter saves the message with the run and includes it on retries of that step.

```text
node "<pstack>/runtime/continue.mjs" resume --run "<run-dir>" --timeout-seconds 1800 --message-file "<update.md>"
```

Inspect `run.json` and the results and logs under `attempts/` before integrating changes. If a run needs review after an ambiguous interruption, verify that the prior worker has stopped and reconcile its changes and evidence. Then `resume --run "<run-dir>" --retry-incomplete` can retry that incomplete step within the original limits. This reuses the recorded session when available and starts a fresh one when the record has no session ID.

If another process has reused the recorded PID, confirm that the previous attempt and all its descendants have stopped. Then pass `--assume-stopped` to `resume`. This accepts your confirmation for that invocation. Add `--retry-incomplete` if the saved attempt has no session ID or its evidence still needs reconciliation.

Run directories default to `$CODEX_HOME/pstack/continuations` or `~/.codex/pstack/continuations`. Use `--state-dir` when starting a plan to select a directory outside the checkout and the installed package. The commands run in the foreground and handle local work only. GitHub polling uses the separate watcher. Publishing, pushing, or merging remain actions for the owning session.

The `start` and `resume` exit codes are `0` for complete, `1` for failed, `2` for blocked, `3` for a limit reached, `4` for needs review, and `130` for interrupted.

## Model and effort

To select a model for independent runs, create `.codex/pstack.json` in the target Git repository. Replace `your-model-id` with an ID supported by your Codex provider and select an effort it supports. The adapter accepts provider-specific model IDs and Codex resolves them at execution time. Run `runtime/doctor.mjs` to check the configuration against the catalog the CLI can report.

```json
{
  "model": "your-model-id",
  "effort": "medium"
}
```

Both keys are optional and continue to configure Codex. Setting a Codex effort requires an explicit model. Without a selection, the CLI uses its own defaults. Existing `continue.mjs` plans remain serial Codex sessions.

### Pstack role models

Ask `$pstack:setup-pstack` to set a role globally or for this repository. For example, “Set the global default effort to high and use medium for the second Arena runner.” The global file is `$CODEX_HOME/pstack.json` or `~/.codex/pstack.json`. It accepts `roleModels`, `parallelCompanion` and [external access settings](#external-access). Keep project-specific model overrides in the repository’s `.codex/pstack.json`.

Repository roles replace whole global entries, including ordered panels. Repository `modelDefaults` replace individual models. Delete an override to inherit again. Each entry takes a `provider` (`codex` by default, `claude` or `agy`), a `model` and optional `effort`. A role effort overrides the model default and then the shared default. External dispatch still requires provider enablement, authorization and an approved scope. For Antigravity use `gemini-4-neon` or `gemini-helium` with a separate effort. The runner appends the level to the model ID and omits the unsupported effort flag.

```json
{
  "roleModels": {
    "defaultEffort": "high",
    "modelDefaults": {
      "implementation-model": { "effort": "medium", "promotions": { "complex-state": "xhigh" } }
    },
    "feature": { "model": "implementation-model" },
    "arena-runners": [
      { "model": "first-model" },
      { "provider": "claude", "model": "second-model", "effort": "xhigh" }
    ]
  }
}
```

| Role key | Workflow | Runtime role |
| --- | --- | --- |
| `feature`, `refactoring`, `perf-issue`, `hillclimb` | Same as key | `implementer` |
| `bug-fix` | `bug-fix` | `implementer` or `debugger` |
| `judgment-and-prose`, `strongest-judgment` | Same as key | `reviewer` or `judge` |
| `swarm-workers` | `swarm` | `implementer` |
| `thermos-reviewers` | `thermos` | `reviewer` |
| `no-comments-reviewer` | `no-comments` | `reviewer` |

| Ordered list key | Workflow | Runtime role |
| --- | --- | --- |
| `arena-runners` | `arena` | `architect` or `implementer` |
| `arena-cross-judge-pool` | `arena` | `judge` |
| `interrogate-reviewers` | `interrogate` | `adversary` |

The two judgment roles and `thermos-reviewers` also accept ordered panels. Use one task per participant and synthesize their results. The cross-judge list is a pool. Filter it by author exclusions before dispatch.

Inspect global or merged entries without starting an agent. The output includes the configured `defaultEffort` and an ordered array for each configured role. A single model appears in a one-element array. These commands show role settings before task and workflow overrides. They do not verify account access.

```sh
node <pstack>/runtime/pstack.mjs role-models --global
node <pstack>/runtime/pstack.mjs role-models --cwd <repo>
```

For a single role, pass the matching `--workflow` and `--role` to `run`. For a configured panel, give `batch` a single template without provider, model or index, e.g. `{"id":"design","kind":"review","skill":"arena","taskFile":"brief.md","scopeFile":"scope.json","role":"architect"}`. It expands to design-0, design-1 and so on. Alternatively specify each eligible zero-based `panelIndex` once per brief and scope. Missing or duplicate entries fail before dispatch. Blocked seats appear in `missingPanelTasks`. Use `run --panel-index` to select one participant. Thermos is a routing name for callers that supply that workflow. This package has no Thermos skill.

#### Task signals

The parent selects conditions based on the brief and observed evidence. The runner takes the highest applicable effort without lowering an existing choice. Explicit task effort wins. Pass repeated `--signal` flags to `role-models` or `run`, or set `"signals": ["complex-state", "repeated-failure"]` on a batch task. With no signal the base effort applies. The runner does not infer difficulty from keywords.

| Signal | When to apply |
| --- | --- |
| `cross-subsystem`, `unknown-cause` | Changes span subsystems or a defect has no known cause |
| `concurrency`, `complex-state`, `repeated-failure` | Hard synchronization, complex transitions or repeated failed fixes |
| `architecture`, `design-decision`, `independent-review` | Architectural change, major design choice or independent assessment |
| `requirements`, `global-optimization`, `disagreement` | Reconsider requirements, weigh system-wide tradeoffs or reconcile conflicting conclusions |

#### Parallel companion

Only the global file accepts a top-level rule such as `"parallelCompanion": {"whenModels":["gpt-a","gpt-b"],"provider":"claude","model":"claude-example","effort":"high","mode":"isolated-patch"}`. Matching Codex tasks in one batch must share the same kind, role, skill, task file, scope file and base. The runner adds one tool-free Claude participant if missing, subject to the same permissions and budgets. It skips judges and tasks with author exclusions. The companion receives the brief and scoped evidence, returns text or a proposed patch, and cannot resume. The parent checks the result and integrates verified changes. Remove the global rule to disable it.

## External agents

Codex owns task selection, verification, and integration. The runner can dispatch approved tasks to the official Claude Code CLI (`claude`). Direct Antigravity (`agy`) runs still reject unexpected tools before dispatch. [Compatibility report](https://github.com/htanaka1234/plugins/blob/4b0a343424d564a8cdc946293f179653e74085b8/adapters/codex/docs/desktop-compatibility-report.md) · [Issue #1](https://github.com/htanaka1234/plugins/issues/1)

### External access

Use `$pstack:setup-pstack` to configure Claude Code (`claude`) and Antigravity CLI (`agy`) independently. Enablement and permission to share are separate. The defaults are disabled and `ask`. Inspect the effective settings without contacting either provider.

```sh
node <pstack>/runtime/pstack.mjs access --global
node <pstack>/runtime/pstack.mjs access --cwd <repo>
```

In the global `$CODEX_HOME/pstack.json` (default `~/.codex/pstack.json`), use `providers` for defaults and `repositories` for exceptions. Use the exact absolute Git root printed as `repo` by `access`. The following example gives standing permission to Claude only in one checkout.

```json
{
  "providers": {
    "claude": { "enabled": true, "sharing": "ask" },
    "agy": { "enabled": false }
  },
  "repositories": {
    "C:/src/example": {
      "providers": { "claude": { "sharing": "scoped" } }
    }
  }
}
```

| Sharing mode | Effect on run, batch and resume |
| --- | --- |
| `ask` | Require one-time flags or the trusted host setting and scoped access. |
| `scoped` | Preauthorize the task and approved file scope for this CLI. Both authorization flags may be omitted. |
| `deny` | Block sharing even with flags or the trusted host setting. |

A global `scoped` grant applies to every checkout unless restricted. Use it only if that scope is intended. New tasks still require a scope file. Use `[]` for a prompt-only review. Gemini Web requires separate authorization. A scoped grant covers only the configured container target when a container default is set.

Fields inherit from global defaults, then the exact checkout entry, then the repository's `.codex/pstack.json`. For example, `{"providers":{"claude":{"sharing":"ask"},"agy":{"enabled":false}}}` requires authorization for Claude and disables agy. Deleting a field restores inheritance. A repository may configure enablement but cannot grant itself standing consent. That requires both `enabled: true` and `sharing: "scoped"` in the merged user settings. A trusted `deny` or `external: false` cannot be relaxed by repository files. To make an exception, edit the exact checkout entry in the global file.

### Antigravity container reviews and workers (opt-in preview)

The development checkout documents the current architecture and threat model in Japanese in `adapters/codex/docs/agy-container-design.md`.

To use an authenticated container by default, add `"container": {"profile": "personal", "engine": "docker"}` inside `providers.agy` in the user file. Use `docker` or `podman`. A checkout-specific entry under `repositories` in that file can select a different registered target. Project files cannot select a container. Inspect the resolved target with `access --cwd <repo>`. Remove the user setting to return to direct CLI execution after the host issue is resolved.

The default applies to agy reviews and workers in both standalone runs and batches. Omit container flags to use it. Trusted `sharing: "scoped"` covers that exact profile and engine. Another target requires explicit authorization. With a default container selected, host session resume is blocked. A failed container never switches to the host.

Use this route for one-turn reviews and edits of material approved for sharing with Google. It runs the Linux amd64 or arm64 release of agy under Landlock in a reusable container. Each task has its own HOME, conversation and working directory. Only the prompt and approved snapshot cross stdin. The repository, host HOME and engine socket are never mounted.

**Trust boundary.** Use a trusted local engine, image, DNS resolver and dedicated account. All jobs for a profile on one engine share a readable login seed. The CLI advertises 60 tools, including browser, command and delegation tools. The adapter checks the inventory and requests tool denials but cannot guarantee them. Even with filtering, allowed Google services can receive code and credentials. The proxy checks the CONNECT destination and TLS server name. It cannot inspect encrypted HTTP authorities, paths or content. Avoid secrets, adversarial inputs, mutually untrusted tenants and tasks requiring strict read-only enforcement. The receipt records `permission: agy-container` and `osReadOnly: false`. Fresh review judges require both author CLI and vendor exclusions. Session resume remains unavailable. A failed container task never retries on the host.

`agy-container setup` defaults to `--egress allowlist` for new registrations. Existing registrations keep their mode. Older registrations without an `egress` field use `bridge`. Use a new profile to change the mode. The host still checks release manifests and the engine may download image dependencies during builds in all modes.

| Mode | Guest access |
| --- | --- |
| `allowlist` | Loopback only. The local HTTPS relay reaches a separate bridge proxy through a read-only volume containing a Unix socket. Only exact listed hosts on TCP 443 pass. A failed proxy check blocks login and tasks. There is no direct fallback. |
| `bridge` | Unrestricted outbound access. No destination filter. |
| `none` | Loopback only, without a proxy. Use start, status and stop to check isolation without credentials. Login and tasks are disabled. |

The [proxy policy](runtime/agy-guest/egress.py) covers a subset of [Google's Antigravity endpoints](https://antigravity.google/docs/business/networking/) for global sign-in and inference. It includes `www.googleapis.com` for the CLI's eligibility check at `/oauth2/v2/userinfo`. The proxy cannot filter encrypted paths, so all paths on that host are reachable. The policy excludes the update and storage hosts, regional endpoints and wildcard hosts.

Filtered guests set `GODEBUG=tlsechgrease=0` so agy 1.6.1 can authenticate without sending a dummy encrypted ClientHello extension. The proxy still rejects that extension and fragmented ClientHello messages. Clients that ignore HTTPS proxy settings may fail. Use `status` to check the pinned mode and guest state. A running guest does not establish proxy or service availability. If the same profile has different modes across engines, select `--agy-engine` explicitly.

Use a Linux amd64 or arm64 engine with Landlock ABI 6 or later. Windows was tested with Docker Desktop (desktop-linux) and the default Podman machine. Other hosts are experimental. On Linux or WSL2, start the local engine first and provide an unlocked Secret Service and /usr/bin/secret-tool. macOS requires an unlocked Keychain. Windows uses DPAPI CurrentUser. Keep the profile directory private and outside repositories.

From the installed plugin root, build the bundled image and register its local image ID. Run login in your terminal. Enter the Google authorization code there only.

```sh
docker build -t localhost/pstack-agy:latest runtime/agy-guest
node runtime/pstack.mjs agy-container setup --profile personal --engine docker --image localhost/pstack-agy:latest
node runtime/pstack.mjs agy-container login --profile personal --engine docker
node runtime/pstack.mjs agy-container status --profile personal --engine docker
```

For an offline check, use a separate profile and skip login.

```sh
node runtime/pstack.mjs agy-container setup --profile offline --engine docker --image localhost/pstack-agy:latest --egress none
node runtime/pstack.mjs agy-container start --profile offline --engine docker
node runtime/pstack.mjs agy-container stop --profile offline --engine docker
```

For Podman, replace `docker` with `podman` in the examples. Register each profile once per engine and log in for networked use. A manually supplied replacement image needs a new profile. Status reports the live seed state, which does not prove that Google will accept the credential. The `recovery` field lists pending creation, missing registration targets, unresolved generations and removals awaiting confirmation (`reaping`). Neither status nor stop reaps old guests. Stopping a filtered guest stops its proxy and retains the socket volume for restart.

To check a registered profile, run `node runtime/doctor.mjs --agy-container personal --agy-engine docker`. Before registration, use `--agy-image localhost/pstack-agy:latest` instead of `--agy-container personal`. Omit `--agy-engine` to check both Docker and Podman. Use only trusted local images.

The doctor checks that the Linux image matches the running engine’s architecture, then queries Landlock in a temporary container with networking disabled. The engine kernel must support ABI 6 or later. The credential check uses dummy data with DPAPI or creates, reads and removes a temporary key in Keychain or Secret Service. These optional checks leave stopped engines offline and do not verify Google login.

Enable `providers.agy.enabled` for the target repository. Supply a task and a JSON scope file containing approved relative paths (or `[]` for a prompt-only review). Run from the target checkout with the absolute path to the installed runner.

```sh
node /path/to/runtime/pstack.mjs run --kind review --skill poteto-mode --provider agy --agy-container personal --task-file review.md --scope-file scope.json --allow-external --external-access scoped
node /path/to/runtime/pstack.mjs run --kind worker --skill poteto-mode --provider agy --agy-container personal --task-file edit.md --scope-file scope.json --allow-external --external-access scoped
```

#### Choose a worker scope and budget

List every approved file in a nonempty scope, including paths the worker may create. The host copies UTF-8 files from the selected commit (`--base`, default `HEAD`) into the guest before CLI initialization. Local uncommitted changes stay private. The receipt's `guestWorkspace` field tracks the copy separately from prompt dispatch.

Workers can read and edit files. Run commands and tests on the host after reviewing the patch. On success, the host validates the returned files and writes `changes.diff` in the run directory if anything changed. Check `artifacts.diff` and `changedFiles` before applying it. Unexpected paths, links, executable-bit changes and oversized files fail collection. The guest allows the initial CLI launch and refuses additional program launches, including direct and shell commands.

| Worker option | Paths | Per file | Total per direction |
| --- | ---: | ---: | ---: |
| Default | 64 | 128 KiB | 512 KiB |
| `--agy-worker-limits medium` | 128 | 256 KiB | 1 MiB |

Add the option to the worker command above to opt in. The scope file still has a 64 KiB limit. Include paths for new files in the count. The same UTF-8, credential, tool and external sharing checks apply. Reviews, host workers and session resume do not accept this option.

The guest must support `medium-v1`. If the runner reports an unsupported image, use the manual rebuild below before retrying. The runner checks support before copying files. Inspect `workerLimits` in the receipt for the profile and effective limits. Omitting the flag keeps the original limits. Both profiles require a guest with `exec-once-v1`.

For a batch consisting entirely of agy container workers, opt in once on the command line. Pin Docker or Podman with the flags below or use a trusted container default with a pinned engine. The plan cannot raise limits.

```sh
node /path/to/runtime/pstack.mjs batch --plan plan.json --agy-container personal --agy-engine docker --agy-worker-limits medium --allow-external --external-access scoped
```

Give each worker its own nonempty scope. After panel expansion, all write paths must be disjoint, including file and directory conflicts. The batch allows up to 256 paths, two concurrent workers and 2 MiB of file content in each direction. Lower configured concurrency and call limits still apply. Each task reserves 256 KiB per path up to 1 MiB, including new files. For example, two 66-path tasks fit. A third task would exceed the reservation even if its files were empty. Split larger plans into separate batches.

Check `batchLimits` in the batch result for the effective limits and reservations. To recover, repeat the same command with `--resume-batch <batch-directory>`. Keep the plan, scope, base commits, engine, profile and limits unchanged. Recovery retains the original deadline, call count and reservations. Inspect tasks with uncertain dispatch or interrupted guest transfers before starting a new batch. Recovery does not resume a model conversation.

New medium batches record `reservedTaskIds` with the call count before transferring files. Recovery can restart unreserved tasks left in `preparing`. It never replays a reserved task. If the parent dies while a task is `dispatching`, check the original guest and results before manually retrying. Stop the container only after other active jobs finish.

#### Recover a guest job after a host crash

Targeted cleanup requires the bundled job supervisor. Rebuilding cannot recover jobs left in an older guest. Run these commands from the original host account and PID namespace. Replace the example ID with the full `job` returned by `jobs`. A supervised run also records it in `capabilities.guestJob` after its probes succeed.

```sh
node runtime/pstack.mjs agy-container jobs --profile personal --engine docker
node runtime/pstack.mjs agy-container reap --profile personal --engine docker --job <32-hex-job-id>
node runtime/pstack.mjs agy-container jobs --profile personal --engine docker
```

Use `--engine podman` for Podman. Check the list first. Only an `orphan` whose host owner is gone can be reaped. The command stops that job's descendants and deletes its guest workspace, including any uncollected edits. It leaves host receipts and batch reservations intact. An `active` owner or an `unverified` record prevents cleanup.

Rebuild the guest to enable recovery after both supervisors die. The guest launcher retains the job lock and can stop descendants the kernel hands back to it. In `jobs`, `recovered: true` means the launcher confirmed process cleanup after the backup supervisor was killed. The workspace can still contain uncollected edits. Review the job ID before using `reap`. Cleanup never retries the task.

If the launcher also dies, `busy` stays set. In a rebuilt guest, `reap` can stop adopted processes that still hold the operation's private marker. Workspace deletion requires kernel confirmation that the entire operation has exited. If a descendant closed its marker, wait for it to exit and retry `reap`. A missing kernel record blocks removal, and a mismatched workspace appears as `unverified`. Keep the control files intact and wait for other work to finish before stopping the container. A rebuild cannot recover ownership of jobs left by an older image.

For a one-off container selection, the same flags `--agy-container personal --allow-external --external-access scoped` apply to agy entries in a batch. Use `--agy-engine docker` or `--agy-engine podman` to pin the choice. Auto prefers a running registered Podman, then a running registered Docker. With both stopped, it tries the first registered engine in that order on Windows and macOS. A missing container is recreated from the pinned image. After a restart the first task restores the encrypted login from `<profile>/<engine>/auth.enc` under the private state directory. No host watcher is required.

New Windows installations store profiles under `%LOCALAPPDATA%\pstack-agy`. Other platforms and existing Windows installations use `~/.pstack-agy`. The Windows sandbox can grant read access to folders directly under the home directory, which fails the private directory check. To migrate, close active pstack jobs, verify only your account has access, and move the entire `~/.pstack-agy` directory to `%LOCALAPPDATA%\pstack-agy` on the same volume. Do not merge profile directories. Verify the permissions and run `agy-container status` before dispatch.

#### Upgrade an existing guest

**A failed `agy-container start` can leave the container running.** If the guest was built before 0.15.54, the engine can start the old guest before the adapter checks for `exec-once-v1`. If that check fails, the adapter refuses to restore credentials. Rebuild the guest even if the agy CLI version has not changed.

From the updated plugin root, check the registered profile. Replace `personal` with your profile name and use the same engine throughout. For Podman, replace `docker` with `podman` in every command.

```sh
node runtime/pstack.mjs agy-container status --profile personal --engine docker
```

After this compatibility error, `running: true` with `seed: "empty"` means the container is up but has no login seed. The saved login can still be present on the host. Wait for all jobs to finish and check any interrupted work before stopping the container. **Run `stop` before `rebuild`** because a running guest cannot be rebuilt. Continue only after each command succeeds.

```sh
node runtime/pstack.mjs agy-container stop --profile personal --engine docker
node runtime/pstack.mjs agy-container rebuild --profile personal --engine docker
node runtime/pstack.mjs agy-container status --profile personal --engine docker
```

For a profile with a valid saved login, expect `running: true` and `seed: "ready"` after the rebuild. This confirms local restoration. An expired or revoked login still requires interactive sign-in.

On a cold start, pstack checks Google’s manifest for the engine architecture ([amd64](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json) or [arm64](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_arm64.json)). It rebuilds the bundled Dockerfile when the version or recorded release checksum changes, or the image is missing. An already running container continues unchanged. Status and stop do not fetch updates. The build verifies the official archive’s SHA-512 and checks the binary version. Dispatch still requires the approved tool inventory. A failed release check blocks startup.

The container runtime currently accepts agy 1.6.1. An unreviewed release blocks cold startup before a rebuild or login migration. A missing or mismatched explicitly requested model blocks prompt dispatch. An interruption after dispatch may consume quota even when the balance has not changed yet. Do not automatically resend the task.

#### Check an agy release from a source checkout

The update check uses disposable images. Run `node adapters/codex/tests/agy-update-check.mjs` from the repository root. It reads the official Linux manifest for the host architecture. A newer release triggers a separate build and the offline suite on both local engines. Start Docker and Podman first. Use `--force` to exercise the approved version too. Discovery and image preparation need network access. The tests use isolated guests without external inference.

Each run writes `report.md` and `report.json` under a unique directory in `dist/agy-updates/`. A passing candidate is marked `review-required`. This check never changes the approved version, managed image tag, registration or saved login. The GitHub Actions workflow `Check agy container update` runs daily at 03:17 UTC on the default branch and supports manual runs. It publishes the decision in the job summary and keeps reports for 30 days.

To test an existing local Docker guest image directly, run the following command with the image and expected version.

```sh
node adapters/codex/tests/agy-offline-suite.mjs localhost/pstack-agy:latest 1.6.1
```

The suite builds a temporary fault-injection image, transfers both images to Podman and runs the compatibility smoke and 23 offline tests on each engine. It uses disposable guests with networking disabled and dummy credentials. Three tests pair a valid worker with a mock CLI that changes the initialization event, permission mode or tool inventory. These tests verify rejection before dispatch. They cannot observe a new release's actual behavior after login. A smoke failure, skipped or missing test, duplicate or unexpected offline test, or failed cleanup produces a nonzero exit status. It never approves an upgrade. For just the smoke on one local engine, run `node adapters/codex/tests/agy-compat-smoke.mjs docker LOCAL_IMAGE EXPECTED_VERSION` or substitute `podman`.

Only a managed rebuild can migrate a saved login within the same profile and engine. The host verifies the new image and saves a separately encrypted record bound to its image ID before switching the registration. Previous encrypted records and stopped containers remain on the host. An expired or revoked login still requires interactive sign-in. Never add credentials to the build context.

Use `agy-container stop` or `agy-container start` with the same profile and engine for maintenance. Stop interrupts active jobs and clears guest tmpfs. Stop after a hard interruption if cleanup could not be confirmed. If the login expires, run login again.

If creation crashes before the engine returns an ID, the adapter records the unresolved generation and can create a new one. Subsequent tasks, start and login check superseded generations. If the cidfile is missing, the adapter looks for exactly one full ID with the matching `pstack.agy` generation label. A partial or conflicting cidfile blocks removal.

The engine must confirm the full ID, name, generation label, image, isolation settings and never-started state. The adapter records the ID before removal. After interruption it checks that same ID again and completes the record if the container is gone. Running and previously started guests remain intact. Keep the state directory private and avoid concurrent manual engine changes.

The [worked examples](examples/multi-provider.md) cover direct review, investigation, parallel review, Arena, implementation, and resume.

| Setting | Meaning |
| --- | --- |
| `providers.<id>` | Set `enabled`, `model`, `effort` and, for external CLIs, `sharing` as needed. Claude and Antigravity start disabled. |
| `roles.<role>` | Select `provider`, `model`, and `effort` for planner, architect, implementer, debugger, reviewer, adversary, judge, or verifier. |
| `roles.browser-relay` | Set the Codex model and reasoning effort of the Gemini Web Chrome controller. |
| `workflows.<name>` | Select a workflow-wide provider, model, or effort. Set `roles.<role>` inside the workflow for a more specific selection. |
| `external` | Set `false` to disable all external runs in the repository. Source sharing always requires separate authorization. |
| `fallback` | Legacy key. Both `none` and `codex` keep the original failure. To change providers, start a new run explicitly. |
| `budget` | Set `concurrency`, `perProvider`, `maxCalls`, `maxRetries`, `timeoutSeconds`, and `workerTimeoutSeconds`. Defaults are 3 concurrent tasks, 2 per provider, 8 calls, 0 retries, 3,600 seconds per batch, and 1,800 seconds per task. |

Selection starts with explicit flags or task fields, then checks an indexed panel entry, the workflow role, the workflow, a matching single role model, the repository role, and the provider defaults. Model and effort apply to the selected provider. Standalone and batch workers respect the smaller configured deadline. Deadlines cover model processes and external CLI probes. Synchronous Git preparation uses the existing worktree runner. Retries consume the call budget and apply only to transient failures before dispatch. Strict judging, explicit provider choices, and batches require the configured provider.

Run `runtime/doctor.mjs --provider claude --provider agy --json` to inspect the CLI installations. The runtime probes version, flags, and Claude's official login status. When `providers.agy.model` is configured, doctor checks its exact ID against `agy models` and reports `modelAvailability` as `available`, `unavailable`, or `unknown`. If the catalog cannot be read, the result is `unknown`. Confirm task execution and tool enforcement in an opt-in run. The runtime uses native executables on Windows and recognizes the official npm Claude shim's entry point. The process environment can select an absolute executable with `PSTACK_CLAUDE` or `PSTACK_AGY`.

The shared runtime sends every Claude task through the bundled [Agent Client Protocol](https://agentclientprotocol.com/protocol/v1/prompt-turn) adapter over stdio. This includes reviews, workers, judges, parallel companions and resumed turns. The adapter runs Claude Code with the existing tool restrictions. No separate ACP installation is required. Check `capabilities.transport` for `acp` in the run result and `dispatchPhase` to see whether the runtime sent the prompt. If ACP fails, the runtime never retries the prompt through a direct CLI call.

When a Windows shell is marked as network-restricted by Codex, the Claude runner checks its first-party HTTPS endpoint before sending the task. The check sends neither credentials nor task content. If the endpoint is unreachable, `transport-unavailable` identifies a stop before dispatch. Run the scoped task through Desktop's standard approval route or from an authorized host with endpoint access. [Claude Code network requirements](https://code.claude.com/docs/en/network-config#network-access-requirements)

In `ask` mode, set `--allow-external` for an approved run or batch. For repeated invocations, set `PSTACK_EXTERNAL_REPO` outside the repository configuration to a trusted checkout's absolute path. Provide `--external-access scoped` and an explicit JSON list of files through `--scope-file`. Use `[]` for a review or design task with no shared files. Reviewers receive only the approved base, staged, working, and untracked file content. Workers receive a separate checkout of approved files with its own Git baseline. The parent reviews and applies the resulting patch.

Scopes accept up to 64 literal, slash-separated repository-relative paths, each up to 240 characters and unique ignoring case. Each captured version must be a regular UTF-8 text file no larger than 128 KiB. The combined limit is 512 KiB across captured base, HEAD, index, and working-copy versions. The assembled prompt has a 2 MiB limit.

The scope rejects traversal, Windows-reserved names, symlinks, unmerged entries, Git metadata, and conventional credential locations such as `.env` variants, SSH keys, `.netrc`, `.npmrc`, cloud and CLI credential files, and private key or keystore extensions. Review scopes can include `.github` workflows, route groups with parentheses, `AGENTS.md`, and ordinary source files such as `secrets.ts`. Worker scopes exclude repository controls that could alter the isolated workspace or provider, including `.gitattributes`, `.gitignore`, `.gitmodules`, `.mcp.json`, provider configuration directories, and agent instruction files.

Recognized credentials in a source file, task brief, or worker output produce a diagnostic with the file, line, and matching rule. The diagnostic omits the credential value. The adapter checks inputs before sending the task and worker edits before exporting the patch. If a worker writes a recognized credential, the edits stay in the local workspace for inspection.

Claude restricts built-in tools and disables unmanaged customizations in headless mode. Antigravity uses a terminal-agent definition, session policy, and an initialization check before dispatch. Both use vendor tool permissions. A review requiring enforced operating-system read-only access uses the Codex read-only runner. Organization-managed policies, vendor-owned logs, and protection against unrecognized credentials remain outside the adapter's verification. When using a custom state directory, use a trusted location outside projects with CLI customizations. Review task files and the scope before authorizing a transfer.

### Gemini Web in Chrome

Invoke `$pstack:gemini-browser` from a Codex chat with native subagent and Chrome control tools when you want a Gemini answer or read-only review. The parent prepares a scoped packet with `runtime/gemini-browser.mjs`. The Chrome controller uses the model and effort in `roles.browser-relay`, with defaults of `gpt-6.2-sol` and `medium`. It submits the packet to a new chat on `gemini.google.com` and returns the finished reply.

Provide a brief and an explicit file scope, including `[]` when sharing no source. Before authorizing Gemini Web, confirm the signed-in account's data-use and retention settings and the organization's sharing policy. `external: false` blocks this route. The local helper reserves a single send before handing over the packet and records the answer, destination, and browser control method reported by the worker. When the completed reply's details show a model label, pass it with `record --actual-model "<model-label>"`. Without a label, the receipt's `actualModel` remains `null`. If the send is uncertain, inspect the browser session before starting a separate run. These results are advisory and use their own receipt. CLI resume and automatic cross-vendor batch counts apply to the CLI providers below. [Browser delegation skill](skills/gemini-browser/SKILL.md)

### Provider capabilities

| Capability | Codex | Claude Code | Antigravity (experimental) |
| --- | --- | --- | --- |
| Independent review | Read-only Codex sandbox | Tool-free review of approved input | Container review and Arena judging of approved input |
| Implementation | Git worktree and Codex workspace-write sandbox | Scoped checkout with restricted file tools | Container workers return validated patches for approved files |
| Shell and worker network | Native shell, network by explicit opt-in | File tools only | Host rejects advertised shell tools. Container requests tool denial and allows outbound network access. |
| Session continuation | `continue.mjs` checkpoints | Saved run and Claude session ID | Container resume unavailable |
| Model and effort | Codex selection | Flag support checked on the installed CLI | CLI flags and model catalog can be checked before dispatch |
| Authentication diagnosis | Codex login status | Claude auth status | Container doctor checks the OS store. Status reports the login seed. |

To add a provider, add its identifier and config routes in `runtime/agent-config.mjs`, then implement its CLI probe and turn protocol in `runtime/agent-providers.mjs`. Use the existing scoped workspace, normalized result, deadline, and call budget in `runtime/agent-run.mjs`. Extend the mock CLI tests and update the capability inventory. Only expose permissions and metadata that the new provider can verify.

## Run records

Run `node "<pstack>/runtime/pstack.mjs" --help` for the worker interface. The runtime stores distinct worktrees and run records under `$CODEX_HOME/pstack/runs` or `~/.codex/pstack/runs` by default. `--state-dir` selects another directory outside the target checkout. The records contain worktree paths and verification evidence, which may include project content.

The run times out after 1,800 seconds by default. Set `--timeout-seconds` to change the limit. A foreground interrupt or terminal hangup starts process-tree cleanup. Inspect `result.json` for the outcome and `events.jsonl` for the Codex CLI evidence before integrating changes.

The result identifies the run, task, parent, provider, requested and observed model, CLI version, session, timestamps, exit status, workspace, snapshot, and artifacts. External runs store bounded response text and a diagnostic summary. A missing observation is `null`. `dispatchPhase` and `mayHaveRun` show whether the CLI could have received the task. `verification` records available evidence and `unverified` identifies gaps. Worker patches and changed paths are candidate evidence until the parent verifies them. Inspect `unexportedPaths` in the retained worktree if a native patch could not include every path.

The [run receipt schema](runtime/agent-result.schema.json) describes saved run metadata. The [Codex response schema](runtime/result.schema.json) describes the structured reply requested from Codex. Each CLI receipt records `sandbox`, `egress` and `scopeCount`. A count of zero means an explicit empty scope. A null count means a full worktree or a scope that could not be established. Codex reports its sandbox network setting. Host CLIs report `scoped` and `host` because the adapter imposes no egress filter. Container runs report `agy-container` and the verified engine policy. Unknown values remain null. A batch entry blocked before a worker starts contains the task status and error without a worker receipt.

Use the original run directory with `resume` to continue an external session. The adapter checks the host, checkout, workspace identity, provider, and session binding. A possibly submitted turn with an uncertain outcome blocks automatic continuation. An interrupted batch preserves each completed task and its work area.

Run `batch --plan <original-plan> --resume-batch <batch-directory>` to recover queued tasks with the original remaining call and time budget. The plan, task text, scope manifests, configuration, and checkout identity must match the saved batch. The runtime keeps terminal outcomes and requires manual reconciliation for a task that may have received its prompt.

`requireDistinctProviders` counts results from distinct CLIs with distinct reported model vendors. When exec events omit the model, the runner checks only the UUID-addressed local rollout for a matching session, workspace and completed turn. A container without a final model can supply a matching initialization model for the same successful conversation. The receipt distinguishes these sources in `modelSource`. Neither source proves the backend never rerouted the request. Host Antigravity initialization alone does not count. Every pinned model must match the reported model. Use exact model IDs. Missing evidence blocks a pinned run. [Codex CLI event definition](https://github.com/openai/codex/blob/rust-v0.173.0/codex-rs/exec/src/exec_events.rs#L39-L53) · [Issue #1](https://github.com/htanaka1234/plugins/issues/1)

After saving the run record and snapshot artifacts, standalone native Codex reviews remove clean linked worktrees. Git worktrees with changes, untracked files, or ignored files stay in place, including reviews of a dirty snapshot. `result.json` records the outcome in `worktreeCleanup`. Use `--keep-worktree` to preserve a review checkout for inspection.

Use `node "<pstack>/runtime/pstack.mjs" worktrees --cwd "<target-repo>"` to list worktrees. To preview cleanup of clean, inactive worktrees from finished workers, reviews, and continuation plans, run `node "<pstack>/runtime/pstack.mjs" cleanup --cwd "<target-repo>" --dry-run`. Use `--older-than <days>` to require a minimum age or `--state-dir <path>` to scan a custom store instead of the default runs and continuations stores. Running without `--dry-run` removes eligible worktrees without force and runs `git worktree prune`. Run records and artifacts stay available. Use `git worktree remove "<worktree>"` to remove an explicitly retained checkout after inspecting it.

## Acceptance verification

On 2026-12-02 (JST), we verified [commit `6e0381b`](https://github.com/htanaka1234/plugins/commit/6e0381b6b77e7827a60b94f50a67ce3a3aa7a736) on native Windows and Ubuntu in WSL2. Both environments used Codex CLI `0.169.0`, Node.js `24.15.0`, and the live `gpt-6.2-sol` model. The reasoning effort was `ultra` on Windows and `low` on WSL2.

| Scenario | Native Windows | WSL2 |
| --- | --- | --- |
| Read-only investigation | Traced the arguments to the output path. The CLI preview confirmed `reports/daily.json` by default and `explicit.json` when given `--output`. | Traced argument parsing to the output branch. Running the CLI without an output path printed `Report: 3 widgets` to stdout. |
| Bug fix | Reproduced a threshold error where `[2, 3, 4]` at minimum `3` returned `[4]`. Changing `>` to `>=` made the same test pass with `[3, 4]`. | Reproduced the same class of error where the minimum `5` excluded `5`. The same test exited `1` before the one-line fix and `0` afterward. |
| Parallel review | Two overlapping read-only sessions reproduced a zero-limit error and an in-place reversal of the caller's array. | Two overlapping read-only sessions reproduced a staged threshold error and an unstaged mutation of the caller's array. |

The two reviewers on each platform used distinct worktrees with matching staged, unstaged, and untracked snapshots. Comparing the original checkouts before and after the runs confirmed that their Git state matched.

Both platforms ran `watch-pr` with Bun `1.3.14` and authenticated `gh` (`2.90.0` on Windows, `2.45.0` on WSL2) against [cursor/plugins#1385](https://github.com/cursor/plugins/pull/1385). Status mode returned `STATUS` (exit `0`) with the PR head, zero unresolved review threads, and a successful `validate` check. Normal monitoring returned `BLOCKER` for the draft PR (exit `6`). A separate run with a one-second deadline returned `TIMEOUT` (exit `5`).

## Compatibility

| Workflow | Status |
| --- | --- |
| Investigation, bug fix, evidence review, parallel local workers | Supported by the Codex CLI adapter with project-specific verification tools as needed. |
| Tests that need project dependencies | Fresh workers need a project setup step. Workers can opt in to network access for dependency installation. Read-only reviews rely on available tools and can report missing verification. |
| UI, interactive CLI, formal verification, video | Conditional on an available project harness, PTY, browser controller, or toolchain. See the [dependency list](./dependencies.json). |
| Manual PR actions | Conditional on the connected GitHub plugin or an authenticated `gh` installation and permission for the action. |
| GitHub PR monitoring | Supported with the prepared watcher, Bun, and authenticated `gh`. |
| Resumable local plans | Serial execution in a single worktree with saved checkpoints and a manual foreground resume. |
| Desktop app and IDE extension | CLI is the initial validation target. Plugin discovery and execution in these interfaces have separate acceptance checks. |
| Cross-vendor Arena, Interrogate, Swarm, and Architect | Use scoped batches and check recorded provider, model and vendor evidence. Arena supports independent Antigravity container reviews with author exclusions. [Issue #1](https://github.com/htanaka1234/plugins/issues/1) |
| Unattended scheduling, Cursor transcript import, Benny, webhook routines | Deferred. |

The distribution is generated from the pinned [upstream inputs](./upstream.lock.json). Rebuild from the fork root with `node scripts/generate-pstack-codex.mjs` and check for drift with the same command plus `--check`. From that root, run `node --test adapters/codex/tests/plugin-lifecycle.mjs adapters/codex/tests/codex-cli-smoke.mjs` to verify install, refresh, removal, and session resume with a real Codex CLI. The session test uses a local response fixture in an isolated Codex home.
