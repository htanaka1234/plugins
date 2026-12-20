import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { grade } from "./grade.mjs";

export function replay(dir) {
  const meta = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
  const path = join(dir, "events.jsonl");
  return grade(meta, existsSync(path) ? readFileSync(path, "utf8") : "");
}

export function summarize(runs) {
  const groups = new Map();
  const seen = new Set();
  for (const run of runs) {
    const { host, task, model, version, effort, digest, pilot, condition, trial } = run;
    const key = JSON.stringify({ host, task, model, version, effort, digest, pilot, condition });
    const id = key + "/" + trial;
    if (seen.has(id)) throw new Error("Duplicate trial");
    seen.add(id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  return Array.from(groups, ([key, rows]) => {
    const verified = rows.filter(r => !r.flags.length);
    const success = rows.filter(r => r.success).length;
    const totals = rows.every(r => r.tokens) ? {
      input: rows.reduce((sum, r) => sum + r.tokens.input, 0),
      output: rows.reduce((sum, r) => sum + r.tokens.output, 0),
      cached: rows.reduce((sum, r) => sum + r.tokens.cached, 0),
    } : null;
    return { ...JSON.parse(key), assigned: rows.length, verified: verified.length, success,
      rate: success / rows.length, verifiedRate: verified.length ? success / verified.length : null,
      totals, tokensPerSuccess: success && totals ? (totals.input + totals.output) / success : null };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runs = process.argv.slice(2).map(replay);
  if (!runs.length) throw new Error("Usage: node report.mjs <directory> ...");
  console.log(JSON.stringify({ runs, summary: summarize(runs) }, null, 2));
  if (runs.some(r => !r.success)) process.exitCode = 1;
}
