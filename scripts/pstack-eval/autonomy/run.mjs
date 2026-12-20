import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes,randomInt } from "node:crypto";
import { hosts,session } from "../session.mjs";
import { replay } from "../report.mjs";
import { sha } from "../variants.mjs";
import { runTests } from "./test.mjs";
import { partnerInputs } from "./partner.mjs";
import { clean,parseDraft,quotaError,read,request,snapshot } from "./trial.mjs";

const [dir,phase,digest]=process.argv.slice(2);
const file=join(dir,"plan.json");
const save=(file,value)=>writeFileSync(file,JSON.stringify(value),{flag:"wx",mode:0o600});
const stop=join(dir,"STOP");
function freeze(partner){
  const inputs=partner?partnerInputs(snapshot()):snapshot();
  const rows=[];
  for(const [h,host] of [...hosts.keys()].entries()){
    for(const task of Object.keys(inputs.cases)){
      const offset=randomInt(3);
      for(const trial of (partner?[1]:[1,2]))for(let i=0;i<3;i++)
        rows.push({id:randomBytes(10).toString("hex"),host,task,trial,arm:arms[(i+offset+trial)%3],lane:h*3+i});
    }
  }
  mkdirSync(dir,{mode:0o700});
  save(file,{inputs,rows});
  console.log(sha(readFileSync(file)),rows.length);
}

async function execute(row,inputs){
  const {id,arm,task,trial,host}=row;
  const root=join(dir,id);
  if(!existsSync(root))mkdirSync(root);
  const done=join(root,"done.json");
  if(existsSync(done))return;
  const tests=inputs.tests[task];
  async function call(role,context){
    const out=join(root,role);
    const {vendor,docs,prompt,input}=request(row,role,inputs,context);
    if(!existsSync(out)){
      if(existsSync(stop))throw Error("Budget stop");
      const {events}=await session(vendor,out,docs,prompt,{study:true,autonomy:true,selection:arm==="select",
        role,task,trial,condition:id,input,promptHash:sha(prompt)});
      const a=replay(out);
      if(a.flags.some(f=>["ambient-plugin","outside-scope","delegated","other-tool"].includes(f)) ||
        a.observed.some(m=>m!==hosts.get(vendor)[1]) ||
        /"isUsingOverage":\s*true/i.test(events) || quotaError(events+readFileSync(join(out,"stderr.log"),"utf8"))){
        writeFileSync(stop,id+" "+role);
        throw Error("Inspect provider status before further calls");
      }
    }
    if(!existsSync(join(out,"events.jsonl")))throw Error("Interrupted session; never resend");
    const run=replay(out);
    return run.flags.length?"":run.artifact;
  }
  const draft=parseDraft(await call("draft"),host,inputs.cases[task].specs,!inputs.unrestricted);
  const test=(key,code)=>{
    const path=join(root,key+".json");
    if(!existsSync(path))save(path,runTests(code,tests));
    const result=read(path);
    if(result.sourceHash!==sha(code))throw Error("Changed code");
    return result;
  };
  const initial=test("initial",draft.code);
  const context={code:draft.code,feedback:initial.feedback,replies:[]};
  for(const [i,assignment] of draft.jobs.entries()){
    const reply=clean(await call("peer"+(i+1),{...context,assignment}),inputs.unrestricted?Infinity:4000);
    context.replies.push({brief:assignment.brief,reply:reply||null});
  }
  const final=clean(await call("final",context),inputs.unrestricted?Infinity:12000);
  const result=test("revised",final==="KEEP"?draft.code:final);
  save(done,{delegated:draft.jobs.length,invalid:draft.invalid,first:initial.pass,last:result.pass});
  console.log(host,task,trial,arm,draft.jobs.length,initial.pass,result.pass);
}
if(phase==="plan"||phase==="plan-partner")freeze(phase==="plan-partner");
else {
  if(sha(readFileSync(file))!==digest)throw Error("Plan changed");
  const {inputs,rows}=read(file);
  const current=snapshot(!inputs.unrestricted);
  if(JSON.stringify(inputs)!==JSON.stringify(inputs.partner?partnerInputs(current):current))throw Error("Study changed");
  if(inputs.partner){
    const original=process.env.PSTACK_BASE_STUDY;
    const base=join(original,"plan.json");
    if(sha(readFileSync(base))!==process.env.PSTACK_BASE_HASH || existsSync(join(original,"STOP")))throw Error("Review base study");
    const spare=read(base).rows.reduce((n,r)=>{
      const done=join(original,r.id,"done.json");
      return n+(existsSync(done)?2-read(done).delegated:0);
    },0);
    if(spare<4*rows.length)throw Error("Insufficient confirmed spare calls");
  }
  if(phase==="all"){
    const codes=await Promise.all(Array.from({length:9},(_,lane)=>new Promise(resolve=>{
      const p=spawn(process.execPath,[process.argv[1],dir,String(lane),digest],{stdio:"inherit",windowsHide:true});
      p.on("exit",code=>resolve(code));
    })));
    if(codes.some(c=>c!==0))process.exitCode=1;
  }else{
    if(!/^[0-8]$/.test(phase))throw Error("Invalid lane");
    for(const row of rows.filter(r=>r.lane===Number(phase)))await execute(row,inputs);
  }
}
