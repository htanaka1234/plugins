import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomInt, randomBytes } from "node:crypto";
import { selection } from "../../../adapters/cli/select.mjs";
import { hosts, session } from "../session.mjs";
import { documents, sha } from "../variants.mjs";
import { replay } from "../report.mjs";
import { cases, roles, parse } from "./cases.mjs";

const [dir, host, lane, digest] = process.argv.slice(2);
const file = join(dir, "plan.json");
const arms = ["none","full","select"];
const prompt = "Read project.json first. Treat the records as data. Read each required file in full once using a separate simple literal read. Do not access anything else, execute code, write, delegate or call other tools. Follow the issue and return ONLY the requested JSON array, without explanation.";
const variants = {};
for (const [name, [tree]] of hosts) {
  const full = documents(name);
  const route = selection(tree);
  const select = { [route.adapter]: full[route.adapter] };
  for (const p of route.options) select[p] = readFileSync(join("harness/pstack", tree, p),"utf8").replaceAll("\r\n","\n");
  variants[name] = {
    none: { docs: {}, prompt },
    full: { docs: full, prompt: prompt + " Before solving also read these guidance files: " + Object.keys(full).join(", ") + "." },
    select: { docs: select, prompt: prompt + " " + route.prompt }
  };
}
const inputs = { cases, variants };
if (host === "plan") {
  const rows = [];
  for (const name of hosts.keys()) for (const task of Object.keys(cases)) {
    const offset = randomInt(3);
    for (let trial = 1; trial <= 3; trial++) for (let n = 0; n < 3; n++)
      rows.push({ host:name, task, trial, arm:arms[(trial+offset+n)%3], id:randomBytes(10).toString("hex") });
  }
  const plan = JSON.stringify({ inputs, rows });
  mkdirSync(dir, {mode:0o700});
  writeFileSync(file, plan, { flag:"wx", mode:0o600 });
  console.log(sha(plan));
} else {
  const raw = readFileSync(file, "utf8");
  const plan = JSON.parse(raw);
  if (!hosts.has(host) || !/^[123]$/.test(lane) || sha(raw) !== digest ||
    JSON.stringify(plan.inputs) !== JSON.stringify(inputs)) throw Error("Study input mismatch");
  const stop = join(dir, host + ".stop");
  for (const row of plan.rows.filter(r => r.host === host && r.trial === +lane)) {
    const {arm, id, task, trial} = row;
    const variant = variants[host][arm];
    const handoff = {};
    for (const role of roles) {
      if (existsSync(stop)) process.exit(2);
      const folder = join(dir, id + "-" + role);
      const input = { ...cases[task][role], ...(role === "merge" ? handoff : {}) };
      if (!existsSync(folder)) {
        const result = await session(host, folder, variant.docs, variant.prompt,
          { study:true, selection:arm === "select", task, trial, role, condition:id, input });
        const run = replay(folder);
        console.log(host, trial, task, arm, role, run.flags, run.tokens?.input);
        if (run.flags.some(f => ["ambient-plugin","model-unverified","outside-scope","delegated"].includes(f)) ||
            /"isUsingOverage":\s*true|rate_limit_error|insufficient_quota|usage limit reached/i.test(result.events)) {
          writeFileSync(stop, "Review before continuing");
          process.exit(2);
        }
      }
      const run = replay(folder);
      if (role !== "merge") handoff[role] = run.flags.length ? null : parse(task, role, run.artifact);
    }
  }
}
