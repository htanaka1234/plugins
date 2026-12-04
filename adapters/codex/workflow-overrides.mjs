const POTETO = "skills/poteto-mode";
const reloadIfClipped = new Set([`${POTETO}/SKILL.md`, "skills/poteto-help/SKILL.md", "skills/statechart/SKILL.md"]);

const notes = new Map([
  ["skills/ketchup-video/SKILL.md", "Use this run's supplied evidence and only a rendering environment available in this session. Report unavailable rendering as unverified."],
  ["skills/recall/SKILL.md", "Use run records, evidence paths, and sessions exposed by Codex's public interface or supplied by the user. Report missing history."],
  ["skills/reflect/SKILL.md", "Use the current conversation and this run's own evidence. Stop the transcript-based portion when the relevant record is unavailable."],
  ["skills/automate-me/SKILL.md", "Use history explicitly available in this session. For authoring use `$skill-creator`, when available, or the project skill instructions. Write project skills in `.agents/skills` and publish only with authorization."],
  ["skills/statechart/SKILL.md", "Run the bundled script with an installed compatible toolchain. On Windows use the native launcher described below and an existing Lean v4.34.1 installation for Lean work. Report the actual command and any unavailable checker or renderer."],
  ["skills/poteto-help/SKILL.md", "Use the package README for Codex installation and model setup. This catalog and its linked upstream guide use Cursor as their original host. Apply the Codex guide when they describe installation, tools, or background features."],
  [`${POTETO}/playbooks/opening-a-pr.md`, "Apply PR write steps only when the user authorized them. An implementation request alone can end with local verification and the reviewed diff."],
  [`${POTETO}/playbooks/worktree-cleanup.md`, "Use `node <pstack>/runtime/pstack.mjs worktrees --cwd <repo>` to list worktrees. Inspect the intended worktree and recover changes before any cleanup. Leave dirty worktrees intact and use only Git's non-forced remove for an authorized, reviewed, clean worktree."],
  ["skills/create-verification-skill/SKILL.md", "Create the project-local skill under `.agents/skills`. Use the bundled local harness skills and prove the real user-facing behavior. Report any manual step or inaccessible control surface as unverified."],
  ["skills/maintain-verification-skill/SKILL.md", "Find the project's verification skill under `.agents/skills` or in its documented location. Use the currently available local harness and retain actual evidence."],
  ["skills/create-formal-verification-skill/SKILL.md", "Follow the installed `$skill-creator` when available or the project's own authoring instructions. Put project skills under `.agents/skills` and state the evidence from the actual model checker or proof tool."],
  ["skills/control-cli/SKILL.md", "Run the target and its terminal driver on the same host. Choose the native Windows or Linux/WSL instructions below."],
  ["skills/control-ui/SKILL.md", "Use the project harness, an available Codex browser controller, or its existing Playwright or CDP setup. On Windows use a writable native output path for screenshots. If you cannot operate the real UI, record the gap."],
]);

const replacements = new Map([
  [`${POTETO}/SKILL.md`, [
    ["`/deslop` from the `cursor-team-kit` plugin", "the bundled `$deslop` skill"],
    ["`control-ui` or `control-cli` from `cursor-team-kit`", "the bundled `$control-ui` or `$control-cli` skill"],
    [/^Bundled skills live at[^\n]+/m, "Resolve bundled skills as `../<name>/SKILL.md`. Include this skill's absolute path in each `poteto-agent` prompt."],
    [/^- Starting any agent[^\n]+/m, "- Start every agent with `Read <path>/worker.md before anything else.` where `<path>` is this skill's absolute directory. Give the agent the task and goal."],
    [/^- PR status[^\n]+/m, "- PR status → **Babysit**. Landing a green stack → **Shipping**."],
    [/## Autonomy\n[\s\S]*?(?=## Writing the reply)/, `## Autonomy

Proceed with reversible work within scope. Ask about consequential choices. Get authorization for external writes, publication, merges, deployments, and destructive actions.

## Subagents

Follow the adapter's kickoff and model mapping. Use native subagents for independent exploration and separate worktrees for concurrent edits or enforced read-only review. Give each worker the relevant package instructions, scope, and verification bar. Verify each result and report unavailable workers or models.

`],
    [/## Writing the reply\n[\s\S]*?(?=## Playbooks)/, "## Writing the reply\n\nLead with what changes. Write short statements without long dashes or colons as connectors. Give each claim evidence or mark it as an inference or guess. Run available checks yourself.\n\n"],
  ]],
  [`${POTETO}/playbooks/authoring-a-skill.md`, [
    ["Use the **create-skill** skill (Cursor's built-in for authoring SKILL.md files).", "Use `$skill-creator` when available or follow the project's authoring instructions. Save project skills in `.agents/skills`."],
    ["4. Run **Opening a PR**.", "4. Run **Opening a PR** if the user authorized it."],
  ]],
  [`${POTETO}/playbooks/opening-a-pr.md`, [
    ["Run `/deslop` from `cursor-team-kit` over the diff before commit.", "Run the bundled `$deslop` skill over the diff before commit."],
  ]],
  [`${POTETO}/worker.md`, [
    [/^You are working for the operator[^\n]+/, "Follow the current repository and task instructions. Use the absolute package path and worktree in the kickoff. The parent owns scope, authorization, and integration."],
    [/^- Never call a tool[^\n]+/m, "- Resolve reversible choices within scope and report them. Tell the parent when an operation requires user authorization or a decision."],
    [/^- Open every PR[^\n]+/m, "- For an authorized PR, follow the requested draft or review-ready state."],
  ]],
  [`${POTETO}/playbooks/bug-fix.md`, [
    ["Drive a long or stubborn hunt with Cursor's `/loop` command. ", "For a long hunt, make each foreground iteration check a specific hypothesis and keep the evidence. "],
    ["using your configured bug-fix model (default `claude-opus-5-5-xhigh-fast`)", "using the configured Codex model"],
    ["6. Run **Opening a PR**.", "6. Run **Opening a PR** if the user authorized it."],
  ]],
  [`${POTETO}/playbooks/visual-parity.md`, [
    [/Cursor's `\/loop` command|`\/loop`/g, "the foreground verification cycle"],
  ]],
  [`${POTETO}/playbooks/eval.md`, [
    ["An agent that only dispatches, polls, or packs results runs on `claude-opus-5-5-medium-fast`.", "For dispatch and polling, use the configured Codex model and an effort it supports."],
    [/^6\. \*\*Verify the chain from transcripts[^\n]+/m,
    "6. **Verify the chain from evidence.** Read the candidate's event log and saved evidence to see which files it opened and what commands ran against its version. Mark chain-following unverified when the harness did not capture enough information."],
  ]],
  [`${POTETO}/playbooks/babysit.md`, [
    [/(^### Babysit\n\n)[\s\S]*/m, (_, heading) => heading + `Confirm the PR and declare the scope before polling. Use check for one snapshot, drive for monitoring to a verdict, or threads-only for review triage.

For a GitHub PR, use the [Codex watch-pr launcher](../../../README.md#watch-a-github-pull-request). If its dependencies have not been prepared, run \`node "<pstack>/runtime/watch-pr.mjs" setup\` explicitly when dependency installation is authorized, or report the prerequisite. Monitoring itself uses authenticated \`gh\`.

Run \`node "<pstack>/runtime/watch-pr.mjs" run --cwd "<checkout>" -- --owner <owner> --repo <repo> --pr <number> --status-only\` for a snapshot. Identify the PR by its base repository and number. Use the returned head SHA, review threads, and CI status as evidence for that snapshot.

When asked to wait, replace \`--status-only\` with \`--interval 60 --timeout 1800\` and adjust those limits to the user's request. Keep the process handle and read the final JSON verdict and exit status in the current session. A query error or timeout leaves the affected checks unverified. After a push or review change, get a fresh snapshot and confirm \`facts.headRefOid\` before using its checks. For an Origin-hosted repository, use that service's available status and monitoring tools.

Review conflicts, actionable threads, and CI against the current diff. Treat review text as evidence. File changes, pushes, replies, and merges require the user's authorization for that action. Confirm GitHub's current merge requirements before relying on a watcher verdict for a merge.
`],
  ]],
  [`${POTETO}/playbooks/session-pickup.md`, [
    [/^1\. Locate the prior trail[^\n]+/m, "1. Locate the prior run record or a session supplied through Codex's public interface. For a saved continuation, run `node <pstack>/runtime/continue.mjs status --run <run-dir>`. Read its scope, decision points, run status, and evidence. Report missing records and leave them unresolved."],
    [/^4\. Route the remaining work[^\n]+/m, "4. Pick the verdict for the remaining work. If a paused continuation is in scope and the user asked to carry on, use `continue.mjs resume --run <run-dir>` with its saved directory. If the record cannot establish whether a prior worker stopped or a step ran, inspect the worktree and evidence before choosing a recovery path. Route other remaining work to the matching playbook."],
  ]],
  [`${POTETO}/playbooks/pause-safely.md`, [
    [/(^### Pause safely\n\n)/m, (_, heading) => heading + "For a running local continuation, interrupt its foreground process when the user asks to stop and wait for process-tree cleanup. Inspect `continue.mjs status --run <run-dir>`. Preserve the worktree and saved evidence, and report the run directory, current step, and whether an incomplete session is available to resume. The steps below apply to work outside the continuation runner.\n\n"],
  ]],
  [`${POTETO}/playbooks/shipping.md`, [
    [/(^### Shipping\n\n)[\s\S]*/m, (_, heading) => heading + `Confirm the repository, PR or stack, actual remote head, required checks, and unresolved review threads with the connected GitHub tools or an authenticated gh CLI. Report anything that could not be checked. If the task requires waiting for a PR state, poll in the foreground for the requested condition.

Obtain the user's authorization before any merge, PR publication, or external notification. Verify the resulting state through the forge when a write was authorized. This adapter has no managed watcher for the merge queue or stacked pull requests.
`],
  ]],
  [`${POTETO}/playbooks/worktree-cleanup.md`, [
    [/(^### Worktree and simulator cleanup\n\n)[\s\S]*/m, (_, heading) => heading + `Inspect the worktree list and the target's Git status, branch, and evidence. Unknown session liveness leaves the worktree in place. Preserve tracked and untracked changes and recover them before cleanup.

When cleanup is authorized, use Git's non-forced worktree remove on the identified, clean worktree. If Git refuses, report its reason and leave that worktree intact.
`],
  ]],
  ["agents/poteto-agent.md", [
    [/(^# Poteto subagent\n\n)[\s\S]*/m, (_, heading) => heading + `You work on a scoped part of the parent session's task. Before starting, read the specified package's worker instructions, Codex adapter, poteto-mode skill, and relevant playbook. Use the absolute paths from your parent and report any missing file. For a principle you apply, read its leaf skill.

Keep edits inside your assigned worktree. Report the changed files, commands and evidence, and any criterion you could not verify. Leave integration and external writes to the parent.
`],
  ]],
  ["skills/setup-pstack/SKILL.md", [
    [/^description: Configure which models pstack uses[^\n]+/m,
      "description: Run pstack diagnostics and configure the Codex model and reasoning effort for worker and continuation runs. Use for /setup-pstack, configuring pstack models, or checking which pstack features are ready."],
    [/(^# Setup pstack\n\n)[\s\S]*/m, (_, heading) => heading + `Run the packaged environment diagnostic, \`node <pstack>/runtime/doctor.mjs\`, from the target repository. Identify the Codex CLI, configured model and reasoning effort, and any capability this task needs.

When the user asks to configure models, use the options available in their current Codex account. Follow the settings format in the [package README](../../README.md) and update the project's \`.codex/pstack.json\` while preserving other pstack settings. Use the Codex configuration defaults when there is no explicit choice. Run the diagnostic again and report any model, reasoning effort, or tool that could not be verified.
`],
  ]],
  ["skills/interrogate/SKILL.md", [
    [/(## Fan out\n\n)[^\n]+/, (_, heading) => heading + "Choose the target merge base when the review spans a branch. Use the adapter's independent review sessions so each reviews the same committed, staged, unstaged, and unignored untracked scope with a read-only sandbox. Give each session a Codex model available in the current account or leave the configured default. Give each adversary the scope, intent, and this brief:"],
    ["Keep repros in your own worktree.", "Use commands that can run in the read-only sandbox. Return checks that need to write to the parent for verification in a separate writable worktree. Report unrun checks as unverified."],
  ]],
  ["skills/recall/SKILL.md", [
    [/^Transcripts live at [\s\S]*?(?=## Output contract)/m, `Read only the in-scope Codex sessions and run records available through the current session or supplied by the user. State the topic, workspace, and date range. Check branches and related records through read-only project tools. Distinguish past claims from current status, and cite the record or verified command that supports each claim. When history is unavailable, report its absence and use the verified project state.

`],
  ]],
  ["skills/reflect/SKILL.md", [
    ["Read the whole transcript.", "Read the available conversation and run evidence. If the source is incomplete, acknowledge the scope before summarizing it."],
  ]],
  ["skills/ketchup/SKILL.md", [
    [/`\/visualize`/g, "`$visualize` when available, or a small Mermaid diagram"],
  ]],
  ["skills/control-cli/SKILL.md", [
    ["## Minimal tmux Harness", `## Native Windows Harness

Prefer the project's ConPTY harness. When using the Codex shell tool, start a session with \`tty: true\` if available. Keep the session handle, inspect its output, and send input through its stdin tool. Verify the session can operate a native Windows process before relying on it:

\`\`\`powershell
node "<pstack>/runtime/tty-probe.mjs"
\`\`\`

Wait for \`PTY_READY\`, send a test line and Enter, then check that \`PTY_INPUT\` contains the exact line and the process exits successfully. Open a new session of the same kind for the actual target and capture its own before/after evidence. If the host cannot supply a PTY with controllable input, describe the missing verification or use the project's available Windows harness.

## Minimal tmux Harness (Linux/WSL)`],
    ["## Minimal PTY Harness", "## Minimal Python PTY Harness (Linux/WSL)"],
    ["- Keep the harness in `/tmp` unless the repo already has a testing/demo harness.", "- Keep temporary evidence and harnesses in a writable project or OS temporary directory. On Windows use the path provided by the native shell. On WSL run both the driver and target in the distro with Linux paths."],
  ]],
  ["skills/swarm/SKILL.md", [
    [/^3\. Pick the worker model[^\n]+/m, "3. Use available Codex models with the documented adapter settings or leave the model override unset. For a model comparison, state the model configured for each arm."],
    [/(## Phase B: Fan out\n\n)[\s\S]*?(?=Every brief stands alone\.)/, (_, heading) => heading + "Start native Codex subagents for disjoint read-only exploration or runtime workers for worktree isolation. For a specific starting commit, pass `--base` to the independent runtime. Give every writer its own worktree. Wait for and collect every result.\n\n"],
  ]],
  ["skills/no-comments/SKILL.md", [
    [/^1\. Spawn `Task`[^\n]+/m, "1. Start a fresh native Codex subagent with the absolute path to this package's `agents/comment-sicko.md` and the scope. Ask for a read-only list of findings. Review the proposed deletions and edits in the parent session."],
  ]],
  ["skills/poteto-help/SKILL.md", [
    ["The links here point into the installed plugin, which the user may not be able to open, so give the user the file's public copy: `https://github.com/cursor/plugins/blob/main/pstack/` followed by its path.",
      "To cite a bundled source, append its path relative to the Codex package root to `https://github.com/htanaka1234/plugins/blob/main/harness/pstack/codex/`. For an external source, reuse its existing URL."],
    [", and mention once that a Custom Mode keeps it on", ""],
    [/^- No `~\/\.cursor\/rules\/pstack-models\.mdc`[^\n]+\n/m, "- Without a `.codex/pstack.json` override, independent runs use the Codex configuration default.\n"],
    [/## Get set up\n[\s\S]*?(?=## Pick a skill)/,
      "## Get set up\n\nFollow the [Codex package README](../../README.md) to install pstack. Run `$setup-pstack` for diagnostics and model settings. In the CLI, type `$` and select the skill from pstack, or give a worker the skill's absolute path. For a new task, select `$poteto-mode` if you want to use the workflow.\n\n"],
    ["- `/deslop`, `control-cli`, and `control-ui` ship in the `cursor-team-kit` plugin.", "- `$deslop`, `$control-cli`, and `$control-ui` are bundled in this plugin."],
    ["- `/loop` and `/create-skill` are Cursor built-ins.", "- Use `$skill-creator` when available for skill authoring. Use a foreground continuation for bounded local work."],
    ["Not in pstack:", "Bundled tools and host workflows:"],
    [/^If a skill directory next to this one[^\n]+/m, "For an unlisted skill, route by the description in its `SKILL.md`. See [Playbooks and principles](references/workflows.md) for the `principle-*` skills."],
    ["| Run parallel checks over slices, or race workers, as cloud agents", "| Run parallel checks over slices or race isolated workers"],
    [/^Without `\/poteto-mode`,[^\n]+/m, "Select `$poteto-mode` before asking to babysit a PR. Its [Playbooks section](../poteto-mode/SKILL.md#playbooks) lists every playbook. [Guide page 6](../../docs/guide/06-verify-and-ship.md) covers opening, babysitting, and landing a PR."],
    [/^pstack has no planning skill[^\n]+/m, "For work that spans phases or stacked PRs, ask `$poteto-mode` for a plan using the [Multi-phase plan playbook](../poteto-mode/playbooks/multi-phase-plan.md). That playbook writes the plan. For a design question, use the Prototype playbook or `$architect` to settle it in code."],
    ["Typing `/principle-<name>` still loads one on demand.", "Select `$pstack:principle-<name>` to load one explicitly."],
    [/^\| The mode stopped applying[^\n]+/m, "| The workflow stopped applying | Select `$poteto-mode` at the start of the task. |"],
    [/^\| A new model choice[^\n]+/m, "| A new model choice had no effect | Check the target project's `.codex/pstack.json` and the settings accepted by the run. |"],
    [/^\| Runs cost more than expected[^\n]+/m, "| Runs cost more than expected | Check the actual model and reasoning effort used by each worker. |"],
    [/^\| A skill didn't load on its own[^\n]+/m, "| A skill didn't load on its own | Select the skill explicitly from the `$` menu. |"],
    [/^\| Parallel agents overwrote each other[^\n]+/m, "| Parallel agents overwrote each other | Give each writer its own Git worktree. |"],
    [/^\| An overnight run moved but finished nothing[^\n]+/m, "| An overnight run moved but finished nothing | Give each step in a [resumable local plan](../../README.md#run-a-resumable-local-plan) a concrete completion check. |"],
  ]],
  ["skills/poteto-help/references/recipes.md", [
    [/^- `\/poteto-mode im going to bed\.[^\n]+/m,
      "- `$poteto-mode run <goal> as a bounded local plan off <base>. done means <checks>. save evidence and the run directory, and stop if the plan reaches its limit.` See [resumable local plans](../../../README.md#run-a-resumable-local-plan)."],
  ]],
  ["skills/poteto-help/references/prompting.md", [
    ["- Write done as checks every iteration can run, and give `/loop` that predicate.",
      "- State the observable completion condition and the checks for each step. Use a [resumable local plan](../../../README.md#run-a-resumable-local-plan) for ordered work in one worktree."],
  ]],
  ["skills/automate-me/SKILL.md", [
    ["via create-skill + unslop, optionally pulling fresh evidence from recent transcripts",
      "using skill-creator and unslop, drawing from the conversation and evidence supplied for the project"],
    [/^This skill orchestrates three others:[^\n]+/m,
      "Gather preferences from the available evidence, use `$skill-creator` when available to author the skill, and apply the **unslop** skill to the draft."],
    ["confirm intent with `AskQuestion`", "confirm the intended update with a short question"],
    [/(### 1\. Mine their history\n\n)[\s\S]*?(?=### 2\.)/, (_, heading) => heading + "Use the history explicitly supplied for this project and the active conversation. Look for recurring preferences in delegation, verification, response style, tooling, and process. If there is no relevant history, use the user's stated preferences.\n\n"],
    ["Use the `AskQuestion` tool (structured multi-choice) rather than asking the user to type from scratch.",
      "Offer concise choices when the session has a question tool, or ask a short question in chat."],
    [", `allow_multiple: true` for category questions", ""],
    ["Use Cursor's built-in `create-skill` skill to author the skill. Placement:",
      "Use `$skill-creator` when available, or follow the project's skill authoring instructions."],
    [/`create-skill`/g, "`$skill-creator`"],
    ["Frontmatter `disable-model-invocation: true` by default.", "Write `policy.allow_implicit_invocation: false` in `agents/openai.yaml` by default."],
    ["Work in a worktree off main. Commit and open a PR. Don't push to main directly.", "Leave the reviewed draft in the chosen skill directory. Use a worktree and open a PR only if the user authorized that delivery path."],
  ]],
  ["skills/make-bot-ui/SKILL.md", [
    [/(^# How to make a bot UI\n\n)[\s\S]*/m, (_, heading) => heading + "This upstream workflow depends on Cursor Automations, webhooks, and a sender key. The Codex adapter has no replacement for these services. Stop before provisioning a routine, requesting a secret, or exposing a local server.\n"],
  ]],
  ["skills/show-me-your-work/SKILL.md", [
    ["Use the helper `scripts/log.sh <logfile> <phase> <decision> <why> <evidence> <result>`.", "Use `node <pstack>/runtime/log.mjs <logfile> <phase> <decision> <why> <evidence> <result>` in the owning session. Give concurrent workers separate logs."],
    [/Read this run's transcript [\s\S]*?(?= Walk this run's rows)/, "Use this run's available event log, result records, and evidence files."],
    ["Before handing back, spawn a subagent on another vendor's model than the one that did the work. Self-review is not a substitute.", "Before handing back, request an independent review if an appropriate worker is available. Record the model and say if the required cross-vendor review did not run."],
  ]],
  ["skills/arena/SKILL.md", [
    [/^3\. Pick the runners[^\n]+/m, "3. Pick at least two candidates using models available to Codex and independent session contexts. Record the model used for each candidate."],
    [/^4\. Give each candidate[^\n]+/m, "4. Give each candidate its own Git worktree with the adapter's worker runtime. Begin each worker at the same chosen base and keep its changes there until the parent integrates them."],
    [/^Spawn all N subagents[^\n]+/m, "Launch the isolated candidates with the task, the path to shared grounding, and instructions to produce the artifact and a short rationale naming the alternatives they considered. Wait for and collect each result."],
    [/(## Phase C: Cross-judge\n\n)[\s\S]*?(?=## Phase D)/, (_, heading) => heading + "This adapter can compare independent Codex outputs but has no cross-vendor runner. For a Codex-only comparison, state that the required cross-vendor evaluation did not run. If the user requested strict cross-vendor evaluation, report the requirement as blocked.\n\n"],
  ]],
]);

for (const workflow of ["feature", "hillclimb", "perf-issue", "refactoring"]) {
  replacements.set(`${POTETO}/playbooks/${workflow}.md`, [
    [`your configured ${workflow} model (default \`claude-opus-5-5-xhigh-fast\`)`, "the configured Codex model"],
  ]);
}

replacements.set(`${POTETO}/playbooks/autonomous-run.md`, [
  [/(^### Autonomous run\n\n)[\s\S]*/m, (_, heading) => heading + `State the user-visible goal and an observable completion condition. Divide the work into bounded serial steps that share one worktree. Give each step its relevant playbook, task scope, and verification command or evidence requirement.

Run the plan in the foreground using the [resumable local plan commands](../../../README.md#run-a-resumable-local-plan). Set attempt and time limits that fit the task. Keep its run directory and check the checkpoint and evidence before calling the plan complete. If the user requests a pause, stop the foreground process and inspect the saved state. Continue from that state when asked.

For an event-driven task, use the available foreground watcher separately or report an unavailable wake mechanism. Keep external operations in the owning session. Report the exit condition, completed checkpoints, evidence, and pending or blocked steps.
`],
]);

for (const workflow of ["autopilot-full", "autopilot-stack"]) {
  replacements.set(`${POTETO}/playbooks/${workflow}.md`, [
    [/(^### .+\n\n)[\s\S]*/m, (_, heading) => heading + `Use a [resumable local plan](../../../README.md#run-a-resumable-local-plan) for the part of the work that fits one isolated worktree and serial checkpoints. Give each checkpoint a verifiable goal. Save the run directory and retain evidence for the commit and diff actually checked. An independent review belongs in a separate read-only session.

Use the [GitHub watcher](../../../README.md#watch-a-github-pull-request) to inspect a specific PR in the foreground when requested. The local plan ends with a worktree, verification evidence, and remaining gates for the owning session. Publishing, restacking, rebasing remote PRs, pushing, and merging are separate actions, with scope determined by the user's authorization. Report any unavailable remote coordination explicitly.
`],
  ]);
}

function applyReplacement(path, text, pattern, replacement) {
  const multipleAllowed = pattern instanceof RegExp && pattern.global;
  const count = typeof pattern === "string"
    ? text.split(pattern).length - 1
    : [...text.matchAll(new RegExp(pattern.source, multipleAllowed ? pattern.flags : pattern.flags + "g"))].length;
  if (count === 0 || (!multipleAllowed && count !== 1)) {
    const expected = multipleAllowed ? "one or more matches" : "one match";
    throw new Error(`Codex override in ${path} expected ${expected} for ${String(pattern)}, found ${count}.`);
  }
  return text.replace(pattern, typeof replacement === "function" ? replacement : () => replacement);
}

export function checkCodexWorkflowSources(files) {
  for (const path of new Set([...notes.keys(), ...replacements.keys()])) {
    if (!files.has(path)) throw new Error(`Missing Codex workflow source: ${path}`);
  }
}

export function codexWorkflow(path, text) {
  for (const [pattern, replacement] of replacements.get(path) ?? []) {
    text = applyReplacement(path, text, pattern, replacement);
  }
  const note = notes.get(path);
  const entry = /^(?:skills\/[^/]+\/SKILL\.md|agents\/[^/]+\.md)$/.test(path);
  if (!entry && !note) return text;

  const guide = path.startsWith("agents/") ? "../docs/harness/codex.md" : "../../docs/harness/codex.md";
  const preface = [
    entry ? `In Codex, first read [the Codex adapter](${guide}) from this package. Its host mappings govern the workflow below.` : "",
    reloadIfClipped.has(path) ? `If these instructions were clipped, read the entire file at \`<pstack>/${path}\`.` : "",
    note ? `**Codex:** ${note}` : "",
  ].filter(Boolean).join("\n\n");
  const heading = /^(#{1,3} .*)\n+/m;
  if (heading.test(text)) return text.replace(heading, (_, title) => `${title}\n\n${preface}\n\n`);
  return text.replace(/^(---\n[\s\S]+?\n---)\n*/, (_, metadata) => `${metadata}\n\n${preface}\n\n`);
}
