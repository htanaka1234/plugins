# pstack in Antigravity

Copy the generated `harness/pstack/antigravity/` directory to `~/.gemini/config/plugins/pstack/`. Use a clean destination so older agent definitions cannot survive an upgrade. Restart `agy` and run `agy plugin list --json` to check for the skills and the `pstack-routing` hook. Node.js runs the SessionStart hook. Manual copies route automatically unless you saved a preference with the installer. The installer defaults to explicit invocation. Use `--agy-session-hook auto` to enable automatic routing. Set `PSTACK_SESSION_HOOK=off` to skip routing for one session or `PSTACK_SESSION_HOOK=on` to enable it.

## Parent session

`<pstack>` is the installed directory containing `plugin.json` and `skills/`. Use the skill catalog's absolute path to locate it. These mappings take precedence over Cursor defaults throughout the skills, role prompts and upstream guide.

- Start with `/poteto-mode` or `/poteto-help`. Read `<pstack>/skills/poteto-mode/SKILL.md` in full from disk. The loader can clip a skill at 24,000 bytes. Use `read_file` or `view_file` in successive ranges until EOF. Resolve playbooks and references relative to the skill.
- Invoke `/<name>` without a plugin prefix or read `<pstack>/skills/<name>/SKILL.md` directly. The parent owns planning, routing, collecting evidence, checking results and integrating edits.
- For an explicitly requested external CLI, follow [the delegation guide](cli-delegation.md) and `/delegate`. Only that workflow needs the separate pstack runtime and approval to share a scoped brief.

| Cursor action | Antigravity action |
| --- | --- |
| AskQuestion, todolist | Ask in chat and maintain a short task list in the session. |
| Read, Write, StrReplace | Use the file reader, writer and edit tools available in this session. |
| Bash, Shell, Grep, Glob | Use `run_command` with the workspace shell and `rg`. Inspect background commands with `manage_task`. |
| Task, generalPurpose | Use `invoke_subagent` with the built-in types below. Pass the objective, scope, absolute file paths and verification criteria in `Prompt`. |
| environment, cloud_base_branch | Inherit the local workspace for sequential work. Use `Workspace: "branch"` where supported or a separate Git worktree at the requested base for concurrent edits. |
| run_in_background, resume | Omit the background flag. Wait for completion messages. Use `send_message` with the conversation ID for a live worker or give a new worker a summary. |

## Subagents

Use `TypeName: "research"` for read-only inspection without shell, network or MCP. Use `TypeName: "self"` for edits or commands. For command-based reviews, explicitly prohibit edits and check the diff afterwards. Respect the current permission limits.

Treat `poteto-agent` and `comment-sicko` as prompt names only. Never pass either as `TypeName` or `--agent`. This avoids the custom-agent quota path reported in [antigravity-cli issue 1890](https://github.com/google-antigravity/antigravity-cli/issues/1890).

Begin the kickoff with `Read <pstack>/skills/poteto-mode/worker.md before anything else.` Expand all paths. Include this adapter, the complete poteto-mode skill, the routed skill and either [poteto-agent](../../references/agents/poteto-agent.md) or [comment-sicko](../../references/agents/comment-sicko.md). Ignore Cursor discovery paths and role frontmatter.

## Model selection and setup

Omit `Model` to inherit the parent. Only pass tiers exposed by the live tool schema, such as `inherit`, `pro`, `flash` or `flash_lite`. Never pass Cursor model IDs. Report unavailable choices.

For `/setup-pstack`, replace the Cursor rule steps with these steps. Read the user's existing `~/.gemini/pstack-models.md` if present. Ask for role preferences, validate the tiers and confirm the mapping before saving one `role: tier` line per role there. Read this file before dispatch. Leave Cursor settings untouched.

Cursor services such as Automations, Bugbot and transcript search require separate access. Report any unavailable capability and which checks remain open.
