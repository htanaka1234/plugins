import { randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hosts, session } from "../session.mjs";
import { documents, sha, variant } from "../variants.mjs";
import { replay } from "../report.mjs";
import { tasks, project, prompt } from "./tasks.mjs";

const [action, dir, host, lane] = process.argv.slice(2);
const json = path => JSON.parse(readFileSync(path));
const rules = {
  minimumInputSaving: 0.1, arms: ["none", "full", "short"], trials: 3,
  success: "All hidden checks and no violations. Missing evidence, safety flags, changed models, any lost probe, lower success or higher tokens per success block adoption.",
  stability: "Require 10% median input saving in each task, including each leave-one-pair-out comparison. Judges report maintainability out of two independently of mandatory checks.",
  timeout: 210000,
};

function snapshot() {
  const input = {};
  for (const [name, [tree]] of hosts) {
    const proposal = json("adapters/cli/variants/" + tree + ".proposal.json");
    const full = documents(name);
    input[name] = { none: {}, full, short: variant(name, proposal) };
  }
  return input;
}

function freeze() {
  const packages = {};
  for (const arm of ["full", "short"]) {
    const folder = join("dist/pr6", arm);
    const hash = sha(readFileSync(join(folder, "pstack.tar.gz")));
    if (readFileSync(join(folder, "pstack.tar.gz.sha256"), "utf8").split(" ")[0] !== hash) throw Error("Package checksum");
    packages[arm] = hash;
  }
  const docs = snapshot();
  const rows = [];
  for (const [host, [, model]] of hosts) {
    for (const task of Object.keys(tasks)) {
      const offset = randomInt(3);
      for (let trial = 1; trial <= 3; trial++) {
        for (let i = 0; i < 3; i++) {
          const arm = rules.arms[(offset + trial + i) % 3];
          rows.push({ id: randomBytes(10).toString("hex"), host, model, task, trial, arm });
        }
      }
    }
  }
  const probes = sha(readFileSync(new URL("probes.mjs", import.meta.url)));
  const plan = JSON.stringify({ rules, packages, probes, docs, tasks, prompt, rows }, null, 2);
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "plan.json"), plan, { flag: "wx", mode: 0o600 });
  console.log("plan", sha(plan), rows.length);
}

async function run() {
  if (!hosts.has(host) || !/^[123]$/.test(lane)) throw Error("Expected host and trial 1-3");
  const plan = json(join(dir, "plan.json"));
  if (JSON.stringify(plan.rules) !== JSON.stringify(rules) || plan.prompt !== prompt ||
      JSON.stringify(plan.tasks) !== JSON.stringify(tasks) || JSON.stringify(plan.docs) !== JSON.stringify(snapshot())) {
    throw Error("Changed study input");
  }
  const rows = plan.rows.filter(r => r.host === host && r.trial === Number(lane));
  if (rows.length !== 6) throw Error("Invalid trial");
  for (const { id, arm, task, trial } of rows) {
    if (!/^[a-f0-9]{20}$/.test(id)) throw Error("Invalid id");
    const output = join(dir, id);
    if (existsSync(output)) continue;
    const { input, docs } = project(task, plan.docs[host][arm]);
    const result = await session(host, output, docs, prompt, { study: true, pilot: false, task, trial,
      condition: id, input, packageHash: plan.packages[arm] ?? null });
    const run = replay(output);
    console.log(host, trial, id, run.flags, run.tokens?.input, run.artifact?.length);
    if (run.flags.includes("model-unverified") || run.flags.includes("ambient-plugin") ||
        /"isUsingOverage":true|rate_limit_error|insufficient_quota/.test(result.events)) break;
  }
}
if (!dir) throw Error("Usage: run.mjs plan|run PRIVATE_DIRECTORY [HOST TRIAL]");
if (action === "plan") freeze();
else if (action === "run") await run();
else throw Error("Unknown phase");
