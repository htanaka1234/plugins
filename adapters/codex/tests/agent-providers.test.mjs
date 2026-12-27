import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { copyFixtureTree } from './fixture-files.mjs';

const exec = promisify(execFile);
const source = fileURLToPath(new URL('../runtime/', import.meta.url));
const fixtureRoot = fileURLToPath(new URL('../../../dist/', import.meta.url));
const tracked = '対象 ファイル.txt';
const secondTracked = '別の 対象.txt';
const untracked = '追加 ファイル.txt';
const privateValue = 'pstack-fixture-private-material';
const sessionId = '11111111-1111-4111-8111-111111111111';
const otherSessionId = '22222222-2222-4222-8222-222222222222';

const mock = String.raw`
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const program = basename(fileURLToPath(import.meta.url), '.mjs');
const config = JSON.parse(readFileSync(new URL('./scenario.json', import.meta.url), 'utf8'));
const credentials = config[program] ?? {};
const args = process.argv.slice(2);
const option = (name) => args.includes(name) ? args[args.indexOf(name) + 1]
  : args.find((arg) => arg.startsWith(name + '='))?.slice(name.length + 1);
const has = (name) => args.includes(name) || args.some((arg) => arg.startsWith(name + '='));
const json = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const cwd = process.cwd();
const model = has('--model') ? option('--model') : 'fixture-default';
const normal = config.sessionId;
const alternate = config.otherSessionId;

if (args.includes('--version')) {
  console.log({ claude: '2.1.336 (Claude Code)', agy: '1.5.23', codex: 'codex-cli 0.173.0' }[program]);
} else if (program === 'codex' && args[0] === 'login' && args[1] === 'status') {
  console.log('Fixture login active');
} else if (program === 'codex' && args.includes('mcp') && args.includes('list')) {
  json([]);
} else if (program === 'codex' && args.includes('--help')) {
  console.log('--json --sandbox --cd --output-schema --output-last-message --skip-git-repo-check');
} else if (args.includes('--help')) {
  const base = '--print -p --input-format --output-format --model --effort --disable-slash-commands --settings';
  const flags = program === 'claude'
    ? '--resume --session-id --restricted --safe-mode --permission-mode --permission-prompts --no-chrome --tools --allowedTools --disallowedTools --disallowed-tools --strict-mcp-config --mcp-config --setting-sources --max-turns --json-schema --agent'
    : '--conversation --mode --sandbox --log-file --print-timeout --json-schema --agent';
  if (program === 'agy') console.error(base + ' ' + flags);
  else console.log(base + ' ' + flags);
} else if (args[0] === 'auth' && args[1] === 'status') {
  json({ loggedIn: !credentials.unauthenticated, authMethod: 'claude.ai', apiProvider: 'firstParty' });
  process.exitCode = credentials.unauthenticated ? 1 : 0;
} else if (program === 'agy' && args[0] === 'models') {
  const input = readFileSync(0, 'utf8');
  writeFileSync(new URL('./model-probe.json', import.meta.url), JSON.stringify({ args, input }));
  process.stdout.write(credentials.catalog ?? 'fixture-llm\tFixture LLM\n');
  if (credentials.catalogError) {
    console.error(credentials.catalogError);
    process.exitCode = 1;
  }
} else {
  const resumed = has('--resume') || has('--conversation');
  const scenario = resumed ? credentials.resume ?? credentials : credentials;
  const receipt = { args, cwd, program, pid: process.pid, started: Date.now(), model, effort: option('--effort'),
    resumeId: option(program === 'claude' ? '--resume' : '--conversation') };
  const receiptId = randomUUID();
  const path = new URL('./receipt-' + receiptId + '.json', import.meta.url);
  const temporary = new URL('./.receipt-' + receiptId + '.tmp', import.meta.url);
  function record(fields) {
    writeFileSync(temporary, JSON.stringify(Object.assign(receipt, fields)));
    renameSync(temporary, path);
  }
  record({});
  if (program === 'agy') {
    if (scenario.initFailure) {
      console.error(scenario.initFailure);
      process.exit(1);
    }
    const reportedCwd = scenario.wrongCwd ? join(cwd, 'wrong') : cwd;
    json({ event: 'init', conversation_id: scenario.preMismatch ? alternate : normal,
      init: { cwd: reportedCwd, tools: scenario.tools ?? (option('--mode') === 'plan'
        ? ['send_message'] : ['send_message', 'read_file', 'list_directory', 'find_by_name', 'grep_search', 'write_file', 'edit_file']), permission_mode: scenario.permissionMode ?? 'request-review',
        agent: scenario.agent ?? option('--agent'), model } });
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of lines) {
      const event = JSON.parse(line);
      if (event.event !== 'user' || typeof event.message?.content !== 'string') {
        throw new Error('Invalid fixture task envelope');
      }
      record({ prompt: event.message.content });
      if (scenario.signalReady) {
        const temporary = new URL('./agy-ready.tmp', import.meta.url);
        writeFileSync(temporary, String(process.pid));
        renameSync(temporary, new URL('./agy-ready', import.meta.url));
      }
      await wait(scenario.delay ?? 0);
      if (scenario.truncated) {
        process.stdout.write('{"event":"result","result":');
        lines.close();
        break;
      }
      if (scenario.edit) writeFileSync(join(cwd, scenario.editFile ?? config.tracked), scenario.edit);
      json({ event: 'result', result: { conversation_id: scenario.postMismatch ? alternate : normal,
        status: 'SUCCESS', response: scenario.response ?? '検証済みの応答',
        model: scenario.reportedModel === null ? undefined : scenario.reportedModel ?? model,
        denied_actions: scenario.deniedActions,
        usage: { input_tokens: 42 } } });
      record({ finished: Date.now() });
      break;
    }
  } else if (program === 'claude') {
    const prompt = readFileSync(0, 'utf8');
    record({ prompt });
    await wait(scenario.delay ?? 0);
    if (scenario.malformed) {
      process.stdout.write('{"type":"result"');
    } else {
      if (scenario.edit) writeFileSync(join(cwd, scenario.editFile ?? config.tracked), scenario.edit);
      const selectedId = option('--resume') ?? option('--session-id') ?? normal;
      if (scenario.stderr) console.error(scenario.stderr);
      json({ type: 'result', subtype: 'success', is_error: false, session_id: selectedId,
        result: scenario.response ?? '検証済みの応答', model: scenario.reportedModel, duration_ms: 17, usage: { input_tokens: 42 }, modelUsage: { [scenario.usageModel ?? model]: { inputTokens: 42 } } });
    }
    record({ finished: Date.now() });
  } else if (program === 'codex' && args.includes('exec')) {
    const prompt = readFileSync(0, 'utf8');
    record({ prompt, finished: Date.now() });
    const report = { status: 'complete', summary: '検証済みの応答', verification: [], findings: [] };
    writeFileSync(option('--output-last-message'), JSON.stringify(report));
    json({ type: 'thread.started', thread_id: normal });
    json({ type: 'turn.completed', model: option('--model') });
  } else {
    throw new Error('Unexpected fixture binary');
  }
}
`;

function fixture(t, { scenario = {}, config = {}, allowed = [tracked, untracked] } = {}) {
  mkdirSync(fixtureRoot, { recursive: true });
  const directory = mkdtempSync(join(fixtureRoot, 'pstack 提携 '));
  t.after(() => {
    const target = relative(fixtureRoot, resolve(directory));
    assert.ok(target && !isAbsolute(target) && target !== '..' && !target.startsWith(`..${sep}`));
    rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
  });
  const repo = join(directory, '対象 Git');
  const plugin = join(directory, '配布 plugin');
  const state = join(directory, '実行 結果');
  const home = join(directory, '擬似 Home');
  mkdirSync(repo);
  mkdirSync(home);
  const gitEnv = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_TERMINAL_PROMPT: '0' };
  function git(...args) {
    return execFileSync('git', args, {
      cwd: repo, env: { ...process.env, ...gitEnv }, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  git('init', '--template=');
  git('config', 'user.email', 'pstack-provider-test@example.invalid');
  git('config', 'user.name', 'Pstack provider fixture');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, '.gitattributes'), '* -text\n');
  writeFileSync(join(repo, tracked), 'initial selected content\n');
  writeFileSync(join(repo, secondTracked), 'initial second file\n');
  writeFileSync(join(repo, '.env'), `FIXTURE_PRIVATE=${privateValue}\n`);
  git('add', '.');
  git('commit', '-m', 'external provider fixture');
  writeFileSync(join(repo, tracked), 'staged selected content\n');
  git('add', '--', tracked);
  writeFileSync(join(repo, tracked), 'unstaged selected content\n');
  writeFileSync(join(repo, untracked), 'untracked selected content\n');
  mkdirSync(join(repo, '.codex'));
  writeFileSync(join(repo, '.codex', 'pstack.json'), JSON.stringify({
    providers: { claude: { enabled: true }, agy: { enabled: true } },
    ...config,
  }));

  copyFixtureTree(source, join(plugin, 'runtime'));
  for (const path of ['docs/harness/codex.md', 'agents/poteto-agent.md', 'skills/poteto-mode/worker.md',
    'skills/poteto-mode/SKILL.md', 'skills/interrogate/SKILL.md', 'skills/swarm/SKILL.md']) {
    mkdirSync(dirname(join(plugin, path)), { recursive: true });
    writeFileSync(join(plugin, path), `Fixture instruction ${path}\n`);
  }
  for (const name of ['claude', 'agy', 'codex']) writeFileSync(join(directory, `${name}.mjs`), mock);
  writeFileSync(join(directory, 'scenario.json'), JSON.stringify({ sessionId, otherSessionId, tracked, ...scenario }));
  const scope = join(directory, '共有 対象.json');
  writeFileSync(scope, JSON.stringify(allowed));
  const runner = join(plugin, 'runtime', 'pstack.mjs');
  const env = {
    ...process.env, ...gitEnv, HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex'),
    PSTACK_CODEX: join(directory, 'codex.mjs'),
    PSTACK_CLAUDE: join(directory, 'claude.mjs'), PSTACK_AGY: join(directory, 'agy.mjs'),
  };
  delete env.PSTACK_EXTERNAL_REPO;
  delete env.PSTACK_DELEGATION_DEPTH;
  delete env.CODEX_SANDBOX_NETWORK_DISABLED;
  function file(name, content) {
    writeFileSync(join(directory, name), content);
    return join(directory, name);
  }
  const access = ['--allow-external', '--external-access', 'scoped'];
  async function invoke(command, args, extraEnv = {}, preload, onChild) {
    const entry = command === 'doctor' ? [join(plugin, 'runtime', 'doctor.mjs')] : [runner, command];
    const contract = [...(preload ? ['--import', pathToFileURL(preload).href] : []),
      ...entry, '--cwd', repo, '--state-dir', state, ...args];
    let stdio;
    try {
      const execution = exec(process.execPath, contract, {
        cwd: directory, env: { ...env, ...extraEnv }, timeout: onChild ? 100_000 : 40_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
      });
      onChild?.(execution.child);
      stdio = { ...await execution, code: 0 };
    } catch (error) {
      if (typeof error.code !== 'number' || error.killed) throw error;
      stdio = { stdout: error.stdout, stderr: error.stderr, code: error.code };
    }
    const result = stdio.stdout.trim().startsWith('{') ? JSON.parse(stdio.stdout) : null;
    return { ...stdio, result };
  }
  function doctor(...options) {
    return invoke('doctor', ['--json', ...options]);
  }
  function modelProbe() {
    const path = join(directory, 'model-probe.json');
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  }
  function run(provider, { brief = '日本語の委任タスク', options = [], consent = true, kind = 'review', env, preload } = {}) {
    const task = file('依頼.txt', brief);
    return invoke('run', ['--kind', kind, '--skill', 'interrogate', '--task-file', task,
      ...(provider ? ['--provider', provider] : []), '--scope-file', scope, ...(consent ? access : []), ...options], env, preload);
  }
  function resume(runDirectory, { brief = '前回の続きです', options = [], env, preload, consent = true } = {}) {
    return invoke('resume', ['--run', runDirectory, '--task-file', file('継続.txt', brief), ...(consent ? access : []), ...options], env, preload);
  }
  function batchPlan(workflow, tasks, options = {}) {
    const task = file('一括依頼.txt', '日本語の一括委任タスク');
    return file('一括計画.json', JSON.stringify({ workflow, ...options, tasks: tasks.map((entry) => ({
      kind: 'review', skill: 'interrogate', taskFile: relative(directory, task), scopeFile: relative(directory, scope), ...entry,
    })) }));
  }
  function dispatchBatch(plan, { resumeBatch, preload, consent = true, options = [], onChild } = {}) {
    return invoke('batch', ['--plan', plan, ...options, ...(consent ? access : []), ...(resumeBatch ? ['--resume-batch', resumeBatch] : [])], {}, preload, onChild);
  }
  function batch(workflow, tasks, options) {
    return dispatchBatch(batchPlan(workflow, tasks, options));
  }
  function receipts() {
    return readdirSync(directory).filter((name) => name.startsWith('receipt-'))
      .map((name) => JSON.parse(readFileSync(join(directory, name), 'utf8')));
  }
  return { batch, batchPlan, dispatchBatch, doctor, env, file, git, modelProbe, receipts, repo, resume, run, runner, scope, state };
}

function assertComplete(execution) {
  assert.equal(execution.code, 0, execution.stderr || execution.stdout);
  assert.equal(execution.result?.status, 'complete', execution.stdout);
  return execution.result;
}

function assertFailure(execution, category, mayHaveRun) {
  assert.notEqual(execution.code, 0, execution.stdout);
  assert.equal(execution.result?.errorCategory, category, execution.stderr || execution.stdout);
  if (mayHaveRun !== undefined) assert.equal(execution.result.mayHaveRun, mayHaveRun);
  return execution.result;
}

function runDirectory(result) {
  return dirname(result.artifacts.result);
}

test('container reviews require explicit authorization and never fall back to a host CLI', async t => {
  const { run, receipts } = fixture(t, { config: { fallback: 'codex', roles: { reviewer: { provider: 'agy' } } } });
  const options = ['--agy-container', 'missing'];
  assertFailure(await run('agy', { options, consent: false }), 'external-consent-required', false);
  assertFailure(await run('agy', { options, kind: 'worker' }), 'transport-unavailable', false);
  assertFailure(await run('agy', { options: [...options, '--role', 'judge'] }), 'permission-unsupported', false);
  assertFailure(await run('claude', { options }), 'incompatible-provider');
  assertFailure(await run('agy', { options: ['--agy-container', '../escape'] }), 'permission-unsupported', false);
  assertFailure(await run(undefined, { options }), 'transport-unavailable', false);
  assert.deepEqual(receipts(), []);
});

test('container pins egress at setup and keeps offline checks separate from login and tasks', async t => {
  const { env, file, repo, run, runner } = fixture(t);
  file('配布 plugin/runtime/agy-engine.mjs', `
    export function stateDir() {}
    export function setupEngine(profile, engine, image, egress = 'allowlist') { return { image, egress }; }
    export function withEngine(profile, engine, fn) {
      return fn({ egress: process.env.GUEST_TEST === 'legacy-exec' ? 'allowlist' : 'none',
        running: true, run: async () => 'empty' });
    }
  `);
  const manage = async (action, ...args) => {
    const { stdout } = await exec(process.execPath, [runner, 'agy-container', action,
      '--profile', 'test', '--engine', 'docker', ...args], { cwd: repo, env, windowsHide: true });
    return JSON.parse(stdout);
  };
  const setup = (...args) => manage('setup', '--image', 'local', ...args);
  const { stdout: help } = await exec(process.execPath, [runner, 'agy-container', 'setup', '--help'], { cwd: repo, env });
  assert.match(help, /--egress defaults to allowlist/);
  const filtered = await setup();
  assert.equal(filtered.egress, 'allowlist');
  assert.deepEqual(await setup('--egress', 'allowlist'), filtered);
  for (const text of [help, filtered.egressNote]) {
    assert.match(text, /all paths on www\.googleapis\.com/);
    assert.match(text, /\/oauth2\/v2\/userinfo/);
    assert.match(text, /encrypted paths/);
  }
  for (const mode of ['bridge', 'none']) {
    const result = await setup('--egress=' + mode);
    assert.equal(result.egress, mode);
    assert.equal(result.egressNote, undefined);
  }
  await assert.rejects(setup('--egress'), /--egress/);
  await assert.rejects(setup('--egress=invalid'), /bridge\|allowlist\|none/);
  await assert.rejects(setup('--egress=none', '--egress', 'bridge'), /only once/);
  await assert.rejects(manage('start', '--egress=bridge'), /only with agy-container setup/);
  for (const action of ['status', 'start', 'rebuild']) assert.equal((await manage(action)).egress, 'none');
  await assert.rejects(manage('login'), /offline checks only/);
  assertFailure(await run('agy', { options: ['--agy-container', 'test'] }), 'permission-unsupported', false);
  env.GUEST_TEST = 'legacy-exec';
  for (const action of ['start', 'rebuild', 'login']) {
    await assert.rejects(manage(action), /Rebuild the agy guest image for command isolation/);
  }
  for (const action of ['status', 'stop']) assert.equal((await manage(action)).egress, 'allowlist');
});

function mockContainer(file) {
  const log = file('guest.log', '');
  const helper = file('guest.mjs', `
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    import assert from 'node:assert/strict';
    const record = x => appendFileSync(${JSON.stringify(log)}, x + '\\n');
    const args = process.argv.slice(2);
    const job = args[args.indexOf('run') + 1];
    const settings = JSON.parse(args.find(s => s.startsWith('--settings=')).slice(11));
    assert(settings.permissions.deny.includes('command(*)'));
    assert(settings.permissions.deny.includes('run_command(*)'));
    const worker = args.includes('--mode=accept-edits');
    assert.equal(settings.permissions.deny.includes('write_to_file(*)'), !worker);
    assert.equal(settings.permissions.deny.includes('view_file(*)'), !worker);
    const tools = 'ask_custom_permission ask_permission ask_question browser_click_element browser_drag_pixel_to_pixel browser_get_dom browser_get_network_request browser_input browser_list_network_requests browser_mouse_down browser_mouse_up browser_move_mouse browser_press_key browser_refresh_page browser_resize_window browser_scroll browser_scroll_dom browser_select_option browser_subagent call_mcp_tool capture_browser_console_logs capture_browser_screenshot click_browser_pixel command_status define_subagent delete_knowledge execute_browser_javascript find_by_name finish generate_image grep_search invoke_subagent list_browser_pages list_dir list_permissions list_plugin_accounts list_resources manage_inbox manage_subagents manage_task multi_replace_file_content notebook_edit notebook_execution open_browser_url read_browser_page read_resource read_url_content replace_file_content run_command run_workflow schedule search_marketplace search_web sed_file send_command_input send_message view_file wait wait_5_seconds write_to_file'.split(' ');
    const mode = process.env.GUEST_TEST;
    if (mode === 'tools') tools[0] = 'new_tool';
    const conversation_id = '${sessionId}';
    const cwd = '/home/tester/jobs/' + job + '/work';
    assert.deepEqual(settings.permissions.allow, worker ? ['read_file(' + cwd + ')', 'write_file(' + cwd + ')'] : []);
    if (worker) assert(settings.permissions.deny.includes('write_file(' + cwd + '/.agents)'));
    console.log(JSON.stringify({event:'init',conversation_id,init:{
      model:mode==='unknown'?undefined:mode==='wrong-model'?'other':args.find(s=>s.startsWith('--model='))?.slice(8),
      agent:'pstack-terminal',permission_mode:'request-review',tools:tools.reverse(),cwd:mode==='cwd'?cwd+'/..':cwd
    }}));
    for await (const line of createInterface({input:process.stdin})) {
      if (worker) assert(JSON.parse(line).message.content.includes(cwd));
      record(JSON.parse(line).event);
      if (mode === 'tool-error' || mode === 'tool-done') {
        for (const state of ['ACTIVE', mode === 'tool-error' ? 'ERROR' : 'DONE']) {
          console.log(JSON.stringify({event:'step_update',step_update:{conversation_id,step_type:'tool',tool_name:'edit_file',state}}));
        }
      }
      if (mode === 'command-active' || mode === 'command-done') {
        console.log(JSON.stringify({event:'step_update',step_update:{conversation_id,step_type:'tool',
          tool_name:'run_command',state:mode === 'command-active' ? 'ACTIVE' : 'DONE'}}));
        if (mode === 'command-active') continue;
      }
      console.log(JSON.stringify({event:'result',result:{conversation_id,status:'SUCCESS',response:'ok',
        denied_actions:mode==='bad-denials'?{}:undefined,model:mode==='switch'?'claude-other':undefined}}));
    }
  `);
  file('配布 plugin/runtime/agy-engine.mjs', `
    import { appendFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    export function stateDir() {}
    export function setupEngine() {}
    export async function withEngine(profile, engine, fn, { timeline } = {}) {
      if (timeline) timeline.lockAcquired = performance.now();
      assert.equal(profile, 'test');
      assert.equal(engine, 'docker');
      return fn({ command: process.execPath, args:[${JSON.stringify(helper)}], env:process.env, engine, egress:'allowlist', id:'a'.repeat(64),
        async run(args, input) {
          const encode = text => Buffer.from(text).toString('base64');
          if(args.includes('exec-policy')) return process.env.GUEST_TEST === 'legacy-exec' ? '' : 'exec-once-v1';
          if(args.includes('worker-limits')) return process.env.GUEST_TEST === 'old' ? '' : 'medium-v1';
          const entries = input && JSON.parse(input);
          if(entries?.[0][0].startsWith('part/')) {
            if (args.includes('seed-work-medium-v1')) {
              appendFileSync(${JSON.stringify(log)}, 'seed ' + entries.length + '\\n');
              if (entries[0][0] === 'part/crash') process.exit(79);
              return;
            }
            assert(args.includes('collect-work-medium-v1'));
            return JSON.stringify(entries.map(([name]) => encode(name)));
          }
          if(args.includes('seed-work') || args.includes('seed-work-medium-v1')) {
            assert.deepEqual(JSON.parse(input), [
              ['${secondTracked}', encode('initial second file\\n'), false],
              ['${tracked}', encode('initial selected content\\n'), false],
              ['${untracked}', null, false],
            ]);
            appendFileSync(${JSON.stringify(log)}, 'seed\\n');
          }
          if(args.includes('collect-work-medium-v1')) {
            assert.equal(arguments[3], 2 ** 21);
            return JSON.stringify([null, encode('x'.repeat(256 * 1024)), null]);
          }
          if(args.includes('collect-work')) {
            appendFileSync(${JSON.stringify(log)}, 'collect\\n');
            if(process.env.GUEST_TEST === 'partial') return '[null]';
            if(process.env.GUEST_TEST === 'bad') return '[null,"YQ==","!"]';
            return JSON.stringify([null, encode('編集済み\\n'), encode('new\\n')]);
          }
          if(args.includes('ready')) return 'ready';
          if(args.includes('--version')) return process.env.GUEST_TEST === 'future' ? '99.0.0' : '1.6.1';
          if(args.includes('clean')) appendFileSync(${JSON.stringify(log)}, 'clean\\n');
        } });
    }
  `);
  return log;
}

test('container checks guest init, isolates worker edits and issues no resume ticket', async t => {
  const { run, file, receipts, repo, git, env, batchPlan, dispatchBatch } = fixture(t, { allowed: [tracked, secondTracked, untracked] });
  const options = ['--agy-container', 'test', '--agy-engine', 'docker'];
  const log = mockContainer(file);
  assertFailure(await run('agy', { options, env: { GUEST_TEST: 'legacy-exec' } }), 'unsupported-version', false);
  assert.equal(readFileSync(log, 'utf8'), '');
  for (const mode of ['tools', 'cwd']) {
    assertFailure(await run('agy', { options, env: { GUEST_TEST: mode } }), 'permission-unsupported', false);
  }
  const result = assertComplete(await run('agy', { options }));
  assert.equal(result.permission, 'agy-container');
  assert.deepEqual([result.sandbox, result.egress, result.scopeCount], ['agy-container', 'allowlist', 3]);
  assert.equal(result.capabilities.toolsSha256, '87c25834bedc27f810079b457e6425c7b4c54e3fc0bacd74ccead610fd82c997');
  assert.equal(result.capabilities.resume, false);
  assert.equal(existsSync(join(runDirectory(result), 'session.json')), false);
  assert.equal(readFileSync(log, 'utf8'), 'clean\nclean\nuser\nclean\n');
  const worker = { options, kind: 'worker' };
  const edited = assertComplete(await run('agy', worker));
  assert.equal(edited.capabilities.policy, 'worker-v1');
  assert.equal(edited.workerLimits, undefined);
  assert.equal(edited.guestWorkspace, 'collected');
  assert.deepEqual(edited.changedFiles, [secondTracked, tracked, untracked]);
  assert.equal(existsSync(join(runDirectory(edited), 'session.json')), false);
  assert.equal(readFileSync(join(repo, tracked), 'utf8'), 'unstaged selected content\n');
  assert.equal(readFileSync(join(repo, untracked), 'utf8'), 'untracked selected content\n');
  const integration = join(runDirectory(edited), 'integration');
  git('worktree', 'add', '--detach', integration, edited.base);
  git('-C', integration, 'apply', '--check', edited.artifacts.diff);
  git('-C', integration, 'apply', edited.artifacts.diff);
  assert.equal(readFileSync(join(integration, tracked), 'utf8'), '編集済み\n');
  assert.equal(readFileSync(join(integration, untracked), 'utf8'), 'new\n');
  assert.equal(existsSync(join(integration, secondTracked)), false);
  assert.ok(readFileSync(log, 'utf8').endsWith('seed\nuser\ncollect\nclean\n'));
  const expanded = { kind: 'worker', options: [...options, '--agy-worker-limits', 'medium'] };
  const large = assertComplete(await run('agy', expanded));
  assert.equal(large.workerLimits.policy, 'medium-v1');
  assert.equal(large.workerLimits.profile, 'test');
  assert.equal(large.capabilities.policy, 'worker-v1');
  assert.notEqual(large.snapshot.id, edited.snapshot.id);
  assert.equal(large.guestWorkspace, 'collected');
  assert.ok(readFileSync(large.artifacts.diff, 'utf8').includes('x'.repeat(256 * 1024)));
  const old = assertFailure(await run('agy', { ...expanded, env: { GUEST_TEST: 'old' } }), 'unsupported-version', false);
  assert.equal(old.guestWorkspace, undefined);
  assertFailure(await run('agy', { ...expanded, consent: false }), 'external-consent-required', false);
  assertFailure(await run('agy', { options: expanded.options }), 'permission-unsupported');
  assertFailure(await run('agy', { kind: 'worker', options: ['--agy-worker-limits', 'medium'] }), 'permission-unsupported');
  assertFailure(await run('agy', { kind: 'worker', options: [...options, '--agy-worker-limits', 'huge'] }), 'permission-unsupported');
  for (const mode of ['partial', 'bad']) {
    const failed = assertFailure(await run('agy', { ...worker, env: { GUEST_TEST: mode } }), 'scope-rejected', true);
    assert.equal(failed.artifacts.diff, null);
    assert.equal(readFileSync(join(failed.worktree, secondTracked), 'utf8'), 'initial second file\n');
  }
  assertComplete(await run('agy', { ...worker, env: { GUEST_TEST: 'tool-done' } }));
  const before = readFileSync(log, 'utf8');
  const failedTool = assertFailure(await run('agy', { ...worker, env: { GUEST_TEST: 'tool-error' } }), 'provider-failed', true);
  assert.equal(failedTool.artifacts.diff, null);
  assert.equal(failedTool.dispatchPhase, 'sent');
  assert.equal(readFileSync(log, 'utf8').slice(before.length), 'seed\nuser\nclean\n');
  for (const mode of ['command-active', 'command-done']) {
    const offset = readFileSync(log, 'utf8').length;
    const blocked = assertFailure(await run('agy', { ...worker, env: { GUEST_TEST: mode } }), 'permission-denied', true);
    assert.equal(blocked.dispatchPhase, 'sent');
    assert.equal(blocked.artifacts.diff, null);
    assert.equal(readFileSync(log, 'utf8').slice(offset), 'seed\nuser\nclean\n');
  }
  assertFailure(await run('agy', { ...worker, env: { GUEST_TEST: 'tools' } }), 'permission-unsupported', false);
  assert.ok(readFileSync(log, 'utf8').endsWith('seed\nclean\n'));
  mkdirSync(env.CODEX_HOME, { recursive: true });
  const agy = { enabled: true, sharing: 'scoped', container: { profile: 'gemini', registration: 'test', engine: 'docker' } };
  writeFileSync(join(env.CODEX_HOME, 'pstack.json'), JSON.stringify({ providers: { agy } }));
  const inherited = { consent: false };
  assert.equal(assertComplete(await run('agy', inherited)).permission, 'agy-container');
  const plan = batchPlan('interrogate', [{ id: 'guest', provider: 'agy' }]);
  assert.equal(assertComplete(await dispatchBatch(plan, inherited)).tasks[0].permission, 'agy-container');
  assertFailure(await run('agy', { ...inherited, options: ['--agy-container', 'other'] }), 'external-consent-required');
  assertFailure(await run('agy', { ...inherited, options: ['--role', 'judge'] }), 'permission-unsupported');
  const judge = ['--role', 'judge', '--model', 'gemini-4-neon-xhigh', '--exclude-provider', 'claude', '--exclude-vendor', 'anthropic'];
  const beforeDrift = readFileSync(log, 'utf8');
  for (const mode of ['unknown', 'wrong-model', 'future']) {
    assertFailure(await run('agy', { options: judge, env: { GUEST_TEST: mode } }),
      mode === 'future' ? 'unsupported-version' : 'model-unverified', false);
  }
  assert.equal(readFileSync(log, 'utf8').slice(beforeDrift.length), 'clean\n'.repeat(3));
  assertFailure(await run('agy', { options: judge, env: { GUEST_TEST: 'bad-denials' } }), 'protocol', true);
  assert.ok(readFileSync(log, 'utf8').endsWith('user\nclean\n'));
  assertFailure(await run('agy', { options: judge, env: { GUEST_TEST: 'switch' } }), 'vendor-unverified', true);
  writeFileSync(join(env.CODEX_HOME, 'pstack.json'), JSON.stringify({ providers: { agy }, roleModels: {
    'arena-cross-judge-pool': [{ model: 'gpt-author' }, { provider: 'agy', model: 'gemini-4-neon', effort: 'xhigh' },
      { provider: 'claude', model: 'claude-author' }],
  } }));
  const judges = batchPlan('arena', [{ id: 'judge', role: 'judge',
    excludeProviders: ['claude', 'codex'], excludeVendors: ['anthropic', 'openai'] }]);
  const verdict = assertComplete(await dispatchBatch(judges, inherited));
  assert.deepEqual(verdict.tasks.map(t => [t.panelIndex, t.permission, t.actualModel, t.modelSource, t.actualVendor]),
    [[1, 'agy-container', 'gemini-4-neon-xhigh', 'container-init', 'google']]);
  assert.deepEqual(receipts(), []);
});

const batchOptions = ['--agy-container', 'test', '--agy-engine', 'docker', '--agy-worker-limits', 'medium'];

// Opt-in. No real CLI, account, network, host mounts or production registration.
const faultImage = process.env.PSTACK_TEST_AGY_FAULT_IMAGE;
const supervisionFaults = ['both', 'both-live', 'both-mismatch', 'both-no-launcher',
  'both-no-launcher-unmarked', 'both-no-launcher-mismatch', 'both-no-launcher-marker',
  'supervisor', 'guardian', 'supervisor-live'];
const initFaults = ['init-event', 'init-mode', 'init-tools'];
for (const fault of [...supervisionFaults, 'orphan', 'before', 'after', 'timeout', 'exit', ...initFaults]) {
  const initFault = initFaults.includes(fault);
  const group = initFault ? 'offline guest handshake: ' : 'offline parallel batch recovery: ';
  test(group + fault, { skip: !faultImage }, async t => {
    const engine = process.env.PSTACK_TEST_AGY_ENGINE;
    assert.ok(['docker', 'podman'].includes(engine));
    const cli = (...args) => execFileSync(engine, args, { windowsHide: true, encoding: 'utf8', timeout: 30000 }).trim();
    const id = cli('run', '-d', '--rm', '--pull=never', '--network=none', '--read-only',
      ...(engine === 'podman' ? ['--read-only-tmpfs=false'] : []),
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=512',
      '--tmpfs=/home:rw,mode=1777,size=512m', '--tmpfs=/tmp:rw,mode=1777,size=256m', faultImage);
    assert.match(id, /^[a-f0-9]{64}$/);
    // Stop orphaned execs before fixture cleanup removes their cwd on Windows.
    t.after(() => cli('rm', '-f', id));
    const { file, repo, git, batchPlan, dispatchBatch, state, runner, env } = fixture(t, {
      config: { budget: { concurrency: 2, maxCalls: 3, perProvider: { agy: 2 } } },
    });
    const guest = script => cli('exec', id, '/bin/sh', '-ec', script);
    guest('echo fixture | /opt/pstack/guest restore');
    const received = () => guest('cat /tmp/*.receipt /home/tester/jobs/*/received 2>/dev/null || :')
      .split(/\s+/).filter(Boolean).sort();

    // Substitute discovery only in this throwaway plugin. All probes, copies
    // and turns use real engine execs against the same pinned offline guest.
    const gate = join(dirname(repo), 'pause-login');
    if (fault === 'before') writeFileSync(gate, '');
    file('配布 plugin/runtime/agy-engine.mjs', `
      import { execFile } from 'node:child_process';
      import { existsSync, appendFileSync } from 'node:fs';
      export function stateDir() { throw Error('No vault'); }
      export function setupEngine() { throw Error('No setup'); }
      export function withEngine(profile, engine, fn) {
        const id = ${JSON.stringify(id)};
        const env = { ...process.env, HOME: ${JSON.stringify(process.env.HOME)}, USERPROFILE: ${JSON.stringify(process.env.USERPROFILE)} };
        const gate = ${JSON.stringify(gate)};
        function run(args, input, timeout = 15000) {
          if (args.includes('login') && existsSync(gate)) {
            appendFileSync(gate, 'x');
            return new Promise(() => setTimeout(() => process.exit(75), 25000));
          }
          if (['clean', 'retire'].includes(args[3])) {
            args = ['exec', id, '/bin/sh', '-ec',
              'p=/home/tester/jobs/$2/received; if test -f "$p"; then cp "$p" /tmp/$2.receipt; fi; exec /opt/pstack/guest "$@"', 'archive', ...args.slice(3)];
          }
          return new Promise((resolve, reject) => {
            const p = execFile(engine, args, { env, timeout, windowsHide: true },
              (error, out) => error ? reject(error) : resolve(out.trim()));
            p.stdin.on('error', () => {});
            p.stdin.end(input);
          });
        }
        return fn({ id, engine, running: true, command: engine, args: [], env, run });
      }
    `);
    const independent = fault === 'orphan' || supervisionFaults.includes(fault);
    const unmarked = fault.endsWith('-unmarked');
    const ids = initFault ? [fault, 'peer-' + fault]
      : independent ? [unmarked ? 'unmarked' : 'orphan', 'survivor'] : fault === 'after' ? ['hold-a', 'hold-b', 'queued']
      : [fault === 'timeout' ? 'hold-timeout' : fault, 'peer'];
    const tasks = ids.map(id => {
      writeFileSync(join(repo, id + '.txt'), 'original\n');
      file(id + '.json', JSON.stringify([id + '.txt']));
      return { id, scopeFile: id + '.json', kind: 'worker', provider: 'agy', model: 'gemini-4-neon-low',
        timeoutSeconds: id === 'hold-timeout' ? 12 : independent ? 80 : 30 };
    });
    const paths = ids.map(id => id + '.txt');
    git('add', '--', ...paths);
    git('commit', '-m', 'offline inputs', '--', ...paths);
    const plan = batchPlan('swarm', tasks);
    const options = batchOptions.map(x => x === 'docker' ? engine : x);
    const manage = async (action, ...extra) => JSON.parse((await exec(process.execPath,
      [runner, 'agy-container', action, '--profile', 'test', '--engine', engine, ...extra],
      { cwd: repo, env, windowsHide: true, timeout: 20000 })).stdout);
    const list = async () => (await manage('jobs')).jobs;
    const reap = job => manage('reap', '--job', job);
    if (initFault) {
      const { tasks: [rejected, peer] } = (await dispatchBatch(plan, { options })).result;
      const receipts = received();
      assert.equal(rejected.errorCategory, fault === 'init-event' ? 'protocol' : 'permission-unsupported');
      assert.equal(rejected.dispatchPhase, 'before-send');
      assert.equal(rejected.mayHaveRun, false);
      assert.equal(rejected.artifacts.diff, null);
      assert.ok(!receipts.includes(fault));
      const detail = JSON.stringify({ fault, peer: peer.errorCategory, phase: peer.dispatchPhase,
        mayHaveRun: peer.mayHaveRun, receipts });
      assert.equal(peer.status, 'complete', detail);
      assert.deepEqual(receipts, [ids[1]]);
      assert.deepEqual(peer.changedFiles, [ids[1] + '.txt']);
      git('apply', '--check', peer.artifacts.diff);
      assert.deepEqual(await list(), []);
      return;
    }
    if (independent) {
      const children = [];
      const runs = tasks.map(task => {
        const single = file(task.id + '-plan.json', readFileSync(batchPlan('swarm', [task])));
        return dispatchBatch(single, { options, onChild: p => children.push(p) }).catch(error => error);
      });
      try {
        const proc = JSON.parse(guest(`python3 -I -c '
import json, time
from pathlib import Path
for _ in range(200):
    rows = { (d/"received").read_text().strip(): [d.name, int((d/"leader").read_text()), int((d/"grandchild").read_text())]
             for d in Path("/home/tester/jobs").iterdir() if (d/"grandchild").exists() and (d/"leader").exists() }
    if len(rows) == 2:
        print(json.dumps(rows))
        break
    time.sleep(0.1)
else:
    raise RuntimeError("two workers did not start")
'`));
        const [a, leader, detached] = proc[ids[0]];
        const [b, peer, peerDetached] = proc.survivor;
        assert.equal((await list()).filter(x => x.status === 'active' && x.busy).length, 2);
        const hostAlive = fault.endsWith('-live');
        const mismatch = fault.endsWith('-mismatch');
        const markerChanged = fault.endsWith('-marker');
        if (!hostAlive) {
          assert.ok(children[0].kill('SIGKILL'));
          assert.ok(await runs[0] instanceof Error);
        }
        let supervisors = [];
        if (supervisionFaults.includes(fault)) {
          // The detached grandchild has been adopted by the primary subreaper.
          // Pin all three processes and verify the job before signalling.
          supervisors = JSON.parse(guest(`python3 -I -c '
import os, signal, time
from pathlib import Path
def parent(pid):
    return int(Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[1])
def pin(pid):
    fd = os.pidfd_open(pid)
    cmd = Path(f"/proc/{pid}/cmdline").read_bytes().split(bytes(1))
    assert cmd[2:5] == [b"/opt/pstack/jobs.py", b"execute", b"${a}"], cmd
    return fd
primary = parent(${detached})
backup = parent(primary)
launcher = parent(backup)
assert parent(parent(${leader})) == primary
assert launcher > 1
p, g, root = pin(primary), pin(backup), pin(launcher)
fault = "${fault}"
def wait_until(predicate):
    for _ in range(300):
        if predicate():
            return
        time.sleep(0.01)
    raise RuntimeError("fault boundary not reached")
if fault.startswith("both"):
    # Keep the launcher out of the race until both supervisors are gone.
    for pid, fd in [(launcher, root), (primary, p)]:
        signal.pidfd_send_signal(fd, signal.SIGSTOP)
        wait_until(lambda: Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] == "T")
    signal.pidfd_send_signal(g, signal.SIGKILL)
    signal.pidfd_send_signal(p, signal.SIGKILL)
    wait_until(lambda: parent(${detached}) == launcher and parent(parent(${leader})) == launcher)
    if fault.endswith("-mismatch"):
        work = Path("/home/tester/jobs/${a}")
        work.rename(work.with_suffix(".saved"))
        work.mkdir()
        (work/"unrelated").touch()
    signal.pidfd_send_signal(root, signal.SIGKILL if fault.startswith("both-no-launcher") else signal.SIGCONT)
    if fault.endswith("-marker"):
        marker = Path("/home/tester/leases/${a}/member")
        marker.rename(marker.with_suffix(".saved"))
        # A substituted marker for the live peer must never authorize a signal.
        os.link("/home/tester/leases/${b}/member", marker)
else:
    signal.pidfd_send_signal(g if fault == "guardian" else p, signal.SIGKILL)
print([primary, backup, launcher])
'`));
        }
        if (hostAlive) {
          const failed = (await runs[0]).result.tasks[0];
          assert.equal(failed.mayHaveRun, true);
          assert.equal(failed.status, 'failed');
          assert.equal(failed.exitCode, 137);
          assert.equal(failed.artifacts.diff, null);
        }
        const unknown = 'f'.repeat(32);
        guest('mkdir /home/tester/jobs/' + unknown);
        const rows = await list();
        const status = Object.fromEntries(rows.map(x => [x.job, x.status]));
        assert.deepEqual(status, { ...(!hostAlive && { [a]: mismatch ? 'unverified' : 'orphan' }),
          [b]: 'active', [unknown]: 'unverified' });
        await assert.rejects(reap(b));
        await assert.rejects(reap(unknown));
        await assert.rejects(reap('../jobs'));
        await assert.rejects(manage('reap', '--job', a, '--job', b));
        if (mismatch || unmarked || markerChanged) {
          if (unmarked) guest(`touch /home/tester/leases/${a}/ended-${'0'.repeat(32)}`);
          await assert.rejects(reap(a), mismatch ? /verified orphan/ : /cleanup unconfirmed/);
          const original = mismatch ? a + '.saved' : a;
          if (original !== a) guest(`test -f /home/tester/jobs/${a}/unrelated`);
          guest(`test -f /home/tester/leases/${a}/busy && test -f /home/tester/jobs/${original}/received &&
            test ${unmarked ? '!' : ''} -d /proc/${leader} && test -d /proc/${detached}`);
          if (unmarked) {
            guest(`touch /home/tester/jobs/${a}/continue`);
            assert.equal((await reap(a)).reaped, a);
            guest(`test ! -e /proc/${detached} && test ! -e /home/tester/jobs/${a} &&
              test ! -e /home/tester/leases/${a}`);
          }
        } else {
          if (fault === 'both') {
            const item = (await list()).find(x => x.job === a);
            assert.ok(item.recovered && !item.busy);
            guest(`test ! -e /proc/${leader} && test ! -e /proc/${detached} &&
              test -f /home/tester/jobs/${a}/received`);
          }
          if (!hostAlive) {
            const owner = guest('cat /home/tester/leases/' + a + '/owner');
            assert.equal((await reap(a)).reaped, a);
            await assert.rejects(reap(a));
            assert.throws(() => guest(`/opt/pstack/guest execute ${a} ${owner} run 5 --version 2>/dev/null`));
          }
          guest(`test ! -e /proc/${leader} && test ! -e /proc/${detached} &&
            test ! -e /home/tester/jobs/${a} && test ! -e /home/tester/leases/${a}`);
        }
        if (supervisors.length) guest(`for pid in ${supervisors.join(' ')}; do
          if test -e /proc/$pid; then cat /proc/$pid/stat >&2; exit 1; fi
        done`);
        guest(`test -d /home/tester/jobs/${unknown} && test -d /proc/${peer} && test -d /proc/${peerDetached} &&
          touch /home/tester/jobs/${b}/continue`);
        const survivor = assertComplete(await runs[1]);
        const [task] = survivor.tasks;
        assert.equal(task.capabilities.guestJob, b);
        assert.deepEqual(task.changedFiles, ['survivor.txt']);
        git('apply', '--check', task.artifacts.diff);
        const retained = mismatch || markerChanged;
        assert.deepEqual((await list()).map(x => x.job), retained ? [a, unknown] : [unknown]);
        guest(`test ! -e /proc/${peerDetached}`);
        const outcome = retained ? 'retained' : unmarked ? 'refused until exit' : 'cleaned';
        t.diagnostic(engine + ' ' + fault + ': ' + outcome + ', peer patch verified');
      } finally {
        for (const p of children) if (p.exitCode === null && !p.signalCode) p.kill('SIGKILL');
        await Promise.all(runs);
      }
      return;
    }
    let prior;
    if (fault === 'before' || fault === 'after') {
      let child;
      const running = dispatchBatch(plan, { options, onChild: p => { child = p; } }).catch(error => error);
      const ready = () => fault === 'before' ? readFileSync(gate, 'utf8') === 'xx' : received().length === 2;
      const until = Date.now() + 20000;
      try {
        while (child.exitCode === null && !ready() && Date.now() < until) await wait(200);
        assert.ok(ready(), 'both workers must reach the requested fault boundary');
        const directory = join(state, readdirSync(state).find(name => name.startsWith('batch-')));
        prior = JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8'));
        assert.deepEqual(prior.tasks.map(x => x.status), fault === 'before'
          ? ['preparing', 'preparing'] : ['dispatching', 'dispatching', 'queued']);
        assert.equal(prior.calls, fault === 'before' ? 0 : 2);
        const conflict = await dispatchBatch(plan, { options, resumeBatch: directory });
        assert.notEqual(conflict.code, 0);
        assert.deepEqual(JSON.parse(readFileSync(prior.result, 'utf8')), prior);
      } finally {
        if (child.exitCode === null) assert.ok(child.kill('SIGKILL'));
        assert.ok(await running instanceof Error);
      }
      if (fault === 'before') rmSync(gate);
      const orphans = await list();
      assert.equal(orphans.length, 2);
      for (const item of orphans) {
        assert.equal(item.status, 'orphan');
        assert.equal(item.workspace, true);
        assert.equal(item.busy, fault === 'after');
        assert.equal((await reap(item.job)).reaped, item.job);
      }
      assert.deepEqual(await list(), []);
      assert.deepEqual(JSON.parse(readFileSync(prior.result, 'utf8')), prior);
    } else {
      prior = (await dispatchBatch(plan, { options })).result;
      const [failed, peer] = prior.tasks;
      assert.equal(failed.mayHaveRun, true, JSON.stringify(prior.tasks.map(x => [x.status, x.error])));
      assert.equal(failed.artifacts.diff, null);
      if (fault === 'timeout') assert.equal(failed.errorCategory, 'timeout');
      else assert.equal(failed.exitCode, 73);
      assert.equal(peer.status, 'complete');
      assert.deepEqual(peer.changedFiles, ['peer.txt']);
      git('apply', '--check', peer.artifacts.diff);
    }
    const resumeBatch = dirname(prior.result);
    const resume = async () => (await dispatchBatch(plan, { options, resumeBatch })).result;
    const restored = await resume();
    assert.equal(restored.deadlineAt, prior.deadlineAt);
    assert.equal(restored.calls, ids.length);
    assert.deepEqual([...restored.reservedTaskIds].sort(), [...ids].sort());
    if (fault === 'after') {
      assert.ok(restored.tasks.slice(0, 2).every(x => x.errorCategory === 'dispatch-uncertain' && x.mayHaveRun));
      assert.equal(restored.tasks[2].status, 'complete');
    } else if (fault === 'before') assert.equal(restored.status, 'complete');
    else assert.deepEqual(restored.tasks, prior.tasks);
    const again = await resume();
    assert.deepEqual(again.tasks, restored.tasks);
    assert.deepEqual(again.reservedTaskIds, restored.reservedTaskIds);
    assert.equal(again.calls, restored.calls);
    assert.equal(again.deadlineAt, restored.deadlineAt);
    assert.deepEqual(received(), [...ids].sort());
    assert.deepEqual(await list(), []);
    t.diagnostic(engine + ' ' + fault + ': ' + received().join(', ') + ' / calls=' + restored.calls);
  });
}

test('medium batches reject conflicting paths, excess reservations and unsupported routes before dispatch', async t => {
  const { file, batchPlan, dispatchBatch } = fixture(t, { config: { budget: { maxCalls: 3 } } });
  const log = mockContainer(file);
  const check = async (scopes, category, last = {}, options = batchOptions) => {
    const tasks = scopes.map((paths, i) => {
      const scopeFile = 'part' + i + '.json';
      file(scopeFile, JSON.stringify(paths));
      return { id: 'part' + i, provider: 'agy', kind: 'worker', scopeFile };
    });
    Object.assign(tasks.at(-1), last);
    assertFailure(await dispatchBatch(batchPlan('refactoring', tasks), { options }), category);
    assert.equal(readFileSync(log, 'utf8'), '');
  };
  await check([['part/a'], ['PART/A']], 'scope-rejected');
  await check([['part/é'], ['part/e\u0301']], 'scope-rejected');
  await check([['part/a'], ['AGENTS.md']], 'scope-rejected');
  await check([['part/a/b'], ['part/A']], 'scope-rejected');
  await check([['part/a'], []], 'scope-rejected');
  await check([['part/a'], ['part/b']], 'permission-unsupported', { kind: 'review' });
  await check([['part/a'], ['part/b']], 'permission-unsupported', { provider: 'claude' });
  await check([['part/a']], 'permission-unsupported', {}, ['--agy-worker-limits', 'medium']);
  await check([['part/a']], 'permission-unsupported', {}, [...batchOptions.slice(0, -1), 'large']);
  await check([['a'], ['b'], ['c'], ['d']], 'budget');
  await check([['a','b','c','d'], ['e','f','g','h'], ['i']], 'budget');
  await check(['a', 'b', 'c'].map(dir => Array.from({ length: 86 }, (_, i) => dir + '/' + i)), 'budget');
});

test('medium batch freezes approved scopes and preserves completed work and budgets on recovery', async t => {
  const { file, batchPlan, dispatchBatch, git } = fixture(t, {
    config: { budget: { concurrency: 4, perProvider: { agy: 4 } } },
  });
  const log = mockContainer(file);
  const tasks = ['east', 'west'].map(id => {
    const scopeFile = id + '.json';
    file(scopeFile, JSON.stringify(Array.from({ length: 66 }, (_, i) => 'part/' + id + '/' + i)));
    return { id, provider: 'agy', kind: 'worker', scopeFile, base: 'bench-base' };
  });
  git('branch', 'bench-base');
  const plan = batchPlan('swarm', tasks);
  const options = batchOptions;
  assertFailure(await dispatchBatch(plan, { options: options.slice(0, 4) }), 'scope-rejected');
  assertFailure(await dispatchBatch(plan, { options, consent: false }), 'external-consent-required');
  const first = assertComplete(await dispatchBatch(plan, { options }));
  assert.equal(first.calls, 2);
  assert.equal(first.batchLimits.paths, 132);
  assert.equal(first.batchLimits.reservedBytes, 2 ** 21);
  assert.equal(first.batchLimits.concurrency, 2);
  const timelines = [];
  for (const task of first.tasks) {
    assert.equal(task.workerLimits.policy, 'medium-v1');
    assert.equal(task.snapshotId, task.snapshot.id);
    assert.equal(task.changedFiles.length, 66);
    const { timeline } = JSON.parse(readFileSync(task.artifacts.diagnostic, 'utf8'));
    timelines.push(timeline);
    const marks = ['scopeStart', 'scopeEnd', 'prepareStart', 'seedStart', 'seedEnd', 'guestStart',
      'lockStart', 'lockAcquired', 'engineReady', 'lockEnd', 'loginStart', 'loginEnd', 'transferStart', 'transferEnd',
      'dispatch', 'turnEnd', 'collectEnd', 'diffStart', 'diffEnd'].map(key => timeline[key]);
    assert.ok(marks.every(Number.isFinite));
    assert.deepEqual(marks, [...marks].sort((a, b) => a - b));
    assert.ok(task.changedFiles.every(path => path.startsWith('part/' + task.taskId + '/')));
  }
  assert.notEqual(first.tasks[0].worktree, first.tasks[1].worktree);
  assert.ok(Math.max(...timelines.map(t => t.scopeEnd)) <= Math.min(...timelines.map(t => t.seedStart)));
  assert.ok(Math.max(...timelines.map(t => t.seedStart)) < Math.min(...timelines.map(t => t.seedEnd)));
  git('apply', '--check', ...first.tasks.map(task => task.artifacts.diff));
  const resumeBatch = dirname(first.result);
  const again = assertComplete(await dispatchBatch(plan, { options, resumeBatch }));
  assert.equal(again.deadlineAt, first.deadlineAt);
  assert.equal(again.calls, 2);
  assert.deepEqual(again.tasks.map(task => task.id), first.tasks.map(task => task.id));
  assert.equal(readFileSync(log, 'utf8').match(/seed 66/g).length, 2);
  assertFailure(await dispatchBatch(plan, { options: options.map(x => x === 'docker' ? 'podman' : x), resumeBatch }), 'session-unavailable');
  git('branch', 'other-base');
  tasks[0].base = 'other-base';
  assertFailure(await dispatchBatch(batchPlan('swarm', tasks), { options, resumeBatch }), 'session-unavailable');
  tasks[0].base = 'bench-base';
  batchPlan('swarm', tasks);
  const moved = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'move temporary ref').trim();
  git('branch', '-f', 'bench-base', moved);
  assertFailure(await dispatchBatch(plan, { options, resumeBatch }), 'session-unavailable');
  assert.equal(readFileSync(log, 'utf8').match(/seed 66/g).length, 2);
});

test('a locked workspace index prevents only that worker from reaching the guest', async t => {
  const { file, batchPlan, dispatchBatch, git, repo } = fixture(t, {
    config: { budget: { concurrency: 2, perProvider: { agy: 2 } } },
  });
  const log = mockContainer(file);
  mkdirSync(join(repo, 'part'));
  const tasks = ['locked', 'free'].map(id => {
    writeFileSync(join(repo, 'part', id), 'before\n');
    file(id + '.json', JSON.stringify(['part/' + id]));
    return { id, scopeFile: id + '.json', kind: 'worker', provider: 'agy' };
  });
  git('add', 'part');
  git('commit', '-m', 'two independent inputs', '--', 'part');
  const preload = file('lock-index.mjs', `
    import fs from 'node:fs';
    import { join, dirname } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const write = fs.writeFileSync;
    fs.writeFileSync = (path, ...args) => {
      if (String(path).endsWith(join('workspace', 'part', 'locked'))) {
        write(join(dirname(path), '..', '..', 'workspace.git', 'index.lock'), '', { flag: 'wx' });
      }
      return write(path, ...args);
    };
    syncBuiltinESMExports();
  `);
  const { result } = await dispatchBatch(batchPlan('swarm', tasks), { preload, options: batchOptions });
  const [locked, free] = result.tasks;
  assert.equal(locked.status, 'failed');
  assert.equal(locked.mayHaveRun, false);
  assert.equal(locked.guestWorkspace, undefined);
  assert.equal(result.calls, 1);
  assert.equal(readFileSync(log, 'utf8').match(/seed 1/g).length, 1);
  assert.equal(free.status, 'complete');
  assert.deepEqual(free.changedFiles, ['part/free']);
  git('apply', '--check', free.artifacts.diff);
});

test('medium batch recovery keeps a reserved call uncertain and runs only the queued worker', async t => {
  const { file, batchPlan, dispatchBatch, state } = fixture(t, {
    config: { budget: { concurrency: 1, maxCalls: 3 } },
  });
  const log = mockContainer(file);
  const tasks = ['done', 'crash', 'queued'].map(id => {
    const scopeFile = id + '.json';
    file(scopeFile, JSON.stringify(['part/' + id]));
    return { id, scopeFile, kind: 'worker', provider: 'agy' };
  });
  const plan = batchPlan('refactoring', tasks);
  const options = batchOptions;
  assert.equal((await dispatchBatch(plan, { options })).code, 79);
  const resumeBatch = join(state, readdirSync(state).find(name => name.startsWith('batch-')));
  const saved = JSON.parse(readFileSync(join(resumeBatch, 'result.json'), 'utf8'));
  assert.deepEqual(saved.tasks.map(t => t.status), ['complete', 'dispatching', 'queued']);
  assert.equal(saved.calls, 2);
  assert.deepEqual(saved.reservedTaskIds, ['done', 'crash']);
  assert.equal(saved.batchLimits.concurrency, 1);
  for (const update of [
    { calls: 1 },
    { reservedTaskIds: undefined },
    { reservedTaskIds: ['done', 'done'] },
    { reservedTaskIds: ['done', 'unknown'] },
    { reservedTaskIds: ['done', 'queued'] },
    { tasks: saved.tasks.map(t => t.taskId === 'crash' ? { ...t, status: 'preparing' } : t) },
    { tasks: saved.tasks.map(t => t.taskId === 'queued' ? { ...t, guestWorkspace: 'seeding' } : t) },
  ]) {
    writeFileSync(saved.result, JSON.stringify({ ...saved, ...update }));
    assertFailure(await dispatchBatch(plan, { options, resumeBatch }), 'session-unavailable');
  }
  writeFileSync(saved.result, JSON.stringify(saved));
  assert.equal(readFileSync(log, 'utf8').match(/seed 1/g).length, 2);
  assertFailure(await dispatchBatch(plan, { options: options.slice(0, 4), resumeBatch }), 'session-unavailable');
  file('queued.json', JSON.stringify(['part/other']));
  assertFailure(await dispatchBatch(plan, { options, resumeBatch }), 'session-unavailable');
  file('queued.json', JSON.stringify(['part/queued']));
  const { result } = await dispatchBatch(plan, { options, resumeBatch });
  assert.equal(result.status, 'blocked');
  assert.equal(result.calls, 3);
  assert.equal(result.deadlineAt, saved.deadlineAt);
  assert.deepEqual(result.batchLimits, saved.batchLimits);
  assert.equal(result.tasks[0].id, saved.tasks[0].id);
  assert.equal(result.tasks[1].errorCategory, 'dispatch-uncertain');
  assert.equal(result.tasks[1].mayHaveRun, true);
  assert.equal(result.tasks[2].status, 'complete');
  assert.equal(result.tasks[2].snapshot.id, saved.tasks[2].snapshotId);
  assert.equal(readFileSync(log, 'utf8').match(/seed 1/g).length, 3);
});

function fakeClaudeTransport(file, mode) {
  return file(`https-${mode}.mjs`, `
    import { EventEmitter } from 'node:events';
    import { appendFileSync } from 'node:fs';
    import https from 'node:https';

    const mode = ${JSON.stringify(mode)};
    https.request = (url, { signal, ...options }, receive) => {
      const request = new EventEmitter();
      request.end = () => {
        appendFileSync(new URL('./head-requests.jsonl', import.meta.url), JSON.stringify({ url, ...options }) + '\\n');
        if (mode === 'reachable') {
          receive({ statusCode: 404, destroy() {} });
        } else if (mode === 'unreachable') {
          request.emit('error', new Error('getaddrinfo WSAHOST_NOT_FOUND'));
        } else {
          const pending = setTimeout(() => request.emit('error', new Error('fixture timeout')), 10_000);
          signal.addEventListener('abort', () => {
            clearTimeout(pending);
            request.emit('error', signal.reason);
          }, { once: true });
          if (mode === 'interrupted') queueMicrotask(() => process.emit('SIGINT'));
        }
      };
      return request;
    };
  `);
}

test('Claude rejects an incompatible ACP handshake before dispatch without a CLI fallback', async (t) => {
  const { file, receipts, run } = fixture(t);
  file('配布 plugin/runtime/claude-acp.mjs', `
    import { createInterface } from 'node:readline';
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (method !== 'initialize') process.exit(1);
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 0 } }));
    }
  `);
  assertFailure(await run('claude'), 'protocol', false);
  assert.deepEqual(receipts(), []);
});

test('Claude receives a long UTF-8 task and only the scoped review evidence', async (t) => {
  const { git, receipts, repo, run } = fixture(t);
  const brief = '日本語と $(literal) & | %PATH% 🥔\n'.repeat(4_000);
  const before = git('status', '--porcelain=v1', '-z');
  const result = assertComplete(await run('claude', { brief, options: ['--model', 'fixture-llm', '--effort', 'high'] }));
  const [receipt] = receipts();
  assert.equal(receipts().length, 1);
  assert.ok(receipt.prompt.includes(brief.trimEnd()));
  assert.ok(receipt.prompt.includes('staged selected content'));
  assert.ok(receipt.prompt.includes('unstaged selected content'));
  assert.ok(receipt.prompt.includes('untracked selected content'));
  assert.ok(!receipt.prompt.includes(privateValue));
  assert.ok(!receipt.args.some((arg) => arg.includes('$(literal)')));
  assert.equal(receipt.model, 'fixture-llm');
  assert.equal(receipt.effort, 'high');
  assert.notEqual(receipt.cwd, repo);
  assert.equal(result.response, '検証済みの応答');
  assert.equal(result.capabilities.transport, 'acp');
  assert.equal(receipt.args[receipt.args.indexOf('--session-id') + 1], result.sessionId);
  assert.equal(typeof result.sessionId, 'string');
  assert.ok(result.snapshot.id);
  assert.equal(git('status', '--porcelain=v1', '-z'), before);
});

test('repository provider settings alone cannot authorize external transmission', async (t) => {
  const { receipts, run } = fixture(t);
  const execution = await run('claude', { consent: false });
  assert.notEqual(execution.code, 0);
  assert.match(execution.result?.errorCategory ?? execution.stderr, /consent|allow-external|authoriz/i);
  assert.deepEqual(receipts(), []);
});

test('global scoped consent applies to run, batch and resume, and repository denial revokes it', async (t) => {
  const { env, repo, run, resume, dispatchBatch, batchPlan, receipts } = fixture(t, { config: { providers: {} } });
  mkdirSync(env.CODEX_HOME, { recursive: true });
  writeFileSync(join(env.CODEX_HOME, 'pstack.json'), JSON.stringify({
    providers: { claude: { enabled: true, sharing: 'scoped' }, agy: { enabled: true, sharing: 'ask' } },
  }));
  const inherited = { consent: false };
  const first = assertComplete(await run('claude', inherited));
  assertComplete(await resume(runDirectory(first), inherited));
  assertComplete(await dispatchBatch(batchPlan('interrogate', [{ id: 'review', provider: 'claude' }]), inherited));
  assertFailure(await run('agy', inherited), 'external-consent-required', false);
  assertFailure(await run('claude', { ...inherited, options: ['--external-access', 'unrestricted'] }), 'permission-unsupported', false);
  writeFileSync(join(repo, '.codex', 'pstack.json'), JSON.stringify({
    providers: { claude: { sharing: 'deny' }, agy: { enabled: false } },
  }));
  assertFailure(await resume(runDirectory(first)), 'external-consent-required');
  assertFailure(await run('claude', { env: { PSTACK_EXTERNAL_REPO: repo } }), 'external-consent-required', false);
  assertFailure(await run('agy'), 'provider-disabled');
  assert.equal(receipts().length, 3);
});

test('only trusted exact checkout overrides can grant standing consent', async (t) => {
  const { env, repo, run, receipts } = fixture(t, { config: {
    providers: { claude: { enabled: true, sharing: 'scoped' } },
  } });
  mkdirSync(env.CODEX_HOME, { recursive: true });
  const global = join(env.CODEX_HOME, 'pstack.json');
  const grant = { providers: { claude: { enabled: true, sharing: 'scoped' } } };
  const inherited = { consent: false };
  assertFailure(await run('claude', inherited), 'external-consent-required', false);
  writeFileSync(global, JSON.stringify({ repositories: { [dirname(repo)]: grant } }));
  assertFailure(await run('claude', inherited), 'external-consent-required', false);
  writeFileSync(global, JSON.stringify({ providers: { claude: { sharing: 'deny' } }, repositories: { [repo]: grant } }));
  assertComplete(await run('claude', inherited));
  writeFileSync(join(repo, '.codex', 'pstack.json'), JSON.stringify({ providers: { claude: { sharing: 'ask' } } }));
  assertFailure(await run('claude', inherited), 'external-consent-required', false);
  assert.equal(receipts().length, 1);
});

test('a terminal worker cannot recursively launch an external provider', async (t) => {
  const { receipts, run } = fixture(t);
  const execution = await run('claude', { env: { PSTACK_DELEGATION_DEPTH: '1' } });
  assert.notEqual(execution.code, 0);
  assert.match(execution.result?.errorCategory ?? execution.stderr, /delegation-depth|terminal worker/i);
  assert.deepEqual(receipts(), []);
});

test('the external access policy blocks a request for shell networking', async (t) => {
  const { receipts, run } = fixture(t, { allowed: [tracked] });
  assertFailure(await run('agy', { kind: 'worker', options: ['--allow-network'] }), 'permission-unsupported', false);
  assert.deepEqual(receipts(), []);
});

test('a scope containing a credential file is rejected before launch', async (t) => {
  const { receipts, run } = fixture(t, { allowed: [tracked, '.env'] });
  const execution = await run('claude');
  assertFailure(execution, 'scope-rejected', false);
  assert.match(execution.result.error, /"\.env".*credential path/);
  assert.deepEqual(receipts(), []);
  assert.ok(![execution.stdout, execution.stderr].some((value) => value.includes(privateValue)));
});

test('a credential in quoted JSON is rejected even in an otherwise approved source file', async (t) => {
  const { receipts, repo, run } = fixture(t);
  writeFileSync(join(repo, untracked), JSON.stringify({ refresh_token: privateValue }, null, 2));
  const execution = await run('claude');
  assertFailure(execution, 'scope-rejected', false);
  assert.ok(execution.result.error.includes(`${untracked}:2`));
  assert.match(execution.result.error, /credential-assignment/);
  assert.deepEqual(receipts(), []);
  assert.ok(![execution.stdout, execution.stderr].some((value) => value.includes(privateValue)));
});

const credentialReferences = [
  'const secret = process.env.SESSION_SECRET;',
  'apiKey: config.apiKeyValue,',
  'accessToken = response.data.token;',
].join('\n');

test('a scoped review can share credential references in source and task text', async (t) => {
  const { receipts, repo, run } = fixture(t);
  writeFileSync(join(repo, untracked), credentialReferences);
  assertComplete(await run('claude', { brief: credentialReferences }));
  const [{ prompt }] = receipts();
  assert.ok(prompt.includes(credentialReferences));
  assert.ok(prompt.includes(JSON.stringify(credentialReferences)));
});

test('scoped reviews can share source paths with dots, parentheses and instruction filenames', async (t) => {
  const paths = ['.github/workflows/ci.yml', 'app/(auth)/login/page.tsx', 'src/secrets.ts',
    'src/credentials-form.tsx', 'src/AGENTS.md', 'AGENTS.md'];
  const { receipts, repo, run } = fixture(t, { allowed: paths });
  for (const path of paths) {
    const file = join(repo, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `Review evidence from ${path}\n`);
  }
  assertComplete(await run('claude'));
  const [{ prompt }] = receipts();
  for (const path of paths) assert.ok(prompt.includes(`Review evidence from ${path}`));
});

test('worker sources cannot install project instructions into the isolated workspace', async (t) => {
  const { receipts, run } = fixture(t, { allowed: ['src/AGENTS.md'] });
  const execution = await run('claude', { kind: 'worker' });
  assertFailure(execution, 'scope-rejected', false);
  assert.match(execution.result.error, /"src\/AGENTS\.md".*worker control path/);
  assert.deepEqual(receipts(), []);
});

test('an unquoted high-entropy credential is rejected before dispatch with task location', async (t) => {
  const { receipts, run } = fixture(t);
  const token = '8bF3S6mX4ngEtsK2dcY7vJxU';
  const execution = await run('claude', { brief: `Example\npassword = ${token}\n` });
  assertFailure(execution, 'scope-rejected', false);
  assert.match(execution.result.error, /依頼\.txt:2.*credential-assignment/);
  assert.ok(!execution.stdout.includes(token));
  assert.deepEqual(receipts(), []);
});

test('scoped worker changes can export references while credentials leave a file and line diagnostic', async (t) => {
  const safe = fixture(t, { scenario: { claude: { edit: credentialReferences } } });
  const completed = assertComplete(await safe.run('claude', { kind: 'worker' }));
  assert.deepEqual(completed.changedFiles, [tracked]);
  assert.match(readFileSync(completed.artifacts.diff, 'utf8'), /\+const secret = process\.env\.SESSION_SECRET;/);

  const unsafe = fixture(t, { scenario: { claude: { edit: `// fixture\nconst secret = "${privateValue}";\n` } } });
  const execution = await unsafe.run('claude', { kind: 'worker' });
  assertFailure(execution, 'scope-rejected', true);
  assert.ok(execution.result.error.includes(`${tracked}:2`));
  assert.match(execution.result.error, /credential-assignment/);
  assert.equal(execution.result.artifacts.diff, null);
  assert.ok(!execution.stdout.includes(privateValue));
  assert.equal(unsafe.receipts().length, 1);
});

test('a scope path escaping the repository is rejected before launch', async (t) => {
  const { file, receipts, run } = fixture(t, { allowed: ['../outside.txt'] });
  file('outside.txt', privateValue);
  const execution = await run('claude');
  assert.notEqual(execution.code, 0);
  assert.deepEqual(receipts(), []);
  assert.ok(![execution.stdout, execution.stderr].some((value) => value.includes(privateValue)));
});

test('contradictory Claude model evidence blocks a pinned task', async t => {
  const { run } = fixture(t, { scenario: { claude: { reportedModel: 'claude-test', usageModel: 'claude-other' } } });
  assertFailure(await run('claude', { options: ['--model', 'claude-test'] }), 'model-unverified', true);
});

test('a recovered batch rechecks model evidence without sending the task again', async t => {
  const { batchPlan, dispatchBatch, receipts } = fixture(t);
  const plan = batchPlan('interrogate', [{ id: 'prior', provider: 'claude', model: 'claude-test' }]);
  const saved = assertComplete(await dispatchBatch(plan));
  saved.tasks[0].actualModel = 'claude-other';
  writeFileSync(saved.result, JSON.stringify(saved));
  const resumed = await dispatchBatch(plan, { resumeBatch: dirname(saved.result) });
  assert.equal(resumed.result.tasks[0].errorCategory, 'model-unverified');
  assert.equal(resumed.result.status, 'blocked');
  assert.equal(receipts().length, 1);
});

test('implicit Claude auth failure preserves the receipt even with legacy fallback', async t => {
  const { run, receipts } = fixture(t, { config: { fallback: 'codex', roles: { reviewer: { provider: 'claude' } } },
    scenario: { claude: { unauthenticated: true } } });
  const result = assertFailure(await run(), 'authentication', false);
  const saved = JSON.parse(readFileSync(result.artifacts.result, 'utf8'));
  assert.deepEqual([saved.requestedProvider, saved.actualProvider, saved.actualModel, saved.sandbox, saved.egress, saved.scopeCount],
    ['claude', null, null, 'scoped', 'host', 2]);
  assert.deepEqual(receipts(), []);
});

test('host agy blocks missing tools before sending and changed models after sending', async t => {
  const missing = fixture(t, { scenario: { agy: { tools: [] } } });
  assertFailure(await missing.run('agy'), 'permission-unsupported', false);
  assert.equal(missing.receipts()[0].prompt, undefined);
  const changed = fixture(t, { scenario: { agy: { reportedModel: 'other' } } });
  const result = assertFailure(await changed.run('agy', { options: ['--model', 'gemini-test'] }), 'model-unverified', true);
  assert.equal(result.actualModel, 'other');
});

test('Claude authentication failure never submits the task', async (t) => {
  const { receipts, run } = fixture(t, { scenario: { claude: { unauthenticated: true } } });
  assertFailure(await run('claude'), 'authentication', false);
  assert.deepEqual(receipts(), []);
});

test('Windows Claude transport is checked before fresh and resumed model turns', { skip: process.platform !== 'win32' }, async (t) => {
  const { file, receipts, resume, run } = fixture(t, { config: {
    roles: { reviewer: { provider: 'claude' } }, fallback: 'codex',
  } });
  const env = { CODEX_SANDBOX_NETWORK_DISABLED: '1' };
  const deny = { env, preload: fakeClaudeTransport(file, 'unreachable') };
  const permit = { env, preload: fakeClaudeTransport(file, 'reachable') };

  const blocked = assertFailure(await run(undefined, deny), 'transport-unavailable', false);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.authentication, 'authenticated');
  assert.equal(blocked.dispatchPhase, 'before-send');
  assert.deepEqual(blocked.attempts, []);
  assert.match(blocked.error, /standard Desktop approval/);
  assert.deepEqual(receipts(), []);

  const first = assertComplete(await run(undefined, permit));
  assertFailure(await resume(runDirectory(first), deny), 'transport-unavailable', false);
  assert.equal(receipts().length, 1);
  const continued = assertComplete(await resume(runDirectory(first), permit));
  assert.equal(continued.sessionId, first.sessionId);
  assert.equal(receipts().length, 2);
  const exchanges = readFileSync(join(dirname(deny.preload), 'head-requests.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(exchanges, Array(4).fill({ url: 'https://api.anthropic.com', method: 'HEAD', agent: false }));
});

test('Windows Claude transport preserves interruption and the original deadline', { skip: process.platform !== 'win32' }, async (t) => {
  const { file, receipts, run } = fixture(t);
  const env = { CODEX_SANDBOX_NETWORK_DISABLED: '1' };
  const preload = fakeClaudeTransport(file, 'interrupted');
  const stopped = await run('claude', { env, preload });
  assert.equal(stopped.code, 130);
  assertFailure(stopped, 'interrupted', false);
  assertFailure(await run('claude', { env, preload: fakeClaudeTransport(file, 'pending'),
    options: ['--timeout-seconds', '4'] }), 'timeout', false);
  assert.deepEqual(receipts(), []);
  const exchanges = readFileSync(join(dirname(preload), 'head-requests.jsonl'), 'utf8').trim().split('\n');
  assert.equal(exchanges.length, 2);
});

for (const [label, scenario, status, category, detail] of [
  ['listed model', { catalog: '\r\ngemini-fixture\tGemini Fixture\r\n' }, 'available', null, /is listed/],
  ['missing exact ID', { catalog: 'gemini-fixture-high\tGemini Fixture High\nother-fixture\tgemini-fixture\n' },
    'unavailable', 'model-unavailable', /is absent/],
  ['unrecognized catalog', { catalog: 'gemini-fixture Gemini Fixture\n' },
    'unknown', 'model-catalog-unrecognized', /Could not verify/],
  ['failed catalog', { catalog: '', catalogError: 'Not logged in. Sign in required.' },
    'unknown', 'authentication', /Could not verify/],
]) {
  test(`doctor checks the configured Antigravity model: ${label}`, async (t) => {
    const model = 'gemini-fixture';
    const { doctor, modelProbe, receipts } = fixture(t, {
      scenario: { agy: scenario },
      config: { providers: { agy: { enabled: true, model } } },
    });
    const execution = await doctor();
    const check = execution.result?.checks.find(({ id }) => id === 'agy');
    assert.ok(check, execution.stderr);
    assert.deepEqual(check.modelAvailability, { model, status, category });
    assert.equal(check.required, false);
    assert.match(check.detail, detail);
    assert.deepEqual(modelProbe(), { args: ['models'], input: '' });
    assert.deepEqual(receipts(), []);
  });
}

test('Antigravity skips catalog lookup for an unconfigured model and when dispatching a task', async (t) => {
  const { doctor, modelProbe, run } = fixture(t, { config: { providers: { agy: { enabled: true } } } });
  const execution = await doctor('--provider', 'agy');
  const check = execution.result?.checks.find(({ id }) => id === 'agy');
  assert.ok(check, execution.stderr);
  assert.equal(check.modelAvailability, undefined);
  assert.equal(modelProbe(), null);

  assertComplete(await run('agy', { options: ['--model', 'gemini-fixture'] }));
  assert.equal(modelProbe(), null);
});

test('Antigravity resumes the recorded ID and workspace before sending the next task', async (t) => {
  const { receipts, resume, run } = fixture(t);
  const original = assertComplete(await run('agy'));
  assert.equal(original.sessionId, sessionId);
  const resumed = assertComplete(await resume(runDirectory(original)));
  assert.equal(resumed.sessionId, sessionId);
  const requests = receipts();
  const initial = requests.find(({ resumeId }) => !resumeId);
  const followUp = requests.find(({ resumeId }) => resumeId);
  assert.equal(requests.length, 2);
  assert.ok(initial.prompt.includes('日本語の委任タスク'));
  assert.equal(followUp.resumeId, sessionId);
  assert.ok(followUp.prompt.includes('前回の続きです'));
  assert.equal(followUp.cwd, initial.cwd);
});

test('Claude resumes the prior session in the original workspace', async (t) => {
  const { receipts, resume, run } = fixture(t);
  const original = assertComplete(await run('claude'));
  const continued = assertComplete(await resume(runDirectory(original)));
  assert.equal(continued.sessionId, original.sessionId);
  assert.equal(continued.capabilities.transport, 'acp');
  const requests = receipts();
  const first = requests.find(({ resumeId }) => !resumeId);
  const next = requests.find(({ resumeId }) => resumeId);
  assert.equal(requests.length, 2);
  assert.equal(next.resumeId, original.sessionId);
  assert.equal(next.cwd, first.cwd);
  assert.ok(next.prompt.includes('前回の続きです'));
});

for (const [mismatch, mayHaveRun] of [['preMismatch', false], ['postMismatch', true]]) {
  test(`Antigravity records a ${mismatch === 'preMismatch' ? 'pre-send' : 'post-send'} resume ID mismatch without replay`, async (t) => {
    const { receipts, resume, run } = fixture(t, { scenario: { agy: { resume: { [mismatch]: true } } } });
    const original = assertComplete(await run('agy'));
    assertFailure(await resume(runDirectory(original)), 'session-mismatch', mayHaveRun);
    if (mayHaveRun) {
      const later = await resume(runDirectory(original));
      assert.notEqual(later.code, 0);
      assert.match(later.result?.errorCategory ?? later.stderr, /session-unavailable|earlier turn/i);
    }
    const attempts = receipts().filter(({ resumeId }) => resumeId);
    assert.equal(attempts.length, 1);
    assert.equal(Boolean(attempts[0].prompt), mayHaveRun);
  });
}

test('an Antigravity startup auth error is distinguished from truncated JSON after a task was sent', async (t) => {
  const startup = fixture(t, { scenario: { agy: { initFailure: 'authentication required' } } });
  assertFailure(await startup.run('agy'), 'authentication', false);
  assert.ok(startup.receipts().every(({ prompt }) => !prompt));
  const truncated = fixture(t, { scenario: { agy: { truncated: true } } });
  assertFailure(await truncated.run('agy'), 'protocol', true);
  assert.equal(truncated.receipts().filter(({ prompt }) => prompt).length, 1);
});

test('Antigravity blocks a successful result with denied actions without replay', async (t) => {
  const { receipts, resume, run } = fixture(t, {
    scenario: { agy: { deniedActions: [{ tool: 'command' }] } },
    config: { budget: { maxRetries: 2 } },
  });
  const result = assertFailure(await run('agy'), 'permission-denied', true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.status, 'blocked');
  assert.equal(result.dispatchPhase, 'sent');
  assertFailure(await resume(runDirectory(result)), 'session-unavailable');
  assert.equal(receipts().length, 1);
  assert.ok(receipts()[0].prompt);
});

test('Antigravity does not receive a task if its initialization names another workspace', async (t) => {
  const { receipts, run } = fixture(t, { scenario: { agy: { wrongCwd: true } } });
  assertFailure(await run('agy'), 'permission-unsupported', false);
  assert.equal(receipts().length, 1);
  assert.equal(receipts()[0].prompt, undefined);
});

test('Antigravity does not receive a task if initialization names another agent', async (t) => {
  const { receipts, run } = fixture(t, { scenario: { agy: { agent: 'default' } } });
  const result = assertFailure(await run('agy'), 'permission-unsupported', false);
  assert.match(result.error, /did not confirm the requested agent/);
  assert.equal(receipts().length, 1);
  assert.equal(receipts()[0].prompt, undefined);
});

test('Antigravity advertising a subagent tool cannot receive the task', async (t) => {
  const { receipts, run } = fixture(t, { scenario: { agy: { tools: ['send_message', 'invoke_subagent'] } } });
  const result = assertFailure(await run('agy'), 'permission-unsupported', false);
  assert.match(result.error, /tools that differ from the review allowlist/);
  assert.equal(receipts().length, 1);
  assert.equal(receipts()[0].prompt, undefined);
});

test('Antigravity advertising an edit permission mode cannot receive a review task', async (t) => {
  const { receipts, run } = fixture(t, { scenario: { agy: { permissionMode: 'accept-edits' } } });
  const result = assertFailure(await run('agy'), 'permission-unsupported', false);
  assert.match(result.error, /expected permission mode/);
  assert.equal(receipts().length, 1);
  assert.equal(receipts()[0].prompt, undefined);
});

test('malformed Claude output is a possible execution and is never reported complete', async (t) => {
  const { receipts, run } = fixture(t, { scenario: { claude: { malformed: true } } });
  assertFailure(await run('claude'), 'protocol', true);
  assert.equal(receipts().filter(({ prompt }) => prompt).length, 1);
});

test('external response and stderr cannot persist recognized credential strings in run evidence', async (t) => {
  const token = 'pstackFixtureToken12345';
  const { run } = fixture(t, { scenario: {
    claude: { response: `provider response Bearer ${token}`, stderr: `Authorization: Bearer ${token}` },
  } });
  const execution = await run('claude');
  const result = assertComplete(execution);
  assert.match(result.response, /provider response/);
  assert.ok(!execution.stdout.includes(token));
  assert.ok(!execution.stderr.includes(token));
  for (const entry of readdirSync(runDirectory(result), { withFileTypes: true })) {
    if (entry.isFile()) assert.ok(!readFileSync(join(runDirectory(result), entry.name), 'utf8').includes(token), entry.name);
  }
});

for (const provider of ['agy', 'claude']) {
  test(`a timed-out ${provider} task records ambiguous execution and stops its CLI process`, async (t) => {
    const { receipts, run } = fixture(t, { scenario: { [provider]: { delay: 20_000 } } });
    assertFailure(await run(provider, { options: ['--timeout-seconds', '5'] }), 'timeout', true);
    const [receipt] = receipts();
    assert.ok(receipt.prompt);
    assert.equal(receipt.finished, undefined);
    assert.throws(() => process.kill(receipt.pid, 0), { code: 'ESRCH' });
  });
}

test('role panels dispatch through Claude and agy using model defaults, signals and explicit effort', async (t) => {
  const { batch, run, receipts, env } = fixture(t, { config: { roleModels: {
    modelDefaults: { 'claude-test': { effort: 'medium' } },
  } } });
  mkdirSync(env.CODEX_HOME, { recursive: true });
  writeFileSync(join(env.CODEX_HOME, 'pstack.json'), JSON.stringify({ roleModels: {
    defaultEffort: 'low',
    modelDefaults: { 'gemini-4-neon': { effort: 'high', promotions: { disagreement: 'xhigh' } } },
    'strongest-judgment': [{ provider: 'claude', model: 'claude-test' }, { provider: 'agy', model: 'gemini-4-neon' }],
  } }));
  const result = assertComplete(await batch('strongest-judgment', [
    { id: 'a', panelIndex: 0 }, { id: 'b', panelIndex: 1, signals: ['disagreement'] },
  ]));
  assert.deepEqual(result.tasks.map((task) => task.actualProvider), ['claude', 'agy']);
  assertComplete(await run(undefined, { options: ['--workflow', 'strongest-judgment', '--panel-index', '1',
    '--signal', 'disagreement', '--effort', 'medium'] }));
  const calls = receipts();
  assert.equal(calls.find((call) => call.program === 'claude').effort, 'medium');
  const gemini = calls.filter((call) => call.program === 'agy');
  assert.deepEqual(gemini.map((call) => call.model).sort(), ['gemini-4-neon-medium', 'gemini-4-neon-xhigh']);
  assert.ok(gemini.every((call) => !call.args.some((arg) => arg.startsWith('--effort'))));
});

test('automatic panels report a model substitution as a missing seat even if the CLI succeeds', async t => {
  const { batch } = fixture(t, {
    config: { roleModels: { 'arena-runners': [
      { provider: 'claude', model: 'claude-test' }, { provider: 'agy', model: 'gemini-test' },
    ] } },
    scenario: { agy: { reportedModel: 'gemini-other' } },
  });
  const { result } = await batch('arena', [{ id: 'design', role: 'architect' }]);
  assert.equal(result.status, 'blocked');
  assert.deepEqual(result.missingPanelTasks, ['design-1']);
  assert.equal(result.tasks[1].errorCategory, 'model-unverified');
  assert.equal(result.tasks[1].actualModel, 'gemini-other');
});

test('parallel companion joins a matched pair once with no tools or persistent session', async (t) => {
  const { batch, receipts, env } = fixture(t);
  mkdirSync(env.CODEX_HOME, { recursive: true });
  writeFileSync(join(env.CODEX_HOME, 'pstack.json'), JSON.stringify({ parallelCompanion: {
    whenModels: ['gpt-one', 'gpt-two'], provider: 'claude', model: 'claude-test', effort: 'high', mode: 'isolated-patch',
  } }));
  const result = assertComplete(await batch('interrogate', [
    { id: 'a', model: 'gpt-one' }, { id: 'b', model: 'gpt-two' },
  ]));
  assert.equal(result.tasks.length, 3);
  const calls = receipts().filter((call) => call.program === 'claude');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'claude-test');
  assert.ok(calls[0].args.includes('--no-session-persistence'));
  assert.equal(calls[0].args[calls[0].args.indexOf('--tools') + 1], '');
  assert.equal(result.tasks[2].sessionId, null);
  assert.equal(result.tasks[2].capabilities.transport, 'acp');
  const existing = assertComplete(await batch('interrogate', [
    { id: 'a', model: 'gpt-one' }, { id: 'b', model: 'gpt-two' },
    { id: 'c', provider: 'claude', model: 'claude-test' },
  ]));
  assert.equal(existing.tasks.length, 3);
  assert.equal(receipts().filter((call) => call.program === 'claude').length, 2);
});

test('parallel external reviews see one scope snapshot and retain the successful result if a peer fails', async (t) => {
  const { batch, git, receipts } = fixture(t, {
    scenario: { agy: { postMismatch: true } }, config: { budget: { maxRetries: 2 } },
  });
  const before = git('status', '--porcelain=v1', '-z');
  const execution = await batch('interrogate', [
    { id: 'independent-claude', provider: 'claude' }, { id: 'independent-agy', provider: 'agy' },
  ], { requireDistinctProviders: 2 });
  assert.notEqual(execution.code, 0, execution.stdout);
  const completed = execution.result?.tasks ?? execution.result?.results;
  assert.ok(Array.isArray(completed), execution.stderr || execution.stdout);
  const [left, right] = completed.map((entry) => entry.result ?? entry);
  assert.equal(left.status, 'complete');
  assert.equal(right.errorCategory, 'session-mismatch');
  assert.ok(left.snapshot.id);
  assert.equal(left.snapshot.id, right.snapshot.id);
  assert.equal(execution.result.crossVendor.fulfilled, false);
  assert.equal(receipts().filter(({ prompt }) => prompt).length, 2);
  assert.equal(git('status', '--porcelain=v1', '-z'), before);
});

test('heterogeneous implementation workers write to disjoint Git worktrees', async (t) => {
  const { batch, file, git, receipts, repo } = fixture(t, { allowed: [tracked], scenario: {
    claude: { edit: 'Claude proposal\n' }, agy: { edit: 'Antigravity proposal\n', editFile: secondTracked },
  } });
  file('second-scope.json', JSON.stringify([secondTracked]));
  const before = git('status', '--porcelain=v1', '-z');
  const execution = await batch('swarm', [
    { id: 'claude-change', provider: 'claude', kind: 'worker' },
    { id: 'agy-change', provider: 'agy', kind: 'worker', scopeFile: 'second-scope.json' },
  ]);
  assert.equal(execution.code, 0, execution.stderr || execution.stdout);
  const completed = execution.result?.tasks ?? execution.result?.results;
  assert.ok(Array.isArray(completed), execution.stdout);
  const [claude, agy] = completed.map((entry) => entry.result ?? entry);
  assert.equal(claude.capabilities.transport, 'acp');
  const visits = receipts();
  assert.equal(visits.length, 2);
  assert.notEqual(visits[0].cwd, visits[1].cwd);
  assert.ok(visits.every(({ cwd }) => cwd !== repo));
  assert.equal(readFileSync(join(visits.find(({ program }) => program === 'claude').cwd, tracked), 'utf8'), 'Claude proposal\n');
  assert.equal(readFileSync(join(visits.find(({ program }) => program === 'agy').cwd, secondTracked), 'utf8'), 'Antigravity proposal\n');
  assert.ok(JSON.stringify(claude.changedFiles).includes(tracked));
  assert.ok(JSON.stringify(agy.changedFiles).includes(secondTracked));
  const integration = join(dirname(repo), '統合 Git');
  git('worktree', 'add', '--detach', integration, 'HEAD');
  git('-C', integration, 'apply', '--check', claude.artifacts.diff, agy.artifacts.diff);
  git('-C', integration, 'apply', claude.artifacts.diff, agy.artifacts.diff);
  assert.equal(readFileSync(join(integration, tracked), 'utf8'), 'Claude proposal\n');
  assert.equal(readFileSync(join(integration, secondTracked), 'utf8'), 'Antigravity proposal\n');
  assert.equal(git('status', '--porcelain=v1', '-z'), before);
});

test('Swarm requires an explicit write scope for a native worker alongside an external worker', async (t) => {
  const { batch, receipts } = fixture(t, { allowed: [tracked] });
  const { result } = await batch('swarm', [
    { id: 'native', provider: 'codex', kind: 'worker', scopeFile: undefined },
    { id: 'external', provider: 'claude', kind: 'worker' },
  ]);
  const [native, external] = result.tasks;
  assert.equal(native.status, 'blocked');
  assert.equal(native.errorCategory, 'scope-rejected');
  assert.equal(external.status, 'complete');
  assert.deepEqual(receipts().map(({ program }) => program), ['claude']);
});

test('an implementation diff with unauthorized paths is rejected', async (t) => {
  const { git, receipts, run } = fixture(t, { allowed: [tracked], scenario: {
    claude: { edit: 'unexpected proposal\n', editFile: 'unauthorized.txt' },
  } });
  const before = git('status', '--porcelain=v1', '-z');
  assertFailure(await run('claude', { kind: 'worker' }), 'scope-rejected', true);
  assert.ok(receipts()[0].prompt);
  assert.equal(git('status', '--porcelain=v1', '-z'), before);
});

test('explicit, workflow, role and provider model selections stay within their own provider', async (t) => {
  const { batch, receipts } = fixture(t, { config: {
    model: 'codex-only', effort: 'xhigh',
    providers: { claude: { enabled: true, model: 'claude-default', effort: 'low' }, agy: { enabled: true, model: 'agy-default' } },
    roles: { reviewer: { provider: 'claude', model: 'role-model', effort: 'medium' } },
    workflows: { interrogate: { roles: { adversary: { provider: 'agy', model: 'flow-model', effort: 'high' } } } },
  } });
  const execution = await batch('interrogate', [
    { id: 'role-selection', role: 'reviewer' },
    { id: 'workflow-selection', role: 'adversary' },
    { id: 'explicit-selection', role: 'adversary', provider: 'claude', model: 'explicit-model' },
  ]);
  assert.equal(execution.code, 0, execution.stderr || execution.stdout);
  const seen = receipts().map(({ program, model, effort }) => [program, model, effort]).sort();
  assert.deepEqual(seen, [['agy', 'flow-model', 'high'], ['claude', 'explicit-model', 'low'], ['claude', 'role-model', 'medium']]);
});

test('the batch caps all calls and enforces each provider concurrency limit', async (t) => {
  const { batch, receipts } = fixture(t, {
    scenario: { claude: { delay: 350 }, agy: { delay: 350 } },
    config: { budget: { concurrency: 2, perProvider: { claude: 1, agy: 1 }, maxCalls: 3, maxRetries: 0 } },
  });
  const execution = await batch('interrogate', [
    { id: 'one', provider: 'claude' }, { id: 'two', provider: 'claude' },
    { id: 'three', provider: 'agy' }, { id: 'four', provider: 'agy' },
  ]);
  assert.notEqual(execution.code, 0, execution.stdout);
  const launches = receipts().sort((a, b) => a.started - b.started);
  assert.equal(launches.length, 3);
  for (const launch of launches) {
    assert.ok(launch.prompt && launch.finished);
    const overlapping = launches.filter((other) => other.started <= launch.started && launch.started < other.finished);
    assert.ok(overlapping.length <= 2);
    assert.equal(overlapping.filter(({ program }) => program === launch.program).length, 1);
  }
});

test('a transient pre-dispatch failure consumes only the configured retries', async (t) => {
  const { receipts, run } = fixture(t, {
    config: { budget: { maxCalls: 4, maxRetries: 1 } },
    scenario: { agy: { initFailure: 'temporary network error: ECONNRESET' } },
  });
  const result = assertFailure(await run('agy'), 'transient', false);
  assert.equal(result.attempts.length, 2);
  assert.equal(receipts().length, 2);
  assert.ok(receipts().every(({ prompt }) => prompt === undefined));
});

test('two available CLIs do not satisfy cross-vendor review when both report Anthropic models', async (t) => {
  const { batch } = fixture(t, { scenario: { agy: { reportedModel: 'claude-haiku-fixture' } } });
  const execution = await batch('interrogate', [
    { id: 'one', provider: 'claude', model: 'claude-sonnet-fixture' },
    { id: 'two', provider: 'agy', model: 'claude-haiku-fixture' },
  ], { requireDistinctProviders: 2 });
  assert.notEqual(execution.code, 0, execution.stdout);
  assert.ok(execution.result.tasks.every(({ status }) => status === 'complete'));
  assert.equal(execution.result.tasks[1].actualModel, 'claude-haiku-fixture');
  assert.deepEqual(execution.result.crossVendor, { required: 2, observedProviders: 2, observedVendors: 1, fulfilled: false });
});

test('an Antigravity initialization model alone cannot satisfy cross-vendor review', async (t) => {
  const { batch } = fixture(t, { scenario: { agy: { reportedModel: null } } });
  const execution = await batch('interrogate', [
    { id: 'first', provider: 'claude', model: 'claude-sonnet-fixture' },
    { id: 'second', provider: 'agy', model: 'gemini-fixture' },
  ], { requireDistinctProviders: 2 });
  const { tasks: [, agy], crossVendor, status } = execution.result;
  assert.equal(agy.status, 'blocked');
  assert.equal(agy.errorCategory, 'model-unverified');
  assert.equal(agy.requestedModel, 'gemini-fixture');
  assert.equal(agy.actualModel, null);
  assert.equal(agy.actualVendor, null);
  assert.notEqual(execution.code, 0, execution.stdout);
  assert.equal(status, 'blocked');
  assert.deepEqual(crossVendor, { required: 2, observedProviders: 1, observedVendors: 1, fulfilled: false });
});

test('an approved review can confirm distinct Anthropic and Google model families', async (t) => {
  const { batch } = fixture(t, { scenario: { agy: { deniedActions: [] } } });
  const result = assertComplete(await batch('interrogate', [
    { id: 'first', provider: 'claude', model: 'claude-sonnet-fixture' },
    { id: 'second', provider: 'agy', model: 'gemini-fixture' },
  ], { requireDistinctProviders: 2 }));
  assert.equal(result.crossVendor.fulfilled, true);
  assert.deepEqual(result.tasks.map(({ actualVendor }) => actualVendor), ['anthropic', 'google']);
});

test('a strict batch matches each counted vendor to a different CLI provider', async (t) => {
  const { batch } = fixture(t);
  const agyTasks = [
    { id: 'agy-anthropic', provider: 'agy', model: 'claude-fixture' },
    { id: 'agy-google', provider: 'agy', model: 'gemini-fixture' },
  ];
  const blocked = await batch('interrogate', [
    ...agyTasks, { id: 'codex-unknown', provider: 'codex' },
  ], { requireDistinctProviders: 2 });
  assert.ok(blocked.result.tasks.every(({ status }) => status === 'complete'));
  assert.equal(blocked.result.status, 'blocked');
  assert.equal(blocked.result.crossVendor.fulfilled, false);

  const matched = assertComplete(await batch('interrogate', [
    ...agyTasks, { id: 'claude-anthropic', provider: 'claude', model: 'claude-fixture' },
  ], { requireDistinctProviders: 2 }));
  assert.equal(matched.crossVendor.fulfilled, true);
});

test('Arena compares the same scope across all three CLIs and leaves missing vendor evidence open', async (t) => {
  const { batch } = fixture(t);
  const { result } = await batch('arena', [
    { id: 'first', provider: 'codex' },
    { id: 'second', provider: 'claude', model: 'claude-sonnet-fixture' },
    { id: 'third', provider: 'agy', model: 'gemini-fixture' },
  ], { requireDistinctProviders: 3 });
  assert.ok(result.tasks.every(({ status }) => status === 'complete'));
  assert.equal(new Set(result.tasks.map(({ snapshot }) => snapshot.id)).size, 1);
  assert.equal(result.tasks[0].actualModel, null);
  assert.equal(result.status, 'blocked');
  assert.deepEqual(result.crossVendor, { required: 3, observedProviders: 3, observedVendors: 2, fulfilled: false });
});

test('an Antigravity author needs an observed model vendor before judging can begin', async (t) => {
  const { receipts, run } = fixture(t);
  assertFailure(await run('claude', { options: ['--role', 'judge', '--exclude-provider', 'agy'] }), 'vendor-unverified');
  assert.deepEqual(receipts(), []);
});

test('an excluded model vendor is checked before dispatch and against the actual judge model', async (t) => {
  const { receipts, run } = fixture(t, { scenario: { agy: { reportedModel: 'claude-haiku-fixture' } } });
  const options = ['--role', 'judge', '--exclude-vendor', 'anthropic'];
  assertFailure(await run('claude', { options }), 'incompatible-provider');
  assert.deepEqual(receipts(), []);
  const result = assertFailure(await run('agy', { options: [...options, '--model', 'gemini-fixture'] }), 'vendor-unverified', true);
  assert.equal(result.actualVendor, 'anthropic');
  assert.equal(receipts().length, 1);
  assert.ok(receipts()[0].prompt);
});

test('a resumed judge still rejects the originally excluded model vendor', async (t) => {
  const { resume, run } = fixture(t, {
    scenario: { agy: { resume: { reportedModel: 'claude-haiku-fixture' } } },
  });
  const initial = assertComplete(await run('agy', {
    options: ['--role', 'judge', '--model', 'gemini-fixture', '--exclude-provider', 'claude', '--exclude-vendor', 'anthropic'],
  }));
  assert.equal(initial.actualVendor, 'google');

  const continued = assertFailure(await resume(runDirectory(initial)), 'vendor-unverified', true);
  assert.equal(continued.status, 'blocked');
  assert.equal(continued.actualVendor, 'anthropic');
});

for (const mode of ['interrupt', 'crash']) {
  test(`batch recovery after ${mode} skips completed and dispatched tasks and preserves its original limits`, async (t) => {
    const { batchPlan, dispatchBatch, file, receipts, state } = fixture(t, {
      config: { budget: { concurrency: 1, maxCalls: 3, timeoutSeconds: 40 } },
      scenario: { agy: { delay: 20_000, signalReady: true } },
    });
    const plan = batchPlan('interrogate', [
      { id: 'completed', provider: 'claude', model: 'claude-completed' },
      { id: 'dispatched', provider: 'agy', model: 'gemini-dispatched' },
      { id: 'recovered', provider: 'claude', model: 'claude-recovered' },
      { id: 'over-budget', provider: 'claude', model: 'claude-over-budget' },
    ]);
    const ready = join(dirname(plan), 'agy-ready');
    const stop = join(dirname(plan), 'stop');
    const preload = file('interrupt monitor.mjs', `
      import { existsSync, readFileSync } from 'node:fs';
      const timer = setInterval(() => {
        if (!existsSync(${JSON.stringify(stop)})) return;
        clearInterval(timer);
        if (${JSON.stringify(mode)} === 'crash') {
          const pid = Number(readFileSync(${JSON.stringify(ready)}, 'utf8'));
          if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('The mock provider PID is invalid.');
          process.kill(pid, 'SIGKILL');
          process.exit(79);
        }
        process.emit('SIGINT');
      }, 20);
      timer.unref();
    `);
    const running = dispatchBatch(plan, { preload });
    let directory;
    let beforeStop;
    let stopped;
    try {
      for (let checks = 0; checks < 300 && !existsSync(ready); checks++) await wait(50);
      assert.ok(existsSync(ready), 'the in-flight fixture received its task');
      directory = join(state, readdirSync(state).find((name) => name.startsWith('batch-')));
      beforeStop = JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8'));
      assert.equal(beforeStop.calls, 2);
      assert.deepEqual(beforeStop.tasks.map(({ status }) => status), ['complete', 'dispatching', 'queued', 'queued']);
    } finally {
      if (existsSync(ready)) writeFileSync(stop, '');
      stopped = await running;
    }
    assert.equal(stopped.code, mode === 'interrupt' ? 130 : 79);
    if (mode === 'interrupt') {
      assert.equal(stopped.result.status, 'interrupted');
      assert.equal(stopped.result.tasks[2].status, 'interrupted');
      assert.equal(stopped.result.tasks[2].mayHaveRun, false);
    }
    const execution = await dispatchBatch(plan, { resumeBatch: directory });
    assert.notEqual(execution.code, 0);
    const result = execution.result;
    assert.equal(result?.id, beforeStop.id, execution.stderr);
    assert.equal(result.deadlineAt, beforeStop.deadlineAt);
    assert.equal(result.calls, 3);
    const [completed, dispatched, recovered, exhausted] = result.tasks;
    assert.equal(completed.id, beforeStop.tasks[0].id);
    assert.equal(dispatched.errorCategory, mode === 'interrupt' ? 'interrupted' : 'dispatch-uncertain');
    assert.equal(dispatched.mayHaveRun, true);
    assert.equal(recovered.status, 'complete');
    assert.equal(exhausted.errorCategory, 'budget');
    assert.deepEqual(receipts().map(({ model }) => model).sort(), ['claude-completed', 'claude-recovered', 'gemini-dispatched']);
  });
}
