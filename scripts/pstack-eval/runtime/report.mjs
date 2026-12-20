import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readHandoff } from "../../../adapters/codex/runtime/handoff.mjs";
import { sha } from "../variants.mjs";
import { read,clean } from "../autonomy/trial.mjs";
import { replay } from "../report.mjs";
import { runTests } from "../autonomy/test.mjs";
import { plugin } from "./invoke.mjs";

const [root,digest,output,mode]=process.argv.slice(2);
const path=join(root,"plan.json");
assert.equal(sha(readFileSync(path)),digest);
const {inputs,rows}=read(path);
const arms=["none","old","improved"];
const hash=file=>sha(readFileSync(file));
const key=r=>[r.task,r.lead,r.arm].join("/");
assert.equal(rows.length,27);
assert.equal(new Set(rows.map(key)).size,27);
assert.equal(new Set(rows.map(r=>r.id)).size,27);
for(const arm of arms.slice(1))assert.equal(hash(join(plugin(root,arm),"runtime","pstack.mjs")),inputs.versions[arm]);

function inspect(row){
  const folder=join(root,row.id);
  const result=read(join(folder,"result.json"));
  for(const field of Object.keys(row))assert.equal(result[field],row[field]);
  const {calls,checks}=result;
  assert.ok(calls.length<= (row.arm==="improved"?5:3));
  const records=[];
  for(const [i,call] of calls.entries()){
    assert.equal(call.role,["draft","peer1","revision1","peer2","revision2"][i]);
    assert.equal(call.provider,i%2?result.peer:row.lead);
    assert.notEqual(row.lead,result.peer);
    const dir=join(folder,call.role);
    const saved=read(join(dir,"call.json"));
    const {text,receipt,...metadata}=saved;
    assert.deepEqual(call,{...metadata,responseHash:sha(text),chars:text.length});
    if(i%2){
      try{
        const value=JSON.parse(text.trim().replace(/^`{3}json\s*\n([\s\S]*?)\n`{3}$/i,"$1"));
        call.structured=["diagnosis","changes","tests"].every(k=>value?.[k]!=null);
      }catch{call.structured=false;}
    }
    assert.equal(call.model,inputs.hosts.find(([h])=>h===call.provider)[1][1]);
    if(call.status==="complete")assert.equal(call.observed,call.model);
    if(row.arm==="none"){
      const direct=replay(join(dir,"direct"));
      assert.equal(sha(direct.artifact??""),call.responseHash);
      assert.deepEqual(call.tokens,direct.tokens);
    }else{
      const raw=read(join(dir,"stdout.json"));
      assert.equal(raw.actualProvider,call.provider);
      assert.equal(raw.actualModel,call.observed);
      assert.equal(raw.status,call.status);
      assert.deepEqual(raw.scope,[]);
      if(call.provider==="agy")assert.equal(raw.permission,"agy-container");
      assert.ok(receipt&&existsSync(receipt));
      if(call.status==="complete"){
        assert.equal(sha(read(receipt).response),call.responseHash);
        if(row.arm==="improved"){
          assert.equal(sha(readHandoff(raw.handoff)),call.responseHash);
          if(raw.handoff.version===1)assert.ok(raw.handoff.chunks.every(c=>Buffer.byteLength(JSON.stringify(c))<=4000));
          else assert.equal(raw.handoff.chunks.length,1);
          assert.equal(raw.handoff.chunks.length,call.parts);
        }
      }
    }
    if(i%2===0 && call.status==="complete")records.push(text);
  }
  for(const [i,check] of checks.entries()){
    const code=clean(i?records[i]:records[i].replace(/^\s*\/\/\s*consult\s+(claude|codex|agy)\s*$/im,""));
    assert.equal(sha(code),check.hash);
    const stored=read(join(folder,"check"+i+".json"));
    const suite=inputs.tests[row.task];
    assert.equal(stored.sourceHash,check.hash);
    assert.equal(stored.checks.length,suite.hidden.length+suite.public.length);
    assert.equal(check.pass,stored.checks.every(x=>x===true));
    assert.equal(check.publicPassed,stored.checks.slice(0,suite.public.length).filter(Boolean).length);
    assert.equal(check.hiddenPassed,stored.checks.slice(suite.public.length).filter(Boolean).length);
    if(mode==="--retest")assert.deepEqual(runTests(code,suite),stored);
  }
  assert.equal(result.success,checks.at(-1)?.pass===true&&result.reason==="passed");
  return result;
}
function summary(trials){
  const calls=trials.flatMap(r=>r.calls);
  const total=calls.every(c=>c.tokens)?calls.reduce((s,c)=>s+c.tokens.input+c.tokens.output,0):null;
  const passed=trials.filter(t=>t.success).length;
  const peers=calls.filter(c=>c.role.startsWith("peer"));
  return {assigned:trials.length,passed,initial:trials.filter(t=>t.checks[0]?.pass).length,
    afterOne:trials.filter(t=>t.checks.slice(0,2).some(c=>c.pass)).length,
    redelegated:trials.filter(t=>t.calls.some(c=>c.role==="peer2")).length,
    chosen:trials.filter(t=>t.chosen).length,calls:calls.length,peers:peers.length,
    failures:calls.filter(c=>c.status!=="complete").length,
    structured:peers.filter(c=>c.structured).length,
    input:total===null?null:calls.reduce((n,c)=>n+c.tokens.input,0),
    output:total===null?null:calls.reduce((n,c)=>n+c.tokens.output,0),
    missingUsage:calls.filter(c=>!c.tokens).length,longReplies:peers.filter(c=>c.chars>4000).length,
    split:peers.filter(c=>c.parts>1).length,total,tokensPerSuccess:passed&&total?total/passed:null};
}
const trials=rows.map(inspect);
const summarize=items=>Object.fromEntries(arms.map(arm=>[arm,summary(items.filter(r=>r.arm===arm))]));
const totals=summarize(trials);
const group=field=>Object.fromEntries([...new Set(trials.map(r=>r[field]))].map(v=>[v,summarize(trials.filter(r=>r[field]===v))]));
const excluded=[];
const quotaFile=join(root,"quota-claude-first","call.json");
if(existsSync(quotaFile)){
  const {provider,error,tokens,digest:request}=read(quotaFile);
  assert.equal(error,"rate-limit");
  assert.equal(tokens.input+tokens.output,0);
  assert.ok(trials.some(t=>t.calls.some(c=>c.digest===request&&c.status==="complete")));
  excluded.push({provider,error,tokens,request});
}
const attempts=trials.flatMap(r=>r.calls).length+excluded.length;
assert.ok(attempts<=135);
const report={planHash:digest,versions:inputs.versions,image:inputs.image,attempts,excluded,totals,byLead:group("lead"),byTask:group("task"),trials};
writeFileSync(output,JSON.stringify(report,null,2)+"\n");
console.log(totals);
