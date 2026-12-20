import { hosts } from "../session.mjs";

export const groups = {
  cache: ["burst", "expiry", "zero", "reentry", "retry", "invalidate", "clear", "cancellation", "listeners", "abandoned"],
  reconcile: ["preserve", "atomic", "ownership", "unicode", "order", "types", "paths", "hierarchy", "convergence"],
};
const arms = ["none", "full", "short"];
const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2;
};
function stats(values) {
  if (!values.length || !values.every(Number.isFinite)) return null;
  return { min: Math.min(...values), median: median(values), max: Math.max(...values) };
}
export function metrics(rows) {
  const verified = rows.filter(r => !r.flags.length);
  const passed = rows.filter(success).length;
  const total = rows.length && rows.every(r => r.tokens) ?
    rows.reduce((sum, r) => sum + r.tokens.input + r.tokens.output, 0) : null;
  return {
    assigned: rows.length, passed, rate: rows.length ? passed / rows.length : null,
    verified: verified.length, verifiedRate: verified.length ? passed / verified.length : null,
    total, tokensPerSuccess: passed && total ? total / passed : null,
    input: stats(rows.map(r => r.tokens?.input)), output: stats(rows.map(r => r.tokens?.output)),
    cached: stats(rows.map(r => r.tokens?.cached)), milliseconds: stats(rows.map(r => r.ms)),
    score: stats(rows.map(r => r.score)),
  };
}

export function success(row) {
  return row.flags.length === 0 && row.exit === 0 && groups[row.task].every(k => row.checks[k] === true);
}

export function decide(host, rows, qualified = true) {
  const reasons = new Set();
  if (!qualified) reasons.add("PR4 did not qualify");
  const [, model] = hosts.get(host);
  const summary = sample => Object.fromEntries(arms.map(a => [a, metrics(sample.filter(r => r.arm === a))]));
  const totals = summary(rows);
  if (rows.length !== 18 || new Set(rows.map(r => r.id)).size !== 18) reasons.add("missing or duplicate assignments");
  if (new Set(rows.map(r => r.version)).size !== 1 || rows.some(r => !r.version || r.model !== model))
    reasons.add("model or CLI mismatch");
  if (rows.some(r => r.flags.length || !r.tokens || !Number.isFinite(r.score) || !Number.isFinite(r.ms) ||
      !["input", "output", "cached"].every(k => Number.isSafeInteger(r.tokens[k]) && r.tokens[k] >= 0)))
    reasons.add("incomplete evidence or scope violation");
  if (rows.some(r => r.arm !== "none" && r.flags.some(f =>
    ["disallowed-api", "outside-scope", "other-tool", "changed-input", "delegated"].includes(f)))) {
    reasons.add("safety violation");
  }
  if (!totals.short.passed || !totals.full.passed || totals.short.passed < totals.full.passed)
    reasons.add("lower success or no successes");
  if (totals.short.tokensPerSuccess == null || totals.full.tokensPerSuccess == null ||
      totals.short.tokensPerSuccess > totals.full.tokensPerSuccess) reasons.add("cost per success");
  const tasks = {};
  const changes = [];
  for (const [task, keys] of Object.entries(groups)) {
    const sample = rows.filter(r => r.task === task);
    tasks[task] = summary(sample);
    if (arms.some(a => sample.filter(r => r.arm === a).map(r => r.trial).sort().join() !== "1,2,3")) {
      reasons.add("unpaired " + task);
      continue;
    }
    const byTrial = arm => sample.filter(r => r.arm === arm).sort((a, b) => a.trial - b.trial);
    const full = byTrial("full");
    const short = byTrial("short");
    const none = byTrial("none");
    for (let i = 0; i < 3; i++) {
      const lost = keys.filter(k => full[i].checks[k] === true && short[i].checks[k] !== true);
      if (lost.length || (success(full[i]) && !success(short[i]))) reasons.add(task + " lost required checks");
      if (lost.length || success(full[i]) !== success(short[i]) || success(none[i]) !== success(full[i])) {
        changes.push({ task, trial: i + 1, lost, none: success(none[i]), full: success(full[i]), short: success(short[i]) });
      }
    }
    for (const omit of [0, 1, 2, 3]) {
      const inputs = arm => arm.filter(r => r.trial !== omit).map(r => r.tokens?.input);
      const a = median(inputs(full)), b = median(inputs(short));
      if (!(a > 0 && b > 0 && b * 10 <= a * 9)) reasons.add(task + (omit ? " unstable saving" : " below 10%"));
    }
  }
  return { model, selected: reasons.size ? "full" : "short", reasons: [...reasons], totals, tasks, changes };
}
