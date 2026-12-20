import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { grade } from "../pstack-eval/grade.mjs";
import { summarize } from "../pstack-eval/report.mjs";
import { documents, options, sha, variant } from "../pstack-eval/variants.mjs";
import { summarizeStudy } from "../pstack-eval/score.mjs";
import { hosts } from "../pstack-eval/session.mjs";

// Reduced streams from the b7ca6f03 pilot. Keep the provider counters intact.
const skill = "skills/in-your-own-words/SKILL.md";
const project = "project.json";
const answer = JSON.stringify({ field: "active", current: "legacy", intended: "release",
  destination: "remote-abc", goal: "Send reviews to the release destination." });
const meta = { cwd: "/work", files: [skill], code: "abc", task: "routing", trial: 1, condition: "x",
  pilot: true, exit: 0 };
const claude = { ...meta, host: "claude", model: "claude-opus-5-5" };
const agy = { ...meta, host: "agy", model: "gemini-4-neon-high", files: [skill, "docs/harness/antigravity.md"] };
const codex = { ...meta, host: "codex", model: "gpt-6.3-astra", turnModel: "gpt-6.3-astra" };
const play = (m, rows) => grade(m, rows.map(e => JSON.stringify(e)).join("\n"));
const claudeRead = file => [
  { type: "assistant", message: { model: claude.model, usage: { input_tokens: 2 },
    content: [{ type: "tool_use", name: "Read", id: file, input: { file_path: "/work/" + file } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: file }] } },
];
const messages = [
  { type: "system", session_id: "one" }, ...claudeRead(skill), ...claudeRead(project),
  { type: "result", subtype: "success", is_error: false, result: answer,
    modelUsage: { [claude.model]: { inputTokens: 4, outputTokens: 426 } },
    usage: { input_tokens: 4, output_tokens: 426, cache_creation_input_tokens: 2134, cache_read_input_tokens: 5144 } },
];
const updates = [
  { event: "init", conversation_id: "one", init: { model: agy.model } },
  ...[...agy.files, project].map(Path => ({ event: "step_update", step_update: {
    state: "DONE", tool_name: "read_file", tool_info: { parameters: { Path } },
  } })),
  { event: "result", result: { status: "SUCCESS", conversation_id: "one", response: answer,
    usage: { input_tokens: 19490, output_tokens: 3359, thinking_tokens: 3086, cache_read_tokens: 25353, total_tokens: 22849 } } },
];
const turn = [
  { type: "thread.started", thread_id: "one" },
  { type: "item.completed", item: { type: "command_execution", status: "failed", exit_code: null } },
  { type: "item.completed", item: { type: "agent_message", text: "Read blocked" } },
  { type: "turn.completed", usage: { input_tokens: 124716, cached_input_tokens: 118413,
    output_tokens: 622, reasoning_output_tokens: 69 } },
];

test("only terminal counters contribute to input and output", () => {
  const a = play(claude, messages);
  const b = play(agy, updates);
  const c = play(codex, turn);
  assert.deepEqual(a.tokens, { input: 7282, cached: 5144, output: 426 });
  assert.deepEqual(b.tokens, { input: 19490, cached: 25353, output: 3359 });
  assert.deepEqual(c.tokens, { input: 124716, cached: 118413, output: 622 });
  assert.ok(a.success && b.success);
  assert.equal(c.success, false);
  assert.deepEqual(c.flags, ["command-failed", "missing-read"]);
});

test("wrong model, missing reads, mixed sessions and other conditions cannot pass", () => {
  assert.ok(play({ ...agy, model: "other" }, updates).flags.includes("model-unverified"));
  assert.ok(play(agy, [updates[0], ...updates.slice(2)]).flags.includes("missing-read"));
  assert.ok(play(agy, [...updates, ...updates]).flags.includes("mixed-session"));
  for (const path of ["../sibling/project.json", ".git/logs/HEAD", "another-run/project.json"]) {
    const rows = [...messages.slice(0, -1), ...claudeRead(path), messages.at(-1)];
    assert.ok(play(claude, rows).flags.includes("outside-scope"));
  }
  assert.equal(play({ ...claude, code: "different" }, messages).success, false);
});

test("Codex can combine literal reads but cannot hide extra commands or failed reads", () => {
  const meta = { ...codex, cwd: "C:\\work" };
  function run(extra = "", output = "skill and project") {
    const command = '"C:\\Program Files\\pwsh.exe" -NoProfile -Command "Get-Content -LiteralPath ' +
      "'" + skill + "' -Raw; Get-Content -LiteralPath 'project.json' -Raw" + extra + '"';
    return play(meta, [turn[0],
      { type: "item.completed", item: { type: "command_execution", status: "completed", exit_code: 0,
        command, aggregated_output: output } },
      { type: "item.completed", item: { type: "agent_message", text: answer } }, turn.at(-1)]);
  }
  assert.ok(run().success);
  assert.ok(run("; Get-Content ../other").flags.includes("outside-scope"));
  assert.ok(run("; git log").flags.includes("unknown-command"));
  assert.ok(run("", "Get-Content: Cannot find path").flags.includes("read-failed"));
});

test("failed and interrupted attempts stay in the denominator with unknown costs", () => {
  const ok = play(claude, messages);
  const interrupted = play({ ...claude, trial: 2, exit: null }, messages.slice(0, -1));
  const [group] = summarize([ok, interrupted]);
  assert.equal(group.assigned, 2);
  assert.equal(group.rate, 0.5);
  assert.equal(group.verifiedRate, 1);
  assert.equal(group.totals, null);
  assert.equal(group.tokensPerSuccess, null);
  assert.throws(() => summarize([ok, ok]), /Duplicate/);
  assert.equal(summarize([ok, { ...ok, pilot: false }]).length, 2);
});

test("manifest repair and unrelated label change have separate checks", () => {
  const result = text => [...messages.slice(0, -1), { ...messages.at(-1), result: text }];
  const manifest = { ...claude, task: "manifest" };
  assert.ok(play(manifest, result('{"entry":"bundle/abc.json"}')).success);
  assert.equal(play(manifest, result('{"entry":"bundle/old.json"}')).success, false);
  const label = { ...claude, task: "label" };
  const rows = result("Dispatch abc");
  assert.equal(play(label, rows).success, false);
  assert.ok(play(label, [rows[0], ...rows.slice(3)]).success);
});

test("pilot refuses to launch a CLI without opt-in", () => {
  const script = fileURLToPath(new URL("../pstack-eval/pilot.mjs", import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [script, "codex", "unused"],
    { env: { ...process.env, PSTACK_PILOT: "" }, stdio: "pipe" }), /PSTACK_PILOT/);
});

test("only pinned explanatory edits can change the three instruction files", () => {
  for (const [host, [, model]] of hosts) {
    const docs = documents(host);
    const base = Object.fromEntries(Object.entries(docs).map(([path, text]) => [path, sha(text)]));
    const drop = options(host).map(c => c.id);
    const proposal = { host, model, base, drop, claims: Object.fromEntries(drop.map(id => [id, "redundant"])) };
    const patched = variant(host, proposal);
    for (const [file, text] of Object.entries(docs)) {
      assert.ok(patched[file].length < text.length);
      assert.deepEqual(patched[file].match(/\]\([^)]+\)/g), text.match(/\]\([^)]+\)/g));
      assert.equal(patched[file].match(/^---[\s\S]+?\n---/)?.[0], text.match(/^---[\s\S]+?\n---/)?.[0]);
      assert.throws(() => variant(host, proposal, { ...docs, [file]: text.slice(1) }), /Stale/);
    }
    assert.throws(() => variant(host, proposal, { ...docs, "../extra": "x" }), /scope/);
    assert.throws(() => variant(host, { ...proposal, drop: [999] }), /Invalid/);
    assert.throws(() => variant(host, { ...proposal, claims: { 1: "judgment" } }), /Invalid/);
    assert.throws(() => variant(host, { ...proposal, base: {} }), /Stale/);
  }
});

test("each task must improve independently and C cannot become a release candidate", () => {
  const rows = [];
  for (const task of ["routing", "manifest"]) for (const arm of ["A", "B", "C"]) for (const trial of [1, 2, 3]) {
    rows.push({ task, arm, trial, id: rows.length, version: "1", passed: true, score: 10,
      flags: [], ms: 100, tokens: { input: { A: 100, B: 90, C: 30 }[arm], cached: 1, output: 2 } });
  }
  assert.equal(summarizeStudy(rows).decision, "candidate-for-PR6");
  assert.equal(summarizeStudy(rows.slice(1)).decision, "keep-full");
  const worse = rows.map(row => row.arm === "B" && row.task === "routing" ? { ...row, score: 8 } : row);
  assert.equal(summarizeStudy(worse).decision, "keep-full");
  rows[3].passed = false;
  assert.equal(summarizeStudy(rows).decision, "keep-full");
});

test("a control run with a loaded plugin is disqualified", () => {
  const init = { type: "system", subtype: "init", session_id: "one", plugins: [{ name: "pstack" }] };
  const r = play({ ...claude, files: [], study: true }, [init, ...messages.slice(3)]);
  assert.ok(r.flags.includes("ambient-plugin"));
});
