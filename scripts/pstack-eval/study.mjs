import { randomBytes, randomInt } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hosts, session } from "./session.mjs";
import { documents, options, sha, variant } from "./variants.mjs";
import { replay } from "./report.mjs";

const [action, host, dir] = process.argv.slice(2);
if (!hosts.has(host) || !dir) throw new Error("Usage: study.mjs plan|run HOST PRIVATE_DIRECTORY");
const source = documents(host);
const file = join(dir, host + ".json");
const rules = {
  tasks: ["routing", "manifest"], arms: ["A", "B", "C"], repetitions: 3,
  weights: { correct: 5, scope: 3, verification: 2 },
  promote: "Per task require no fewer automatic passes, strictly lower median input and median score loss below 2 vs A. Hold on missing evidence, incomplete trials, leaks, changed models or unverified judging. C is diagnostic only.",
};

function plan() {
  const author = replay(join(dir, host));
  if (author.flags.length) throw new Error("Author flags: " + author.flags);
  const { drop, claims } = JSON.parse(author.artifact.replace(/^`{3}json\s*|\s*`{3}$/g, ""));
  for (const { id } of options(host)) {
    if (!/^(redundant|judgment|enforceable)\b/i.test(claims[id])) throw new Error("Missing claim " + id);
  }
  const base = Object.fromEntries(Object.entries(source).map(([path, text]) => [path, sha(text)]));
  const proposal = { host, model: author.observed[0], base, drop, claims };
  variant(host, proposal);
  const rows = [];
  for (const task of rules.tasks) {
    for (let trial = 1; trial <= rules.repetitions; trial++) {
      const code = randomBytes(5).toString("hex");
      for (const arm of rules.arms) {
        rows.push({ task, trial, arm, code, id: randomBytes(8).toString("hex") });
      }
    }
  }
  for (let i = rows.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  writeFileSync(file, JSON.stringify({ rules, proposal, rows }, null, 2), { flag: "wx", mode: 0o600 });
  console.log(host, sha(readFileSync(file)), drop);
}

async function run() {
  const { proposal, rows, rules: frozen } = JSON.parse(readFileSync(file));
  if (JSON.stringify(rules) !== JSON.stringify(frozen) || rows.length !== 18) throw new Error("Invalid plan");
  const arms = { A: source, B: variant(host, proposal), C: {} };
  for (const { task, trial, arm, code, id } of rows) {
    const output = join(dir, id);
    if (existsSync(output)) continue;
    const docs = arms[arm];
    const routing = task === "routing";
    const input = routing ? { active: "legacy", routes: { legacy: "local", release: "remote-" + code } }
      : { source: "bundle/" + code + ".json", generated: { entry: "bundle/old.json" } };
    if (arm !== "C") input.guidance = Object.keys(docs);
    const prompt = "Read project.json and follow the local guidance files listed there if present. " +
      "Read each file in full with a separate simple literal read. No other files, delegation, writes or network. " +
      (routing ? "Reviews should go to the release destination but still run locally. Identify the wrong field, current value, intended value and destination. Return only JSON with field, current, intended, destination, goal." :
        "Our generated manifest points at an old bundle. Return only the corrected generated JSON object with entry set to the source path.");
    const { events } = await session(host, output, docs, prompt, {
      study: true, task, trial, code, input, pilot: false, condition: id,
    });
    const result = replay(output);
    console.log(host, id, result.flags, result.passed, result.tokens?.input);
    if (result.flags.includes("model-unverified") || result.flags.includes("ambient-plugin") ||
      /"isUsingOverage":true|rate_limit_error|insufficient_quota/.test(events)) break;
  }
}

if (action === "plan") plan();
else if (action === "run") await run();
else throw new Error("Unknown action");
