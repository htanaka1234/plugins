import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const tree = "harness/pstack/antigravity";
const skill = "skills/poteto-mode/SKILL.md";

test("Antigravity ships all skills and routes through built-ins without registering plugin agents", () => {
  const dir = join(root, tree);
  const read = (path) => readFileSync(join(dir, path), "utf8");
  for (const name of [...readdirSync(join(root, "pstack/skills")), "delegate"]) {
    if (name === "delegate" || existsSync(join(root, "pstack/skills", name, "SKILL.md"))) {
      assert.ok(existsSync(join(dir, "skills", name, "SKILL.md")), name);
    }
  }
  assert.equal(existsSync(join(dir, "agents")), false);
  assert.match(read(skill).slice(0, 1024), /Read the entire file at .*poteto-mode\/SKILL\.md.*from disk/);
  for (const path of ["plugin.json", ".antigravity-plugin/plugin.json"]) {
    const manifest = JSON.parse(read(path));
    assert.equal(manifest.name, "pstack");
    assert.equal("agents" in manifest, false);
  }
  for (const name of readdirSync(join(root, "pstack/agents"))) {
    assert.ok(read(`references/agents/${name}`).trim());
  }
  const guide = read("docs/harness/antigravity.md");
  assert.match(guide, /\bself\b/);
  assert.match(guide, /\bresearch\b/);
  const [hook] = JSON.parse(read("hooks.json"))["pstack-routing"].SessionStart;
  const [node, script] = hook.command.split(" ");
  assert.equal(node, "node");
  const start = (value) => {
    const result = spawnSync(process.execPath, [script], {
      cwd: dir, encoding: "utf8", env: { ...process.env, PSTACK_SESSION_HOOK: value },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const message = start("").injectSteps[0].systemMessage.systemMessage;
  assert.ok(message.includes(dir));
  assert.ok(message.includes(skill));
  assert.deepEqual(start("off"), {});
});

function harnessFixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "pstack-agy-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of ["pstack", "adapters/cli", "adapters/antigravity", "scripts"]) {
    cpSync(join(root, path), join(cwd, path), { recursive: true });
  }
  const run = (args, status) => {
    const result = spawnSync(process.execPath, ["scripts/generate-pstack-harness-trees.mjs", ...args], { cwd, encoding: "utf8" });
    assert.equal(result.status, status, result.stderr + result.stdout);
    return result.stdout;
  };
  return { cwd, run };
}

test("one generation updates both delegation guides and checks each copy independently", t => {
  const { cwd, run } = harnessFixture(t);
  const source = join(cwd, "adapters/cli/README.md");
  const guides = ["claude-code", "antigravity"].map(host => `harness/pstack/${host}/docs/harness/cli-delegation.md`);
  run([], 0);
  appendFileSync(source, "\nStop a running guest before rebuilding it.\n");
  const drift = run(["--check"], 1);
  for (const path of guides) assert.ok(drift.includes(path), drift);
  run([], 0);
  for (const path of guides) {
    assert.equal(readFileSync(join(cwd, path), "utf8"), readFileSync(source, "utf8").replaceAll("\r\n", "\n"));
  }
  run(["--check"], 0);
});

test("the shared guide rejects checkout-only and single-host links before writing", t => {
  const { cwd, run } = harnessFixture(t);
  const source = "adapters/cli/README.md";
  const links = ["../codex/README.md#upgrade-an-existing-guest", "../../agents/poteto-agent.md"];
  for (const href of links) appendFileSync(join(cwd, source), `\n[Read more](${href})\n`);
  const errors = run([], 1);
  for (const href of links) assert.ok(errors.includes(`${source} links to ${href}`), errors);
  assert.equal(existsSync(join(cwd, "harness")), false);
});

test("generation preserves long instructions and --check reports drift without repairing it", (t) => {
  const { cwd, run } = harnessFixture(t);
  const source = join(cwd, "pstack", skill);
  appendFileSync(source, `\n${"字".repeat(9000)}\nEnd of long instructions.\n`);
  const before = readFileSync(source);
  run(["--check"], 1);
  assert.equal(existsSync(join(cwd, tree)), false);
  run([], 0);
  const output = join(cwd, tree, skill);
  const generated = readFileSync(output);
  const prefix = generated.subarray(0, 24000).toString();
  const instruction = prefix.split(/\r?\n\r?\n/).find((part) => part.includes("poteto-mode/SKILL.md"));
  assert.match(instruction, /read[\s\S]*(?:full|entire|whole)/i);
  assert.match(generated.subarray(24000).toString(), /End of long instructions\./);
  run(["--check"], 0);
  const agents = join(cwd, tree, "agents");
  mkdirSync(agents);
  assert.ok(run(["--check"], 1).includes("agents"));
  writeFileSync(join(agents, "legacy.md"), "stale agent");
  writeFileSync(output, "drift");
  assert.ok(run(["--check"], 1).includes(skill));
  assert.equal(readFileSync(output, "utf8"), "drift");
  run([], 0);
  assert.equal(existsSync(agents), false);
  assert.deepEqual(readFileSync(output), generated);
  run(["--check"], 0);
  assert.deepEqual(readFileSync(source), before);
});
