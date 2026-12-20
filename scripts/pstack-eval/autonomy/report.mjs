import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { partnerInputs } from "./partner.mjs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { replay } from "../report.mjs";
import { sha } from "../variants.mjs";
import { arms,clean,parseDraft,quotaError,read,request,snapshot } from "./trial.mjs";
import { summarize,stats } from "./metrics.mjs";
import { runTests } from "./test.mjs";

export function audit(dir,row,inputs,retest=false){
  const root=join(dir,row.id);
  const calls=[];
  const tests=inputs.tests[row.task];
  function inspect(role,context){
    const {vendor,docs,prompt,input}=request(row,role,inputs,context);
    const folder=join(root,role);
    const run=replay(folder);
    const {cwd,files}=read(join(folder,"run.json"));
    const expected={...docs,"project.json":JSON.stringify(input)};
    assert.deepEqual(files,Object.keys(docs));
    const entries=readdirSync(cwd,{recursive:true,withFileTypes:true}).filter(e=>!e.isDirectory());
    assert.equal(entries.length,Object.keys(expected).length);
    assert.ok(entries.every(e=>e.isFile()));
    for(const [p,data] of Object.entries(expected))
      assert.ok(readFileSync(join(cwd,p),"utf8")===data,"Changed input or handoff: "+row.id);
    assert.ok(run.study && run.autonomy && run.selection===(row.arm==="select") && run.effort==="high");
    assert.equal(run.condition,row.id);
    assert.equal(run.trial,row.trial);
    assert.equal(run.task,row.task);
    assert.equal(run.role,role);
    assert.equal(run.promptHash,sha(prompt));
    assert.equal(run.host,vendor);
    assert.equal(run.model,inputs.models[vendor][1]);
    calls.push({role,vendor,version:run.version,model:run.model,flags:run.flags,ms:run.ms,tokens:run.tokens,
      quota:quotaError(readFileSync(join(folder,"events.jsonl"),"utf8")+readFileSync(join(folder,"stderr.log"),"utf8")),
      timeout:run.error==="ETIMEDOUT" || run.flags.includes("print-timeout"),
      skill:run.reads.find(p=>p.startsWith("skills/principle-"))?.split("/")[1]??null,
      inputHash:sha(expected["project.json"]),answerHash:sha(run.artifact??"")});
    return run.flags.length?"":run.artifact;
  }
  function verify(name,code){
    const result=read(join(root,name+".json"));
    assert.equal(result.sourceHash,sha(code));
    assert.equal(result.checks.length,tests.public.length+tests.hidden.length);
    assert.ok(result.checks.every(c=>typeof c==="boolean"));
    assert.equal(result.pass,result.checks.every(Boolean));
    assert.deepEqual(result.feedback,tests.public.map((t,i)=>result.checks[i]?{pass:true}:{pass:false,...t}));
    if(retest)assert.deepEqual(runTests(code,tests),result);
    return result;
  }
  const interrupted=()=>({...row,calls,jobs,interrupted:true,initial:false,clean:false,finalPass:false,success:false});
  const jobs=[];
  if(!existsSync(join(root,"draft")))return interrupted();
  const draftText=inspect("draft");
  const draft=parseDraft(draftText,row.host,inputs.cases[row.task].specs,!inputs.unrestricted);
  const maxBrief=inputs.unrestricted?Infinity:inputs.partner?900:350;
  let rejectedBrief=false;
  if(draft.invalid && draftText){
    const raw=draftText.split(/\r?\n/).find(l=>l.startsWith("//"));
    try {rejectedBrief=JSON.parse(raw.slice(2)).some(j=>j.brief?.length>maxBrief);} catch {}
  }
  const first=verify("initial",draft.code);
  const context={code:draft.code,feedback:first.feedback,replies:[]};
  for(const [i,assignment] of draft.jobs.entries()){
    if(!existsSync(join(root,"peer"+(i+1))))return interrupted();
    const message=inspect("peer"+(i+1),{...context,assignment});
    const reply=clean(message,inputs.unrestricted?Infinity:4000);
    context.replies.push({brief:assignment.brief,reply:reply||null});
    jobs.push({vendor:assignment.vendor,briefHash:sha(assignment.brief),documents:assignment.documents,delivered:Boolean(reply),
      rejected:reply?null:!message?"no verified reply":!inputs.unrestricted&&message.length>4000?"length":"redaction"});
  }
  if(!existsSync(join(root,"final")))return interrupted();
  const choice=clean(inspect("final",context),inputs.unrestricted?Infinity:12000);
  const last=verify("revised",choice==="KEEP"?draft.code:choice);
  assert.deepEqual(read(join(root,"done.json")),{delegated:jobs.length,invalid:draft.invalid,first:first.pass,last:last.pass});
  assert.equal(readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()).length,calls.length);
  const valid=!draft.invalid&&Boolean(draft.code)&&!calls[0].flags.length;
  const verified=valid && calls.every(c=>!c.flags.length) && jobs.every(j=>j.delivered);
  const score=t=>({public:t.checks.slice(0,tests.public.length).filter(Boolean).length,
    hidden:t.checks.slice(tests.public.length).filter(Boolean).length,exit:t.exit,hash:t.sourceHash});
  return {...row,calls,jobs,invalidPlan:Boolean(draftText)&&draft.invalid,rejectedBrief,changed:first.sourceHash!==last.sourceHash,
    kept:choice==="KEEP",first:score(first),last:score(last),initial:first.pass&&valid,
    clean:verified,finalPass:last.pass,success:last.pass&&verified};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [dir,digest,out,mode]=process.argv.slice(2);
  const file=join(dir,"plan.json");
  assert.equal(sha(readFileSync(file)),digest);
  const {rows,inputs}=read(file);
  const current=snapshot(!inputs.unrestricted);
  assert.deepEqual(inputs,inputs.partner?partnerInputs(current):current);
  assert.equal(rows.length,inputs.partner?18:72);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  const trials=rows.map(row=>audit(dir,row,inputs,mode==="--retest"));
  const analyze=items=>summarize(items,Object.keys(inputs.cases),inputs.partner?[1]:[1,2]);
  const overall=analyze(trials);
  assert.ok(overall.arms.full.calls+overall.arms.none.calls+overall.arms.select.calls<=288);
  const byHost=Object.fromEntries(Object.keys(inputs.models).map(h=>[h,analyze(trials.filter(r=>r.host===h))]));
  for(const host of Object.keys(byHost)){
    const versions=new Set(trials.flatMap(t=>t.calls).filter(c=>c.vendor===host).map(c=>c.version));
    assert.equal(versions.size,1);
  }
  const byTask=Object.fromEntries(Object.keys(inputs.cases).map(task=>[task,Object.fromEntries(arms.map(arm=>
    [arm,stats(trials.filter(t=>t.task===task&&t.arm===arm))]))]));
  const matched=trials.filter(t=>trials.filter(r=>r.host===t.host&&r.task===t.task&&r.trial===t.trial)
    .every(r=>!r.interrupted && !r.calls.some(c=>c.quota)));
  const matchedArms=Object.fromEntries(arms.map(a=>[a,stats(matched.filter(r=>r.arm===a))]));
  const recoveryFile=join(dir,"recovery.json");
  const recovery=existsSync(recoveryFile)?read(recoveryFile):{retry:0,late:[]};
  const late=recovery.late.map(({id,role})=>{
    const folder=join(dir,id+"-"+role+"-late");
    const original=join(dir,id,role);
    const a=replay(folder);
    const input=p=>readFileSync(join(read(join(p,"run.json")).cwd,"project.json"));
    assert.equal(sha(input(folder)),sha(input(original)));
    assert.equal(a.model,replay(original).model);
    return {id,role,vendor:a.host,flags:a.flags,tokens:a.tokens,answerHash:sha(a.artifact??""),usedByLead:false};
  });
  const dispatches=trials.flatMap(t=>t.calls).length+recovery.retry;
  writeFileSync(out,JSON.stringify({planHash:digest,image:inputs.image,dispatches,quotaRetries:recovery.retry,late,
    overall,matchedArms,byHost,byTask,trials},null,2)+"\n");
  for(const [arm,t] of Object.entries(overall.arms))console.log(arm,t);
}
