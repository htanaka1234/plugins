# Delegate from Claude Code or Antigravity CLI

Both hosts use the same pstack runtime and require approval for the task brief and an explicit file scope. The parent session verifies the response or patch and retains the receipt.

## Install a release without a checkout

Use Node.js 22 or later. Install the CLI for each host you want to use. The installer calls `codex`, `claude` and `agy` by name on PATH. Windows requires their `.exe` files. Close existing sessions before changing versions.

Verify `pstack.tar.gz` against the SHA-256 published by a trusted source before extracting or running it. Use `sha256sum -c pstack.tar.gz.sha256` on Linux. On Windows compare `(Get-FileHash .\pstack.tar.gz).Hash` with the supplied digest. Extract into an empty directory and run the following command there.

```sh
node install.mjs --host codex,claude-code,antigravity
```

You can select a subset, for example `--host claude-code`. Codex registers a local marketplace, Antigravity installs its plugin and Claude Code loads the plugin at launch. The shared runtime ships with every release, even when the Codex CLI is absent. The installer stops on a conflicting registration or modified managed file. Review the reported path before changing an existing setup.

For Antigravity, the recommended default is `--agy-session-hook explicit`. Invoke poteto-mode yourself. To route engineering tasks automatically at session start, run `node install.mjs --host antigravity --agy-session-hook auto`. Repeat with `explicit` to turn routing off. The receipt reports `agySessionHook`. A settings-only change returns `configured`.

The installer saves this choice in `.pstack-session-hook.json` beside the registered plugin directory. It applies even when you start `agy` directly. Omitting the flag keeps the saved choice. The first managed install or upgrade without a saved choice uses `explicit`. For one session, set `PSTACK_SESSION_HOOK=off` or `PSTACK_SESSION_HOOK=on` to override the setting.

Keep the installation directory. The default is `~/.pstack-cli`. To choose another location, pass `--prefix <directory>` on every install and rollback. Use the same archive on each machine. Keep absolute paths, login state and installer receipts local to each machine.

From the target repository, launch the host through the `launcher` path in the JSON receipt. These examples use the default directory. Arguments after `--` go to the CLI.

```sh
node "$HOME/.pstack-cli/current/install.mjs" --run codex
node "$HOME/.pstack-cli/current/install.mjs" --run claude-code
node "$HOME/.pstack-cli/current/install.mjs" --run antigravity
```

The launcher sets `PSTACK_RUNTIME` for its child process. It leaves your shell profile alone. This step does not configure container credentials or change provider access.

To update, extract the new archive separately and repeat the install command. Previously selected hosts stay enabled. An identical install returns `unchanged`. After an interruption, repeat the command to finish recovery. Keep the state files and backup directories intact. To restore the previous release, run this command from the extracted archive.

```sh
node install.mjs --rollback
```

Maintainers can build an archive from a committed checkout with `node scripts/package-pstack.mjs dist`. During development, add `--preview` to include the local installer and tracked changes to generated Markdown and JavaScript files. Preview versions include a hash of the file inventory.

### Prepare an optional Antigravity container

Use a trusted local Docker or Podman engine running Linux amd64 or arm64 with Landlock ABI 6 or newer. Unlock the OS credential store first. Use a new profile name for each engine. The container is optional and separate from the Antigravity host plugin.

```sh
node install.mjs --host claude-code --agy-container reviews --engine docker
```

Choose your usual hosts and installation prefix. Replace `docker` with `podman` for Podman. The installer finishes host installation first. It builds the bundled guest with the official agy release, checks the image and credential store, then registers the image ID. The build needs network access. The installer refuses to take over another registration or a configured alias.

Sign in through the interactive terminal. Enter the authorization code there only. A noninteractive run that needs sign-in returns `login-required` with exit code 2. Repeat the same install command in a terminal to resume. If you interrupt sign-in, repeat the command. Keep the local installer receipt. Repeating the command with a running, seeded guest checks its status without rebuilding, registering or logging in again.

`seed-ready` confirms local readiness. It does not verify that Google accepts the login. Check an authorized, scoped review in the target repository before relying on it. Installing the guest leaves provider access unchanged. Host rollback does not roll back the container or its credentials.

### Upgrade an existing agy guest

When using a guest built before 0.15.54, a failed `agy-container start` can leave the old container running without restoring credentials. Check `status`, wait for all jobs to finish, then run `stop` before `rebuild` with the same profile and engine. Follow the [guest upgrade steps](https://github.com/htanaka1234/plugins/blob/main/adapters/codex/README.md#upgrade-an-existing-guest) from the updated installation's `current/harness/pstack/codex` directory.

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
