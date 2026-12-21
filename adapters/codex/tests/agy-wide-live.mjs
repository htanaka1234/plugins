// Opt-in live test. Requires authenticated, disposable allowlist profiles on both engines.
import assert from 'node:assert/strict';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { once } from 'node:events';
import { promisify } from 'node:util';
import { withEngine } from '../runtime/agy-engine.mjs';
import { readScope } from '../runtime/agent-scope.mjs';

const exec = promisify(execFile);
const [profile, rounds, ...only] = process.argv.slice(2);
assert.match(profile ?? '', /^[a-z][a-z0-9_-]{0,31}$/);
assert.ok(/^[1-5]$/.test(rounds));
const root = mkdtempSync(join(tmpdir(), 'agy-wide-'));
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
const groups = ['east', 'west', 'north', 'south'].map((region, g) => {
  mkdirSync(join(repo, region));
  const helper = region + '/pricing.mjs';
  before[helper] = 'export const minimum = 250;\n';
  after[helper] = before[helper] + 'export const charge = (rate, kg) => Math.max(minimum, Math.ceil(rate * kg));\n';
  const paths = [helper];
  for (let i = 0; i < 32; i++) {
    const path = region + '/z' + String(i).padStart(2, '0') + '.mjs';
    paths.push(path);
    const rate = 100 + g * 32 + i;
    before[path] = "import { minimum } from './pricing.mjs';\nexport const quote = kg => Math.max(minimum, Math.ceil(" + rate + " * kg));\n";
    after[path] = "import { charge } from './pricing.mjs';\nexport const quote = kg => charge(" + rate + ", kg);\n";
  }
  return paths;
});
for (const [name, data] of Object.entries(before)) writeFileSync(join(repo, name), data);
git('add', ...groups.map(paths => paths[0].split('/')[0]));
git('-c', 'user.name=Fixture', '-c', 'user.email=test@localhost', 'commit', '--no-gpg-sign', '-qm', 'Synthetic shipping');
const base = git('rev-parse', 'HEAD');
const task = join(root, 'task.md');
writeFileSync(task, `Edit ALL listed modules using file tools only. No commands. No delegation. This is a uniform mechanical refactor. For each listed region edit pricing.mjs and ALL z00.mjs to z31.mjs. No other files.
Each pricing.mjs must contain exactly these two lines:
export const minimum = 250;
export const charge = (rate, kg) => Math.max(minimum, Math.ceil(rate * kg));

Each zNN.mjs currently imports minimum then exports quote using a numeric rate. Replace its entire content with exactly these two lines, substituting its own original integer for RATE:
import { charge } from './pricing.mjs';
export const quote = kg => charge(RATE, kg);

Rate is the region base (east 100, west 132, north 164, south 196) plus NN in decimal. All files have one trailing newline, no blank lines. Use write_to_file with overwrite in parallel groups to finish every file. Respond briefly.`);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const expected = hash(after);
console.log({ base, expected, bytes: Object.values(before).join('').length });
const parts = { default: groups, medium: [groups.slice(0, 2).flat(), groups.slice(2).flat()] };
for (const [mode, chunks] of Object.entries(parts)) {
  chunks.forEach((paths, i) => {
    const file = join(root, mode + i + '.json');
    writeFileSync(file, JSON.stringify(paths));
    if (mode === 'medium') assert.throws(() => readScope(file), /at most 64/);
  });
}

// One observer in the guest cgroup measures both workers together.
const monitor = `
import select, sys, time
from pathlib import Path
p = Path('/sys/fs/cgroup/memory.current')
assert p.with_name('memory.max').read_text().strip() == '4294967296'
start = time.monotonic()
initial = peak = int(p.read_text())
last, count, gap = start, 1, 0
print(initial, flush=True)
while time.monotonic() - start < 3000:
    done = select.select([sys.stdin], [], [], 0.1)[0]
    now = time.monotonic()
    peak = max(peak, int(p.read_text()))
    gap = max(gap, now - last)
    last = now
    count += 1
    if done:
        print(peak, count, round(gap*1000), flush=True)
        break
`;
async function observe(engine) {
  const t = await withEngine(profile, engine, target => target, { action: 'status' });
  assert.ok(t.running && t.egress === 'allowlist');
  assert.equal(await t.run(['exec', t.id, '/opt/pstack/guest', 'ready']), 'ready');
  const child = spawn(t.command, [...t.args, 'exec', '-i', t.id, 'python3', '-I', '-c', monitor],
    { env: t.env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  const closed = once(child, 'close');
  await Promise.race([once(child.stdout, 'data'), closed]);
  assert.ok(Number(output) > 0, 'Guest memory observer did not start');
  return async () => {
    child.stdin.end('stop\n');
    assert.equal((await closed)[0], 0);
    const [initial, peak, samples, gapMs] = output.trim().split(/\s+/).map(Number);
    assert.ok(peak >= initial && samples > 1);
    return { initial, peak, samples, gapMs };
  };
}
async function job(engine, mode, i) {
  const args = [runner, 'run', '--cwd', repo, '--state-dir', join(root, 'state'), '--kind', 'worker',
    '--skill', 'poteto-mode', '--provider', 'agy', '--model', 'gemini-4-neon-low', '--agy-container', profile,
    '--agy-engine', engine, '--scope-file', join(root, mode + i + '.json'), '--task-file', task,
    '--allow-external', '--external-access', 'scoped', '--base', base, '--timeout-seconds', '600'];
  if (mode === 'medium') args.push('--agy-worker-limits', 'medium');
  const start = performance.now();
  const p = await exec(process.execPath, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }).catch(e => e);
  const ms = Math.round(performance.now() - start);
  const r = JSON.parse(p.stdout || '{}');
  const result = { i, ms, status: r.status, error: r.errorCategory, run: r.id, model: r.actualModel,
    auth: r.authentication, changed: r.changedFiles?.length, collected: r.guestWorkspace, patch: r.artifacts?.diff };
  console.log(engine, mode, JSON.stringify(result));
  return result;
}

async function batchTrial(engine, round) {
  const id = [engine, 'batch-medium', 2, round].join('-');
  const plan = join(root, 'plan.json');
  const tasks = parts.medium.map((_, i) => ({
    id: 'regions-' + i, kind: 'worker', skill: 'poteto-mode', provider: 'agy', model: 'gemini-4-neon-low',
    base, timeoutSeconds: 600, taskFile: 'task.md', scopeFile: 'medium' + i + '.json',
  }));
  writeFileSync(plan, JSON.stringify({ workflow: 'swarm', tasks }));
  const args = [runner, 'batch', '--plan', plan, '--cwd', repo, '--state-dir', join(root, 'state'),
    '--agy-container', profile, '--agy-engine', engine, '--agy-worker-limits', 'medium',
    '--allow-external', '--external-access', 'scoped'];
  console.log('start', id, new Date().toISOString());
  const stop = await observe(engine);
  const start = performance.now();
  let p, ms, memory;
  try {
    p = await exec(process.execPath, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }).catch(e => e);
  } finally {
    ms = Math.round(performance.now() - start);
    memory = await stop();
  }
  const result = JSON.parse(p.stdout || '{}');
  console.log(id, result.status, result.id, ms, memory);
  assert.equal(result.calls, 2, result.error);
  assert.equal(result.batchLimits.concurrency, 2);
  assert.equal(result.batchLimits.paths, 132);
  assert.equal(result.batchLimits.reservedBytes, 2 ** 21);
  assert.equal(result.tasks.length, 2);
  const jobs = result.tasks.map((r, i) => {
    assert.equal(r.capabilities.engine, engine);
    assert.equal(r.workerLimits.policy, 'medium-v1');
    assert.equal(r.snapshotId, r.snapshot.id);
    assert.deepEqual(r.scope, [...parts.medium[i]].sort());
    return { i, status: r.status, error: r.errorCategory, run: r.id, model: r.actualModel,
      auth: r.authentication, changed: r.changedFiles.length, collected: r.guestWorkspace, patch: r.artifacts.diff };
  });
  const overlapMs = Math.min(...result.tasks.map(r => Date.parse(r.finishedAt))) -
    Math.max(...result.tasks.map(r => Date.parse(r.startedAt)));
  recordTrial(id, jobs, ms, memory, { batch: result.id, overlapMs, startMs: performance.timeOrigin + start });
  assert.equal(result.status, 'complete');
  assert.ok(overlapMs > 0);
}

async function trial(engine, mode, concurrency, round) {
  const id = [engine, mode, concurrency, round].join('-');
  console.log('start', id, new Date().toISOString());
  const jobs = [];
  const stop = await observe(engine);
  const start = performance.now();
  let ms, memory;
  try {
    for (let i = 0; i < parts[mode].length; i += concurrency) {
      const batch = await Promise.all(parts[mode].slice(i, i + concurrency).map((_, j) => job(engine, mode, i + j)));
      jobs.push(...batch);
      if (batch.some(j => j.status !== 'complete')) break;
    }
  } finally {
    ms = Math.round(performance.now() - start);
    memory = await stop();
  }
  recordTrial(id, jobs, ms, memory, { startMs: performance.timeOrigin + start });
}

function recordTrial(id, jobs, ms, memory, details = {}) {
  const dest = join(root, id);
  git('worktree', 'add', '--quiet', '--detach', dest, base);
  const patches = jobs.map(j => j.patch).filter(Boolean);
  if (patches.length) {
    git('-C', dest, 'apply', '--check', ...patches);
    git('-C', dest, 'apply', ...patches);
  }
  const got = Object.fromEntries(Object.keys(after).map(path => [path, readFileSync(join(dest, path), 'utf8')]));
  const matched = Object.keys(after).filter(path => got[path] === after[path]).length;
  for (const job of jobs) {
    if (job.run) job.timeline = JSON.parse(readFileSync(join(root, 'state', job.run, 'diagnostic.json'), 'utf8')).timeline;
  }
  const sample = { id, jobs, ms, ...memory, ...details, matched, hash: hash(got), correct: hash(got) === expected };
  appendFileSync(join(root, 'samples.jsonl'), JSON.stringify(sample) + '\n');
  console.log('sample', id, ms, memory, matched);
  assert.ok(jobs.every(j => j.status === 'complete' && j.model === 'gemini-4-neon-low' &&
    j.auth === 'authenticated' && j.collected === 'collected'), 'Check live receipts before continuing');
  if (!sample.correct) process.exitCode = 1;
}

for (let round = 1; round <= Number(rounds); round++) {
  if (only.length === 1 && only[0] === '--compare') {
    // Reverse the order on the second engine to balance cold filesystem caches.
    await trial('docker', 'medium', 2, round);
    await batchTrial('docker', round);
    await batchTrial('podman', round);
    await trial('podman', 'medium', 2, round);
    continue;
  }
  if (only.length === 1 && only[0] === '--batch') {
    for (const engine of ['docker', 'podman']) await batchTrial(engine, round);
    continue;
  }
  const order = [
    ['docker', 'medium', 2], ['docker', 'default', 2],
    ['podman', 'default', 2], ['podman', 'medium', 2],
    ['docker', 'default', 1], ['docker', 'medium', 1],
    ['podman', 'medium', 1], ['podman', 'default', 1],
  ];
  if (round % 2 === 0) order.reverse();
  for (const row of order) {
    if (!only.length || only.includes(row.join('-'))) await trial(...row, round);
  }
}
