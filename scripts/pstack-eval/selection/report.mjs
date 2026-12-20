import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { replay } from "../report.mjs";
import { hosts } from "../session.mjs";
import { sha } from "../variants.mjs";
import { cases, roles, parse, correct } from "./cases.mjs";

const arms = ["none","full","select"];
const sum = xs => xs.every(Number.isFinite) ? xs.reduce((a,b) => a+b, 0) : null;
const median = xs => {
  if (!xs.length || !xs.every(Number.isFinite)) return null;
  const sorted = xs.toSorted((a,b) => a-b);
  return (sorted[Math.floor(xs.length/2)] + sorted[Math.floor((xs.length-1)/2)]) / 2;
};
const read = file => JSON.parse(readFileSync(file, "utf8"));

export function review(dir, row, variant) {
  const {host, id, task, trial, arm} = row;
  const agents = {};
  const handoff = {};
  for (const role of roles) {
    const folder = join(dir, id + "-" + role);
    const a = replay(folder);
    const {cwd,files} = read(join(folder, "run.json"));
    assert.deepEqual(files, Object.keys(variant.docs));
    assert.equal(a.host, host);
    assert.equal(a.model, hosts.get(host)[1]);
    assert.equal(a.task, task);
    assert.equal(a.condition, id);
    assert.equal(a.trial, trial);
    assert.equal(a.role, role);
    assert.equal(a.selection, arm === "select");
    assert.ok(a.study && a.effort === "high");
    const project = { ...cases[task][role], ...(role === "merge" ? handoff : {}) };
    const expected = { ...variant.docs, "project.json": JSON.stringify(project) };
    const paths = readdirSync(cwd,{recursive:true,withFileTypes:true}).filter(f => !f.isDirectory());
    assert.equal(paths.length,Object.keys(expected).length);
    assert.ok(paths.every(f => f.isFile()));
    for (const [p,data] of Object.entries(expected)) assert.ok(readFileSync(join(cwd,p),"utf8") === data, "Input changed: " + id);
    const value = parse(task, role, a.artifact);
    if (role !== "merge") handoff[role] = a.flags.length ? null : value;
    const skill = a.reads.find(p => p.startsWith("skills/principle-"))?.split("/")[1] ?? null;
    const passed = correct(task, role, value);
    agents[role] = { version:a.version, flags:a.flags, reads:a.reads, repeated:a.repeated, skill,
      answerHash:sha(a.artifact ?? ""), inputHash:sha(expected["project.json"]), ms:a.ms, tokens:a.tokens,
      correct:passed, success:!a.flags.length && passed };
  }
  const team = Object.values(agents);
  const totals = Object.fromEntries(["input","output","cached"].map(k => [k,sum(team.map(a=>a.tokens?.[k]))]));
  return { ...row, agents, ...totals, ms:sum(team.map(a=>a.ms)), success:team.every(a=>a.success) };
}

function stats(rows) {
  const agents = rows.flatMap(r=>Object.values(r.agents));
  const total = sum(rows.flatMap(r=>[r.input,r.output]));
  const passed = rows.filter(r=>r.success).length;
  const verified = rows.filter(r=>Object.values(r.agents).every(a=>!a.flags.length)).length;
  return { assigned:rows.length, passed, verified, total, tokensPerSuccess:passed && total ? total/passed : null,
    selected:agents.filter(a=>a.skill).length, calls:agents.length,
    ...Object.fromEntries(["input","output","cached","ms"].map(k=>[k,median(rows.map(r=>r[k]))])) };
}

export function decide(rows) {
  const reasons = new Set();
  const summarize = items => Object.fromEntries(arms.map(arm=>[arm,stats(items.filter(r=>r.arm===arm))]));
  const totals = summarize(rows);
  const tasks = {};
  if (rows.length !== 18 || new Set(rows.map(r=>r.id)).size !== 18) reasons.add("missing assignments");
  if (new Set(rows.flatMap(r=>Object.values(r.agents).map(a=>a.version))).size !== 1) reasons.add("CLI changed");
  if (Object.values(totals).some(t=>t.verified !== 6 || !t.total)) reasons.add("incomplete evidence or invalid action");
  if (!totals.full.passed || !totals.select.passed || totals.select.tokensPerSuccess > totals.full.tokensPerSuccess)
    reasons.add("cost per success or zero successes");
  for (const task of Object.keys(cases)) {
    const sample = rows.filter(r=>r.task===task);
    tasks[task] = summarize(sample);
    const byArm = arm => sample.filter(r=>r.arm===arm).sort((a,b)=>a.trial-b.trial);
    if (!arms.every(a=>byArm(a).map(r=>r.trial).join() === "1,2,3")) {
      reasons.add("unpaired " + task);
      continue;
    }
    const full = byArm("full"), select = byArm("select");
    for (let i=0;i<3;i++) {
      if (roles.some(k=>full[i].agents[k].success && !select[i].agents[k].success)) reasons.add(task + " regression");
    }
    for (const omit of [0,1,2,3]) {
      const input = a=>median(a.filter(r=>r.trial!==omit).map(r=>r.input));
      const a = input(full), b = input(select);
      if (!(a>0 && b>0 && 10*b<=9*a)) reasons.add(task + (omit ? " unstable saving" : " below 10%"));
    }
  }
  return { totals, tasks, reasons:[...reasons], eligible:!reasons.size };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, digest, output] = process.argv.slice(2);
  const file = join(dir,"plan.json");
  assert.equal(sha(readFileSync(file)),digest);
  const {inputs,rows} = read(file);
  assert.deepEqual(inputs.cases,cases);
  assert.equal(rows.length,54);
  assert.equal(new Set(rows.map(r=>r.id)).size,54);
  const reports = {};
  for (const [host,[,model]] of hosts) {
    const trials = rows.filter(r=>r.host===host).map(row=>review(dir,row,inputs.variants[host][row.arm]));
    const result = decide(trials);
    reports[host] = { model, ...result, trials };
    console.log(host,result.reasons);
    for (const [arm,t] of Object.entries(result.totals)) console.log(arm,t.passed,t.input,t.tokensPerSuccess,t.selected);
  }
  writeFileSync(output, JSON.stringify({planHash:digest,reports},null,2)+"\n");
}
