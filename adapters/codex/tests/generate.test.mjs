import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CODEX_GUIDE_SOURCE, renderCodex } from "../generate.mjs";
import { codexWorkflow } from "../workflow-overrides.mjs";
import { copyFixtureTree } from "./fixture-files.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const files = renderCodex(root);
const generated = (path) => files.get(path).bytes.toString("utf8");

test("generated poteto-help preserves the activation key and single front matter and heading", () => {
  const help = generated("skills/poteto-help/SKILL.md");
  assert.ok(help.includes("In the CLI, type `$` and select the skill from pstack"), "The activation key should render literally");
  assert.match(help, /^---\nname: poteto-help\n[\s\S]*?\n---\n\n# Poteto help\n/);
  assert.equal([...help.matchAll(/^name: poteto-help$/gm)].length, 1);
  assert.equal([...help.matchAll(/^# Poteto help$/gm)].length, 1);
});

test("an override reports a missing or ambiguous match even when earlier rules still match", () => {
  const path = "skills/poteto-help/SKILL.md";
  const source = readFileSync(join(root, "pstack", path), "utf8").replaceAll("\r\n", "\n");
  const line = "- `/loop` and `/create-skill` are Cursor built-ins.";
  assert.ok(source.includes(line));
  assert.throws(() => codexWorkflow(path, source.replace(line, "- Upstream changed its command description.")),
    /Codex override in skills\/poteto-help\/SKILL\.md expected one match.*found 0/);
  assert.throws(() => codexWorkflow(path, `${source}\n${line}\n`),
    /Codex override in skills\/poteto-help\/SKILL\.md expected one match.*found 2/);
});

test("generated workflow instructions name the Codex skills, settings, and continuation commands", () => {
  const automate = generated("skills/automate-me/SKILL.md");
  assert.ok(automate.includes("Use `$skill-creator` when available"));
  assert.ok(!automate.includes("create-skill") && !automate.includes("AskQuestion"));

  const setupDescription = generated("skills/setup-pstack/SKILL.md").split("\n").find((line) => line.startsWith("description:"));
  assert.match(setupDescription, /Codex model and reasoning effort/);
  assert.doesNotMatch(setupDescription, /always-applied rule/);

  const mode = generated("skills/poteto-mode/SKILL.md");
  for (const name of ["deslop", "control-ui", "control-cli"]) assert.ok(mode.includes("`$pstack:" + name + "`"));
  assert.ok(!mode.includes("cursor-team-kit"));

  for (const name of ["recipes", "prompting"]) {
    const reference = generated(`skills/poteto-help/references/${name}.md`);
    assert.ok(!reference.includes("/loop"));
    assert.ok(reference.includes("../../../README.md#run-a-resumable-local-plan"));
  }
});

test("the adapter guide uses the same valid README targets in source and package", () => {
  const source = join(root, CODEX_GUIDE_SOURCE);
  const readme = readFileSync(join(dirname(source), "../../README.md"), "utf8");
  const guide = generated("docs/harness/codex.md");
  assert.equal(guide, readFileSync(source, "utf8").replaceAll("\r\n", "\n"));
  for (const title of ["Run a resumable local plan", "Watch a GitHub pull request"]) {
    const fragment = title.toLowerCase().replaceAll(" ", "-");
    assert.ok(guide.includes(`../../README.md#${fragment}`));
    assert.ok(readme.split(/\r?\n/).includes(`## ${title}`));
    assert.ok(generated("README.md").split("\n").includes(`## ${title}`));
  }
});

test("the harness check reports unmanaged root entries and generation preserves them", (t) => {
  const temp = realpathSync(tmpdir());
  const prefix = "pstack-generator-test-";
  const fixture = mkdtempSync(join(temp, prefix));
  t.after(() => {
    const target = realpathSync(fixture);
    assert.equal(dirname(target), temp);
    assert.ok(relative(temp, target).startsWith(prefix));
    rmSync(target, { recursive: true });
  });
  for (const source of ["adapters", "cursor-team-kit", "pstack", "scripts"]) {
    copyFixtureTree(join(root, source), join(fixture, source));
  }
  const generate = (...args) => spawnSync(process.execPath, ["scripts/generate-pstack-harness-trees.mjs", ...args], {
    cwd: fixture, encoding: "utf8",
  });
  const first = generate();
  assert.equal(first.status, 0, first.stderr);
  const harness = join(fixture, "harness", "pstack");
  mkdirSync(join(harness, "unmanaged"));
  writeFileSync(join(harness, "unmanaged", "keep.txt"), "nested user data");
  writeFileSync(join(harness, "keep.txt"), "user data");
  const check = generate("--check");
  assert.equal(check.status, 1, check.stderr);
  assert.match(check.stdout, /Unexpected file or directory: harness\/pstack\/keep\.txt/);
  assert.match(check.stdout, /Unexpected file or directory: harness\/pstack\/unmanaged/);
  const regenerate = generate();
  assert.equal(regenerate.status, 0, regenerate.stderr);
  assert.equal(readFileSync(join(harness, "unmanaged", "keep.txt"), "utf8"), "nested user data");
  assert.equal(readFileSync(join(harness, "keep.txt"), "utf8"), "user data");
});
