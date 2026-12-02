import { execFile, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readCodexEvents } from '../runtime/codex-session.mjs';

const exec = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

const mockCodex = `
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('--json --sandbox --cd --output-schema --output-last-message');
} else if (args[1] === 'models') {
  console.log(JSON.stringify({ models: [{ slug: 'fixture-model', supported_reasoning_levels: [{ effort: 'low' }] }] }));
} else if (args.includes('mcp')) {
  assert.deepEqual(args.slice(-3), ['mcp', 'list', '--json']);
  console.log(JSON.stringify([{ name: 'test_mcp', enabled: true }]));
} else {
  const arg = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(arg('--ask-for-approval'), 'never');
  assert.ok(args.includes('mcp_servers.test_mcp.enabled=false'));
  for (const feature of ['apps', 'hooks', 'plugins']) {
    assert.equal(args[args.indexOf(feature) - 1], '--disable');
  }
  assert.equal(resolve(arg('--cd')).toLowerCase(), process.cwd().toLowerCase());
  assert.equal(process.env.GIT_INDEX_FILE, undefined);
  assert.equal(process.env.GIT_DIR, undefined);
  assert.equal(args.at(-1), '-');
  const prompt = readFileSync(0, 'utf8');
  for (const text of ['Pinned Codex harness', 'Pinned worker', 'Pinned role', 'Pinned Poteto', '日本語 task']) {
    assert.ok(prompt.includes(text), text);
  }
  const readOnly = arg('--sandbox') === 'read-only';
  if (readOnly) {
    assert.ok(prompt.includes('Pinned interrogate'));
    assert.ok(prompt.includes('Git-visible untracked files'));
  } else {
    assert.equal(arg('--sandbox'), 'workspace-write');
    assert.ok(args.includes('sandbox_workspace_write.writable_roots=[]'));
    assert.ok(args.includes('sandbox_workspace_write.network_access=false'));
    assert.equal(readFileSync('既存 テキスト.txt', 'utf8').replaceAll('\\r\\n', '\\n'), 'first\\nsecond\\nthird\\n');
    const namedWorker = prompt.includes('worker B') ? 'B' : 'A';
    writeFileSync('worker-' + namedWorker + '.txt', namedWorker);
  }
  if (prompt.includes('BAD_RESULT')) {
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fixture-session' }));
    console.log(JSON.stringify({ type: 'turn.completed' }));
  } else {
    const status = prompt.includes('BLOCKED_RESULT') ? 'blocked' : 'complete';
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fixture-session' }));
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'node --version' } }));
    console.log(JSON.stringify({ type: 'turn.completed' }));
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
  cpSync(join(repoRoot, 'adapters/codex/runtime'), join(plugin, 'runtime'), { recursive: true });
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
  const env = { ...process.env, PSTACK_CODEX: mock };
  function start(kind, task, more = []) {
    const taskPath = join(directory, `${task}.md`);
    writeFileSync(taskPath, `日本語 task: ${task}`);
    const skill = kind === 'review' ? 'interrogate' : 'poteto-mode';
    return exec(process.execPath, [runner, 'run', '--kind', kind, '--skill', skill, '--cwd', gitRoot,
      '--task-file', taskPath, '--state-dir', state, ...more], {
      cwd: directory,
      env: { ...env, GIT_INDEX_FILE: join(gitRoot, '.git', 'index'), GIT_DIR: join(gitRoot, '.git') },
      windowsHide: true,
    });
  }
  return { gitRoot, git, state, tracked, untracked, binary, start, runner, env };
}

test('review snapshots the index, Windows-style working text, binary changes and untracked files without changing the source', async (t) => {
  const fixtureRepo = fixture(t);
  const { gitRoot, git, tracked, untracked, binary, start, runner, env } = fixtureRepo;
  const intentToAdd = '追加 予定.txt';
  writeFileSync(join(gitRoot, intentToAdd), 'intent to add\n');
  git(['add', '--intent-to-add', '--', intentToAdd]);
  const original = git(['status', '--porcelain', '-z']);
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
  assert.deepEqual(result.snapshot.intendedAdds, [intentToAdd]);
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

test('two concurrent workers each start from HEAD and keep changes in their own worktree', async (t) => {
  const { gitRoot, git, start } = fixture(t);
  const original = git(['status', '--porcelain', '-z']);
  const [a, b] = (await Promise.all([
    start('worker', 'worker A', ['--model', 'fixture-model', '--effort', 'low']),
    start('worker', 'worker B'),
  ])).map(({ stdout }) => JSON.parse(stdout));
  assert.equal(a.sandbox, 'workspace-write');
  assert.equal(a.requestedModel, 'fixture-model');
  assert.equal(a.requestedReasoningEffort, 'low');
  assert.equal(b.requestedModel, null);
  assert.notEqual(a.worktree, b.worktree);
  assert.equal(readFileSync(join(a.worktree, 'worker-A.txt'), 'utf8'), 'A');
  assert.equal(readFileSync(join(b.worktree, 'worker-B.txt'), 'utf8'), 'B');
  assert.throws(() => readFileSync(join(a.worktree, 'worker-B.txt')), { code: 'ENOENT' });
  assert.throws(() => readFileSync(join(gitRoot, 'worker-A.txt')), { code: 'ENOENT' });
  assert.equal(git(['status', '--porcelain', '-z']), original);
  await assert.rejects(start('worker', 'missing model', ['--model', 'absent-model']), /absent from this Codex/);
  await assert.rejects(start('worker', 'effort mismatch', ['--model', 'fixture-model', '--effort', 'max']), /does not list reasoning effort/);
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
