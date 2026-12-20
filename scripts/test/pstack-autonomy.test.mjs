import assert from "node:assert/strict";
import { test } from "node:test";
import { cases,suite } from "../pstack-eval/autonomy/cases.mjs";
import { clean,parseDraft,quotaError,request,snapshot } from "../pstack-eval/autonomy/trial.mjs";
import { summarize } from "../pstack-eval/autonomy/metrics.mjs";
import { partnerInputs } from "../pstack-eval/autonomy/partner.mjs";

test("provider quota messages stop further dispatch, even on zero-token turns",()=>{
  assert.ok(quotaError('{"status":"ERROR","error":"Individual quota reached. Resets in 1h34m57s."}'));
  assert.ok(quotaError("AGY_ERROR: RESOURCE_EXHAUSTED (code 429)"));
  assert.ok(!quotaError("daily quotas are tracked by the broker"));
});

test("a lead may choose solo or two distinct peers, never itself, arbitrary destinations or paths",()=>{
  const draft=jobs=>parseDraft("// "+JSON.stringify(jobs)+"\nexport function solve(){}", "codex");
  const peer={vendor:"claude",brief:"Check ordering and ties"};
  assert.deepEqual(draft([]).jobs,[]);
  assert.equal(draft([peer,{vendor:"agy",brief:"Propose code"}]).jobs.length,2);
  for(const jobs of [[peer,peer],[{...peer,vendor:"codex"}],[{...peer,vendor:"x"}],[{...peer,brief:"read C:/Users/person/file"}]]){
    assert.ok(draft(jobs).invalid);
    assert.equal(draft(jobs).jobs.length,0);
  }
  assert.equal(clean("https://example.invalid"),"");
  assert.equal(clean("x".repeat(4001),4000),"");
  const long="修正".repeat(50001);
  assert.equal(clean(long),long);
  assert.equal(draft([{...peer,brief:long}]).jobs[0].brief,long);
  assert.doesNotMatch(snapshot().instructions.peer,/4000/);
});

test("peers see the requested patch and public regression only, no private probes or sibling replies",()=>{
  const plan=snapshot();
  const row={host:"codex",arm:"select",task:"windows"};
  const assignment={vendor:"agy",brief:"Inspect id reuse"};
  const ctx={assignment,feedback:[{pass:true}],code:"patch",replies:[{reply:"private sibling"}]};
  const peer=request(row,"peer1",plan,ctx);
  assert.equal(peer.vendor,"agy");
  assert.equal(peer.input.brief,assignment.brief);
  assert.equal(peer.input.candidate,ctx.code);
  assert.equal(peer.input.contributions,undefined);
  assert.equal(peer.input.tests,undefined);
  assert.ok(peer.docs["docs/harness/antigravity.md"]);
  const final=request(row,"final",plan,{...ctx,assignment:undefined});
  assert.equal(final.vendor,"codex");
  assert.deepEqual(final.input.contributions,ctx.replies);
  assert.deepEqual(request({...row,arm:"none"},"draft",plan).docs,{});
});

test("batch contracts cover correction, CSV recovery, bounded overtaking and price masking",()=>{
  assert.deepEqual(suite("windows").public[2].expected,[[-10,"a",0,1],[-10,"b",2,1],[0,"a",9,1]]);
  assert.deepEqual(suite("decoder").public[0].expected,[[["a",'b"c'],["",""]],[]]);
  assert.deepEqual(suite("decoder").public[2].expected,[[["x","y"]],[1,4]]);
  assert.deepEqual(suite("leases").public[0].expected,[[[0,"a",9],[1,"c",3],[3,"d",5],[9,"b",11]],["e"],["b"]]);
  assert.deepEqual(suite("overlay").public[0].expected,[["A",-2,0,0],["A",9,null,0]]);
  for(const task of Object.keys(cases)){
    const t=suite(task);
    assert.equal(t.public.length,4);
    assert.equal(t.hidden.length,98);
    for(let i=0;i<t.hidden.length;i+=2)assert.deepEqual(t.hidden[i].expected,t.hidden[i+1].expected);
  }
});

test("only a chosen peer receives the requested external contract, never the lead or a different peer",()=>{
  const plan=partnerInputs(snapshot());
  const row={host:"codex",arm:"full",task:"parcels"};
  const {specs}=plan.cases.parcels;
  const route=docs=>parseDraft("// "+JSON.stringify([{vendor:"claude",brief:"check prices",documents:docs}])+
    "\nexport function solve(){}",row.host,specs);
  assert.ok(route(["__proto__"]).invalid);
  const [assignment]=route(["catalog"]).jobs;
  const draft=request(row,"draft",plan);
  assert.deepEqual(draft.input.availableDocuments,["catalog","credits"]);
  const final=request(row,"final",plan,{replies:[]});
  for(const lead of [draft,final]){
    assert.ok(!JSON.stringify(lead).includes(specs.catalog));
    assert.ok(!JSON.stringify(lead).includes(specs.credits));
  }
  assert.deepEqual(request(row,"peer1",plan,{assignment}).input.serviceDocuments,{catalog:specs.catalog});
  assert.deepEqual(plan.tests.parcels.hidden[0].expected.slice(0,4),[-1,256,370,427]);
  assert.deepEqual(plan.tests.telemetry.hidden[0].expected.slice(0,3),[[2,254,-28418],[5,2,-28421],[2,0,-28418]]);
});

test("matched results keep unsuccessful attempts and preserve clustering by task",()=>{
  const rows=[];
  for(const task of Object.keys(cases))for(const arm of ["full","select","none"])for(const trial of [1,2])
    rows.push({task,arm,trial,host:"codex",success:arm==="full"||task!=="leases",jobs:[],calls:[]});
  const report=summarize(rows);
  assert.equal(report.arms.none.assigned,8);
  assert.equal(report.vsNone.full.wins,2);
  assert.equal(report.vsNone.full.delta,0.25);
  assert.equal(report.vsNone.full.descriptiveInterval[0],0);
  assert.equal(report.vsNone.select.ties,8);
  assert.throws(()=>summarize(rows.slice(1)));
});
