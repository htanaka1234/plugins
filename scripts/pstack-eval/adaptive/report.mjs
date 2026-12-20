import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readHandoff } from "../../../adapters/codex/runtime/handoff.mjs";
import { read } from "../autonomy/trial.mjs";
import { usage } from "../runtime/invoke.mjs";
import { sha } from "../variants.mjs";

const sum=(items,fn)=>items.reduce((n,v)=>n+fn(v),0);
function summarize(trials) {
  const calls=trials.flatMap(r=>r.calls);
  const rounds=trials.flatMap(r=>r.rounds);
  const passed=trials.filter(t=>t.success).length;
  const missing=calls.filter(c=>!c.tokens).length;
  const tokens=field=>missing?null:sum(calls,c=>c.tokens[field]);
  const input=tokens("input"), output=tokens("output");
  const total=missing?null:input+output;
  return {assigned:trials.length,passed,after:[0,1,2,3].map(i=>trials.filter(t=>t.checks.slice(0,i+1).some(c=>c.pass)).length),
    multi:trials.filter(t=>t.calls.some(c=>c.role==="peer2")).length,
    third:trials.filter(t=>t.calls.some(c=>c.role==="peer3")).length,
    calls:calls.length,failures:calls.filter(c=>c.status!=="complete").length,missing,
    triggers:Object.fromEntries(["off","always","long","retest"].map(k=>[k,rounds.filter(r=>r.trigger===k).length])),
    selected:rounds.filter(r=>r.included[0]!=="full").length,
    split:calls.filter(c=>c.parts>1).length,bytes:sum(rounds,r=>r.bytes),sent:sum(rounds,r=>r.selectedBytes),
    input,output,total,tokensPerSuccess:passed&&!missing?Math.round(total/passed):null};
}

export function report(root,{inputs,rows},planHash,file) {
  assert.equal(rows.length,27);
  assert.equal(new Set(rows.map(r=>[r.task,r.lead,r.arm].join("/"))).size,27);
  const attempts=readdirSync(join(root,"attempts")).map(f=>read(join(root,"attempts",f)));
  assert.ok(attempts.length<=189);
  const trials=rows.map(row=>{
    const trial=read(join(root,row.id,"result.json"));
    assert.ok(trial.calls.length<=7);
    for(const c of trial.calls){
      const dir=join(root,row.id,c.role);
      const raw=read(join(dir,"stdout.json"));
      const saved=read(join(dir,"call.json"));
      assert.equal(raw.actualProvider,c.provider);
      assert.equal(raw.status,c.status);
      assert.equal(raw.actualModel,c.observed);
      assert.deepEqual(raw.scope,[]);
      assert.equal(raw.changedFiles?.length??0,0);
      if(c.provider==="agy")assert.equal(raw.permission,"agy-container");
      if(c.status==="complete"){
        assert.equal(c.model,c.observed);
        assert.equal(sha(read(saved.receipt).response),c.responseHash);
        if(row.arm!=="old"&&c.role.startsWith("peer")){
          assert.equal(raw.handoff.version,2);
          assert.equal(raw.handoff.chunks.length,1);
          assert.equal(sha(readHandoff(raw.handoff)),c.responseHash);
        }else assert.equal(sha(raw.response),c.responseHash);
        const stats=c.provider==="codex"?readFileSync(raw.artifacts.events,"utf8").trim().split(/\r?\n/)
          .filter(Boolean).map(s=>JSON.parse(s)).find(e=>e.type==="turn.completed")?.usage:raw.usage;
        assert.deepEqual(usage(c.provider,stats),c.tokens);
      }
    }
    return trial;
  });
  const expected=trials.flatMap(t=>t.calls.map(c=>t.id+"/"+c.role)).sort();
  assert.deepEqual(attempts.map(c=>c.id+"/"+c.role).sort(),expected);
  const arms=items=>Object.fromEntries(["old","always","conditional"].map(arm=>[arm,summarize(items.filter(t=>t.arm===arm))]));
  const by=k=>Object.fromEntries([...new Set(rows.map(r=>r[k]))].map(v=>[v,arms(trials.filter(t=>t[k]===v))]));
  const totals=arms(trials);
  const failed=new Set(trials.filter(t=>!t.success).map(t=>t.lead+"/"+t.task));
  const matched=arms(trials.filter(t=>!failed.has(t.lead+"/"+t.task)));
  writeFileSync(file,JSON.stringify({planHash,versions:inputs.versions,image:inputs.image,attempts:attempts.length,
    totals,matched,byLead:by("lead"),byTask:by("task"),trials},null,2)+"\n");
  console.log(JSON.stringify(totals));
}
