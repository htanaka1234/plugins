// Post hoc sensitivity analysis only. Never dispatch a discarded result or change primary scoring.
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { sha } from "../variants.mjs";
import { replay } from "../report.mjs";
import { arms, clean, read } from "./trial.mjs";
import { runTests } from "./test.mjs";

const [dir,file,output]=process.argv.slice(2);
const report=read(file);
const plan=join(dir,"plan.json");
assert.equal(sha(readFileSync(plan)),report.planHash);
const {inputs}=read(plan);
const attempts=[];
for(const row of report.trials){
  if(row.interrupted) continue;
  const folder=join(dir,row.id,"final");
  const run=replay(folder);
  assert.equal(sha(run.artifact??""),row.calls.at(-1).answerHash);
  if(!run.flags.includes("read-failed") || run.flags.some(f=>!["read-failed","other-tool"].includes(f)))continue;
  const events=readFileSync(join(folder,"events.jsonl"),"utf8").trim().split(/\r?\n/).map(l=>JSON.parse(l));
  const errors=events.map(e=>e.step_update).filter(s=>s?.state==="ERROR");
  const missingModule=errors.some(s=>s.tool_name==="read_file"&&
    /[\\/]solve\.mjs$/.test(s.tool_info?.parameters?.Path)&&s.tool_info.error?.message==="file does not exist");
  if(!missingModule)continue;
  const code=clean(run.artifact);
  if(!code||code==="KEEP")continue;
  const result=runTests(code,inputs.tests[row.task]);
  attempts.push({id:row.id,host:row.host,arm:row.arm,trial:row.trial,task:row.task,flags:run.flags,
    sourceHash:result.sourceHash,passed:result.checks.filter(Boolean).length,checks:result.checks.length,success:result.pass});
}
const counts=Object.fromEntries(arms.map(arm=>{
  const rows=report.trials.filter(r=>r.arm===arm);
  const accepted=rows.filter(r=>r.finalPass).length;
  const extra=attempts.filter(t=>t.arm===arm&&t.success).length;
  return [arm,{assigned:rows.length,accepted,extra,includingDiscarded:accepted+extra}];
}));
writeFileSync(output,JSON.stringify({planHash:report.planHash,counts,attempts},null,2)+"\n");
console.log(counts);
