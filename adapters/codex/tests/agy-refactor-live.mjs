// Opt-in live test. Requires authenticated, disposable allowlist profiles on both engines.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const [profile, rounds] = process.argv.slice(2);
assert.match(profile ?? '', /^[a-z][a-z0-9_-]{0,31}$/);
assert.ok(/^[1-5]$/.test(rounds));
const root = mkdtempSync(join(tmpdir(), 'agy-refactor-'));
console.log(root);
const repo = join(root, 'repo');
mkdirSync(repo);
const runner = join(root, 'runtime', 'pstack.mjs');
cpSync(fileURLToPath(new URL('../runtime/', import.meta.url)), join(root, 'runtime'), { recursive: true });
// Keep all prompt inputs synthetic, including the plugin's instruction slots.
for (const path of ['docs/harness/codex.md', 'skills/poteto-mode/worker.md', 'agents/poteto-agent.md', 'skills/poteto-mode/SKILL.md']) {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), 'Edit only approved synthetic files. No commands or delegation.');
}
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=../disabled', ...args], {encoding:'utf8'}).trim();
git('init','--quiet','--template=');
mkdirSync(join(repo,'.codex'));
writeFileSync(join(repo,'.codex/pstack.json'),JSON.stringify({external:true,providers:{agy:{enabled:true}}}));
const before = {}, after = {};
const groups = ['east','west'].map((region, g) => {
  mkdirSync(join(repo,region));
  const shared = region+'/pricing.mjs';
  before[shared] = 'export const minimum = 250;\n';
  after[shared] = before[shared] + 'export function charge(rate, kg) {\n  return Math.max(minimum, Math.ceil(rate * kg));\n}\n';
  const paths = [shared];
  for (let i=0; i<3; i++) {
    const path = region + '/zone' + i + '.mjs';
    paths.push(path);
    const rates = Array.from({length:5400}, (_,j) => '  "P'+String(j).padStart(5,'0')+'": '+(100+(g*101+i*41+j*7)%800)+',\n').join('');
    before[path] = "import { minimum } from './pricing.mjs';\nexport function quote(code, kg) {\n  const rate = rates[code];\n  return Math.max(minimum, Math.ceil(rate * kg));\n}\nconst rates = {\n"+rates+"};\n";
    after[path] = before[path].replace('{ minimum }','{ charge }').replace('Math.max(minimum, Math.ceil(rate * kg))','charge(rate, kg)');
  }
  return paths;
});
for (const [name,data] of Object.entries(before)) writeFileSync(join(repo,name),data);
git('add','east','west');
git('-c','user.name=Fixture','-c','user.email=test@localhost','commit','--no-gpg-sign','-qm','Synthetic shipping');
const base=git('rev-parse','HEAD');
const task=join(root,'task.md');
writeFileSync(task,`Perform this refactor in EACH listed region. Modify the actual files using edit tools. Each region is independent. Read only the first 6 lines of each zone, never the long data tables.
In each pricing.mjs keep the existing line and append exactly these lines with one final newline and no blank lines:
export function charge(rate, kg) {
  return Math.max(minimum, Math.ceil(rate * kg));
}
In each zone0.mjs, zone1.mjs and zone2.mjs change only the import name minimum to charge and the return expression Math.max(minimum, Math.ceil(rate * kg)) to charge(rate, kg). Preserve const rate, whitespace, all data and final newlines. Use targeted replace_file_content, never rewrite the tables. No commands. Respond briefly.`);
const partitions = { default:groups, medium:[groups.flat()] };
const size = paths => paths.reduce((sum,path)=>sum+Buffer.byteLength(before[path]),0);
console.log('input bytes',groups.map(size),size(groups.flat()),base);
assert.ok(size(groups.flat())>524288 && groups.every(paths=>size(paths)<=524288));
for (const engine of ['docker','podman']) {
  const status=JSON.parse(execFileSync(process.execPath,[runner,'agy-container','status','--profile',profile,'--engine',engine],{encoding:'utf8'}));
  assert.ok(status.running && status.seed==='ready' && status.egress==='allowlist');
}
const hash = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex');
console.log('expected',hash(after));
for(let round=1; round<=Number(rounds); round++) {
  const engines = round%2 ? ['docker','podman'] : ['podman','docker'];
  for(const engine of engines) {
    const order=(round%2 === 1) === (engine==='docker') ? ['default','medium'] : ['medium','default'];
    for(const mode of order) {
      const sample={round,engine,mode,jobs:[]};
      const patches=[];
      for(const paths of partitions[mode]) {
        const scope=join(root,'scope.json');
        writeFileSync(scope,JSON.stringify(paths));
        const args=[runner,'run','--cwd',repo,'--state-dir',join(root,'state'),'--kind','worker','--skill','poteto-mode','--provider','agy','--model','gemini-4-neon-low','--agy-container',profile,'--agy-engine',engine,'--scope-file',scope,'--task-file',task,'--allow-external','--external-access','scoped','--base',base,'--timeout-seconds','180',...(mode==='medium'?['--agy-worker-limits','medium']:[])];
        const start=performance.now();
        const p=spawnSync(process.execPath,args,{encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024});
        const ms=Math.round(performance.now()-start);
        const r=JSON.parse(p.stdout||'{}');
        const job={ms,status:r.status,error:r.errorCategory,model:r.actualModel,phase:r.guestWorkspace,changed:r.changedFiles?.length,run:r.id};
        sample.jobs.push(job);
        console.log(round,engine,mode,JSON.stringify(job));
        if(p.status || !r.artifacts?.diff || r.guestWorkspace!=='collected' || r.actualModel!=='gemini-4-neon-low') {
          console.log('stopped',r.error ?? p.stderr?.slice(0,160));
          process.exit(1);
        }
        patches.push(r.artifacts.diff);
      }
      const dest=join(root,engine+mode+round);
      git('worktree','add','--quiet','--detach',dest,base);
      git('-C',dest,'apply','--check',...patches);
      git('-C',dest,'apply',...patches);
      const got=Object.fromEntries(Object.keys(after).map(path=>[path,readFileSync(join(dest,path),'utf8')]));
      sample.hash=hash(got);
      sample.correct=sample.hash===hash(after);
      sample.ms=sample.jobs.reduce((n,j)=>n+j.ms,0);
      console.log('sample',sample.ms,sample.correct);
      appendFileSync(join(root,'samples.jsonl'),JSON.stringify(sample)+'\n');
    }
  }
}
