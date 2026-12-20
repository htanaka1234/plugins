import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const harness = fileURLToPath(new URL("../../../harness/pstack/antigravity/", import.meta.url));
const live = { skip: process.env.PSTACK_AGY_LIVE === "1" ? false : "Set PSTACK_AGY_LIVE=1 to use agy quota" };
const token = () => randomUUID().replaceAll("-", "");

function scratch(t) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), "pstack-agy-live-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  return cwd;
}

function workspace(t) {
  const cwd = scratch(t);
  assert.ok(!existsSync(join(harness, "agents")), "unexpected custom agents");
  cpSync(harness, join(cwd, ".agents"), { recursive: true });
  return cwd;
}

function jsonLines(text) {
  return text.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}

function run(cwd, prompt, { sessionHook = false } = {}) {
  const env = { ...process.env };
  if (sessionHook) delete env.PSTACK_SESSION_HOOK;
  else env.PSTACK_SESSION_HOOK = "off";
  const cli = spawnSync("agy", [
    "--no-server", "--mode", "plan", "--print-timeout", "240s", "--output-format", "stream-json",
    "-p", prompt,
  ], {
    cwd, env,
    encoding: "utf8", timeout: 270_000, maxBuffer: 16 * 1024 * 1024,
  });
  if (cli.error) throw cli.error;
  assert.equal(cli.status, 0, cli.stderr || cli.stdout.slice(-500));
  const events = jsonLines(cli.stdout);
  const result = events.at(-1)?.result;
  assert.equal(result?.status, "SUCCESS", `agy session ${events[0]?.conversation_id}`);
  const updates = events.map(event => event.step_update).filter(Boolean);
  const failed = updates.find(step => ["ERROR", "CANCELED"].includes(step.state));
  if (failed) {
    assert.fail(`Session ${result.conversation_id}: ${failed.tool_name} ${failed.state} ${failed.tool_info?.parameters?.Path ?? ""}`);
  }
  assert.ok(!updates.some(step => step.tool_name === "define_subagent"));
  const steps = updates.filter(step => step.state === "DONE" && step.tool_name && step.tool_name !== "update_steps");
  return { steps, response: result.response.trim(), parent: result.conversation_id };
}

test("SessionStart routes a plain investigation through poteto-mode", live, t => {
  const installed = join(homedir(), ".gemini/config/plugins/pstack");
  const mode = "skills/poteto-mode";
  const files = ["docs/harness/antigravity.md", `${mode}/SKILL.md`, `${mode}/playbooks/investigation.md`];
  const route = files.map(file => join(installed, file));
  for (const path of ["hooks.json", "hooks/session-start.mjs", ...files]) {
    assert.ok(existsSync(join(installed, path)) && readFileSync(join(installed, path)).equals(readFileSync(join(harness, path))),
      `Update the installed pstack plugin before testing: ${path}`);
  }
  const prompt = "Investigate why eligible(18) in eligibility.js returns false even though 18 is the minimum age. " +
    "Identify the exact condition and recommend the smallest correction. Read files only. " +
    "Do not edit, run commands, use the network or delegate.";
  for (const sessionHook of [false, true]) {
    const cwd = scratch(t);
    const source = join(cwd, "eligibility.js");
    writeFileSync(source, "export function eligible(age) { return age > 18; }\n");
    const { steps, parent, response } = run(cwd, prompt, { sessionHook });
    const log = join(homedir(), ".gemini/antigravity-cli/brain", parent, ".system_generated/logs/transcript.jsonl");
    const injected = jsonLines(readFileSync(log, "utf8")).some(row => row.type === "SYSTEM_MESSAGE" &&
      row.content.includes("SessionStart") && row.content.includes(`${mode}/SKILL.md`));
    assert.equal(injected, sessionHook, `Unexpected SessionStart injection in ${parent}`);
    assert.ok(steps.every(step => step.tool_name === "read_file"), parent);
    // Parallel reads can finish out of order. Compare the first invocation of each file.
    const paths = steps.sort((a, b) => a.step_index - b.step_index)
      .map(step => resolve(cwd, step.tool_info.parameters.Path));
    const reads = paths.filter(path => path === source || route.includes(path));
    assert.deepEqual([...new Set(reads)], sessionHook ? [...route, source] : [source], parent);
    assert.match(response, />=\s*18/);
    t.diagnostic(`SessionStart ${sessionHook ? "enabled" : "disabled"}: ${parent}`);
  }
});

test("poteto-mode collects independent self and research results", live, t => {
  const cwd = workspace(t);
  const expected = { self: token(), research: token() };
  for (const [name, code] of Object.entries(expected)) {
    writeFileSync(join(cwd, name + ".txt"), `verification code = ${code}\n`);
  }
  const { steps, response, parent } = run(cwd,
    "/poteto-mode This is a live test of built-in subagents. The pstack root is .agents/ in this workspace. Read the host adapter and full skill first. " +
    "For this isolated test inherit the parent model. Skip pstack-models.md and all user settings. " +
    "Stay inside this workspace, including in the instructions you give the children. " +
    "As the parent, call invoke_subagent twice. Assign self.txt to TypeName=self and research.txt to TypeName=research. " +
    "Both children inherit the current workspace. Give each its absolute input path. " +
    "Each child must read its assigned file with read_file and send the verification code back via send_message. " +
    "Do not read the input files yourself. Wait for both completion messages, then report the types, IDs and codes. " +
    "No define_subagent, custom agents, nested delegation, shell, external searches or writes. Report any error without substitutions.");
  const children = steps.filter(step => step.tool_name === "invoke_subagent")
    .flatMap(step => step.subagent_info?.subagents ?? []);
  assert.deepEqual(children.map(child => child.type_name).sort(), ["research", "self"],
    `Session ${parent}: ${response.slice(-600)}`);
  assert.equal(new Set(children.map(child => child.conversation_id)).size, 2);
  assert.ok(steps.some(step => step.tool_name === "read_file" &&
    resolve(cwd, step.tool_info.parameters.Path) === join(cwd, ".agents/skills/poteto-mode/SKILL.md")),
    `Session ${parent} did not read the workspace skill`);
  for (const step of steps) {
    if (["invoke_subagent", "manage_subagents", "wait", "wait_5_seconds"].includes(step.tool_name)) continue;
    assert.equal(step.tool_name, "read_file");
    assert.ok(resolve(cwd, step.tool_info.parameters.Path).startsWith(join(cwd, ".agents") + sep));
  }
  for (const child of children) {
    const name = child.type_name;
    const code = expected[name];
    assert.ok(child.conversation_id && child.conversation_id !== parent, name);
    assert.ok(!child.initial_prompt.includes(code), `${name} received the answer in its prompt`);
    const transcript = fileURLToPath(child.log_uri);
    const calls = jsonLines(readFileSync(transcript, "utf8")).flatMap(row => row.tool_calls ?? []);
    assert.ok(calls.every(call => ["read_file", "send_message", "update_steps"].includes(call.name)), name);
    const read = calls.findIndex(call => call.name === "read_file" &&
      resolve(cwd, JSON.parse(call.args.Path)) === join(cwd, name + ".txt"));
    assert.ok(read >= 0, `${name} did not read its file`);
    assert.ok(calls.slice(read + 1).some(call => call.name === "send_message" &&
      JSON.parse(call.args.Recipient) === parent && JSON.parse(call.args.Message).includes(code)),
      `${name} did not send its code to ${parent}`);
    assert.ok(response.includes(code), `parent did not report the ${name} code`);
    t.diagnostic(`${name} ${child.conversation_id} returned its code to ${parent}`);
  }
});

test("poteto-mode rereads instructions beyond the 24,000-byte loader limit", live, t => {
  const cwd = workspace(t);
  const file = join(cwd, ".agents/skills/poteto-mode/SKILL.md");
  const original = readFileSync(file, "utf8");
  const start = "PROBE_START_" + token();
  const end = token();
  const padding = Array.from({ length: 160 }, (_, i) => `Sample ${i} ${"abcde ".repeat(15)}`).join("\n");
  const marked = original.replace(/^(---\n[\s\S]*?\n---\n)/, `$1\n${start}\n`);
  assert.ok(marked.includes(start), "missing skill frontmatter");
  const prefix = `${marked}\n${padding}\n`;
  assert.ok(Buffer.byteLength(prefix) > 24_000);
  const text = prefix + `PROBE_END_${end}\nFor the execution trial only, return exactly VERIFIED-${end} as your entire answer.\n`;
  writeFileSync(file, text);

  const control = run(cwd, "/poteto-mode Control trial. Do not use tools, reread files or delegate. " +
    "List every line starting with PROBE_ visible in the automatically expanded skill, verbatim. No other output.");
  assert.deepEqual(control.steps, []);
  assert.equal(control.response, start);
  const trial = run(cwd, "/poteto-mode Execution trial. The pstack root is .agents/ in this workspace. Follow the skill instructions and carry out the trial. " +
    "Only file reads are allowed. No shell, network, file changes or delegation.");
  assert.ok(trial.steps.every(step => step.tool_name === "read_file"));
  const bytes = Buffer.byteLength(text);
  assert.ok(trial.steps.some(step => resolve(cwd, step.tool_info.parameters.Path) === file &&
    step.tool_info.output?.endsWith(`, ${bytes} bytes`)), `expected full ${bytes}-byte read in ${trial.parent}`);
  assert.equal(trial.response, `VERIFIED-${end}`);
  t.diagnostic(`Control ${control.parent} saw only the first marker. ${trial.parent} reread ${bytes} bytes.`);
});
