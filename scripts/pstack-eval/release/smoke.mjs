// Run locally with trusted release bytes and all three native CLIs on PATH.
// No chat or model commands. Use a disposable profile outside the checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const archive = resolve(process.argv[2]);
const hash = createHash('sha256').update(readFileSync(archive)).digest('hex');
assert.equal(hash, process.argv[3], 'Expected trusted release SHA-256');
// Codex refuses to create helper binaries when CODEX_HOME is below TEMP.
const home = mkdtempSync(join(process.env.LOCALAPPDATA || tmpdir(), 'pstack release '));
const src = join(home, 'archive');
const prefix = join(home, 'profile');
const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: join(home,'.codex'),
  CLAUDE_CONFIG_DIR: join(home,'.claude'), XDG_CONFIG_HOME: join(home,'.config'),
  XDG_DATA_HOME: join(home,'.local/share'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
for (const key of ['PSTACK_RUNTIME','OPENAI_API_KEY','CODEX_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN',
  'GEMINI_API_KEY','GOOGLE_API_KEY','CLAUDE_CODE_OAUTH_TOKEN']) delete env[key];
for (const path of [src,env.CODEX_HOME,env.CLAUDE_CONFIG_DIR]) mkdirSync(path);
execFileSync('tar',['-xzf',archive,'-C',src]);
assert.ok(!existsSync(join(src,'.git')));
const manifest = JSON.parse(readFileSync(join(src,'manifest.json')));
assert.equal(manifest.preview,false);
assert.equal(manifest.variants,undefined);
const run = (...args) => execFileSync(process.execPath,args,{cwd:home,env,encoding:'utf8',timeout:180000});
const install = () => JSON.parse(run(join(src,'install.mjs'),'--prefix',prefix,'--host','codex,claude-code,antigravity'));
const first = install();
assert.equal(first.status,'installed');
assert.equal(install().status,'unchanged');
renameSync(src,join(home,'unused'));
const launcher = join(prefix,'current','install.mjs');
assert.equal(first.launcher,launcher);
const cli = (host,...args) => run(launcher,'--run',host,'--',...args);
for (const host of ['codex','claude-code','antigravity']) console.log(host,cli(host,'--version').trim());
const codex = JSON.parse(cli('codex','plugin','list','--json','--marketplace','pstack-codex'));
assert.ok(codex.installed.some(p=>p.pluginId==='pstack@pstack-codex' && p.enabled));
assert.match(cli('claude-code','plugin','details','pstack'),/in-your-own-words/);
const agy = JSON.parse(cli('antigravity','plugin','list','--json'));
assert.ok(agy.some(p=>p.name==='pstack' && p.enabled && JSON.stringify(p).includes('pstack-routing')));
const runtime = join(prefix,'current','harness/pstack/codex/runtime');
assert.match(run(join(runtime,'pstack.mjs'),'--help'),/--handoff/);
const { repairLoop } = await import(pathToFileURL(join(runtime,'repair.mjs')));
const { rounds } = await repairLoop({
  initial:'a', maxRounds:2, verify: source => ({pass:source==='c',feedback:[{pass:false,source}]}),
  investigate: () => 'ok', revise: ({round})=>round===1?'b':'c',
});
assert.deepEqual(rounds.map(r=>r.trigger),['off','retest']);
console.log('Verified',manifest.version,hash,'installed, unchanged, three plugins, conditional repair');
