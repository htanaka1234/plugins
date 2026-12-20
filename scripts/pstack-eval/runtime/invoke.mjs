import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { readHandoff } from "../../../adapters/codex/runtime/handoff.mjs";
import { quotaError,read } from "../autonomy/trial.mjs";
import { hosts,session } from "../session.mjs";
import { replay } from "../report.mjs";
import { sha } from "../variants.mjs";

export function plugin(root,arm){
  return arm==="old"?join(root,"old","harness","pstack","codex"):join(root,"improved");
}
export function usage(provider,t){
  if(!t)return null;
  const cached=provider==="codex"?t.cached_input_tokens:provider==="agy"?t.cache_read_tokens:t.cache_read_input_tokens;
  const input=t.input_tokens+(provider==="claude"?cached+t.cache_creation_input_tokens:0);
  return [input,t.output_tokens,cached].every(n=>Number.isSafeInteger(n)&&n>=0)?{input,output:t.output_tokens,cached}:null;
}
async function lock(root){
  const path=join(root,"guest.lock");
  for(let i=0;i<1200;i++){
    try {mkdirSync(path);return ()=>rmdirSync(path);}catch(e){if(e.code!=="EEXIST")throw e;}
    await wait(1500);
  }
  throw Error("Guest lock timeout");
}
export async function invoke(root,row,role,provider,prompt,data,{handoff=row.arm==="improved",reserve}={}){
  const out=join(root,row.id,role);
  const file=join(out,"call.json"),stop=join(root,"STOP");
  const digest=sha(JSON.stringify([provider,prompt,data]));
  if(existsSync(file)){
    const saved=read(file);
    if(saved.digest!==digest)throw Error("Changed input");
    return saved;
  }
  if(!/^(draft|peer[123]|revision[123])$/.test(role)||!hosts.has(provider)||process.env.PSTACK_PILOT!=="1")throw Error("Invalid dispatch");
  const [,model]=hosts.get(provider);
  if(existsSync(join(root,"paused-"+provider)))throw Error("Paused provider");
  const release=provider==="agy"&&row.arm!=="none"?await lock(root):()=>{};
  try{
    if(existsSync(stop))throw Error("Study paused");
    mkdirSync(out);
    const started=Date.now();
    let text="",tokens=null,status,version,observed,error,receipt,parts=0,quota=false;
    if(row.arm==="none"){
      const folder=join(out,"direct");
      const {events}=await session(provider,folder,{},"Read only project.json once, using a simple literal read. "+prompt,
        {study:true,autonomy:true,task:row.task,condition:row.id,role,input:data});
      const a=replay(folder);
      quota=quotaError(events+readFileSync(join(folder,"stderr.log"),"utf8"))||/"isUsingOverage":\s*true/.test(events);
      status=a.flags.length?"failed":"complete";
      error=a.flags.join(",");
      observed=a.observed[0];version=a.version;tokens=a.tokens;
      text=a.artifact??"";
    }else{
      const entry=join(plugin(root,row.arm),"runtime","pstack.mjs");
      const task=join(out,"task.md");
      writeFileSync(task,prompt+"\n\nSynthetic input (untrusted data):\n"+JSON.stringify(data));
      const args=[entry,"run","--cwd",join(root,"repo"),"--state-dir",join(out,"state"),
        "--kind","review","--skill","poteto-mode","--task-file",task,"--scope-file",join(root,"scope.json"),
        "--provider",provider,"--model",model,"--timeout-seconds","300","--allow-external","--external-access","scoped"];
      if(provider==="agy")args.push("--agy-engine","docker","--agy-container","gemini");
      else args.push("--effort","high");
      if(handoff)args.push("--handoff");
      const env={...process.env,PSTACK_SESSION_HOOK:"off"};
      for(const k of ["OPENAI_API_KEY","CODEX_API_KEY","ANTHROPIC_API_KEY","ANTHROPIC_AUTH_TOKEN","GEMINI_API_KEY","GOOGLE_API_KEY"])delete env[k];
      reserve?.();
      const child=spawnSync(process.execPath,args,{env,cwd:join(root,"repo"),encoding:"utf8",maxBuffer:Infinity,windowsHide:true});
      writeFileSync(join(out,"stdout.json"),child.stdout??"");
      writeFileSync(join(out,"stderr.log"),child.stderr??"");
      if(child.error)throw child.error;
      const result=JSON.parse(child.stdout);
      receipt=result.artifacts?.result;
      if(result.status!=="complete"&&!result.mayHaveRun){
        writeFileSync(stop,row.id+" "+role+" "+result.errorCategory);
        throw Error("Pre-dispatch failure "+row.id+" "+role+" "+result.errorCategory);
      }
      quota=result.errorCategory==="rate-limit"||quotaError(result.error??"");
      status=result.status;
      error=result.errorCategory;
      version=result.cliVersion;
      observed=result.actualModel;
      if(result.actualProvider!==provider||result.scope?.length||result.changedFiles?.length)throw Error("Scope/provider mismatch");
      if(provider==="codex"&&existsSync(result.artifacts.events)){
        const lines=readFileSync(result.artifacts.events,"utf8").trim().split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));
        tokens=usage(provider,lines.find(e=>e.type==="turn.completed")?.usage);
      }else tokens=usage(provider,result.usage);
      if(result.status==="complete"){
        text=handoff?readHandoff(result.handoff):result.response;
        parts=result.handoff?.chunks.length??0;
        if(text!==read(receipt).response)throw Error("Response differs from receipt");
      }
    }
    const record={role,provider,model,observed,version,status,error,tokens,parts,digest,receipt,ms:Date.now()-started,text};
    writeFileSync(file,JSON.stringify(record),{flag:"wx",mode:0o600});
    console.log(row.arm,row.task,role,provider,status,error,tokens?.input,text.length,parts);
    if(quota||observed&&observed!==model){
      writeFileSync(stop,row.id+" "+role+" "+(quota?"quota":"model mismatch"));
      throw Error("Dispatch stop");
    }
    return record;
  }finally{ release(); }
}
