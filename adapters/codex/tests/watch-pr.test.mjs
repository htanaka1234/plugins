import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const bunFixture = `
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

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
  if (upstreamArgs.includes('--status-only')) {
    console.log(JSON.stringify({ kind: 'STATUS', terminal: true, exitCode: 0, reason: 'status-only' }));
  } else {
    console.log(JSON.stringify({ kind: 'WAITING', terminal: false }));
    console.log(JSON.stringify({ kind: 'BLOCKER', terminal: true, exitCode: 4, blocker: { kind: 'failing-checks' } }));
    console.error('fixture watcher diagnostic');
    process.exitCode = 4;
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
  cpSync(join(repoRoot, 'adapters/codex/runtime'), runtime, { recursive: true });
  cpSync(join(repoRoot, 'pstack/skills/poteto-mode/scripts'), join(bundle, 'skills/poteto-mode/scripts'), {
    recursive: true,
    filter: (path) => !/(?:^|[\\/])node_modules(?:[\\/]|$)/.test(path),
  });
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
    run: (flags) => start('run', ['--cwd', project, '--', ...target, ...flags]),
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

test('watch-pr retries checks that span a changed head or base and refreshes its snapshot', async (t) => {
  const directory = scratch(t);
  const readerFile = join(directory, 'watch-pr-reader.mjs');
  cpSync(join(repoRoot, 'adapters/codex/runtime/watch-pr-reader.mjs'), readerFile);
  cpSync(join(repoRoot, 'pstack/skills/poteto-mode/scripts/watch-pr'), join(directory, 'watch-pr'), { recursive: true });
  const { VerifiedGitHubReader } = await import(pathToFileURL(readerFile));
  const context = { owner: 'fixture', repo: 'app', number: 23 };
  const firstHead = 'a'.repeat(40);
  const laterHead = 'b'.repeat(40);
  let facts = {
    context, headRefOid: firstHead, headRefName: 'feature', baseRefOid: 'c'.repeat(40), baseRefName: 'main',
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
