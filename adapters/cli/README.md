# Delegate from Claude Code or Antigravity CLI

Both hosts use the same pstack runtime and require approval for the task brief and an explicit file scope. The parent session verifies the response or patch and retains the receipt.

## Set up the runtime

Use Node.js and the matching pstack package from a trusted checkout or Codex plugin installation. In this repository the generated runtime is at `harness/pstack/codex/runtime/pstack.mjs`. Keep its containing Codex package intact.

Set `PSTACK_RUNTIME` to that file's absolute path in the environment that launches the parent CLI. You can also supply the absolute path when invoking the skill. For example, in PowerShell:

```powershell
$env:PSTACK_RUNTIME = 'C:\path\to\pstack\harness\pstack\codex\runtime\pstack.mjs'
node $env:PSTACK_RUNTIME --help
```

Install and sign in to the destination CLI. To enable Claude Code or Antigravity, merge the relevant entries into the target repository's `.codex/pstack.json`. An explicit provider selection takes precedence over configured routes. Each run still requires approval for the brief and files.

```json
{
  "external": true,
  "providers": {
    "claude": { "enabled": true },
    "agy": { "enabled": true }
  }
}
```

## Claude Code

Load the generated pstack plugin. From the target project you can point Claude Code at a local checkout with `claude --plugin-dir "<absolute-pstack-checkout>/harness/pstack/claude-code"`. Start the session with `PSTACK_RUNTIME` set or include the runtime path in your request. Invoke `/pstack:delegate` and name `codex` or `agy`. [Claude Code plugin setup](https://code.claude.com/docs/en/plugins/overview)

## Antigravity CLI

Copy `adapters/cli/skills/delegate/SKILL.md` from the pstack checkout to `.agents/skills/delegate/SKILL.md` in the target project. Start `agy` in that project with `PSTACK_RUNTIME` set. In an open session, run `/skills reload` after copying the skill. Invoke `/delegate` and name `codex` or `claude`. [Antigravity CLI skill discovery](https://antigravity.google/docs/skills/#cli-skill-locations)

## Run a task

Name the destination, the task, and the files you approve sharing. A review may use an empty file list. A worker needs at least one approved file. For example, request `/pstack:delegate` in Claude Code and say "Ask Codex to review the input validation in src/parse.js. I approve sharing this brief and src/parse.js with Codex." The same request starts with `/delegate` in Antigravity.

Antigravity 1.6.1 can advertise tools outside the review allowlist even with no plugins installed. In that case pstack stops before sending the task. For a container review or worker task, follow the container setup in the Codex package README, then name the registered `--agy-container <profile>` and authorize its use. The guest uses the profile's Antigravity login and has outbound network access. Workers can edit approved files through validated patch collection. Session resume is unavailable on this route.
