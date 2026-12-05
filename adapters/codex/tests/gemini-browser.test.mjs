import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../runtime/gemini-browser.mjs', import.meta.url));
const scratchRoot = fileURLToPath(new URL('../../../dist/', import.meta.url));
const approvedPath = 'approved.txt';
const approvedTask = '日本語で境界の挙動をレビューしてください。';
const privateText = 'unapproved project content';
const fixtureToken = 'sk-ant-syntheticFixture1234567890';

function fixture(t) {
  mkdirSync(scratchRoot, { recursive: true });
  const scratch = mkdtempSync(join(scratchRoot, 'gemini browser '));
  t.after(() => {
    const target = relative(realpathSync(scratchRoot), realpathSync(scratch));
    assert.ok(target && !isAbsolute(target) && target !== '..' && !target.startsWith(`..${sep}`));
    rmSync(scratch, { recursive: true, force: true, maxRetries: 4 });
  });
  const repo = join(scratch, 'fixture repo');
  const state = join(scratch, 'state');
  mkdirSync(repo);
  mkdirSync(state);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(scratch, 'gitconfig') };
  delete env.PSTACK_DELEGATION_DEPTH;
  delete env.PSTACK_EXTERNAL_REPO;
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '--template=');
  writeFileSync(join(repo, '.gitattributes'), '* -text\n');
  writeFileSync(join(repo, approvedPath), 'published approved context\n');
  writeFileSync(join(repo, 'private.txt'), privateText);
  git('add', '.');
  git('commit', '-m', 'fixture');
  writeFileSync(join(repo, approvedPath), 'staged approved delta\n');
  git('add', '--', approvedPath);
  writeFileSync(join(repo, approvedPath), 'working approved delta\n');
  const file = (name, text) => {
    const path = join(scratch, name);
    writeFileSync(path, text);
    return path;
  };
  const task = file('task.md', approvedTask);
  const scope = file('scope.json', JSON.stringify([approvedPath]));
  mkdirSync(join(repo, '.codex'));
  const config = (contents) => writeFileSync(join(repo, '.codex', 'pstack.json'), JSON.stringify(contents));
  const argv = (...args) => [cli, ...args, '--cwd', repo, '--state-dir', state];
  function command(...args) {
    const result = spawnSync(process.execPath, argv(...args), { env, encoding: 'utf8' });
    return { ...result, json: result.stdout ? JSON.parse(result.stdout) : null };
  }
  const prepare = (...args) => command('prepare', '--task-file', task, '--scope-file', scope,
    '--external-access', 'scoped', ...args);
  const stage = () => {
    const result = prepare('--allow-external');
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.json;
  };
  const startClaim = (directory) => new Promise((resolve) => {
    execFile(process.execPath, argv('claim', '--run', directory), { env, encoding: 'utf8' },
      (error, stdout) => resolve({ code: error?.code ?? 0, json: stdout ? JSON.parse(stdout) : null }));
  });
  return { state, repo, env, file, config, command, prepare, stage, startClaim };
}

test('Gemini browser preparation requires separate sharing approval and respects repository policy', (t) => {
  const { state, repo, env, config, prepare } = fixture(t);
  env.PSTACK_EXTERNAL_REPO = repo;
  assert.equal(prepare().json.errorCategory, 'external-consent-required');
  config({ external: false });
  assert.equal(prepare('--allow-external').json.errorCategory, 'provider-disabled');
  assert.deepEqual(readdirSync(state), []);
});

test('Gemini browser only hands the approved snapshot and task to the winning claim', async (t) => {
  const { repo, stage, command, startClaim } = fixture(t);
  const prepared = stage();
  assert.equal(prepared.status, 'prepared');
  assert.equal(prepared.mayHaveRun, false);
  assert.deepEqual(prepared.scope, [approvedPath]);
  assert.equal(prepared.requestedProvider, 'gemini-web');
  assert.deepEqual(prepared.controller, { model: 'gpt-6.2-sol', reasoningEffort: 'medium' });
  assert.equal(prepared.control, null);
  assert.equal(prepared.prompt, undefined);
  writeFileSync(join(repo, approvedPath), 'edit after approval\n');
  const attempts = await Promise.all([startClaim(prepared.runDirectory), startClaim(prepared.runDirectory)]);
  const winners = attempts.filter(({ code }) => code === 0);
  assert.equal(winners.length, 1);
  const { prompt, status, mayHaveRun } = winners[0].json;
  assert.equal(status, 'dispatching');
  assert.equal(mayHaveRun, true);
  assert.ok(prompt.includes(approvedTask));
  assert.match(prompt, /published approved context.*staged approved delta.*working approved delta/);
  assert.doesNotMatch(prompt, /edit after approval|private\.txt|unapproved project content/);
  assert.equal(attempts.find(({ code }) => code !== 0).json?.prompt, undefined);
  assert.equal(command('status', '--run', prepared.runDirectory).json.prompt, undefined);
});

test('Gemini browser claim uses the repository relay role captured at preparation', (t) => {
  const { config, stage, command } = fixture(t);
  config({ roles: { 'browser-relay': { model: 'gpt-example', effort: 'low' } } });
  const prepared = stage();
  config({ roles: { 'browser-relay': { model: 'gpt-other' } } });
  const claimed = command('claim', '--run', prepared.runDirectory);
  assert.equal(claimed.status, 0, claimed.stderr || claimed.stdout);
  assert.deepEqual(prepared.controller, { model: 'gpt-example', reasoningEffort: 'low' });
  assert.deepEqual(claimed.json.controller, prepared.controller);
  assert.deepEqual(stage().controller, { model: 'gpt-other', reasoningEffort: 'medium' });
});

test('Gemini browser rejects recognized credentials and changed approved prompts', (t) => {
  const { stage, command, config, file } = fixture(t);
  const unsafeTask = file('unsafe.md', `Review with this token ${fixtureToken}.`);
  const scope = file('empty.json', '[]');
  const unsafe = command('prepare', '--task-file', unsafeTask, '--scope-file', scope, '--allow-external', '--external-access', 'scoped');
  assert.equal(unsafe.json.errorCategory, 'scope-rejected');
  assert.ok(!unsafe.stdout.includes(fixtureToken));
  const prepared = stage();
  config({ external: false });
  assert.equal(command('claim', '--run', prepared.runDirectory).json.errorCategory, 'provider-disabled');
  config({});
  writeFileSync(join(prepared.runDirectory, 'prompt.txt'), 'unapproved prompt');
  assert.equal(command('claim', '--run', prepared.runDirectory).json.errorCategory, 'scope-rejected');
  assert.equal(command('status', '--run', prepared.runDirectory).json.mayHaveRun, false);
});

test('Gemini browser only records a Gemini answer after claim and persists a cleaned receipt', (t) => {
  const { command, file, stage } = fixture(t);
  const { runDirectory } = stage();
  const response = file('answer.md', `Gemini の回答。 ${fixtureToken}`);
  const answer = ['--run', runDirectory, '--response-file', response, '--page-url',
    'https://gemini.google.com/app/abcd1234?session=ignored#fragment'];
  const valid = [...answer, '--control', 'chrome-extension'];
  assert.equal(command('record', ...valid).json.errorCategory, 'browser-run-unavailable');
  assert.equal(command('claim', '--run', runDirectory).status, 0);
  assert.equal(command('record', ...answer).json.errorCategory, 'invalid-browser-receipt');
  assert.equal(command('record', ...answer, '--control', 'unknown').json.errorCategory, 'invalid-browser-receipt');
  for (const url of ['http://gemini.google.com/app', 'https://gemini.google.com.evil.test/app',
    'https://gemini.google.com/settings', 'https://user:private-password@gemini.google.com/app']) {
    const result = command('record', '--run', runDirectory, '--control', 'chrome-extension', '--response-file', response, '--page-url', url);
    assert.equal(result.json.errorCategory, 'invalid-browser-receipt');
    assert.doesNotMatch(result.stdout + result.stderr, /private-password/);
  }
  const completed = command('record', ...valid);
  assert.equal(completed.status, 0);
  assert.equal(completed.json.status, 'complete');
  assert.equal(completed.json.actualProvider, 'gemini-web');
  assert.equal(completed.json.actualModel, null);
  assert.equal(completed.json.control, 'chrome-extension');
  assert.equal(completed.json.pageUrl, 'https://gemini.google.com/app/abcd1234');
  assert.equal(completed.json.response, 'Gemini の回答。 [redacted]');
  assert.deepEqual(JSON.parse(readFileSync(completed.json.artifacts.result, 'utf8')), completed.json);
  assert.equal(command('record', ...valid).json.errorCategory, 'browser-run-unavailable');
  assert.equal(command('claim', '--run', runDirectory).json.errorCategory, 'browser-run-unavailable');
});

test('Gemini browser persists the model label from the completed reply', (t) => {
  const { command, file, stage } = fixture(t);
  const { runDirectory } = stage();
  assert.equal(command('claim', '--run', runDirectory).status, 0);
  const answer = ['--run', runDirectory, '--control', 'chrome-extension', '--page-url',
    'https://gemini.google.com/app/abcd1234', '--response-file', file('answer.md', 'PSTACK_GEMINI_SMOKE_42')];
  for (const invalidModel of ['', '4 Neon\nextra text', fixtureToken]) {
    const invalid = command('record', ...answer, '--actual-model', invalidModel);
    assert.equal(invalid.json?.errorCategory, 'invalid-browser-receipt', invalid.stderr);
    assert.ok(!invalid.stdout.includes(fixtureToken));
  }
  const failedWithModel = command('record', '--run', runDirectory, '--failure', 'timeout', '--actual-model', '4 Neon');
  assert.equal(failedWithModel.json.errorCategory, 'invalid-browser-receipt');

  const completed = command('record', ...answer, '--actual-model', '4 Neon');
  assert.equal(completed.status, 0, completed.stderr || completed.stdout);
  assert.equal(completed.json.actualModel, '4 Neon');
  assert.equal(command('status', '--run', runDirectory).json.actualModel, '4 Neon');
  assert.equal(JSON.parse(readFileSync(completed.json.artifacts.result, 'utf8')).actualModel, '4 Neon');
});

test('Gemini browser accepts a Computer Use answer for a receipt prepared before the control field was stored', (t) => {
  const { command, file, stage } = fixture(t);
  const previousReceipt = stage();
  delete previousReceipt.control;
  writeFileSync(previousReceipt.artifacts.result, JSON.stringify(previousReceipt));
  assert.equal(command('claim', '--run', previousReceipt.runDirectory).json.control, null);
  const completed = command('record', '--run', previousReceipt.runDirectory, '--control', 'computer-use',
    '--page-url', 'https://gemini.google.com/app', '--response-file', file('answer.md', 'Gemini の回答。'));
  assert.equal(completed.status, 0);
  assert.equal(completed.json.control, 'computer-use');
  assert.equal(command('status', '--run', previousReceipt.runDirectory).json.control, 'computer-use');
});

test('Gemini browser keeps uncertain sends closed and refuses expired prepared runs', async (t) => {
  const { command, stage, prepare } = fixture(t);
  const { runDirectory } = stage();
  assert.equal(command('claim', '--run', runDirectory).status, 0);
  const invalid = command('record', '--run', runDirectory, '--failure', 'dispatch-uncertain', '--control', 'computer-use');
  assert.equal(invalid.json.errorCategory, 'invalid-browser-receipt');
  const failed = command('record', '--run', runDirectory, '--failure', 'dispatch-uncertain');
  assert.equal(failed.json.status, 'failed');
  assert.equal(failed.json.errorCategory, 'dispatch-uncertain');
  assert.equal(failed.json.control, null);
  assert.equal(failed.json.mayHaveRun, true);
  assert.equal(command('claim', '--run', runDirectory).json.errorCategory, 'browser-run-unavailable');
  const expired = prepare('--allow-external', '--timeout-seconds', '1').json;
  await wait(1050);
  assert.equal(command('claim', '--run', expired.runDirectory).json.errorCategory, 'timeout');
  assert.equal(command('status', '--run', expired.runDirectory).json.mayHaveRun, false);
});
