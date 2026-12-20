// Build a new private replay directory, leaving the original receipts untouched.
import assert from "node:assert/strict";
import { cpSync,existsSync,mkdirSync,readFileSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { session } from "../session.mjs";
import { replay } from "../report.mjs";
import { sha } from "../variants.mjs";
import { clean,quotaError,read,roles } from "./trial.mjs";

const [mode,from,to,digest]=process.argv.slice(2);
const plan=join(from,"plan.json");
assert.equal(sha(readFileSync(plan)),digest);
const {rows,inputs}=read(plan);
function quota(folder){
  return quotaError(readFileSync(join(folder,"events.jsonl"),"utf8")+readFileSync(join(folder,"stderr.log"),"utf8"));
}
if(mode==="prepare"){
  mkdirSync(to,{mode:0o700});
  cpSync(plan,join(to,"plan.json"));
  const late=[];
  let previous=0,retry=0,bound=0;
  for(const row of rows){
    const src=join(from,row.id),dst=join(to,row.id);
    const present=roles.filter(role=>existsSync(join(src,role)));
    const failed=present.filter(role=>quota(join(src,role)));
    previous+=present.length;
    retry+=failed.length;
    if(!failed.length&&existsSync(join(src,"done.json"))){cpSync(src,dst,{recursive:true});continue;}
    if(!present.length){bound+=4;continue;}
    if(failed.includes("draft")){
      assert.ok(present.every(k=>failed.includes(k)),"Cannot replace draft if downstream calls succeeded");
      bound+=4;
      continue;
    }
    if(present.includes("final")&&!failed.includes("final")){
      // Keep the exact peer input actually used by the finished lead.
      assert.ok(failed.length&&failed.every(k=>k.startsWith("peer")));
      cpSync(src,dst,{recursive:true});
      for(const role of failed)late.push({id:row.id,role});
      bound+=failed.length;
      continue;
    }
    mkdirSync(dst);
    for(const k of present)if(!failed.includes(k))cpSync(join(src,k),join(dst,k),{recursive:true});
    if(existsSync(join(src,"initial.json")))cpSync(join(src,"initial.json"),join(dst,"initial.json"));
    bound+=4-present.length+failed.length;
  }
  const audit={previous,retry,bound,late};
  writeFileSync(join(to,"recovery.json"),JSON.stringify(audit),{flag:"wx"});
  console.log(audit);
}else if(mode==="late"){
  assert.equal(sha(readFileSync(join(to,"plan.json"))),digest);
  for(const {id,role} of read(join(to,"recovery.json")).late){
    const original=join(from,id,role);
    assert.ok(quota(original)&&role.startsWith("peer"));
    const meta=read(join(original,"run.json"));
    const target=join(to,id+"-"+role+"-late");
    const {docs,guide}=inputs.variants[meta.host][rows.find(r=>r.id===id).arm];
    const prompt=inputs.common+guide+" "+inputs.instructions.peer;
    assert.equal(sha(prompt),meta.promptHash);
    const input=read(join(meta.cwd,"project.json"));
    if(!existsSync(target)){
      assert.ok(!existsSync(join(to,"STOP")));
      const {cwd,files,version,model,host,exit,error,ms,turnModel,...fields}=meta;
      await session(host,target,docs,prompt,{...fields,input});
    }
    if(quota(target))throw Error("Provider quota still unavailable");
    const result=replay(target);
    console.log(id,role,result.host,result.flags,Boolean(clean(result.artifact)));
  }
}else throw Error("Specify prepare or late");
