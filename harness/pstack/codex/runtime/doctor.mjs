#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { codexCommand, diagnoseSelection, readConfig, runCommand, stateDirectory, verifyExec } from "./common.mjs";
import { independentToolOptions } from "./codex-session.mjs";
import { runManagedProcess } from "./process.mjs";
import { bunCommand, watchPrReadiness } from "./watch-pr.mjs";
import { commitAt, listWorktrees, projectRoot, resolveStateDirectory } from "./worktree.mjs";
import { externalProviders, probeExternal } from "./agent-providers.mjs";
import { diagnoseEngine, stateDir as agyStateDir } from "./agy-engine.mjs";
import { probeCredentialStore } from "./agy-vault.mjs";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const usage = "Usage: node runtime/doctor.mjs [--cwd <project>] [--state-dir <path>] [--watch-pr-state-dir <path>] [--provider claude|agy] [--agy-container <profile> | --agy-image <trusted-local-image>] [--agy-engine auto|docker|podman] [--json]";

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

function modelAvailabilityDetail({ model, status, category }) {
  if (status === "available") {
    return `Configured model ${model} is listed by agy models. Task execution and tool enforcement require an opt-in run.`;
  }
  if (status === "unavailable") return `Configured model ${model} is absent from agy models.`;
  return `Could not verify configured model ${model} with agy models (${category}).`;
}

async function check({ cwd, stateDir, watchPrStateDir, providers, profile, image, engine }) {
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
  let version;
  probe("codex", true, () => {
    version = command(codex, ["--version"]);
    verifyExec(codex, cwd);
    return `${version} (${[codex.command, ...codex.args].join(" ")})`;
  });
  // These supported CLI releases open installation_id read/write even when
  // the existing ID is valid. Other releases may resolve their state differently.
  const configuredHome = process.env.CODEX_HOME;
  const home = resolve(cwd, configuredHome || join(homedir(), ".codex"));
  if (!["codex-cli 0.169.0", "codex-cli 0.173.0", "codex-cli 0.173.0-alpha.4.1"].includes(version)) {
    record("codex-installation-id", "prepare", "Installation ID access has not been verified for this CLI version.");
  } else if (!existsSync(home)) {
    const detail = configuredHome ? `The configured CODEX_HOME must already exist and be accessible: ${home}`
      : "The default Codex home is not visible yet; check ID access after first startup.";
    record("codex-installation-id", "prepare", detail, Boolean(configuredHome));
  } else {
    probe("codex-installation-id", true, () => {
      const id = join(home, "installation_id");
      try {
        closeSync(openSync(id, "r+"));
        return "The child runtime can open installation_id for reading and writing.";
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      // A new installation needs to create this file. Leave the ID itself
      // untouched and test file creation in the actual home, not its parent.
      const temporary = join(home, `.pstack-doctor-${randomUUID()}`);
      const fd = openSync(temporary, "wx", 0o600);
      try {
        closeSync(fd);
      } finally {
        unlinkSync(temporary);
      }
      return "No installation_id yet; the child runtime can create a file in its home.";
    });
  }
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
      "agents/poteto-agent.md", "agents/comment-sicko.md", "skills/poteto-mode/worker.md", "runtime/result.schema.json",
      ...["poteto-mode", "interrogate", "delegate", ...Object.keys(bundledSkills)].map((skill) => `skills/${skill}/SKILL.md`)];
    const missing = files.filter((path) => !statSync(join(packageRoot, path), { throwIfNoEntry: false })?.isFile());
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
    try {
      const result = await runManagedProcess({ command: process.execPath, args: [] },
        ["-e", "setTimeout(() => {}, 8000)"], { cwd, stdio: "ignore", timeoutMs: 250 });
      if (result.stopError || result.stopped !== "timeout") {
        throw new Error(result.stopError || "The diagnostic child exited before the Windows tree-stop probe.");
      }
      record("process-tree-stop", "ready", "The runner's timed tree-stop command terminated its diagnostic child.", true);
    } catch (error) {
      record("process-tree-stop", "prepare", error.message, true);
    }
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
  let config = {};
  try { config = readConfig(projectRoot(cwd)); } catch {}
  const diagnostics = await Promise.all(externalProviders.map(async (provider) => {
    const settings = config.providers?.[provider];
    const enabled = config.external !== false && settings?.enabled;
    if (!enabled && !providers.includes(provider)) return {
      id: provider, status: "prepare", detail: "Disabled for this repository. Use --provider to inspect the installation.", category: "provider-disabled",
    };
    try {
      const { version, authentication, capabilities, modelAvailability } = await probeExternal(provider, {
        cwd: packageRoot, selection: settings ?? {}, checkModel: provider === "agy",
      });
      const detail = modelAvailability ? modelAvailabilityDetail(modelAvailability)
        : "Model access and tool enforcement require an opt-in run.";
      return { id: provider, status: authentication === "authenticated" ? "ready" : "prepare",
        detail: `CLI ${version}; authentication ${authentication}. ${detail}`,
        category: modelAvailability?.category ?? (authentication === "unknown" ? "authentication-unknown" : null),
        version, authentication, capabilities, ...(modelAvailability && { modelAvailability }) };
    } catch (error) {
      return { id: provider, status: error.category === "unsupported-version" ? "unsupported" : "prepare",
        detail: error.message, category: error.category ?? "probe-failed", version: error.version ?? null };
    }
  }));
  checks.push(...diagnostics.map((entry) => ({ ...entry, required: false })));
  if (profile || image) {
    probe("agy-credential-store", false, probeCredentialStore);
    const target = config.providers?.agy?.container;
    for (const name of engine === "auto" ? ["docker", "podman"] : [engine]) {
      const registration = target?.profile === profile && target?.engine === name ? target.registration : undefined;
      await diagnoseEngine(name, { profile: registration ?? profile, image }, record);
    }
  }
  record("cross-vendor", "prepare", "Enable and authorize external providers. A completed batch records observed model vendors.");
  record("cursor-services", "unsupported", "Cursor transcript access, Automations, Cloud Agents, and routines require separate adapters.");
  return checks;
}

try {
  const { values } = parseArgs({ options: { cwd: { type: "string" }, "state-dir": { type: "string" },
    "watch-pr-state-dir": { type: "string" },
    "agy-container": { type: "string" }, "agy-image": { type: "string" }, "agy-engine": { type: "string" },
    provider: { type: "string", multiple: true },
    json: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
  if (values.help) console.log(usage);
  else {
    const cwd = resolve(values.cwd ?? process.cwd());
    const stateDir = values["state-dir"] && resolve(values["state-dir"]);
    const watchPrStateDir = values["watch-pr-state-dir"] && resolve(values["watch-pr-state-dir"]);
    const providers = values.provider ?? [];
    if (providers.some((provider) => !externalProviders.includes(provider))) throw new Error("--provider must be claude or agy.");
    const profile = values["agy-container"];
    const image = values["agy-image"];
    const engine = values["agy-engine"] ?? "auto";
    if (profile !== undefined) agyStateDir(profile, "docker");
    if (!["auto", "docker", "podman"].includes(engine) || (image !== undefined && (!image || profile)) ||
        (values["agy-engine"] !== undefined && !profile && !image)) throw new Error("Specify one agy target and a supported engine.");
    const checks = await check({ cwd, stateDir, watchPrStateDir, providers, profile, image, engine });
    if (values.json) console.log(JSON.stringify({ cwd, checks }, null, 2));
    else for (const { id, status, detail } of checks) console.log(`${status.padEnd(11)} ${id}: ${detail}`);
    if (checks.some(({ required, status }) => required && status !== "ready")) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  console.error(usage);
  process.exitCode = 2;
}
