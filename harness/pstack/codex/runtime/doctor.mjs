#!/usr/bin/env node

import { existsSync, mkdtempSync, readFileSync, rmdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { codexCommand, diagnoseSelection, readConfig, runCommand, stateDirectory, verifyExec } from "./common.mjs";
import { independentToolOptions } from "./codex-session.mjs";
import { bunCommand, watchPrReadiness } from "./watch-pr.mjs";
import { commitAt, listWorktrees, projectRoot, resolveStateDirectory } from "./worktree.mjs";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const usage = "Usage: node runtime/doctor.mjs [--cwd <project>] [--state-dir <path>] [--watch-pr-state-dir <path>] [--json]";

function nearestDirectory(path) {
  let parent = path;
  while (!existsSync(parent)) {
    const next = dirname(parent);
    if (next === parent) throw new Error(`No existing parent for ${path}`);
    parent = next;
  }
  if (!statSync(parent).isDirectory()) throw new Error(`${parent} is not a directory`);
  return parent;
}

function writable(path) {
  const probe = mkdtempSync(join(nearestDirectory(path), ".pstack-doctor-"));
  rmdirSync(probe);
  return path;
}

function check({ cwd, stateDir, watchPrStateDir }) {
  const checks = [];
  const record = (id, status, detail, required = false) => checks.push({ id, status, detail, required });
  const probe = (id, required, action) => {
    try {
      record(id, "ready", action(), required);
    } catch (error) {
      record(id, "prepare", error.message, required);
    }
  };
  const command = (spec, args) => {
    const result = runCommand(spec, args, { cwd, timeout: 5000 });
    if (result.error || result.status !== 0) {
      const detail = String(result.stderr ?? "").trim().split(/\r?\n/).at(-1);
      throw new Error(result.error?.message || detail || `${spec.command} exited with ${result.status}`);
    }
    return String(result.stdout ?? "").trim();
  };
  const executable = (name) => ({ command: name, args: [] });
  const codex = codexCommand();
  const git = executable("git");
  const gh = executable("gh");

  probe("node", true, () => {
    if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Node.js 22 or newer is required.");
    return process.version;
  });
  probe("codex", true, () => {
    const version = command(codex, ["--version"]);
    verifyExec(codex, cwd);
    return version;
  });
  probe("plugin-cli", true, () => {
    command(codex, ["plugin", "add", "--help"]);
    command(codex, ["plugin", "marketplace", "add", "--help"]);
    return "Local marketplace and plugin installation commands are available.";
  });
  probe("codex-login", true, () => {
    command(codex, ["login", "status"]);
    return "Codex reports an active login.";
  });
  probe("git", true, () => command(git, ["--version"]));
  probe("git-worktree", true, () => {
    const root = projectRoot(cwd);
    commitAt(root, "HEAD");
    listWorktrees(root);
    return root;
  });
  probe("model-config", true, () => {
    const root = projectRoot(cwd);
    return diagnoseSelection(codex, readConfig(root), root);
  });
  probe("mcp-isolation", true, () => {
    independentToolOptions(codex, projectRoot(cwd));
    return "Configured MCP servers can be disabled for independent workers and reviews.";
  });
  probe("bundle", true, () => {
    const { bundledSkills } = JSON.parse(readFileSync(join(packageRoot, "dependencies.json"), "utf8"));
    const files = ["plugin.json", "upstream.lock.json", "docs/harness/codex.md",
      "agents/poteto-agent.md", "agents/comment-sicko.md",
      ...["poteto-mode", "interrogate", ...Object.keys(bundledSkills)].map((skill) => `skills/${skill}/SKILL.md`)];
    const missing = files.filter((path) => !existsSync(join(packageRoot, path)));
    if (missing.length) throw new Error(`Incomplete package: ${missing.join(", ")}. Run this command from the generated Codex package.`);
    return "Bundled workflow, agent instructions, and all three dependency skills are present.";
  });
  probe("state-directory", true, () => writable(resolveStateDirectory(projectRoot(cwd), stateDir ?? stateDirectory())));

  const windows = process.platform === "win32";
  for (const [name, args] of [[gh.command, ["--version"]],
    ["java", ["--version"]], ["lean", ["--version"]], ["pele", ["--version"]]]) {
    probe(name, false, () => command(executable(name), args).split(/\r?\n/)[0]);
  }
  if (windows) {
    probe("powershell", false, () => {
      try {
        return command(executable("pwsh.exe"), ["--version"]);
      } catch {
        const version = command(executable("powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command",
          "$PSVersionTable.PSVersion.ToString()"]);
        return `Windows PowerShell ${version}`;
      }
    });
  } else {
    probe("tmux", false, () => command(executable("tmux"), ["-V"]));
  }
  record("terminal-driver", "prepare", windows
    ? "Run runtime/tty-probe.mjs in the active native PTY or the project's ConPTY harness before an interactive check."
    : "Run runtime/tty-probe.mjs inside the selected PTY or tmux session before an interactive check.");
  probe("bun", false, () => command(bunCommand(), ["--version"]));
  probe("watch-pr", false, () => {
    const prepared = watchPrReadiness({ stateDir: watchPrStateDir });
    if (!prepared.ready) throw new Error(prepared.reason);
    command(bunCommand(), ["--version"]);
    const auth = ["auth", "status", "--hostname", "github.com"];
    if (/(?:^|[,\s])--active(?:[,\s]|$)/.test(command(gh, ["auth", "status", "--help"]))) auth.push("--active");
    command(gh, auth);
    return `GitHub CLI is authenticated and the watcher is prepared at ${prepared.cacheDir}.`;
  });
  record("project-verification", "prepare", "Confirm the target project's tests and browser or terminal driver when needed.");
  probe("autonomous-resume", false, () => {
    const help = command(codex, ["exec", "resume", "--help"]);
    const missing = ["--json", "--output-schema", "--output-last-message"].filter((flag) => !help.includes(flag));
    if (missing.length) throw new Error(`Codex exec resume lacks ${missing.join(", ")}.`);
    return "Codex supports resuming a saved continuation session.";
  });
  record("cross-vendor", "unsupported", "Workers use Codex sessions. Cross-vendor judging requires another runner.");
  record("cursor-services", "unsupported", "Cursor transcript access, Automations, Cloud Agents, and routines require separate adapters.");
  return checks;
}

try {
  const { values } = parseArgs({ options: { cwd: { type: "string" }, "state-dir": { type: "string" },
    "watch-pr-state-dir": { type: "string" },
    json: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
  if (values.help) console.log(usage);
  else {
    const cwd = resolve(values.cwd ?? process.cwd());
    const stateDir = values["state-dir"] && resolve(values["state-dir"]);
    const watchPrStateDir = values["watch-pr-state-dir"] && resolve(values["watch-pr-state-dir"]);
    const checks = check({ cwd, stateDir, watchPrStateDir });
    if (values.json) console.log(JSON.stringify({ cwd, checks }, null, 2));
    else for (const { id, status, detail } of checks) console.log(`${status.padEnd(11)} ${id}: ${detail}`);
    if (checks.some(({ required, status }) => required && status !== "ready")) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  console.error(usage);
  process.exitCode = 2;
}
