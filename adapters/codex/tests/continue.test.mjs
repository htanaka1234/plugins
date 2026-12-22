import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const plugin = join(root, 'harness', 'pstack', 'codex');
const cli = join(plugin, 'runtime', 'continue.mjs');
const firstSession = '00000000-0000-0000-0000-000000000001';
const secondSession = '00000000-0000-0000-0000-000000000002';

const fakeCodex = String.raw`
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const args = process.argv.slice(2);
const data = process.env.CONTINUATION_FIXTURE;
const mode = process.env.CONTINUATION_MODE;
if (args.includes('--help')) {
  console.log('--json --sandbox --cd --output-schema --output-last-message');
} else if (args.includes('mcp')) {
  console.log('[]');
} else {
  const event = (value) => console.log(JSON.stringify(value));
  const prompt = readFileSync(0, 'utf8');
  const step = prompt.match(/Continuation step: (first|second)\./)?.[1];
  assert.ok(step, prompt);
  assert.equal(args.at(-1), '-');
  const resumed = args.includes('resume');
  const originalTask = new RegExp('ORIGINAL_' + step.toUpperCase());
  assert.match(prompt, originalTask);
  if (resumed) {
    assert.doesNotMatch(prompt, /--- BEGIN /);
    assert.match(prompt, /The fixed task is saved at/);
  } else {
    assert.match(prompt, /--- BEGIN /);
  }
  const id = '00000000-0000-0000-0000-00000000000' + (step === 'first' ? '1' : '2');
  if (resumed) assert.equal(args.at(-2), id);
  const network = args.find((arg) => arg.startsWith('sandbox_workspace_write.network_access='));
  appendFileSync(join(data, 'launches.jsonl'), JSON.stringify({ step, resumed, id, network, pid: process.pid }) + '\n');
  if (mode === 'uncertain' && !existsSync(join(data, 'first-launch-failed'))) {
    writeFileSync(join(data, 'first-launch-failed'), 'no session was recorded');
    console.error('Error: failed to initialize in-process app-server client: Access is denied. (os error 5)');
    process.exit(7);
  }
  event({ type: 'thread.started', thread_id: id });
  event({ type: 'turn.started' });
  if (!resumed && mode !== 'cleanup') appendFileSync('effects.txt', step + '\n');
  if (!resumed && mode === 'reused-pid' && step === 'second') process.exit(7);
  if (!resumed && (mode === 'pause' && step === 'second' || mode === 'timeout' && step === 'first')) {
    writeFileSync(join(data, 'waiting'), 'ready');
    await wait(60_000);
  }
  if (mode === 'crash' && step === 'first') {
    writeFileSync(join(data, 'waiting'), 'ready');
    while (!existsSync(join(data, 'release'))) await wait(25);
  }
  const knownInput = '\u78ba\u8a8d\u6e08\u307f\u306e\u8ffd\u52a0\u60c5\u5831';
  const blocked = ['blocked', 'cleanup'].includes(mode) && step === 'second' && !prompt.includes(knownInput);
  const report = {status:blocked ? 'blocked' : 'complete', summary:blocked ? 'Need the confirmed input' : 'Step ' + step,
    verification:[{command:'test fixture',outcome:'passed',output:step}],findings:[]};
  event({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(report) } });
  event({ type: 'turn.completed', model: 'gpt-fixture' });
  // The crash case leaves a partial last-message file and a truncated trailing
  // event; the complete terminal event must still recover its checkpoint.
  const crash = mode === 'crash' && step === 'first';
  writeFileSync(args[args.indexOf('--output-last-message') + 1], crash ? '{' : JSON.stringify(report));
  if (crash) process.stdout.write('{');
}
`;

const signalShim = String.raw`
import { existsSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv[1]?.endsWith('continue.mjs')) {
  const timer = setInterval(() => {
    if (existsSync(join(process.env.CONTINUATION_FIXTURE, 'interrupt'))) {
      clearInterval(timer);
      process.emit(process.env.CONTINUATION_SIGNAL);
    }
  }, 15);
  timer.unref();
}
`;

async function until(check, description, timeoutMs = 15_000) {
  const before = Date.now() + timeoutMs;
  do {
    if (check()) return;
    await wait(35);
  } while (Date.now() < before);
  throw new Error(`Timed out waiting for ${description}.`);
}

function fixture(t, mode) {
  const scratch = join(root, 'dist');
  mkdirSync(scratch, { recursive: true });
  const parent = realpathSync(scratch);
  const directory = mkdtempSync(join(parent, 'pstack-continuation-日本語 '));
  const repo = join(directory, 'git repo');
  const store = join(directory, '状態 store');
  const plan = join(directory, 'plan.json');
  const mock = join(directory, 'fixture.mjs');
  const shim = join(directory, 'signal.mjs');
  t.after(() => {
    assert.equal(dirname(realpathSync(directory)), parent);
    rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
  });
  mkdirSync(repo);
  mkdirSync(join(directory, 'codex home'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '--template=');
  git('config', 'user.name', 'pstack fixture');
  git('config', 'user.email', 'pstack@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'effects.txt'), 'baseline\n');
  git('add', 'effects.txt');
  git('commit', '-m', 'fixture baseline');
  writeFileSync(plan, JSON.stringify({ steps: [{ id: 'first', taskFile: 'first.md' }, { id: 'second', taskFile: 'second.md' }] }));
  writeFileSync(join(directory, 'first.md'), 'ORIGINAL_FIRST');
  writeFileSync(join(directory, 'second.md'), 'ORIGINAL_SECOND');
  writeFileSync(mock, fakeCodex);
  writeFileSync(shim, signalShim);
  const env = { ...process.env, CODEX_HOME: join(directory, 'codex home'), PSTACK_CODEX: mock,
    CONTINUATION_FIXTURE: directory, CONTINUATION_MODE: mode };

  function call(args, signal) {
    const nodeArgs = [cli, ...args];
    if (signal) nodeArgs.unshift('--import', pathToFileURL(shim).href);
    const child = spawn(process.execPath, nodeArgs, { cwd: repo,
      env: { ...env, ...(signal && { CONTINUATION_SIGNAL: signal }) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const done = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        try {
          resolve({ code, signal, stdout, stderr, state: stdout.trim() ? JSON.parse(stdout) : null });
        } catch (error) {
          reject(new Error(`Unexpected continuation output: ${stderr}${stdout}`, { cause: error }));
        }
      });
    });
    return { child, done };
  }

  return {
    directory, repo, store, plan, git,
    start: (options = [], signal) => call(['start', '--plan', plan, '--cwd', repo, '--state-dir', store, ...options], signal),
    resume: (run, ...options) => call(['resume', '--run', run, ...options]).done,
    status: (run) => call(['status', '--run', run]).done,
    runs: () => join(store, readdirSync(store).find((name) => name.startsWith('continuation-'))),
    launches: () => readFileSync(join(directory, 'launches.jsonl'), 'utf8').trim().split('\n').map((row) => JSON.parse(row)),
    waitPoint: () => until(() => existsSync(join(directory, 'waiting')), 'in-flight step'),
  };
}

test('a different model stops the plan before the next step and persists evidence', async t => {
  const f = fixture(t, 'mismatch');
  mkdirSync(join(f.repo, '.codex'));
  writeFileSync(join(f.repo, '.codex', 'pstack.json'), JSON.stringify({ model: 'gpt-requested' }));
  const stopped = await f.start().done;
  assert.equal(stopped.state?.status, 'needs-review', stopped.stderr);
  const { state } = await f.status(f.runs());
  assert.equal(f.launches().length, 1);
  const [attempt] = state.attempts;
  assert.deepEqual([attempt.requestedProvider, attempt.actualModel, attempt.modelSource, attempt.egress,
    attempt.scopeCount, attempt.errorCategory], ['codex', 'gpt-fixture', 'exec-event', 'disabled', null, 'model-unverified']);
});

test('cleanup keeps a clean incomplete continuation and removes it after completion', async (t) => {
  const f = fixture(t, 'cleanup');
  const cleanup = () => JSON.parse(execFileSync(process.execPath, [join(plugin, 'runtime', 'pstack.mjs'),
    'cleanup', '--cwd', f.repo, '--state-dir', f.store], { encoding: 'utf8' }));
  const blocked = await f.start().done;
  assert.equal(blocked.state.status, 'blocked');
  const { worktree } = blocked.state;
  assert.equal(cleanup().worktrees.find((entry) => entry.worktree === worktree).status, 'retained');
  assert.ok(existsSync(worktree));

  const run = f.runs();
  const message = join(f.directory, 'confirmed.md');
  writeFileSync(message, '確認済みの追加情報');
  const completed = await f.resume(run, '--message-file', message);
  assert.equal(completed.state.status, 'complete');
  assert.equal(cleanup().worktrees.find((entry) => entry.worktree === worktree).status, 'removed');
  assert.equal(existsSync(worktree), false);
  assert.equal((await f.status(run)).state.status, 'complete');
});

test('a review can resume after a rejected initial snapshot is fixed', async (t) => {
  const f = fixture(t, 'normal');
  const head = f.git('rev-parse', 'HEAD').trim();
  f.git('update-index', '--add', '--cacheinfo', `160000,${head},new module`);

  const rejected = await f.start(['--kind', 'review']).done;
  assert.equal(rejected.code, 1, rejected.stderr + rejected.stdout);
  assert.match(rejected.state.reason, /changed submodules/);
  assert.equal(existsSync(rejected.state.worktree), false);

  f.git('update-index', '--force-remove', '--', 'new module');
  const resumed = await f.resume(f.runs());
  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
  assert.deepEqual(f.launches().map(({ step }) => step), ['first', 'second']);
});

test('after a hangup, the plan resumes by session ID and skips completed checkpoints', { timeout: 45_000 }, async (t) => {
  const f = fixture(t, 'pause');
  const start = f.start([], process.platform === 'win32' ? 'SIGHUP' : undefined);
  await f.waitPoint();
  if (process.platform === 'win32') writeFileSync(join(f.directory, 'interrupt'), 'stop');
  else start.child.kill('SIGHUP');
  const stopped = await start.done;
  assert.equal(stopped.code, 130, stopped.stderr + stopped.stdout);
  assert.equal(stopped.state.status, 'interrupted');
  assert.equal(stopped.state.steps[0].status, 'complete');
  assert.equal(stopped.state.attempts[1].sessionId, secondSession);
  assert.deepEqual(f.launches().map(({ step, resumed }) => [step, resumed]), [['first', false], ['second', false]]);
  const run = f.runs();
  assert.equal((await f.status(run)).state.status, 'interrupted');
  const olderState = JSON.parse(readFileSync(join(run, 'run.json'), 'utf8'));
  delete olderState.allowNetwork;
  writeFileSync(join(run, 'run.json'), JSON.stringify(olderState));
  writeFileSync(join(f.directory, 'second.md'), 'UNEXPECTED_REPLACEMENT');
  const resumed = await f.resume(run);
  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
  assert.equal(resumed.state.attempts[2].sessionId, secondSession);
  assert.equal(resumed.state.steps[0].completedBy, 1);
  assert.equal(resumed.state.steps[1].completedBy, 3);
  const effects = readFileSync(join(resumed.state.worktree, 'effects.txt'), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(effects, 'baseline\nfirst\nsecond\n');
  assert.match(readFileSync(join(f.repo, 'effects.txt'), 'utf8'), /^baseline\r?\n$/);
  assert.equal((await f.resume(run)).state.attempts.length, 3);
  assert.deepEqual(f.launches().map(({ step, resumed }) => [step, resumed]), [['first', false], ['second', false], ['second', true]]);
  assert.ok(f.launches().every(({ network }) => network === 'sandbox_workspace_write.network_access=false'));
});

test('a restarted runner recovers a terminal receipt even when the checkpoint write never ran', { timeout: 45_000 }, async (t) => {
  const f = fixture(t, 'crash');
  const start = f.start();
  await f.waitPoint();
  const [first] = f.launches();
  assert.equal(first.id, firstSession);
  assert.ok(start.child.kill('SIGKILL'));
  await start.done;
  try {
    const occupied = await f.resume(f.runs());
    assert.equal(occupied.code, 4, occupied.stderr + occupied.stdout);
    assert.match(occupied.state.reason, /still has a live process/);
    assert.equal(f.launches().length, 1);
  } finally {
    writeFileSync(join(f.directory, 'release'), 'finish');
  }
  await until(() => {
    try {
      process.kill(first.pid, 0);
      return false;
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      return true;
    }
  }, 'detached fixture exit');
  const state = (await f.resume(f.runs())).state;
  assert.equal(state.status, 'complete', JSON.stringify(state));
  assert.equal(state.attempts[0].recovered, true);
  assert.equal(state.steps[0].completedBy, 1);
  assert.equal(state.steps[1].completedBy, 2);
  assert.deepEqual(f.launches().map(({ step, resumed }) => [step, resumed]), [['first', false], ['second', false]]);
});

test('an explicitly stopped attempt can resume when an unrelated process holds its old PID', { timeout: 30_000 }, async (t) => {
  const f = fixture(t, 'reused-pid');
  const failed = await f.start().done;
  assert.equal(failed.code, 1, failed.stderr + failed.stdout);
  const [, attempt] = failed.state.attempts;
  assert.equal(attempt.sessionId, secondSession);
  const run = f.runs();
  attempt.pid = process.pid;
  attempt.status = 'running';
  delete attempt.process;
  writeFileSync(join(run, 'run.json'), JSON.stringify(failed.state));

  const guarded = await f.resume(run, '--retry-incomplete');
  assert.equal(guarded.code, 4, guarded.stderr + guarded.stdout);
  assert.match(guarded.state.reason, /still has a live process/);
  assert.equal(f.launches().length, 2);

  const resumed = await f.resume(run, '--assume-stopped');
  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
  assert.equal(resumed.state.steps[0].completedBy, 1);
  assert.equal(resumed.state.attempts[2].sessionId, secondSession);
  assert.deepEqual(f.launches().map(({ step, resumed }) => [step, resumed]), [
    ['first', false], ['second', false], ['second', true],
  ]);
  const effects = readFileSync(join(resumed.state.worktree, 'effects.txt'), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(effects, 'baseline\nfirst\nsecond\n');
});

test('the saved attempt budget still applies after a restart', { timeout: 30_000 }, async (t) => {
  const f = fixture(t, 'normal');
  const first = await f.start(['--max-attempts', '1']).done;
  assert.equal(first.code, 3, first.stderr + first.stdout);
  assert.equal(first.state.steps[0].status, 'complete');
  assert.equal(first.state.steps[1].status, 'pending');
  assert.equal((await f.resume(f.runs())).code, 3);
  assert.deepEqual(f.launches().map(({ step }) => step), ['first']);
});

test('a step without a saved session requires explicit reconciliation before it can start again', { timeout: 30_000 }, async (t) => {
  const f = fixture(t, 'uncertain');
  const failed = await f.start().done;
  assert.equal(failed.code, 1, failed.stderr + failed.stdout);
  assert.match(failed.state.reason, process.platform === 'win32' ? /app-server.*access denied/i : /did not produce a completed structured report/i);
  assert.equal(failed.state.attempts[0].sessionId, null);
  const guarded = await f.resume(f.runs());
  assert.equal(guarded.code, 4);
  const assumedStopped = await f.resume(f.runs(), '--assume-stopped');
  assert.equal(assumedStopped.code, 4, assumedStopped.stderr + assumedStopped.stdout);
  assert.equal(f.launches().length, 1);
  const retried = await f.resume(f.runs(), '--retry-incomplete');
  assert.equal(retried.code, 0, retried.stderr + retried.stdout);
  assert.deepEqual(f.launches().map(({ step, resumed }) => [step, resumed]), [['first', false], ['first', false], ['second', false]]);
});

test('an expired deadline blocks launches until a resume explicitly renews it', { timeout: 35_000 }, async (t) => {
  const f = fixture(t, 'timeout');
  const original = await f.start(['--timeout-seconds', '4', '--max-attempts', '3']).done;
  assert.equal(original.code, 3, original.stderr + original.stdout);
  assert.equal(original.state.status, 'limited');
  const after = await f.resume(f.runs());
  assert.equal(after.code, 3, after.stderr + after.stdout);
  assert.equal(after.state.attempts.length, original.state.attempts.length);
  assert.equal(after.state.deadline, original.state.deadline);
  assert.equal(after.state.steps[1].status, 'pending');
  const extended = await f.resume(f.runs(), '--timeout-seconds', '60');
  assert.equal(extended.code, 0, extended.stderr + extended.stdout);
  assert.ok(Date.parse(extended.state.deadline) > Date.parse(original.state.deadline));
  assert.deepEqual(extended.state.limits, { maxAttempts: 3, timeoutSeconds: 60 });
  assert.equal(extended.state.attempts[1].sessionId, firstSession);
  assert.deepEqual(f.launches().map(({ step, resumed }) => [step, resumed]), [['first', false], ['first', true], ['second', false]]);
  const completed = await f.resume(f.runs(), '--timeout-seconds', '120');
  assert.equal(completed.state.deadline, extended.state.deadline);
  assert.equal(completed.state.attempts.length, 3);
});

test('a blocked step accepts a saved user message in its existing session and retains network consent', { timeout: 30_000 }, async (t) => {
  const f = fixture(t, 'blocked');
  const reviewer = await f.start(['--kind', 'review', '--allow-network']).done;
  assert.equal(reviewer.code, 1);
  assert.match(reviewer.stderr, /only available for worker/);
  const blocked = await f.start(['--allow-network']).done;
  assert.equal(blocked.code, 2, blocked.stderr + blocked.stdout);
  assert.equal(blocked.state.allowNetwork, true);
  const run = f.runs();
  const changedPolicy = await f.resume(run, '--allow-network');
  assert.equal(changedPolicy.code, 1);
  assert.match(changedPolicy.stderr, /Unknown option/);

  const source = join(f.directory, 'user response.md');
  const message = '確認済みの追加情報\n';
  writeFileSync(source, message);
  const expired = { ...blocked.state, deadline: '2000-01-01T00:00:00.000Z' };
  writeFileSync(join(run, 'run.json'), JSON.stringify(expired));
  const saved = await f.resume(run, '--message-file', source);
  assert.equal(saved.code, 3, saved.stderr + saved.stdout);
  assert.equal(saved.state.attempts.length, 2);
  assert.equal(saved.state.steps[1].messages.length, 1);
  const repeated = await f.resume(run, '--message-file', source);
  assert.deepEqual(repeated.state.steps[1].messages, saved.state.steps[1].messages);
  writeFileSync(source, 'updated outside the saved run');

  const resumed = await f.resume(run, '--timeout-seconds', '60');
  assert.equal(resumed.code, 0, resumed.stderr + resumed.stdout);
  assert.equal(resumed.state.steps[0].completedBy, 1);
  assert.equal(resumed.state.steps[0].messages, undefined);
  const second = resumed.state.steps[1];
  assert.equal(readFileSync(join(run, second.file), 'utf8'), 'ORIGINAL_SECOND');
  const [evidence] = second.messages;
  assert.deepEqual(resumed.state.attempts[2].messageFiles, [{ file: evidence.file, sha256: evidence.sha256 }]);
  assert.equal(readFileSync(join(run, evidence.file), 'utf8'), message);
  assert.equal(resumed.state.attempts[2].sessionId, secondSession);
  assert.deepEqual(f.launches().map(({ step, resumed, network }) => [step, resumed, network]), [
    ['first', false, 'sandbox_workspace_write.network_access=true'],
    ['second', false, 'sandbox_workspace_write.network_access=true'],
    ['second', true, 'sandbox_workspace_write.network_access=true'],
  ]);
});
