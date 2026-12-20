import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { hosts } from "../session.mjs";
import { sha } from "../variants.mjs";
import { replay } from "../report.mjs";
import { assignments, compareTrees, extract, read } from "./evidence.mjs";
import { decide, groups, success } from "./decision.mjs";

const [dir, digest, output] = process.argv.slice(2);
if (!dir || !digest || !output) throw Error("Usage: finalize.mjs PRIVATE_DIRECTORY PLAN_DIGEST OUTPUT_DIRECTORY");
const plan = read(join(dir, "plan.json"));
const source = "dist/pr6";

function verify(folder, expected) {
  const archive = join(folder, "pstack.tar.gz");
  assert.equal(sha(readFileSync(archive)), expected);
  assert.equal(readFileSync(archive + ".sha256", "utf8"), expected + "  pstack.tar.gz\n");
  const temp = mkdtempSync(join(tmpdir(), "pstack-delivery-"));
  try {
    execFileSync("tar", ["-xzf", archive, "-C", temp]);
    const manifest = read(join(temp, "manifest.json"));
    const files = {};
    for (const entry of readdirSync(temp, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      assert.ok(entry.isFile());
      const path = join(entry.parentPath, entry.name);
      const name = relative(temp, path).split(sep).join("/");
      if (name !== "manifest.json") files[name] = sha(readFileSync(path));
    }
    assert.deepEqual(files, manifest.files);
    return manifest;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function judge(host, order, rows) {
  const folder = join(dir, host + "-" + order);
  if (!existsSync(join(folder, "events.jsonl"))) return null;
  const result = replay(folder);
  const vendor = host === "codex" ? "claude" : "codex";
  const ids = rows.map(r => r.id).sort();
  if (order === "reverse") ids.reverse();
  if (result.host !== vendor || result.observed[0] !== hosts.get(vendor)[1] ||
      result.flags.length || result.orderHash !== sha(ids.join())) return null;
  const { cwd, files } = read(join(folder, "run.json"));
  assert.deepEqual(files, ["part0.json", "part1.json", "part2.json"]);
  const entries = files.flatMap(file => read(join(cwd, file)));
  assert.equal(entries.length, ids.length);
  for (const [i, id] of ids.entries()) {
    const row = rows.find(r => r.id === id);
    const { code, flags } = extract(dir, row);
    const entry = entries[i];
    assert.ok(entry.index === i + 1 && entry.task === row.task && entry.code === (flags.length ? null : code),
      "Judge input differs from anonymized assignment " + id);
  }
  let scores;
  try { scores = JSON.parse(result.artifact.trim().replace(/^`{3}json\s*|\s*`{3}$/g, "")); } catch { return null; }
  if (!Array.isArray(scores) || scores.length !== 18 || scores.some(n => ![0, 1, 2].includes(n))) return null;
  return { model: result.model, version: result.version, scores: Object.fromEntries(ids.map((id, i) => [id, scores[i]])) };
}

function review(host) {
  const rows = assignments(dir, host, digest);
  const forward = judge(host, "forward", rows);
  const reverse = judge(host, "reverse", rows);
  const verified = forward && reverse && forward.version === reverse.version;
  const runs = rows.map(row => {
    const { code, ...result } = extract(dir, row);
    const checks = read(join(dir, row.id, "checks.json"));
    assert.equal(result.sourceHash, checks.sourceHash);
    if (checks.exit === 0 && !checks.invalidOutput) {
      assert.deepEqual(Object.keys(checks.checks).sort(), [...groups[row.task]].sort());
      assert.ok(Object.values(checks.checks).every(v => typeof v === "boolean"));
    }
    const points = groups[row.task].filter(k => checks.checks[k] === true).length;
    const automatic = 5 * points / groups[row.task].length + (result.flags.length ? 0 : 3);
    return { ...result, checks: checks.checks, exit: checks.exit ?? null, image: checks.image, automatic,
      forward: forward?.scores[row.id] ?? null, reverse: reverse?.scores[row.id] ?? null };
  });
  for (const run of runs) {
    const pair = runs.filter(r => r.arm !== "none" && r.task === run.task && r.trial === run.trial);
    const [a, b] = pair;
    const flipped = run.arm !== "none" && (a.forward - b.forward) * (a.reverse - b.reverse) < 0;
    run.score = verified ? run.automatic + (flipped ? (a.forward + b.forward + a.reverse + b.reverse) / 4 :
      (run.forward + run.reverse) / 2) : null;
    run.success = success(run);
  }
  assert.equal(new Set(runs.map(r => r.image)).size, 1);
  const proposal = read("adapters/cli/variants/" + hosts.get(host)[0] + ".proposal.json");
  return { ...decide(host, runs, proposal.decision === "candidate-for-PR6"),
    judge: verified ? forward.model : null, judgeVersion: verified ? forward.version : null, runs };
}

const full = verify(join(source, "full"), plan.packages.full);
const short = verify(join(source, "short"), plan.packages.short);
compareTrees(full, short, [...hosts.keys()]);
const reports = Object.fromEntries([...hosts.keys()].map(host => [host, review(host)]));
const selected = Object.keys(reports).filter(host => reports[host].selected === "short");
const folder = join(source, "release");
const build = JSON.parse(execFileSync(process.execPath, ["scripts/package-pstack.mjs", folder,
  ...(full.preview ? ["--preview"] : []), ...(selected.length ? ["--study=" + selected.join(",")] : [])], { encoding: "utf8" }));
compareTrees(full, verify(folder, build.sha256), selected);
if (!selected.length) assert.equal(build.sha256, plan.packages.full);
mkdirSync(output, { recursive: true });
const report = { commit: full.commit, planHash: digest, packages: plan.packages, probes: plan.probes,
  payloadHash: sha(JSON.stringify(Object.entries(full.files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))),
  rules: plan.rules, release: build, reports };
writeFileSync(join(output, "decision.json"), JSON.stringify(report, null, 2) + "\n");
for (const [host, r] of Object.entries(reports)) {
  console.log(host, r.selected, r.reasons, r.judge);
  for (const [arm, t] of Object.entries(r.totals)) console.log(arm, t.passed, t.total, t.tokensPerSuccess);
}
