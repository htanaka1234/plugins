import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

test("generated poteto-help cites the installed source or pins the upstream revision", () => {
  const help = generated("skills/poteto-help/SKILL.md");
  const { commit } = JSON.parse(generated("upstream.lock.json"));
  assert.ok(help.includes(`https://github.com/cursor/plugins/blob/${commit}/pstack/`));
  assert.match(help, /path relative to the Codex package root/);
  assert.doesNotMatch(help, /github\.com\/[^/]+\/plugins\/blob\/main\//);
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
  assert.ok(!files.has("skills/poteto-mode/scripts/worktree-audit.sh"));

  for (const name of ["recipes", "prompting"]) {
    const reference = generated(`skills/poteto-help/references/${name}.md`);
    assert.ok(!reference.includes("/loop"));
    assert.ok(reference.includes("../../../README.md#run-a-resumable-local-plan"));
  }
});

test("packaged playbooks delegate using the Codex model configuration", () => {
  for (const [path, { bytes }] of files) {
    if (!path.includes("/playbooks/")) continue;
    assert.doesNotMatch(bytes.toString(), /claude-opus-[\w-]+-fast/, path);
  }
});

test("packaged workflows expose scoped delegation and cross-vendor judging", () => {
  const delegate = generated("skills/delegate/SKILL.md");
  assert.match(delegate, /runtime\/pstack\.mjs run/);
  assert.match(delegate, /runtime\/pstack\.mjs resume/);
  assert.match(delegate, /gemini-browser\/SKILL\.md/);
  assert.match(generated("skills/delegate/agents/openai.yaml"), /allow_implicit_invocation: false/);
  const gemini = generated("skills/gemini-browser/SKILL.md");
  assert.match(gemini, /controller\.model/);
  assert.match(gemini, /controller\.reasoningEffort/);
  assert.doesNotMatch(gemini, /gpt-\d/);
  assert.match(generated("skills/gemini-browser/agents/openai.yaml"), /allow_implicit_invocation: false/);
  assert.ok(files.has("runtime/gemini-browser.mjs"));
  const catalog = generated("skills/poteto-help/references/skill-catalog.md");
  assert.match(catalog, /\$pstack:delegate/);
  assert.match(catalog, /\$pstack:gemini-browser/);
  const arena = generated("skills/arena/SKILL.md");
  assert.match(arena, /--exclude-provider.*--exclude-vendor/);
  assert.match(arena, /unknown author vendor leaves the strict gate open/);
  assert.match(arena, /Check the recorded judge model vendor/);
  assert.match(generated("docs/harness/codex.md"), /If the task requires OS-enforced read-only, use the Codex CLI review sandbox/);
});

test("packaged ablation workflows use Codex evidence and preserve upstream evaluation controls", () => {
  const evaluation = generated("skills/poteto-mode/playbooks/eval.md");
  assert.match(evaluation, /Skip the judge when deterministic checks decide the outcome/);
  assert.match(evaluation, /event log and saved evidence/);
  assert.match(evaluation, /intention-to-treat totals for all assigned runs/);
  assert.doesNotMatch(evaluation, /agent-transcripts|\.cursor\/projects/);

  const noProse = generated("skills/no-prose/SKILL.md");
  assert.match(noProse, /event log and saved evidence/);
  assert.match(noProse, /\]\(\.\.\/poteto-mode\/playbooks\/eval\.md\)/);
  assert.match(generated("skills/poteto-help/references/recipes.md"), /\$pstack:no-prose/);
});

test("each concrete skill invocation, explicit-only policy, and router playbook resolves", () => {
  for (const [path, { bytes, original }] of files) {
    if (!path.endsWith(".md")) continue;
    for (const match of bytes.toString().matchAll(/\$pstack:([a-z0-9-]+)(<[^>]+>)?/g)) {
      if (!match[2]) assert.ok(files.has(`skills/${match[1]}/SKILL.md`), `${path}: ${match[0]}`);
    }
    const skill = path.match(/^skills\/([^/]+)\/SKILL\.md$/)?.[1];
    if (!skill) continue;
    const policy = files.get(`skills/${skill}/agents/openai.yaml`);
    const header = readFileSync(join(root, original), "utf8").split(/^---\s*$/m)[1];
    assert.equal(Boolean(policy), /^disable-model-invocation:\s*true\s*$/m.test(header), path);
    if (policy) assert.match(policy.bytes.toString(), /^  allow_implicit_invocation: false$/m);
  }

  const routeList = generated("skills/poteto-mode/SKILL.md").trim().split("\n").at(-1);
  const routed = routeList.replace(/\.$/, "").toLowerCase().split(", ").map(title => title.replaceAll(" ", "-"));
  const available = [...files.keys()].filter(path => path.startsWith("skills/poteto-mode/playbooks/"))
    .map(path => path.split("/").at(-1).replace(/\.md$/, ""));
  assert.deepEqual(routed.sort(), available.sort());
});

test("generated plugin skills fit the prompt budget and route longer workflows to references", () => {
  for (const [path, { bytes }] of files) {
    if (/^skills\/[^/]+\/SKILL\.md$/.test(path)) assert.ok(bytes.length <= 8_000, path);
  }

  const mode = generated("skills/poteto-mode/SKILL.md");
  assert.match(mode, /## Playbooks\n\n[\s\S]*routes to the \*\*figure-it-out\*\* skill\./);
  assert.match(mode, /Worktree cleanup, Opening a PR\.\n$/);
  assert.match(mode, /If these instructions were clipped, read the entire file at `<pstack>\/skills\/poteto-mode\/SKILL\.md`/);
  assert.match(mode, /\]\(references\/principles\.md\)/);
  assert.doesNotMatch(mode, /\*\*Foundational Thinking\.\*\*/);
  assert.match(generated("skills/poteto-mode/references/principles.md"), /\*\*Foundational Thinking\.\*\*/);

  const help = generated("skills/poteto-help/SKILL.md");
  assert.match(help, /\]\(references\/skill-catalog\.md\)/);
  assert.match(help, /\]\(references\/workflows\.md\)/);
  const catalog = generated("skills/poteto-help/references/skill-catalog.md");
  const workflows = generated("skills/poteto-help/references/workflows.md");
  assert.match(catalog, /\]\(\.\.\/\.\.\/reframe\/SKILL\.md\)/);
  assert.match(workflows, /## Fix a run that went wrong/);
  assert.match(workflows, /## Make pstack my own/);
  assert.doesNotMatch(help + workflows, /\/loop|Plan Mode/);

  const statechart = generated("skills/statechart/SKILL.md");
  assert.match(statechart, /\]\(references\/tla-workflow\.md\)/);
  assert.match(statechart, /\]\(references\/lean-workflow\.md\)/);
  assert.match(statechart, /## Hand off/);
  assert.match(generated("skills/statechart/references/tla-workflow.md"), /### Read the TLA\+ report/);
  assert.match(generated("skills/statechart/references/lean-workflow.md"), /### Exit codes and trust boundary/);
});

test("Codex rewrites skill invocations at a sentence period", () => {
  const reframe = generated("skills/reframe/SKILL.md");
  assert.match(reframe, /^description: .*Use for \$pstack:reframe\."/m);
  assert.match(generated("docs/guide/03-understand.md"), /\$pstack:how and \$pstack:why\./);
  assert.match(generated("skills/poteto-mode/playbooks/opening-a-pr.md"), /Run the bundled `\$pstack:deslop` skill/);
  assert.match(generated("skills/poteto-mode/playbooks/authoring-a-skill.md"), /Use `\$skill-creator` when available/);
});

function generatorFixture(t) {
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
  return fixture;
}

test("Codex refuses to generate a runtime file missing from the capability matrix", (t) => {
  const fixture = generatorFixture(t);
  const path = "adapters/codex/docs/capability-matrix.json";
  const matrix = JSON.parse(readFileSync(join(fixture, path)));
  const missing = "adapters/codex/runtime/agy-guest/egress.py";
  const group = matrix.groups.find(group => group.paths.includes(missing));
  group.paths = group.paths.filter(source => source !== missing);
  writeFileSync(join(fixture, path), JSON.stringify(matrix));
  const result = spawnSync(process.execPath, ["scripts/generate-pstack-codex.mjs"], {
    cwd: fixture, encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.ok(result.stderr.includes(missing) && result.stderr.includes(path), result.stderr);
  assert.equal(existsSync(join(fixture, "harness")), false);
});

test("generation rejects oversized multibyte skill instructions and pinned models in adapter skills", (t) => {
  const fixture = generatorFixture(t);
  const overrides = join(fixture, "adapters/codex/workflow-overrides.mjs");
  const source = readFileSync(overrides, "utf8");
  const needle = "const notes = new Map([";
  const pad = JSON.stringify("é".repeat(4_001));
  writeFileSync(overrides, source.replace(needle, `${needle}\n  ["skills/why/SKILL.md", ${pad}],`));
  const generate = () => spawnSync(process.execPath, ["scripts/generate-pstack-codex.mjs"], {
    cwd: fixture, encoding: "utf8",
  });
  const oversized = generate();
  assert.equal(oversized.status, 1, oversized.stderr + oversized.stdout);
  assert.match(oversized.stderr, /Codex SKILL\.md files exceed the 8000-byte limit:\s*skills\/why\/SKILL\.md \(\d+ bytes\)/);

  writeFileSync(overrides, source);
  const skill = join(fixture, "adapters", "codex", "skills", "gemini-browser", "SKILL.md");
  writeFileSync(skill, readFileSync(skill, "utf8") + "\nForce the model `gpt-6.2-sol`.\n");
  const pinned = generate();
  assert.equal(pinned.status, 1, pinned.stderr + pinned.stdout);
  assert.match(pinned.stderr, /Use a configured model in adapters\/codex\/skills\/gemini-browser\/SKILL\.md\. Found a pinned gpt- model ID/);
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

test("Claude Code generation is independent of the Codex upstream lock", (t) => {
  const fixture = generatorFixture(t);
  const generate = (script, ...args) => spawnSync(process.execPath, [`scripts/generate-pstack-${script}.mjs`, ...args], {
    cwd: fixture, encoding: "utf8",
  });
  const first = generate("codex");
  assert.equal(first.status, 0, first.stderr);
  const harness = join(fixture, "harness", "pstack");
  const codexReadme = readFileSync(join(harness, "codex", "upstream-readme.md"), "utf8");
  const upstreamReadme = join(fixture, "pstack", "README.md");
  writeFileSync(upstreamReadme, readFileSync(upstreamReadme, "utf8") + "\nIndependent change.\n");
  const locked = generate("codex", "--check");
  assert.equal(locked.status, 1);
  assert.match(locked.stderr, /Codex upstream inputs differ/);
  const claude = generate("harness-trees");
  assert.equal(claude.status, 0, claude.stderr);
  const checkClaude = generate("harness-trees", "--check");
  assert.equal(checkClaude.status, 0, checkClaude.stderr);
  assert.match(readFileSync(join(harness, "claude-code", "README.md"), "utf8"), /Independent change\./);
  assert.equal(readFileSync(join(harness, "codex", "upstream-readme.md"), "utf8"), codexReadme);

  const claudeTree = join(harness, "claude-code");
  for (const [source, output] of [
    ["skills/delegate/SKILL.md", "skills/delegate/SKILL.md"],
    ["README.md", "docs/harness/cli-delegation.md"],
  ]) {
    const portable = readFileSync(join(fixture, "adapters", "cli", source), "utf8");
    assert.equal(readFileSync(join(claudeTree, output), "utf8"), portable.replaceAll("\r\n", "\n"));
  }
  assert.equal(existsSync(join(claudeTree, "runtime", "pstack.mjs")), false);

  mkdirSync(join(harness, "unmanaged"));
  writeFileSync(join(harness, "unmanaged", "keep.txt"), "nested user data");
  writeFileSync(join(harness, "keep.txt"), "user data");
  const check = generate("harness-trees", "--check");
  assert.equal(check.status, 1, check.stderr);
  assert.match(check.stdout, /Unexpected file or directory: harness\/pstack\/keep\.txt/);
  assert.match(check.stdout, /Unexpected file or directory: harness\/pstack\/unmanaged/);
  const regenerate = generate("harness-trees");
  assert.equal(regenerate.status, 1, regenerate.stderr);
  assert.match(regenerate.stdout, /Unexpected file or directory: harness\/pstack\/keep\.txt/);
  assert.match(regenerate.stdout, /Unexpected file or directory: harness\/pstack\/unmanaged/);
  assert.equal(readFileSync(join(harness, "unmanaged", "keep.txt"), "utf8"), "nested user data");
  assert.equal(readFileSync(join(harness, "keep.txt"), "utf8"), "user data");
});
