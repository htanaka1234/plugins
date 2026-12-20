import assert from "node:assert/strict";
import { arms } from "./trial.mjs";
import { cases } from "./cases.mjs";

const count=(rows,fn)=>rows.filter(fn).length;
const sum=xs=>xs.every(Number.isFinite)?xs.reduce((a,b)=>a+b,0):null;
export function stats(rows){
  const calls=rows.flatMap(r=>r.calls);
  const passed=count(rows,r=>r.success);
  const total=sum(calls.flatMap(c=>[c.tokens?.input,c.tokens?.output]));
  const delegated=rows.filter(r=>r.jobs.length);
  return {
    assigned:rows.length, passed, initial:count(rows,r=>r.initial),
    quotaAffected:count(rows,r=>r.calls.some(c=>c.quota)), interrupted:count(rows,r=>r.interrupted),
    invalidPlan:count(rows,r=>r.invalidPlan),
    repaired:count(rows,r=>!r.initial&&r.success), regressed:count(rows,r=>r.initial&&!r.success),
    changed:count(rows,r=>r.changed), codePassed:count(rows,r=>r.finalPass),
    clean:count(rows,r=>r.clean), delegated:delegated.length, delegatedPassed:count(delegated,r=>r.success),
    requested:delegated.reduce((n,r)=>n+r.jobs.length,0),
    delivered:delegated.flatMap(r=>r.jobs).filter(j=>j.delivered).length,
    calls:calls.length, selected:count(calls,c=>c.skill), total, tokensPerSuccess:passed&&total?total/passed:null,
    reportedMs:sum(calls.map(c=>c.ms)), timeouts:count(calls,c=>c.timeout), incomplete:count(calls,c=>c.flags.length)
  };
}

function paired(rows,arm,tasks){
  const baseline=rows.filter(r=>r.arm==="none");
  let wins=0,losses=0;
  const differences=tasks.map(task=>{
    const group=baseline.filter(r=>r.task===task);
    let net=0;
    for(const b of group){
      const a=rows.find(r=>r.arm===arm && r.task===task && r.host===b.host && r.trial===b.trial);
      assert.ok(a);
      if(a.success&&!b.success){wins++;net++;}
      if(!a.success&&b.success){losses++;net--;}
    }
    return net/group.length;
  });
  // Resample whole tasks, keeping both trials, hosts and matched arms together.
  let samples=[0];
  for(const _ of tasks)samples=samples.flatMap(v=>differences.map(d=>v+d/tasks.length));
  samples.sort((a,b)=>a-b);
  return {pairs:baseline.length,wins,losses,ties:baseline.length-wins-losses,
    delta:(wins-losses)/baseline.length, byTask:Object.fromEntries(tasks.map((t,i)=>[t,differences[i]])),
    descriptiveInterval:[samples[Math.floor(samples.length*.025)],samples[Math.ceil(samples.length*.975)-1]]};
}

export function summarize(rows,tasks=Object.keys(cases),trials=[1,2]){
  const identities=rows.map(r=>[r.host,r.arm,r.task,r.trial].join("/"));
  assert.equal(new Set(identities).size,rows.length);
  for(const host of new Set(rows.map(r=>r.host)))for(const task of tasks)
    for(const arm of arms)for(const trial of trials)assert.ok(identities.includes([host,arm,task,trial].join("/")));
  return {arms:Object.fromEntries(arms.map(a=>[a,stats(rows.filter(r=>r.arm===a))])),
    vsNone:{full:paired(rows,"full",tasks),select:paired(rows,"select",tasks)},
    codeVsNone:Object.fromEntries(["full","select"].map(arm=>[arm,paired(rows.map(r=>({...r,success:r.finalPass})),arm,tasks)]))};
}
