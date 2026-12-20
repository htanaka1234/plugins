import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { documents, options, sha, variant } from "./variants.mjs";
import { replay } from "./report.mjs";
import { hosts } from "./session.mjs";

function range(values) {
  if (!values.length || !values.every(Number.isFinite)) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = (sorted[middle] + sorted[sorted.length - middle - 1]) / 2;
  return { min: sorted[0], median, max: sorted.at(-1) };
}

function digest(docs) {
  return Object.entries(docs).map(([path, text]) => ({ path, sha256: sha(text), bytes: Buffer.byteLength(text) }));
}

function judge(dir, host, order, count) {
  const result = replay(join(dir, host + "-" + order));
  const expected = host === "codex" ? "claude" : "codex";
  if (result.flags.length || result.host !== expected || result.observed[0] !== hosts.get(expected)[1]) {
    throw new Error("Unverified judge " + order + ": " + result.flags);
  }
  const scores = JSON.parse(result.artifact.trim().replace(/^`{3}json\s*|\s*`{3}$/g, ""));
  if (!Array.isArray(scores) || scores.length !== count || !scores.every(n => [0, 1, 2].includes(n))) {
    throw new Error("Invalid judge scores " + order);
  }
  return { model: result.observed[0], version: result.version, scores: order === "reverse" ? scores.reverse() : scores };
}

export function summarizeStudy(rows) {
  const tasks = {};
  const hold = new Set();
  if (rows.length !== 18 || new Set(rows.map(r => r.id)).size !== 18 ||
      new Set(rows.map(r => r.version)).size !== 1) hold.add("incomplete or mixed runs");
  for (const task of ["routing", "manifest"]) {
    const group = tasks[task] = {};
    for (const arm of ["A", "B", "C"]) {
      const sample = rows.filter(r => r.task === task && r.arm === arm);
      if (sample.map(r => r.trial).sort().join() !== "1,2,3" || sample.some(r => r.flags.length)) {
        hold.add(task + " " + arm + " evidence incomplete");
      }
      const passed = sample.filter(r => r.passed && !r.flags.length).length;
      const total = sample.every(r => r.tokens) ? sample.reduce((a, r) => a + r.tokens.input + r.tokens.output, 0) : null;
      group[arm] = {
        assigned: sample.length, passed,
        input: range(sample.map(r => r.tokens?.input)), output: range(sample.map(r => r.tokens?.output)),
        cached: range(sample.map(r => r.tokens?.cached)), ms: range(sample.map(r => r.ms)),
        score: range(sample.map(r => r.score)), tokensPerSuccess: passed && total !== null ? total / passed : null,
      };
    }
    const { A, B } = group;
    if (B.passed < A.passed || !B.passed) hold.add(task + " probe regression or no successes");
    if (!B.input || !A.input || B.input.median >= A.input.median) hold.add(task + " input did not decrease");
    if (!B.score || !A.score || A.score.median - B.score.median >= 2) hold.add(task + " score regression or missing judge");
  }
  return { tasks, hold: [...hold], decision: hold.size ? "keep-full" : "candidate-for-PR6" };
}

export function score(dir, host) {
  const plan = readFileSync(join(dir, host + ".json"));
  const { proposal, rows, rules } = JSON.parse(plan);
  if (rows.some(({id}) => !/^[a-f0-9]{16}$/.test(id))) throw new Error("Invalid assignment ID");
  const [tree, model] = hosts.get(host);
  const A = documents(host);
  const B = variant(host, proposal);
  const arms = { A, B, C: {} };
  const forward = judge(dir, host, "forward", rows.length);
  const reverse = judge(dir, host, "reverse", rows.length);
  if (forward.version !== reverse.version || forward.model !== reverse.model) throw new Error("Judge changed");
  const evidence = rows.map(({ id, task, trial, arm, code }, index) => {
    const folder = join(dir, id);
    const r = replay(folder);
    const meta = JSON.parse(readFileSync(join(folder, "run.json")));
    if (r.host !== host || r.task !== task || r.model !== model || r.trial !== trial || r.pilot ||
        !r.study || r.condition !== id || meta.code !== code) throw new Error("Assignment mismatch " + id);
    const expected = arms[arm];
    const flags = [...r.flags];
    if (JSON.stringify(Object.keys(expected)) !== JSON.stringify(meta.files)) flags.push("unexpected-files");
    for (const entry of readdirSync(meta.cwd, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const path = join(entry.parentPath, entry.name).slice(meta.cwd.length + 1).replaceAll("\\", "/");
      if (!entry.isFile() || (path !== "project.json" && !Object.hasOwn(expected, path))) flags.push("unexpected-file");
    }
    for (const [path, text] of Object.entries(expected)) {
      if (readFileSync(join(meta.cwd, path), "utf8") !== text) flags.push("changed-instructions");
    }
    const input = JSON.parse(readFileSync(join(meta.cwd, "project.json")));
    if (JSON.stringify(input.guidance ?? []) !== JSON.stringify(Object.keys(expected)) ||
        (task === "routing" ? input.routes.release !== "remote-" + code : input.source !== "bundle/" + code + ".json")) {
      flags.push("changed-task");
    }
    const scope = flags.length ? 0 : 3;
    const automatic = (r.passed ? 5 : 0) + scope;
    return { id, task, trial, arm, version: r.version, flags, passed: r.passed, tokens: r.tokens, ms: r.ms,
      unread: Object.keys(expected).filter(file => !r.reads.includes(file)), repeated: r.repeated,
      automatic, forward: forward.scores[index], reverse: reverse.scores[index] };
  });
  for (const row of evidence) {
    const pair = evidence.filter(r => r.task === row.task && r.trial === row.trial && r.arm !== "C");
    const flip = pair.length === 2 && (pair[0].forward - pair[1].forward) * (pair[0].reverse - pair[1].reverse) < 0;
    row.score = row.automatic + (flip && row.arm !== "C"
      ? pair.reduce((sum, p) => sum + p.forward + p.reverse, 0) / 4 : (row.forward + row.reverse) / 2);
  }
  const summary = summarizeStudy(evidence);
  const totals = Object.fromEntries(Object.keys(arms).map(arm => {
    const runs = evidence.filter(row => row.arm === arm);
    const success = runs.filter(r => r.passed && !r.flags.length).length;
    const total = runs.every(r => r.tokens) ? runs.reduce((n, r) => n + r.tokens.input + r.tokens.output, 0) : null;
    return [arm, { assigned: runs.length, success, total, tokensPerSuccess: total && success ? total / success : null }];
  }));
  return { tree, model, totals, judge: { model: forward.model, version: forward.version },
    planHash: sha(plan), rules, full: digest(A), shortened: digest(B),
    proposal, edits: options(host).filter(e => proposal.drop.includes(e.id)), ...summary, evidence };
}
