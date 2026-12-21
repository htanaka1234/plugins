import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { copyFixtureTree } from './fixture-files.mjs';

const exec = promisify(execFile);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const bunFixture = `
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [first, ...args] = process.argv.slice(2);
const cwd = realpathSync(process.cwd());
const record = (value) => appendFileSync(process.env.PSTACK_WATCH_FIXTURE_LOG, JSON.stringify({ cwd, ...value }) + '\\n');
if (first === '--version') {
  console.log('1.3.14');
} else if (first === 'install') {
  assert.deepEqual(JSON.parse(readFileSync('package.json', 'utf8')).dependencies, { commander: '14.0.0' });
  assert.match(readFileSync('bun.lock', 'utf8'), /commander@14\\.0\\.0/);
  record({ mode: 'install', args });
  const commander = join('node_modules', 'commander', 'package.json');
  mkdirSync(dirname(commander), { recursive: true });
  writeFileSync(commander, JSON.stringify({ name: 'commander', version: '14.0.0' }));
  const gate = process.env.PSTACK_WATCH_FIXTURE_INSTALL_GATE;
  if (gate) {
    for (let attempt = 0; !existsSync(gate); attempt += 1) {
      if (attempt >= 200) throw new Error('install gate was not released');
      await delay(25);
    }
  }
  if (process.env.PSTACK_WATCH_FIXTURE_FAIL_INSTALL === '1') {
    console.error('fixture installation failed');
    process.exitCode = 75;
  }
} else {
  assert.equal(first, '--no-install');
  const [entry, ...upstreamArgs] = args;
  assert.ok(existsSync(entry));
  record({ mode: 'run', args: upstreamArgs, entry: realpathSync(entry),
    ghHost: process.env.GH_HOST, ghPromptDisabled: process.env.GH_PROMPT_DISABLED });
  const gate = process.env.PSTACK_WATCH_FIXTURE_RUN_GATE;
  if (gate) {
    for (let attempt = 0; !existsSync(gate); attempt += 1) {
      if (attempt >= 200) throw new Error('run gate was not released');
      await delay(25);
    }
    assert.ok(existsSync(entry));
  }
  if (process.env.PSTACK_WATCH_FIXTURE_GH) {
    const { run } = await import(pathToFileURL(process.env.PSTACK_WATCH_FIXTURE_GH_RUNNER));
    process.exitCode = await run(dirname(entry));
  } else if (upstreamArgs.includes('--status-only')) {
    console.log(JSON.stringify({ kind: 'STATUS', terminal: true, exitCode: 0, reason: 'status-only' }));
  } else {
    console.log(JSON.stringify({ kind: 'WAITING', terminal: false }));
    console.log(JSON.stringify({ kind: 'BLOCKER', terminal: true, exitCode: 4, blocker: { kind: 'failing-checks' } }));
    console.error('fixture watcher diagnostic');
    process.exitCode = 4;
  }
}
`;

const githubFixture = `
import { spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const [phase, stalled, heartbeat, processes] = process.argv.slice(2);
if (phase === stalled) {
  const grandchild = spawn(process.execPath, ['-e', \
    'const fs = require("node:fs"); const timer = setInterval(() => fs.appendFileSync(process.argv[1], "."), 25); setTimeout(() => clearInterval(timer), 8000);',
    heartbeat], { stdio: 'ignore', windowsHide: true });
  writeFileSync(processes, JSON.stringify([process.pid, grandchild.pid]));
  await delay(6_500);
  appendFileSync(heartbeat, 'continued');
}
const facts = { isCrossRepository: false, headRefOid: 'a'.repeat(40), baseRefOid: 'b'.repeat(40), headRefName: 'feature', baseRefName: 'main',
  state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null, mergedAt: null, isDraft: false };
const responses = {
  facts, reviews: { endCursor: null, threads: [] },
  checks: { kind: 'checks', checks: [{ name: 'build', kind: 'passed', reportedState: 'SUCCESS', link: '', description: '', workflow: '' }] },
};
console.log(JSON.stringify(responses[phase]));
`;

const githubRunner = `
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

export async function run(cache) {
  const { VerifiedGitHubReader } = await import(pathToFileURL(join(cache, 'watch-pr-reader.mjs')));
  const { WatchDeadlineReached } = await import(pathToFileURL(join(cache, 'watch-pr-deadline.mjs')));
  const { runSimple } = await import(pathToFileURL(join(cache, 'watch-pr/policy.ts')));
  const exec = promisify(execFile);
  const context = { owner: 'fixture', repo: 'app', number: 23 };
  const read = async (phase) => JSON.parse((await exec(process.execPath, [process.env.PSTACK_WATCH_FIXTURE_GH, phase,
    process.env.PSTACK_WATCH_FIXTURE_STALLED_READ, process.env.PSTACK_WATCH_FIXTURE_HEARTBEAT ?? '',
    process.env.PSTACK_WATCH_FIXTURE_PROCESSES ?? ''], { windowsHide: true })).stdout);
  const reader = new VerifiedGitHubReader({
    readFacts: async () => ({ context, ...(await read('facts')) }),
    delegate: {
      reviewThreadPage: () => read('reviews'), checksFastPath: () => read('checks'),
      commitRollups: async () => [{ oid: 'a'.repeat(40), state: 'SUCCESS' }],
    },
  });
  try {
    const clock = { now: () => performance.now() / 1_000, observedAt: () => new Date().toISOString(), sleep: (s) => delay(s * 1_000) };
    const verdict = await runSimple({ contexts: [context], mode: 'single', statusOnly: false,
      options: { timeout: 0, interval: 1, sweepInterval: 1, maxQueryErrors: 1, allowDraft: false },
      dependencies: { reader, clock, emit: (event) => console.log(JSON.stringify(event)) } });
    console.log(JSON.stringify(verdict));
    return verdict.exitCode;
  } catch (error) {
    if (!(error instanceof WatchDeadlineReached)) throw error;
    await delay(7_000); // Keep the process tree intact for the real outer wrapper to stop.
    return 124;
  }
}
`;

function containedBy(parent, path) {
  const name = relative(parent, path);
  return name && !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`);
}

function fileDigests(root) {
  return Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [relative(root, path), createHash('sha256').update(readFileSync(path)).digest('hex')];
    }));
}

function scratch(t) {
  const temporaryRoot = join(repoRoot, 'dist');
  mkdirSync(temporaryRoot, { recursive: true });
  const directory = mkdtempSync(join(temporaryRoot, 'watch-pr 日本語 '));
  t.after(() => {
    assert.ok(containedBy(temporaryRoot, resolve(directory)));
    rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
  });
  return directory;
}

function fixture(t) {
  const directory = scratch(t);
  const bundle = join(directory, '読み取り パッケージ');
  const project = join(directory, '対象 repo');
  const state = join(directory, '監視 状態');
  const log = join(directory, 'Bun calls.ndjson');
  const bun = join(directory, 'fake Bun.mjs');
  const runtime = join(bundle, 'runtime');
  mkdirSync(project);
  copyFixtureTree(join(repoRoot, 'adapters/codex/runtime'), runtime);
  copyFixtureTree(join(repoRoot, 'pstack/skills/poteto-mode/scripts'), join(bundle, 'skills/poteto-mode/scripts'),
    (path) => !/(?:^|[\\/])node_modules(?:[\\/]|$)/.test(path));
  writeFileSync(bun, bunFixture);
  const launcher = join(runtime, 'watch-pr.mjs');
  const target = ['--owner', 'fixture', '--repo', 'app', '--pr', '23'];
  const start = (action, flags, extraEnv) => exec(process.execPath, [launcher, action, '--state-dir', state, ...flags], {
    cwd: directory,
    env: { ...process.env, GH_HOST: 'enterprise.example.invalid', GH_PROMPT_DISABLED: '0',
      PSTACK_BUN: bun, PSTACK_WATCH_FIXTURE_LOG: log, ...extraEnv },
    timeout: 15_000,
    windowsHide: true,
  });
  return {
    bundle,
    state,
    project,
    directory,
    target,
    setup: (env) => start('setup', [], env),
    run: (flags, env) => start('run', ['--cwd', project, '--', ...target, ...flags], env),
    calls: () => existsSync(log)
      ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
      : [],
  };
}

const needsSetup = (error) => {
  assert.ok(Number.isInteger(error.code) && error.code !== 0);
  assert.equal(error.stdout, '');
  assert.match(error.stderr, /setup/i);
  return true;
};

test('watch-pr prepares frozen production dependencies explicitly and reuses them', async (t) => {
  const { bundle, state, project, target, setup, run, calls } = fixture(t);
  const original = fileDigests(bundle);
  await assert.rejects(run(['--status-only']), needsSetup);
  assert.deepEqual(calls(), []);

  await setup();
  await setup();
  const { stdout } = await run(['--status-only']);
  assert.deepEqual(JSON.parse(stdout), { kind: 'STATUS', terminal: true, exitCode: 0, reason: 'status-only' });

  const [install, watcher] = calls();
  assert.deepEqual(calls().map(({ mode }) => mode), ['install', 'run']);
  assert.ok(containedBy(realpathSync(state), install.cwd));
  for (const flag of ['--frozen-lockfile', '--production', '--ignore-scripts']) assert.ok(install.args.includes(flag), flag);
  assert.equal(watcher.cwd, realpathSync(project));
  assert.ok(containedBy(realpathSync(state), watcher.entry));
  assert.equal(watcher.ghHost, 'github.com');
  assert.equal(watcher.ghPromptDisabled, '1');
  assert.deepEqual(watcher.args, [...target, '--status-only']);
  assert.deepEqual(fileDigests(bundle), original);
});

test('watch-pr keeps polling NDJSON, diagnostics, and blocker exit codes intact', async (t) => {
  const { target, setup, run, calls } = fixture(t);
  await setup();
  const flags = ['--interval', '0.1', '--timeout', '30'];
  await assert.rejects(run(flags), (error) => {
    assert.equal(error.code, 4);
    assert.deepEqual(error.stdout.trim().split('\n').map((line) => JSON.parse(line)), [
      { kind: 'WAITING', terminal: false },
      { kind: 'BLOCKER', terminal: true, exitCode: 4, blocker: { kind: 'failing-checks' } },
    ]);
    assert.match(error.stderr, /fixture watcher diagnostic/);
    return true;
  });
  assert.deepEqual(calls().at(-1).args, [...target, ...flags]);
});

test('watch-pr leaves a failed setup unreadable and can recover on retry', async (t) => {
  const { setup, run, calls } = fixture(t);
  await assert.rejects(setup({ PSTACK_WATCH_FIXTURE_FAIL_INSTALL: '1' }), /install/i);
  await assert.rejects(run(['--status-only']), needsSetup);
  assert.deepEqual(calls().map(({ mode }) => mode), ['install']);

  await setup();
  await run(['--status-only']);
  assert.deepEqual(calls().map(({ mode }) => mode), ['install', 'install', 'run']);
});

test('watch-pr concurrent setups publish one installation and expose no partial cache', async (t) => {
  const { directory, setup, run, calls } = fixture(t);
  const gate = join(directory, 'release install');
  const settle = (promise) => promise.then(() => ({ ok: true }), (error) => ({ ok: false, error }));
  const first = settle(setup({ PSTACK_WATCH_FIXTURE_INSTALL_GATE: gate }));
  let second;
  let results;
  try {
    for (let attempt = 0; !calls().length && attempt < 120; attempt += 1) await delay(25);
    assert.deepEqual(calls().map(({ mode }) => mode), ['install']);
    second = settle(setup());
    await assert.rejects(run(['--status-only']), needsSetup);
  } finally {
    writeFileSync(gate, 'released');
    results = await Promise.all([first, second].filter(Boolean));
  }
  assert.ok(results.some(({ ok }) => ok), results.map(({ error }) => error?.message).join('\n'));
  await run(['--status-only']);
  assert.deepEqual(calls().map(({ mode }) => mode), ['install', 'run']);
});

test('watch-pr setup prunes retired caches and quarantines while preserving an active watcher', async (t) => {
  const { bundle, state, directory, setup, run, calls } = fixture(t);
  await setup();
  const start = join(directory, 'continue watch');
  const active = run(['--status-only'], { PSTACK_WATCH_FIXTURE_RUN_GATE: start });
  // Observe the first run before changing the package to derive a new cache key.
  let previous;
  try {
    for (let attempt = 0; calls().length < 2 && attempt < 120; ++attempt) await delay(25);
    previous = dirname(calls().find(({ mode }) => mode === 'run').entry);
    const quarantine = `${previous}.invalid-12345678-1234-1234-1234-123456789abc`;
    mkdirSync(quarantine);
    const legacy = join(state, 'a'.repeat(64));
    mkdirSync(legacy);
    writeFileSync(join(legacy, '.ready'), basename(legacy));
    appendFileSync(join(bundle, 'runtime', 'watch-pr-entry.mjs'), '\n');

    await setup();
    assert.ok(existsSync(previous));
    assert.ok(existsSync(legacy));
    assert.ok(!existsSync(quarantine));
  } finally {
    writeFileSync(start, 'continue');
    await active;
  }

  await setup();
  assert.ok(!existsSync(previous));
  await run(['--status-only']);
});

async function readerFixture(t) {
  const directory = scratch(t);
  const readerFile = join(directory, 'watch-pr-reader.mjs');
  cpSync(join(repoRoot, 'adapters/codex/runtime/watch-pr-reader.mjs'), readerFile);
  cpSync(join(repoRoot, 'adapters/codex/runtime/watch-pr-deadline.mjs'), join(directory, 'watch-pr-deadline.mjs'));
  copyFixtureTree(join(repoRoot, 'pstack/skills/poteto-mode/scripts/watch-pr'), join(directory, 'watch-pr'));
  const { VerifiedGitHubReader } = await import(pathToFileURL(readerFile));
  const context = { owner: 'fixture', repo: 'app', number: 23 };
  const load = (file) => import(pathToFileURL(join(directory, 'watch-pr', file)));
  return { VerifiedGitHubReader, context, load };
}

test('watch-pr excludes fork children and blocks an explicit fork before fetching its reviews', async (t) => {
  const { VerifiedGitHubReader, context, load } = await readerFixture(t);
  const { discoverStack } = await load('github.ts');
  const { runSimple } = await load('policy.ts');
  const reader = new VerifiedGitHubReader({
    readFacts: async () => ({ context, state: 'OPEN', headRefOid: 'a', baseRefOid: 'b', isCrossRepository: true }),
    delegate: {
      openPullRequests: async () => [
        { number: 23, headRefName: 'feature', baseRefName: 'main', isCrossRepository: false },
        { number: 24, headRefName: 'foreign', baseRefName: 'feature', isCrossRepository: true },
        { number: 25, headRefName: 'local', baseRefName: 'feature', isCrossRepository: false },
      ],
      reviewThreadPage: () => assert.fail('read reviews from a fork'),
    },
  });
  const stack = await discoverStack(reader, context);
  assert.deepEqual(stack.map(({ number }) => number), [23, 25]);
  const verdict = await runSimple({
    contexts: [context], mode: 'single', statusOnly: true, options: { maxQueryErrors: 5 },
    dependencies: { reader, clock: { now: () => 0, observedAt: () => new Date(0).toISOString() } },
  });
  assert.equal(verdict.exitCode, 7);
  assert.equal(verdict.blocker.failure.retryable, false);
  assert.match(verdict.blocker.failure.detail, /fork/i);
  for (const isCrossRepository of [undefined, 'false']) {
    const unknown = new VerifiedGitHubReader({ readFacts: async () => ({ state: 'CLOSED', isCrossRepository }) });
    await assert.rejects(unknown.pullRequest(context), (error) => error.failure?.kind === 'missing-key');
  }
});

test('watch-pr strips control characters from review text in JSON and pretty output', async (t) => {
  const { VerifiedGitHubReader, context, load } = await readerFixture(t);
  const { resolveReviewThreads } = await load('github.ts');
  const { renderJson, renderPretty } = await load('render.ts');
  const firstComment = { authorLogin: 'reviewer', path: 'src/\rname.ts', line: 3, createdAt: '2025-01-01',
    body: '確認 \x1b[31mfix\x1b[0m\u202e\u200b\x00\x7f\x9b!\nREADY' };
  const reader = new VerifiedGitHubReader({
    delegate: { reviewThreadPage: async () => ({ endCursor: null, threads: [
      { id: 't1', firstComment, resolved: false }, { id: 't2', firstComment: null, resolved: false },
    ] }) },
  });
  const threads = await resolveReviewThreads(reader, context);
  const verdict = { kind: 'BLOCKER', blocker: { kind: 'review-threads', pr: context, threads } };
  const [first, second] = JSON.parse(renderJson(verdict)).blocker.threads;
  assert.equal(first.firstComment.body, '確認 fix! READY');
  assert.equal(first.firstComment.path, 'src/ name.ts');
  assert.equal(second.firstComment, null);
  assert.match(renderPretty(verdict), /src\/ name\.ts 3 reviewer .*確認 fix! READY\n/);
});

test('watch-pr retries checks that span a changed head or base and refreshes its snapshot', async (t) => {
  const { VerifiedGitHubReader, context } = await readerFixture(t);
  const firstHead = 'a'.repeat(40);
  const laterHead = 'b'.repeat(40);
  let facts = {
    context, isCrossRepository: false, headRefOid: firstHead, headRefName: 'feature', baseRefOid: 'c'.repeat(40), baseRefName: 'main',
    state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null, mergedAt: null, isDraft: false,
  };
  const check = { kind: 'checks', checks: [{ kind: 'passed', name: 'build', reportedState: 'SUCCESS' }] };
  let headMoves = true;
  const reader = new VerifiedGitHubReader({
    readFacts: async () => facts,
    delegate: {
      checksFastPath: async () => {
        if (headMoves) facts = { ...facts, headRefOid: laterHead };
        return check;
      },
      checkRollupPage: async () => {
        facts = { ...facts, baseRefOid: 'd'.repeat(40) };
        return { checks: [], endCursor: 'next-page' };
      },
      commitRollups: async () => [{ oid: firstHead, state: 'SUCCESS' }],
    },
  });
  const changed = (error) => error.failure?.retryable === true && /changed while reading/.test(error.message);

  assert.equal((await reader.pullRequest(context)).headRefOid, firstHead);
  await assert.rejects(reader.checksFastPath(context), changed);
  assert.equal((await reader.pullRequest(context)).headRefOid, laterHead);
  headMoves = false;
  assert.deepEqual(await reader.checksFastPath(context), check);
  await assert.rejects(reader.checkRollupPage(context, null), changed);
  await reader.pullRequest(context);
  await assert.rejects(reader.commitRollups(context), (error) =>
    error.failure?.retryable === true && /has not reported commit history/.test(error.message));
});

test('watch-pr bounds facts, review and check I/O and stops the complete process tree', async (t) => {
  const { directory, setup, run } = fixture(t);
  const gh = join(directory, 'mock gh.mjs');
  const runner = join(directory, 'monitor policy.mjs');
  writeFileSync(gh, githubFixture);
  writeFileSync(runner, githubRunner);
  const environment = { PSTACK_WATCH_FIXTURE_GH: gh, PSTACK_WATCH_FIXTURE_GH_RUNNER: runner };
  await setup();
  const baseline = await run(['--timeout', '0'], { ...environment, PSTACK_WATCH_FIXTURE_STALLED_READ: 'none' });
  assert.equal(JSON.parse(baseline.stdout).kind, 'READY');
  for (const phase of ['facts', 'reviews', 'checks']) {
    await t.test(phase, async () => {
      const heartbeat = join(directory, `${phase} heartbeat`);
      const processes = join(directory, `${phase} processes.json`);
      const started = performance.now();
      await assert.rejects(run(['--timeout=3'], {
        ...environment, PSTACK_WATCH_FIXTURE_STALLED_READ: phase,
        PSTACK_WATCH_FIXTURE_HEARTBEAT: heartbeat, PSTACK_WATCH_FIXTURE_PROCESSES: processes,
      }), (error) => {
        assert.equal(error.code, 5);
        const events = error.stdout.trim().split('\n').map((line) => JSON.parse(line));
        assert.deepEqual(events.map(({ kind, terminal, exitCode }) => ({ kind, terminal, exitCode })),
          [{ kind: 'TIMEOUT', terminal: true, exitCode: 5 }]);
        assert.doesNotMatch(error.stderr, /Could not confirm/);
        return true;
      });
      assert.ok(performance.now() - started < 6_000, 'did not wait for the delayed GitHub response');
      const pids = JSON.parse(readFileSync(processes, 'utf8'));
      const size = readFileSync(heartbeat).length;
      await delay(100);
      assert.equal(readFileSync(heartbeat).length, size, 'a GitHub grandchild was still running');
      for (const pid of pids) {
        try {
          process.kill(pid, 0);
        } catch (error) {
          if (error.code === 'ESRCH') continue;
          throw error;
        }
        if (process.platform === 'linux') {
          try {
            assert.match(readFileSync(`/proc/${pid}/stat`, 'utf8'), /\) Z /);
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        } else {
          assert.fail(`process ${pid} was still running`);
        }
      }
    });
  }
});
