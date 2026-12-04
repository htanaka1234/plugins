import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { codexCommand, runCommand } from "../runtime/common.mjs";
import { copyFixtureTree } from "./fixture-files.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const marketplace = "pstack-codex";
const plugin = `pstack@${marketplace}`;
const otherMarketplace = "pstack-other-test";
const otherPlugin = `keeper@${otherMarketplace}`;
const fixturePrefix = "pstack-life-日本語 ";
const read = (path) => readFileSync(path, "utf8");
const json = (path, data) => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);

function makeOtherMarketplace(root) {
  const catalog = join(root, ".agents", "plugins");
  const skills = join(root, "keeper", "skills", "keeper");
  mkdirSync(catalog, { recursive: true });
  mkdirSync(skills, { recursive: true });
  json(join(catalog, "marketplace.json"), {
    name: otherMarketplace,
    plugins: [{ name: "keeper", source: { source: "local", path: "./keeper" } }],
  });
  json(join(root, "keeper", "plugin.json"), {
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: "keeper",
    version: "1.0.0",
    description: "Unrelated plugin fixture",
  });
  writeFileSync(join(skills, "SKILL.md"), "---\nname: keeper\ndescription: Unrelated skill fixture.\n---\n\n# Keeper\n");
}

function inside(root, path) {
  const pathFromRoot = relative(root, path);
  return pathFromRoot !== "" && pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot);
}

test("real Codex installs, refreshes, and removes pstack without removing unrelated state", (t) => {
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, fixturePrefix));
  t.after(() => {
    const target = realpathSync.native(root);
    assert.equal(dirname(target), temp);
    assert.ok(relative(temp, target).startsWith(fixturePrefix));
    rmSync(target, { recursive: true, force: true });
  });
  const home = join(root, "home");
  const source = join(root, "source");
  const packageRoot = join(source, "harness", "pstack", "codex");
  const independent = join(root, "other");
  const cwd = join(root, "consumer");
  const runs = join(home, "pstack", "runs");
  mkdirSync(join(source, ".agents", "plugins"), { recursive: true });
  mkdirSync(runs, { recursive: true });
  mkdirSync(cwd);
  cpSync(join(repo, ".agents", "plugins", "marketplace.json"), join(source, ".agents", "plugins", "marketplace.json"));
  copyFixtureTree(join(repo, "harness", "pstack", "codex"), packageRoot);
  makeOtherMarketplace(independent);

  const config = join(home, "config.toml");
  const evidence = join(runs, "evidence.json");
  writeFileSync(config, 'approval_policy = "on-request"\n[history]\npersistence = "none"\n');
  const originalConfig = read(config);
  json(evidence, { runId: "existing-pstack-run", status: "complete" });
  const originalEvidence = read(evidence);

  const cli = codexCommand();
  const invoke = (...args) => {
    const result = runCommand(cli, args, { cwd, env: { ...process.env, CODEX_HOME: home }, timeout: 30_000 });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const call = (...args) => JSON.parse(invoke("plugin", ...args, "--json"));
  const installed = (name = marketplace) => call("list", "--marketplace", name).installed.map(({ pluginId }) => pluginId);
  const canonicalHome = realpathSync.native(home);
  const installedReadme = (receipt) => {
    // Windows can expose the same directory through a short path or a namespaced path.
    const destination = realpathSync.native(receipt.installedPath);
    assert.ok(inside(canonicalHome, destination), `Expected plugin install in ${canonicalHome}, received ${destination}`);
    return read(join(destination, "README.md"));
  };

  t.diagnostic(`${invoke("--version").trim()}, ${process.platform}, ${process.version}`);
  call("marketplace", "add", independent);
  const keeper = call("add", otherPlugin);
  const keeperSkill = join(keeper.installedPath, "skills", "keeper", "SKILL.md");
  const keeperContent = read(keeperSkill);

  const initialMarket = call("marketplace", "add", source);
  assert.equal(initialMarket.marketplaceName, marketplace);
  assert.equal(initialMarket.alreadyAdded, false);
  assert.equal(call("marketplace", "add", source).alreadyAdded, true);
  const manifestPath = join(packageRoot, "plugin.json");
  const manifest = JSON.parse(read(manifestPath));
  const readmePath = join(packageRoot, "README.md");
  const original = read(readmePath);
  const clean = call("add", plugin);
  const comparison = runCommand({ command: process.execPath, args: [] }, [
    join(repo, "adapters", "codex", "tests", "desktop-fixture.mjs"), "compare",
    join(repo, "harness", "pstack", "codex"), clean.installedPath,
  ], { cwd, timeout: 15_000 });
  assert.equal(comparison.status, 0, comparison.stdout || comparison.stderr);
  const digest = JSON.parse(comparison.stdout);
  assert.equal(digest.sourceDigest, digest.installedDigest);
  assert.deepEqual(digest.differences, []);
  t.diagnostic(`Installed package matches all ${digest.sourceFiles} files, SHA-256 ${digest.sourceDigest}.`);
  const retired = "retired-lifecycle-fixture.txt";
  writeFileSync(join(packageRoot, retired), "Removed in the next payload.\n");
  const first = call("add", plugin);
  assert.equal(first.version, manifest.version);
  assert.equal(installedReadme(first), original);
  assert.ok(existsSync(join(first.installedPath, retired)));
  assert.equal(call("add", plugin).installedPath, first.installedPath);
  assert.deepEqual(installed(), [plugin]);

  const refreshed = `${original}\nSame-version lifecycle payload.\n`;
  writeFileSync(readmePath, refreshed);
  unlinkSync(join(packageRoot, retired));
  const sameVersion = call("add", plugin);
  assert.equal(sameVersion.installedPath, first.installedPath);
  assert.equal(installedReadme(sameVersion), refreshed);
  assert.ok(!existsSync(join(sameVersion.installedPath, retired)));
  assert.deepEqual(installed(), [plugin]);

  const [major, minor, patch] = manifest.version.split(/[-+]/, 1)[0].split(".").map(Number);
  manifest.version = `${major}.${minor}.${patch + 1}`;
  json(manifestPath, manifest);
  const next = `${original}\nVersion-upgrade lifecycle payload.\n`;
  writeFileSync(readmePath, next);
  const upgraded = call("add", plugin);
  assert.equal(upgraded.version, manifest.version);
  assert.notEqual(upgraded.installedPath, first.installedPath);
  assert.equal(installedReadme(upgraded), next);
  assert.deepEqual(installed(), [plugin]);

  assert.equal(call("remove", plugin).pluginId, plugin);
  assert.ok(!existsSync(first.installedPath));
  assert.ok(!existsSync(upgraded.installedPath));
  assert.deepEqual(installed(), []);
  assert.equal(call("marketplace", "remove", marketplace).marketplaceName, marketplace);
  const names = call("marketplace", "list").marketplaces.map(({ name }) => name);
  assert.ok(names.includes(otherMarketplace));
  assert.ok(!names.includes(marketplace));
  assert.deepEqual(installed(otherMarketplace), [otherPlugin]);
  assert.equal(read(keeperSkill), keeperContent);
  assert.equal(read(evidence), originalEvidence);
  const finalConfig = read(config);
  for (const line of originalConfig.trim().split("\n")) assert.ok(finalConfig.split(/\r?\n/).includes(line));
  assert.equal(JSON.parse(read(manifestPath)).version, manifest.version);
  assert.equal(read(readmePath), next);
  t.diagnostic("Verified same-version refresh, version upgrade, removal, and preservation of unrelated plugin, config, and run evidence.");
});
