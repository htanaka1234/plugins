import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { sha } from "../variants.mjs";

export const image="sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e";
export function runTests(source, suite) {
  const tests=[...suite.public,...suite.hidden];
  const code=Buffer.from(source).toString("base64");
  // Expected values never enter the guest. The host compares JSON, never evaluates model code.
  const script=`import { writeFileSync } from "node:fs";
writeFileSync("/work/solve.mjs",Buffer.from("${code}","base64"));
const {solve}=await import("file:///work/solve.mjs");
const results=[];
for(const input of ${JSON.stringify(tests.map(t=>t.input))}){
  const before=JSON.stringify(input);
  try {
    const value=JSON.stringify(solve(input));
    results.push(before===JSON.stringify(input) && value ? JSON.parse(value) : null);
  }catch{results.push(null)}
}
console.log(JSON.stringify(results));`;
  const result=spawnSync("docker",["run","--pull=never","--rm","--read-only","--network=none",
    "--tmpfs","/work:rw,noexec,nosuid,size=8m,mode=1777","--user=10001:10001","--pids-limit=32",
    "--security-opt=no-new-privileges","--cap-drop=ALL","--memory=192m","--cpus=1","-i",
    "--entrypoint=/usr/bin/timeout",image,"7","node","--input-type=module","-"],
    {input:script,encoding:"utf8",timeout:30000,maxBuffer:2000000});
  if(result.error || [125,126,127].includes(result.status))throw Error("Container unavailable: "+(result.error?.code??result.stderr.slice(-180)));
  let values;
  try { if(result.status===0)values=JSON.parse(result.stdout); } catch {}
  if(!Array.isArray(values)||values.length!==tests.length) values=[];
  const checks=tests.map((t,i)=>isDeepStrictEqual(t.expected,values[i]));
  const feedback=suite.public.map((t,i)=>checks[i]?{pass:true}:{pass:false,...t});
  return {sourceHash:sha(source),exit:result.status,checks,feedback,pass:checks.every(Boolean)};
}
