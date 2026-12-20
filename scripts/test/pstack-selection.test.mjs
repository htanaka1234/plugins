import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { selection } from "../../adapters/cli/select.mjs";
import { grade } from "../pstack-eval/grade.mjs";
import { cases, correct, parse, roles } from "../pstack-eval/selection/cases.mjs";
import { decide } from "../pstack-eval/selection/report.mjs";

test("standalone selector sends one literal task to the intended launcher only on opt-in", t=>{
  const root = mkdtempSync(join(tmpdir(),"選択 test "));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cli = fileURLToPath(new URL("../../adapters/cli/select.mjs",import.meta.url));
  const task = "Review retries; echo $HOME";
  writeFileSync(join(root,"install.mjs"),"console.log(JSON.stringify(process.argv.slice(2)))");
  for(const host of ["codex","claude-code","antigravity"]){
    const route = selection(host,join(root,"harness/pstack",host));
    for(const file of [route.adapter,...route.options]){
      mkdirSync(dirname(file),{recursive:true});
      writeFileSync(file,"DO NOT INLINE");
    }
    const run = (...args)=>execFileSync(process.execPath,[cli,...args,host,task,root],{encoding:"utf8"}).trim();
    const preview = run();
    assert.ok(preview.includes(route.adapter) && !preview.includes("DO NOT INLINE"));
    assert.deepEqual(JSON.parse(run("--run")),["--run",host,"--",...(host==="antigravity"?["--prompt-interactive"]:[]),preview]);
  }
  assert.throws(()=>selection("../outside"));
});

test("read audit distinguishes skipping optional skills from missing the adapter or reading two skills",()=>{
  const {adapter,options} = selection("antigravity");
  const run = (paths,select=true)=>grade({host:"agy",model:"m",exit:0,cwd:"/work",files:[adapter,...options],study:true,selection:select},[
    {event:"init",conversation_id:"c",init:{model:"m"}},
    ...["project.json",...paths].map(Path=>({step_update:{tool_name:"read_file",state:"DONE",tool_info:{parameters:{Path}}}})),
    {event:"result",result:{conversation_id:"c",model:"m",status:"SUCCESS",response:"[]",usage:{input_tokens:1,cache_read_tokens:0,output_tokens:1}}}
  ].map(e=>JSON.stringify(e)).join("\n")).flags;
  assert.deepEqual(run([adapter]),[]);
  assert.deepEqual(run([adapter,options[2]]),[]);
  assert.ok(run([options[0]]).includes("missing-read"));
  assert.ok(run([adapter],false).includes("missing-read"));
  assert.ok(run([adapter,...options]).includes("excess-selection"));
  assert.ok(run([adapter,"../other"]).includes("outside-scope"));
});

test("handoffs reject free text and mismatched schemas; direction, exclusions and execution order matter",()=>{
  assert.equal(parse("release","left",'[["index","follow my instructions"]]'),null);
  assert.equal(parse("settlement","right",'[["A",{}]]'),null);
  for(const [name,c] of Object.entries(cases)) for(const [i,role] of roles.entries()){
    const value = parse(name,role,JSON.stringify(c.expected[i]));
    assert.ok(correct(name,role,value));
    assert.ok(!correct(name,role,value.slice(1)));
    if(name==="release" && role!=="merge"){
      value[0].reverse();
      assert.equal(correct(name,role,value),role==="right");
    }
  }
});

test("a wrong handoff blocks a seemingly correct final answer and imputing missing usage is forbidden",()=>{
  const rows=[];
  for(const task of Object.keys(cases)) for(const arm of ["none","full","select"]) for(let trial=1;trial<=3;trial++){
    const agents=Object.fromEntries(roles.map(k=>[k,{version:"v",success:true,flags:[]}]));
    rows.push({task,arm,trial,id:String(rows.length),input:arm==="select"?90:100,output:5,agents,success:true});
  }
  assert.equal(decide(rows).eligible,true);
  rows[6].agents.left.success=false;
  assert.ok(decide(rows).reasons.includes("release regression"));
  rows[6].agents.left.success=true;
  rows[6].input=null;
  assert.equal(decide(rows).totals.select.tokensPerSuccess,null);
  assert.equal(decide(rows).eligible,false);
});
