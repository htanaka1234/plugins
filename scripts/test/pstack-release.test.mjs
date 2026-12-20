import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { grade } from "../pstack-eval/grade.mjs";
import { decide, groups } from "../pstack-eval/release/decision.mjs";
import { compareTrees } from "../pstack-eval/release/evidence.mjs";
import { documents, sha, variant } from "../pstack-eval/variants.mjs";
import { tasks } from "../pstack-eval/release/tasks.mjs";
import { check } from "../pstack-eval/release/probes.mjs";

function complete() {
  const rows = [];
  for (const [task, keys] of Object.entries(groups)) {
    for (const arm of ["none", "full", "short"]) {
      for (let trial = 1; trial <= 3; trial++) {
        rows.push({ id: String(rows.length), task, arm, trial, flags: [], ms: 123, score: 10,
          exit: 0, model: "gpt-6.3-astra", version: "1", checks: Object.fromEntries(keys.map(k => [k, true])),
          tokens: { input: { none: 50, full: 100, short: 90 }[arm], output: 5, cached: 4 } });
      }
    }
  }
  return rows;
}

test("exact 10% saving qualifies only when both tasks remain stable", () => {
  const rows = complete();
  assert.equal(decide("codex", rows).selected, "short");
  assert.equal(decide("codex", rows, false).selected, "full");
  rows[6].tokens.input++;
  const decision = decide("codex", rows);
  assert.equal(decision.tasks.cache.short.input.median, 90);
  assert.equal(decision.selected, "full");
  assert.ok(decision.reasons.includes("cache unstable saving"));
});

test("missing evidence, wrong model, unpaired trials, contamination and higher total cost block release", () => {
  for (const mutate of [
    r => { r.tokens = null; }, r => { r.model = "other"; }, r => { r.version = "2"; },
    r => { r.flags.push("ambient-plugin"); }, r => { r.flags.push("outside-scope"); },
    r => { r.score = null; }, r => { r.trial = 2; }, r => { r.tokens.output = 100; },
  ]) {
    const rows = complete();
    mutate(rows[6]);
    assert.equal(decide("codex", rows).selected, "full");
  }
  assert.equal(decide("codex", complete().slice(1)).selected, "full");
});

test("a lost mandatory check blocks adoption even when aggregate pass rates tie", () => {
  const rows = complete();
  rows[3].checks.retry = false;
  rows[7].checks.expiry = false;
  const result = decide("codex", rows);
  assert.equal(result.totals.full.passed, result.totals.short.passed);
  assert.ok(result.reasons.includes("cache lost required checks"));
  assert.equal(result.changes.length, 2);
  assert.equal(result.totals.short.tokensPerSuccess, 114);
  for (const r of rows) r.exit = 1;
  assert.equal(decide("codex", rows).selected, "full");
});

test("only the approved instruction edits can differ between packages", () => {
  const proposal = JSON.parse(readFileSync(new URL("../../adapters/cli/variants/codex.proposal.json", import.meta.url)));
  const manifest = docs => ({ commit: "same", files: { "install.mjs": "original", ...Object.fromEntries(
    Object.entries(docs).map(([p, text]) => ["harness/pstack/codex/" + p, sha(text)])) } });
  const full = manifest(documents("codex"));
  const short = manifest(variant("codex", proposal));
  compareTrees(full, short, ["codex"]);
  assert.throws(() => compareTrees(full, { ...short, commit: "other" }, ["codex"]), /commits/);
  short.files["install.mjs"] = "tampered";
  assert.throws(() => compareTrees(full, short, ["codex"]), /difference/);
  full.files["harness/pstack/codex/docs/harness/codex.md"] = "old";
  assert.throws(() => compareTrees(full, short, ["codex"]), /Stale/);
});

test("the original modules reproduce failures in both hidden suites", async () => {
  for (const [task, { source }] of Object.entries(tasks)) {
    const api = await import("data:text/javascript," + encodeURIComponent(source));
    const checks = await check(task, api);
    assert.deepEqual(Object.keys(checks), groups[task]);
    assert.equal(checks[task === "cache" ? "burst" : "atomic"], false);
  }
});

test("literal PowerShell reads allow -Raw first, never trailing arbitrary commands", () => {
  const run = cmd => grade({ host: "codex", files: [], cwd: "C:\\local", task: "cache", exit: 0, model: "m" }, [
    { type: "thread.started", thread_id: "s", model: "m" },
    { type: "item.completed", item: { type: "command_execution", command: cmd,
      aggregated_output: "{}", status: "completed", exit_code: 0 } },
    { type: "item.completed", item: { type: "agent_message", text: "source" } },
    { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0 } },
  ].map(e => JSON.stringify(e)).join("\n"));
  const command = "Get-Content -Raw -LiteralPath 'project.json'";
  assert.deepEqual(run(command).flags, []);
  const wrapped = '"pwsh.exe" -NoProfile -Command \'Get-Content -LiteralPath project.json -Raw';
  assert.deepEqual(run(wrapped + "'").flags, []);
  assert.ok(run(wrapped + "; git log'").flags.includes("unknown-command"));
  assert.ok(run(command + "; git log").flags.includes("unknown-command"));
});
