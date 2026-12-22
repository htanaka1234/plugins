import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import test from 'node:test';
import { codexTurnModel, readCodexEvents } from '../runtime/codex-session.mjs';
import { resolveAgent, validateAgentConfig } from '../runtime/agent-config.mjs';
import { copyFixtureTree } from './fixture-files.mjs';
import { readHandoff } from '../runtime/handoff.mjs';
import { repairLoop } from '../runtime/repair.mjs';

const exec = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

const mockCodex = `
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const mcpMode = process.env.PSTACK_FIXTURE_MCP || '';
const mcpTable = 'mcp_servers={"github.com"={enabled=false},"test_mcp"={enabled=false}}';
if (args[0] === '--version') {
  console.log(process.env.PSTACK_FIXTURE_VERSION || 'codex-cli fixture');
} else if (args[0] === 'login') {
  console.log('Fixture login active');
} else if (args.includes('--help')) {
  console.log('--json --sandbox --cd --output-schema --output-last-message');
} else if (args[1] === 'models') {
  assert.equal(process.env.PSTACK_FIXTURE_CATALOG, '1', 'the execution path must defer model admission to Codex');
  assert.deepEqual(args, ['debug', 'models']);
  console.log(JSON.stringify({ models: [{ slug: 'provider/active-model', supported_reasoning_levels: [{ effort: 'high' }] }] }));
} else if (args.includes('mcp')) {
  assert.deepEqual(args.slice(-3), ['mcp', 'list', '--json']);
  if (mcpMode) {
    const override = args.find((arg) => arg.startsWith('mcp_servers='));
    if (override) assert.equal(override, mcpTable);
    const enabled = !override || mcpMode === 'unsupported';
    console.log(JSON.stringify([{ name: 'github.com', enabled }, { name: 'test_mcp', enabled }, { name: 'previously.disabled', enabled: false }]));
  } else {
    console.log(JSON.stringify([{ name: 'test_mcp', enabled: true }]));
  }
} else {
  const arg = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(arg('--ask-for-approval'), 'never');
  assert.ok(args.includes('shell_environment_policy.set.PSTACK_DELEGATION_DEPTH="1"'));
  assert.equal(process.env.PSTACK_DELEGATION_DEPTH, '1');
  assert.ok(args.includes(mcpMode ? mcpTable : 'mcp_servers.test_mcp.enabled=false'));
  for (const feature of ['apps', 'hooks', 'plugins']) {
    assert.equal(args[args.indexOf(feature) - 1], '--disable');
  }
  assert.equal(resolve(arg('--cd')).toLowerCase(), process.cwd().toLowerCase());
  assert.equal(process.env.GIT_INDEX_FILE, undefined);
  assert.equal(process.env.GIT_DIR, undefined);
  assert.equal(args.at(-1), '-');
  const prompt = readFileSync(0, 'utf8');
  if (prompt.includes('worker nested launch')) {
    const env = { ...process.env };
    delete env.PSTACK_DELEGATION_DEPTH;
    mkdirSync('nested-cwd');
    const nested = spawnSync(process.execPath, [env.PSTACK_FIXTURE_RUNNER, 'run'], {
      cwd: 'nested-cwd', env, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(nested.status, 2);
    assert.equal(JSON.parse(nested.stdout).errorCategory, 'delegation-depth');
    assert.match(nested.stderr, /Terminal workers cannot start another Pstack agent run/);
  }
  if (prompt.includes('APP_SERVER_ACCESS_DENIED')) {
    console.error('startup warning '.repeat(800));
    console.error('Error: failed to initialize in-process app-server client: アクセスが拒否されました。 (os error 5)');
    process.exit(1);
  }
  for (const text of ['Pinned Codex harness', 'Pinned worker', 'Pinned role', 'Pinned Poteto', '日本語 task']) {
    assert.ok(prompt.includes(text), text);
  }
  const readOnly = arg('--sandbox') === 'read-only';
  if (readOnly) {
    assert.ok(prompt.includes('Pinned interrogate'));
    assert.ok(prompt.includes('Git-visible untracked files'));
    assert.ok(!args.some((arg) => arg.startsWith('sandbox_workspace_write.network_access=')));
    if (prompt.includes('review dirty')) {
      assert.ok(prompt.includes('excludes these untracked nested Git repositories: "別 worktree/"'));
    }
  } else {
    assert.equal(arg('--sandbox'), 'workspace-write');
    assert.ok(args.includes('sandbox_workspace_write.writable_roots=[]'));
    const optedIn = prompt.includes('worker B');
    assert.ok(args.includes('sandbox_workspace_write.network_access=' + optedIn));
    if (optedIn) {
      assert.equal(arg('--model'), 'provider/active-model');
      assert.ok(args.includes('model_reasoning_effort="max"'));
    }
    assert.equal(readFileSync('既存 テキスト.txt', 'utf8').replaceAll('\\r\\n', '\\n'), 'first\\nsecond\\nthird\\n');
    const namedWorker = prompt.includes('worker B') ? 'B' : 'A';
    if (!prompt.includes('worker clean')) writeFileSync('worker-' + namedWorker + '.txt', namedWorker);
  }
  if (prompt.includes('BAD_RESULT')) {
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fixture-session' }));
    console.log(JSON.stringify({ type: 'turn.completed', model: args.includes('--model') ? arg('--model') : undefined }));
  } else {
    const status = prompt.includes('BLOCKED_RESULT') ? 'blocked' : 'complete';
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fixture-session' }));
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'node --version' } }));
    console.log(JSON.stringify({ type: 'turn.completed', model: args.includes('--model') ? arg('--model') : undefined }));
    writeFileSync(arg('--output-last-message'), JSON.stringify({ status, summary: 'Fixture response', verification: [], findings: [] }));
  }
}
`;

function fixture(t) {
  const temporaryRoot = join(repoRoot, 'dist');
  mkdirSync(temporaryRoot, { recursive: true });
  const directory = mkdtempSync(join(temporaryRoot, 'pstack 日本語 '));
  t.after(() => {
    const target = relative(temporaryRoot, resolve(directory));
    assert.ok(target && !isAbsolute(target) && !target.startsWith(`..${sep}`) && target !== '..');
    rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
  });
  const gitRoot = join(directory, '検証 git');
  const plugin = join(directory, 'pstack package');
  const state = join(directory, '作業 ログ');
  mkdirSync(gitRoot);
  function git(args, cwd = gitRoot) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  git(['init', '--template=']);
  git(['config', 'user.email', 'pstack-test@example.invalid']);
  git(['config', 'user.name', 'pstack test']);
  git(['config', 'commit.gpgsign', 'false']);
  git(['config', 'diff.context', '0']);
  const tracked = '既存 テキスト.txt';
  const untracked = '未追跡 ファイル.txt';
  const binary = 'binary.bin';
  const initialText = 'first\r\nsecond\r\nthird\r\n';
  writeFileSync(join(gitRoot, '.gitattributes'), '* -text\n');
  writeFileSync(join(gitRoot, tracked), initialText);
  writeFileSync(join(gitRoot, binary), Buffer.from([0, 1, 2]));
  git(['add', '.']);
  git(['commit', '-m', 'snapshot base']);
  writeFileSync(join(gitRoot, tracked), 'first\r\nSTAGED\r\nthird\r\n');
  writeFileSync(join(gitRoot, binary), Buffer.from([0, 1, 77]));
  git(['add', '--', tracked, binary]);
  writeFileSync(join(gitRoot, tracked), 'UNSTAGED\r\nSTAGED\r\nthird\r\n');
  writeFileSync(join(gitRoot, untracked), 'untracked\n');
  copyFixtureTree(join(repoRoot, 'adapters/codex/runtime'), join(plugin, 'runtime'));
  for (const [file, content] of Object.entries({
    'docs/harness/codex.md': 'Pinned Codex harness',
    'skills/poteto-mode/worker.md': 'Pinned worker',
    'agents/poteto-agent.md': 'Pinned role',
    'skills/poteto-mode/SKILL.md': 'Pinned Poteto',
    'skills/interrogate/SKILL.md': 'Pinned interrogate',
  })) {
    const path = join(plugin, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const mock = join(directory, 'codex mock.mjs');
  writeFileSync(mock, mockCodex);

  const runner = join(plugin, 'runtime', 'pstack.mjs');
  const env = { ...process.env, CODEX_HOME: join(directory, 'codex home'), PSTACK_CODEX: mock, PSTACK_FIXTURE_RUNNER: runner };
  function start(kind, task, more = [], extra = {}) {
    const taskPath = join(directory, `${task}.md`);
    writeFileSync(taskPath, `日本語 task: ${task}`);
    const skill = kind === 'review' ? 'interrogate' : 'poteto-mode';
    return exec(process.execPath, [runner, 'run', '--kind', kind, '--skill', skill, '--cwd', gitRoot,
      '--task-file', taskPath, '--state-dir', state, ...more], {
      cwd: directory,
      env: { ...env, GIT_INDEX_FILE: join(gitRoot, '.git', 'index'), GIT_DIR: join(gitRoot, '.git'), ...extra },
      windowsHide: true,
    });
  }
  return { gitRoot, git, state, tracked, untracked, binary, start, runner, env, plugin };
}

test('a run with an unknown skill does not allocate a worktree or run directory', async (t) => {
  const { git, state, start } = fixture(t);
  const worktrees = git(['worktree', 'list', '--porcelain', '-z']);

  await assert.rejects(start('worker', 'unknown skill', ['--skill', 'potato-mode']), /potato-mode/);

  assert.equal(git(['worktree', 'list', '--porcelain', '-z']), worktrees);
  assert.equal(existsSync(state), false);
});

test('a clean native review removes its worktree after preserving evidence', async (t) => {
  const { git, gitRoot, untracked, start } = fixture(t);
  git(['reset', '--hard', 'HEAD']);
  rmSync(join(gitRoot, untracked));
  const original = git(['worktree', 'list', '--porcelain', '-z']);

  const { stdout } = await start('review', 'review clean');
  const result = JSON.parse(stdout);
  assert.equal(git(['worktree', 'list', '--porcelain', '-z']), original);
  assert.equal(existsSync(result.worktree), false);
  assert.equal(result.worktreeCleanup.status, 'removed');
  assert.deepEqual(JSON.parse(readFileSync(result.artifacts.result, 'utf8')), result);
  assert.match(readFileSync(result.artifacts.events, 'utf8'), /turn.completed/);
});

test('opt-in handoff replaces inline copies but preserves the original run receipt', async (t) => {
  const { start } = fixture(t);
  const result = JSON.parse((await start('review', 'review clean', ['--handoff'])).stdout);
  const receipt = JSON.parse(readFileSync(result.artifacts.result, 'utf8'));
  assert.equal(result.response, undefined);
  assert.equal(result.report.summary, undefined);
  assert.equal(readHandoff(result.handoff), receipt.response);
  assert.equal(receipt.response, receipt.report.summary);
});

test('repair re-delegates changed public failures through separate CLI handoffs', async (t) => {
  const { start } = fixture(t);
  const receipts = new Set();
  const requests = [];
  const result = await repairLoop({
    initial: 'a', maxRounds: 2,
    verify(source) {
      const missing = [...'abc'].filter(c => !source.includes(c));
      return { pass: !missing.length, feedback: missing.map(c => ({ pass: false, missing: c })) };
    },
    async investigate({ source, feedback }) {
      requests.push([source, feedback.map(f => f.missing)]);
      const { stdout } = await start('review', 'review clean missing ' + feedback.map(f => f.missing).join(' '), ['--handoff']);
      const run = JSON.parse(stdout);
      assert.equal(run.status, 'complete');
      receipts.add(run.artifacts.result);
      return readHandoff(run.handoff);
    },
    revise({ source, advice, feedback }) {
      assert.equal(advice, 'Fixture response');
      return source + feedback[0].missing;
    },
  });
  assert.deepEqual(requests, [['a', ['b', 'c']], ['ab', ['c']]]);
  assert.equal(receipts.size, 2);
  assert.equal(result.reason, 'passed');
});

test('a terminal checkout blocks nested delegation even when its shell filters the depth variable', async (t) => {
  const { start } = fixture(t);
  const result = JSON.parse((await start('worker', 'worker nested launch')).stdout);
  assert.equal(result.status, 'complete');
});

test('cleanup previews and removes clean finished workers and keeps dirty or explicitly retained worktrees', async (t) => {
  const { git, gitRoot, tracked, untracked, state, start, runner } = fixture(t);
  git(['reset', '--hard', 'HEAD']);
  rmSync(join(gitRoot, untracked));
  const kept = JSON.parse((await start('review', 'review keep', ['--keep-worktree'])).stdout);
  const clean = JSON.parse((await start('worker', 'worker clean')).stdout);
  const changed = JSON.parse((await start('worker', 'worker dirty')).stdout);
  const cleanup = async (...options) => JSON.parse((await exec(process.execPath, [runner, 'cleanup', '--cwd', gitRoot,
    '--state-dir', state, ...options])).stdout);

  const original = git(['worktree', 'list', '--porcelain', '-z']);
  const preview = await cleanup('--dry-run');
  const byWorktree = (result, worktree) => result.worktrees.find((entry) => entry.worktree === worktree);
  assert.equal(byWorktree(preview, clean.worktree).status, 'would-remove');
  assert.equal(byWorktree(preview, changed.worktree).status, 'retained');
  assert.equal(byWorktree(preview, kept.worktree).status, 'kept');
  assert.equal(git(['worktree', 'list', '--porcelain', '-z']), original);
  assert.equal(byWorktree(await cleanup('--older-than', '1'), clean.worktree).status, 'retained');
  git(['update-index', '--assume-unchanged', '--', tracked], clean.worktree);
  writeFileSync(join(clean.worktree, tracked), 'hidden change');
  assert.equal(byWorktree(await cleanup(), clean.worktree).status, 'retained');
  assert.equal(readFileSync(join(clean.worktree, tracked), 'utf8'), 'hidden change');
  git(['update-index', '--no-assume-unchanged', '--', tracked], clean.worktree);
  git(['restore', '--', tracked], clean.worktree);
  assert.equal(byWorktree(await cleanup(), clean.worktree).status, 'removed');
  assert.equal(existsSync(clean.worktree), false);
  assert.equal(existsSync(kept.worktree), true);
  assert.equal(readFileSync(join(changed.worktree, 'worker-A.txt'), 'utf8'), 'A');
  assert.ok(existsSync(clean.artifacts.result));
});

test('a review rejected before patch application releases its clean worktree', async (t) => {
  const { git, start } = fixture(t);
  const worktrees = git(['worktree', 'list', '--porcelain', '-z']);
  const head = git(['rev-parse', 'HEAD']).trim();
  git(['update-index', '--add', '--cacheinfo', `160000,${head},new module`]);

  await assert.rejects(start('review', 'changed submodule'), (error) => {
    assert.match(JSON.parse(error.stdout).error, /changed submodules/);
    return true;
  });
  assert.equal(git(['worktree', 'list', '--porcelain', '-z']), worktrees);
});

test('a rejected review keeps files created by a checkout filter', async (t) => {
  const { git, gitRoot, start, state } = fixture(t);
  const filter = join(dirname(gitRoot), 'checkout-filter.cjs');
  writeFileSync(filter, `
const { readdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const [state] = process.argv.slice(2);
const run = readdirSync(state).find((entry) => entry.startsWith('review-'));
writeFileSync(join(state, run, 'worktree', 'ignored.txt'), 'checkout data');
process.stdin.pipe(process.stdout);
`);
  const command = [process.execPath, filter, state].map((path) => JSON.stringify(path.replaceAll('\\', '/'))).join(' ');
  git(['config', 'filter.review-checkout.smudge', command]);
  git(['config', 'filter.review-checkout.clean', 'cat']);
  writeFileSync(join(gitRoot, '.gitattributes'), '* -text\nbinary.bin filter=review-checkout\n');
  writeFileSync(join(gitRoot, '.gitignore'), 'ignored.txt\n');
  git(['add', '--', '.gitattributes', '.gitignore']);
  git(['commit', '-m', 'add checkout filter fixture']);
  git(['config', 'filter.review-checkout.required', 'true']);
  const head = git(['rev-parse', 'HEAD']).trim();
  git(['update-index', '--add', '--cacheinfo', `160000,${head},new module`]);

  await assert.rejects(start('review', 'changed submodule with filter'), (error) => {
    const result = JSON.parse(error.stdout);
    assert.match(result.error, /changed submodules/);
    assert.equal(readFileSync(join(result.worktree, 'ignored.txt'), 'utf8'), 'checkout data');
    return true;
  });
});

test('review snapshots the index, Windows-style working text, binary changes and untracked files without changing the source', async (t) => {
  const fixtureRepo = fixture(t);
  const { gitRoot, git, tracked, untracked, binary, start, runner, env } = fixtureRepo;
  const intentToAdd = '追加 予定.txt';
  writeFileSync(join(gitRoot, intentToAdd), 'intent to add\n');
  git(['add', '--intent-to-add', '--', intentToAdd]);
  const nested = join(gitRoot, '別 worktree');
  mkdirSync(nested);
  git(['init', '--template='], nested);
  writeFileSync(join(nested, 'local.txt'), 'a separate repository\n');
  const original = git(['status', '--porcelain', '-z']);
  const touched = new Date('2000-01-01T00:00:00Z');
  utimesSync(join(gitRoot, '.gitattributes'), touched, touched);
  const { stdout } = await start('review', 'review dirty');
  const result = JSON.parse(stdout);
  assert.equal(result.status, 'complete');
  assert.equal(result.sessionId, 'fixture-session');
  assert.equal(result.sandbox, 'read-only');
  assert.equal(result.sourceHead, git(['rev-parse', 'HEAD']).trim());
  assert.equal(result.finalHead, result.sourceHead);
  assert.equal(readFileSync(join(result.worktree, tracked), 'utf8'), 'UNSTAGED\r\nSTAGED\r\nthird\r\n');
  assert.equal(git(['show', `:${tracked}`], result.worktree), 'first\r\nSTAGED\r\nthird\r\n');
  assert.deepEqual(readFileSync(join(result.worktree, binary)), Buffer.from([0, 1, 77]));
  assert.equal(readFileSync(join(result.worktree, untracked), 'utf8'), 'untracked\n');
  assert.equal(result.snapshot.untracked[0].path, untracked);
  assert.equal(result.worktreeCleanup.status, 'retained');
  assert.deepEqual(result.snapshot.intendedAdds, [intentToAdd]);
  assert.deepEqual(result.snapshot.excludedUntracked, ['別 worktree/']);
  assert.match(git(['status', '--porcelain', '-z'], result.worktree), / A 追加 予定\.txt/);
  assert.match(result.snapshot.staged, /^[a-f0-9]{64}$/);
  assert.match(result.snapshot.unstaged, /^[a-f0-9]{64}$/);
  assert.match(readFileSync(result.artifacts.events, 'utf8'), /command_execution/);
  assert.deepEqual(JSON.parse(readFileSync(result.artifacts.result, 'utf8')), result);
  assert.equal(git(['status', '--porcelain', '-z']), original);
  assert.equal(readFileSync(join(gitRoot, tracked), 'utf8'), 'UNSTAGED\r\nSTAGED\r\nthird\r\n');

  const found = await exec(process.execPath, [runner, 'worktrees', '--cwd', gitRoot], { env });
  const worktrees = JSON.parse(found.stdout);
  assert.equal(worktrees.length, 2);
  assert.ok(worktrees.some(({ worktree, detached }) => worktree.includes('作業 ログ') && detached));
});

test('Codex model evidence belongs to exactly one completed turn in the requested workspace', async t => {
  const { gitRoot, env } = fixture(t);
  const id = '01a28f32-35c2-7f63-97a7-11453e58acab';
  const date = new Date(0x01a28f3235c2);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  const dir = join(env.CODEX_HOME, 'sessions', ...local.slice(0, 10).split('-'));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'rollout-' + local.replaceAll(':', '-') + '-' + id + '.jsonl');
  const events = [
    { type: 'session_meta', payload: { id, cwd: gitRoot } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'a' } },
    { type: 'turn_context', payload: { cwd: gitRoot, turn_id: 'a', model: 'gpt-example' } },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'a' } },
  ];
  const observe = () => codexTurnModel(id, gitRoot, env.CODEX_HOME);
  const save = () => writeFileSync(file, events.map(e => JSON.stringify(e)).join('\n'));
  assert.equal(await observe(), null);
  save();
  assert.equal(await observe(), 'gpt-example');
  assert.equal(await codexTurnModel(id, dir, env.CODEX_HOME), null);
  events[3].payload.turn_id = 'b';
  save();
  assert.equal(await observe(), null);
  events.pop();
  save();
  assert.equal(await observe(), null);
});

test('role models keep panel selection, workflow overrides and provider defaults separate', () => {
  const config = {
    roleModels: {
      defaultEffort: 'high', feature: { model: 'implementation' },
      'arena-runners': [{ model: 'candidate' }], 'arena-cross-judge-pool': [{ model: 'judge', effort: 'max' }],
    },
    workflows: { feature: { model: 'workflow' } },
    providers: { claude: { enabled: true, model: 'external' } },
  };
  const worker = { kind: 'worker', workflow: 'feature' };
  assert.equal(resolveAgent(config, worker).model, 'workflow');
  assert.equal(resolveAgent(config, { ...worker, model: 'explicit' }).model, 'explicit');
  assert.equal(resolveAgent(config, { ...worker, provider: 'claude' }).effort, undefined);
  const arena = { workflow: 'arena', role: 'architect', panelIndex: 0 };
  assert.equal(resolveAgent(config, arena).model, 'candidate');
  const judge = resolveAgent(config, { ...arena, role: 'judge' });
  assert.deepEqual([judge.model, judge.effort], ['judge', 'max']);
  for (const change of [{ panelIndex: 1 }, { panelIndex: -1 }, { panelIndex: '0' }, { role: 'reviewer' }, { provider: 'claude' }]) {
    assert.throws(() => resolveAgent(config, { ...arena, ...change }), /panelIndex/);
  }
  for (const roleModels of [{ unknown: {} }, { defaultEffort: 'invalid' }, { feature: { model: 'a'.repeat(129) } },
    { feature: [] }, { 'arena-runners': [] },
    { 'arena-runners': [{}] }, { feature: { model: 'a', provider: 'invalid' } }]) {
    assert.throws(() => validateAgentConfig({ roleModels }), /roleModels/);
  }
});

test('role-models merges by key and routes global and local choices through run and batch', async (t) => {
  const { gitRoot, runner, env, state, start } = fixture(t);
  const home = env.CODEX_HOME;
  mkdirSync(home);
  mkdirSync(join(gitRoot, '.codex'));
  const cli = async (...args) => JSON.parse((await exec(process.execPath, [runner, ...args], { env, cwd: home })).stdout);
  writeFileSync(join(home, 'pstack.json'), JSON.stringify({ roleModels: {
    defaultEffort: 'high', feature: { model: 'global' }, 'bug-fix': { model: 'repair', effort: 'max' },
    'interrogate-reviewers': [{ model: 'first' }, { model: 'second', effort: 'low' }],
    'arena-runners': [{ model: 'one' }, { model: 'two' }],
  } }));
  writeFileSync(join(gitRoot, '.codex', 'pstack.json'), JSON.stringify({
    roles: { implementer: { model: 'legacy' } },
    roleModels: { defaultEffort: 'medium', feature: { model: 'local' }, 'arena-runners': [{ model: 'new' }] },
  }));
  const global = await cli('role-models', '--global');
  assert.equal(global.defaultEffort, 'high');
  assert.deepEqual(global.feature, [{ model: 'global', effort: 'high' }]);
  const merged = await cli('role-models', '--cwd', gitRoot);
  assert.deepEqual(merged['arena-runners'], [{ model: 'new', effort: 'medium' }]);
  assert.deepEqual(merged['bug-fix'], [{ model: 'repair', effort: 'max' }]);
  const run = JSON.parse((await start('worker', 'worker A', ['--workflow', 'feature'])).stdout);
  assert.equal(run.requestedModel, 'local');
  assert.equal(run.requestedReasoningEffort, 'medium');
  writeFileSync(join(home, 'brief.md'), '日本語 task: Review the patch.');
  writeFileSync(join(home, 'plan.json'), JSON.stringify({
    workflow: 'interrogate', tasks: [1, 0].map((panelIndex) => ({
      id: 'review-' + panelIndex, kind: 'review', role: 'adversary', skill: 'interrogate', taskFile: 'brief.md', panelIndex,
    })),
  }));
  const batch = await cli('batch', '--cwd', gitRoot, '--plan', 'plan.json', '--state-dir', state);
  assert.deepEqual(batch.tasks.map((task) => [task.requestedModel, task.requestedReasoningEffort]),
    [['second', 'low'], ['first', 'medium']]);
  const template = { id: 'panel', kind: 'review', role: 'adversary', skill: 'interrogate', taskFile: 'brief.md' };
  async function panel(tasks) {
    writeFileSync(join(home, 'plan.json'), JSON.stringify({ workflow: 'interrogate', tasks }));
    return cli('batch', '--cwd', gitRoot, '--plan', 'plan.json', '--state-dir', state);
  }
  const expanded = await panel([template]);
  assert.deepEqual(expanded.tasks.map(t => [t.taskId, t.panelIndex, t.actualModel, t.modelSource]),
    [['panel-0', 0, 'first', 'exec-event'], ['panel-1', 1, 'second', 'exec-event']]);
  assert.deepEqual(expanded.missingPanelTasks, []);
  const first = { ...template, panelIndex: 0 };
  await assert.rejects(panel([first]), /Missing panelIndex/);
  await assert.rejects(panel([first, { ...first, id: 'other' }]), /Duplicate/);
});

test('two concurrent workers each start from HEAD and keep changes in their own worktree', async (t) => {
  const { gitRoot, git, start } = fixture(t);
  const original = git(['status', '--porcelain', '-z']);
  const [a, b] = (await Promise.all([
    start('worker', 'worker A', ['--model', 'fixture-model', '--effort', 'low']),
    start('worker', 'worker B', ['--allow-network', '--model', 'provider/active-model', '--effort', 'max']),
  ])).map(({ stdout }) => JSON.parse(stdout));
  assert.equal(a.sandbox, 'workspace-write');
  assert.deepEqual([a.egress, b.egress, a.scopeCount], ['disabled', 'enabled', null]);
  assert.equal(a.requestedModel, 'fixture-model');
  assert.equal(a.requestedReasoningEffort, 'low');
  assert.equal(b.requestedModel, 'provider/active-model');
  assert.equal(b.requestedReasoningEffort, 'max');
  assert.notEqual(a.worktree, b.worktree);
  assert.equal(readFileSync(join(a.worktree, 'worker-A.txt'), 'utf8'), 'A');
  assert.equal(readFileSync(join(b.worktree, 'worker-B.txt'), 'utf8'), 'B');
  assert.deepEqual(a.changedFiles, ['worker-A.txt']);
  assert.deepEqual(b.changedFiles, ['worker-B.txt']);
  git(['apply', '--check', a.artifacts.diff, b.artifacts.diff]);
  assert.throws(() => readFileSync(join(a.worktree, 'worker-B.txt')), { code: 'ENOENT' });
  assert.throws(() => readFileSync(join(gitRoot, 'worker-A.txt')), { code: 'ENOENT' });
  assert.equal(git(['status', '--porcelain', '-z']), original);
  await assert.rejects(start('worker', 'no model', ['--effort', 'max']), /requires an explicit model/);
  await assert.rejects(start('review', 'network requested', ['--allow-network']), /only available for worker runs/);
});

test('doctor checks current model metadata and reports unsafe MCP overrides before launching', async (t) => {
  const { gitRoot, state, start, env, plugin } = fixture(t);
  mkdirSync(join(gitRoot, '.codex'));
  writeFileSync(join(gitRoot, '.codex', 'pstack.json'), JSON.stringify({ model: 'provider/active-model', effort: 'high' }));
  const doctor = (mcpMode) => exec(process.execPath, [join(plugin, 'runtime', 'doctor.mjs'), '--cwd', gitRoot,
    '--state-dir', state, '--json'], { env: { ...env, PSTACK_FIXTURE_MCP: mcpMode, PSTACK_FIXTURE_CATALOG: '1' } });
  for (const mcpMode of ['supported', 'unsupported']) {
    await assert.rejects(doctor(mcpMode), (error) => {
      assert.equal(error.code, 1); // The deliberately partial fixture package fails the separate bundle check.
      const byId = Object.fromEntries(JSON.parse(error.stdout).checks.map((check) => [check.id, check]));
      assert.match(byId['model-config'].detail, /current Codex catalog lists this selection/);
      const mcp = byId['mcp-isolation'];
      assert.equal(mcp.status, mcpMode === 'supported' ? 'ready' : 'prepare');
      if (mcpMode === 'unsupported') assert.match(mcp.detail, /could not safely disable.*github\.com/);
      return true;
    });
  }
  assert.equal(JSON.parse((await start('worker', 'dotted MCP', [], { PSTACK_FIXTURE_MCP: 'supported' })).stdout).status, 'complete');
  await assert.rejects(start('worker', 'unsupported MCP', [], { PSTACK_FIXTURE_MCP: 'unsupported' }), (error) => {
    const result = JSON.parse(error.stdout);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /could not safely disable.*github\.com/);
    return true;
  });
});

test('doctor and workers resolve the Desktop runtime before a different PATH CLI', async (t) => {
  const { gitRoot, state, env, plugin } = fixture(t);
  const moduleUrl = new URL('../runtime/common.mjs', import.meta.url).href;
  const probe = `import { codexCommand } from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(codexCommand()));`;
  const selected = async (override) => JSON.parse((await exec(process.execPath, ['--input-type=module', '-e', probe], {
    cwd: gitRoot, env: { ...env, PSTACK_CODEX: override, CODEX_APP_RUNTIME_CLI_PATH: process.execPath },
  })).stdout);
  assert.deepEqual(await selected(''), { command: process.execPath, args: [] });
  assert.deepEqual(await selected(env.PSTACK_CODEX), { command: process.execPath, args: [env.PSTACK_CODEX] });
  await assert.rejects(exec(process.execPath, [join(plugin, 'runtime/doctor.mjs'), '--cwd', gitRoot, '--state-dir', state, '--json'], { env }),
    (error) => {
      const { checks } = JSON.parse(error.stdout);
      assert.ok(checks.find(({ id }) => id === 'codex').detail.includes(env.PSTACK_CODEX));
      return true;
    });
});

test('doctor checks the Codex installation ID open required by the child runtime', async (t) => {
  const { gitRoot, state, env, plugin } = fixture(t);
  const home = join(dirname(gitRoot), 'codex home');
  const id = join(home, 'installation_id');
  const probe = async (version = '0.173.0-alpha.4.1', selectedHome = relative(gitRoot, home)) => {
    const result = await exec(process.execPath, [join(plugin, 'runtime/doctor.mjs'), '--cwd', gitRoot,
      '--state-dir', state, '--json'], { env: { ...env, CODEX_HOME: selectedHome,
        [process.platform === 'win32' ? 'USERPROFILE' : 'HOME']: dirname(gitRoot),
        PSTACK_FIXTURE_VERSION: 'codex-cli ' + version } })
      .catch((error) => error);
    const check = JSON.parse(result.stdout).checks.find((entry) => entry.id === 'codex-installation-id');
    assert.ok(check, 'doctor should report the installation ID prerequisite');
    return check;
  };
  assert.equal((await probe()).required, true, 'explicit CODEX_HOME must exist');
  assert.equal((await probe(undefined, '')).required, false, 'a missing default home may be created on first startup');
  assert.equal(existsSync(home), false);
  mkdirSync(home);
  assert.equal((await probe()).status, 'ready');
  assert.deepEqual(readdirSync(home), [], 'a first-run check must leave no ID or probe file behind');
  if (process.platform === 'win32') {
    writeFileSync(id, '970e86ce-d5f4-4d4e-92c3-577055ea6fde');
    chmodSync(id, 0o444);
  } else {
    // Even when the Linux test runs as root, a directory cannot be opened r+ as a file.
    mkdirSync(id);
  }
  const blocked = await probe();
  assert.equal(blocked.status, 'prepare');
  assert.equal(blocked.required, true);
  assert.match(blocked.detail, /installation_id/);
  assert.equal((await probe('0.169.0')).required, true);
  assert.equal((await probe('0.40.0')).required, false);
  assert.equal((await probe('0.173.0-alpha.1')).required, false);
  if (process.platform === 'win32') {
    assert.equal(readFileSync(id, 'utf8'), '970e86ce-d5f4-4d4e-92c3-577055ea6fde');
    chmodSync(id, 0o600);
    assert.equal((await probe('0.173.0')).status, 'ready');
  }
});

test('doctor identifies missing worker instructions and result schema in a partial installation', async (t) => {
  const { gitRoot, state, env, plugin } = fixture(t);
  const generated = join(repoRoot, 'harness/pstack/codex');
  for (const path of ['plugin.json', 'upstream.lock.json', 'dependencies.json', 'agents/comment-sicko.md',
    ...['control-cli', 'control-ui', 'deslop'].map((name) => `skills/${name}/SKILL.md`)]) {
    mkdirSync(dirname(join(plugin, path)), { recursive: true });
    writeFileSync(join(plugin, path), readFileSync(join(generated, path)));
  }
  for (const path of ['skills/poteto-mode/worker.md', 'runtime/result.schema.json']) rmSync(join(plugin, path));
  const options = { env: { ...env, PSTACK_FIXTURE_MCP: 'supported' } };
  const output = await exec(process.execPath, [join(plugin, 'runtime/doctor.mjs'), '--cwd', gitRoot,
    '--state-dir', state, '--json'], options).catch((error) => error);
  const bundle = JSON.parse(output.stdout).checks.find(({ id }) => id === 'bundle');
  assert.equal(bundle.status, 'prepare');
  assert.match(bundle.detail, /skills\/poteto-mode\/worker\.md/);
  assert.match(bundle.detail, /runtime\/result\.schema\.json/);
});

test('doctor requires a working Windows process-tree stop before reporting readiness',
  { skip: process.platform !== 'win32' }, async (t) => {
    const { gitRoot, state, env, plugin } = fixture(t);
    writeFileSync(join(plugin, 'runtime/process.mjs'), `
      export async function runManagedProcess() {
        return { stopped: 'timeout', stopError: 'Could not confirm that the Windows process tree stopped: fixture timeout.' };
      }
    `);
    const output = await exec(process.execPath, [join(plugin, 'runtime/doctor.mjs'), '--cwd', gitRoot,
      '--state-dir', state, '--json'], { env })
      .catch((error) => error);
    const probe = JSON.parse(output.stdout).checks.find(({ id }) => id === 'process-tree-stop');
    assert.equal(probe?.required, true);
    assert.equal(probe.status, 'prepare');
    assert.match(probe.detail, /Could not confirm that the Windows process tree stopped/);
  });

test('a blocked report and a zero-exit process without a report remain distinguishable', async (t) => {
  const { start } = fixture(t);
  await assert.rejects(start('review', 'BLOCKED_RESULT'), (error) => {
    assert.equal(error.code, 2);
    assert.equal(JSON.parse(error.stdout).status, 'blocked');
    return true;
  });
  await assert.rejects(start('review', 'BAD_RESULT'), (error) => {
    assert.equal(error.code, 1);
    assert.equal(JSON.parse(error.stdout).status, 'failed');
    return true;
  });
});

test('worker identifies a Desktop startup permission failure before a thread exists', async (t) => {
  const { start } = fixture(t);
  await assert.rejects(start('worker', 'APP_SERVER_ACCESS_DENIED'), (error) => {
    const result = JSON.parse(error.stdout);
    assert.equal(result.status, 'failed');
    assert.equal(result.sessionId, null);
    assert.match(result.error, process.platform === 'win32' ? /app-server.*access denied/i : /did not complete a session/i);
    return true;
  });
});

test('Codex recovery preserves the terminal-turn message and tolerates only an incomplete final line', async (t) => {
  const { gitRoot } = fixture(t);
  const path = join(dirname(gitRoot), '回復 events.jsonl');
  const sessionId = 'dec9315d-c9c6-410b-84e4-2de551b12516';
  const message = '{"status":"complete"}';
  const events = [
    { type: 'thread.started', thread_id: sessionId },
    { type: 'turn.started' },
    { type: 'item.completed', item: { type: 'agent_message', text: message } },
    { type: 'turn.completed' },
  ].map((event) => JSON.stringify(event)).join('\r\n');
  const incomplete = '{"type":"turn.fail';
  writeFileSync(path, `${events}\r\n${incomplete}`);
  assert.deepEqual(await readCodexEvents(path, { allowPartial: true }), {
    sessionId, turn: { type: 'turn.completed' }, lastMessage: message, partial: true,
  });
  await assert.rejects(readCodexEvents(path), SyntaxError);
  writeFileSync(path, `${events}\r\n${incomplete}\r\n`);
  await assert.rejects(readCodexEvents(path, { allowPartial: true }), SyntaxError);
  writeFileSync(path, `${events}\r\n{"type":"turn.started"}`);
  assert.deepEqual(await readCodexEvents(path), { sessionId, turn: undefined, lastMessage: undefined, partial: false });
});
