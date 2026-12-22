import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const installer = readFileSync(new URL('../../adapters/cli/install.mjs', import.meta.url));
const runtime = 'harness/pstack/codex/runtime/pstack.mjs';
const all = ['--host', 'codex,claude-code,antigravity'];
const put = (path, bytes) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pstack 日本語 '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prefix = join(dir, 'managed releases');
  const source = join(dir, 'archive');
  const current = join(prefix, 'current');
  const stub = join(dir, 'cli.mjs');
  // Replace the subprocess boundary so tests never register a real plugin.
  put(stub, `
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import { cpSync, readFileSync, appendFileSync, existsSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const root = process.cwd();
    const file = join(root, 'cli.json');
    const state = existsSync(file) ? JSON.parse(readFileSync(file)) : {};
    if (process.env.FAKE_TERMINAL) {
      Object.defineProperty(process.stdin, 'isTTY', { value: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: true });
    }
    cp.spawnSync = (cli, args, opts) => {
     const ok = value => ({status: 0, stdout: JSON.stringify(value)});
     if (cli === process.execPath) {
       const engine = args.includes('docker') ? 'docker' : 'podman';
       const profile = 'demo';
       const image = 'a'.repeat(64);
       const action = args[0].endsWith('doctor.mjs') ? 'doctor' : args[2];
       appendFileSync('writes', action + ' ');
       if (action === 'doctor') {
         const key = 'agy-' + engine;
         const checks = [key, key + '-image', key + '-landlock', 'agy-credential-store'].map(id =>
           ({ id, status: id.endsWith('landlock') && existsSync('unsupported') ? 'prepare' : 'ready' }));
         return {status: 1, stdout: JSON.stringify({ checks })};
       }
       if (action === 'setup') writeFileSync('engine.json', image);
       if (action === 'login') {
         if (opts.stdio !== 'inherit') throw Error('login must not be captured');
         if (existsSync('interrupt')) return {status: 1};
         writeFileSync('ready', '');
       }
       const running = existsSync('ready');
       return ok({engine, profile, image: readFileSync('engine.json','utf8'), running, seed: running ? 'ready' : null});
     }
     if (opts.stdio === 'inherit') return process.stdout.write(JSON.stringify({cli, args, runtime: opts.env.PSTACK_RUNTIME})), ok();
     if (args[0] === '--version') return ok('1.0');
     const codex = cli.startsWith('codex');
     const [, action, arg, path] = args;
     if (action === 'marketplace' && arg === 'list') return ok({marketplaces: state.market ? [state.market] : []});
     if (action === 'list') return codex ? ok({installed: state.codex ? [state.codex] : []}) : ok(state.agy ? [state.agy] : []);
     appendFileSync('writes', action + ' ');
     if (action === 'marketplace') state.market = arg === 'add' ? {name: 'pstack-codex', root: path} : null;
     else if (action === 'remove') state.codex = null;
     else if (action === 'uninstall') state.agy = null;
     else if (action === 'add' || action === 'install') {
       const source = codex ? join(state.market.root,'harness/pstack/codex') : arg;
       const {version} = JSON.parse(readFileSync(join(source,'plugin.json')));
       if (!codex && version === 'bad') return {status: 1, stderr: 'simulated failure'};
       const target = join(root, cli);
       cpSync(source, target, {recursive:true});
       if (codex) state.codex = {pluginId: arg, enabled:true, installedPath: target, version};
       else state.agy = {name:'pstack', enabled:true, path: target, version};
     } else throw Error('Unexpected command ' + args);
     writeFileSync(file, JSON.stringify(state));
     return ok(state.codex ?? {});
    };
    syncBuiltinESMExports();
  `);
  function release(version) {
    const files = {};
    const versions = {};
    const add = (path, data) => {
      put(join(source, path), data);
      files[path] = createHash('sha256').update(data).digest('hex');
    };
    add('install.mjs', installer);
    add('harness/pstack/antigravity/hooks/session-start.mjs',
      readFileSync(new URL('../../adapters/antigravity/session-start.mjs', import.meta.url)));
    add(runtime, version);
    add('harness/pstack/codex/runtime/common.mjs', 'export const readGlobalConfig = () => ({});');
    add('harness/pstack/codex/runtime/agy-engine.mjs', `
      import { appendFileSync, existsSync } from 'node:fs';
      export const stateDir = () => process.cwd();
      export function buildGuest() {
        if (existsSync('offline')) throw Error('engine stopped');
        appendFileSync('writes', 'build ');
        return 'a'.repeat(64);
      }
    `);
    add('.agents/plugins/marketplace.json', '{}');
    for (const host of all[1].split(',')) {
      add('harness/pstack/' + host + '/plugin.json', JSON.stringify({version}));
      versions[host] = version;
    }
    put(join(source, 'manifest.json'), JSON.stringify({version, files, versions}));
  }
  function run(args, failure, tty = false) {
    const command = args[0] === '--run' ? [join(current, 'install.mjs')] : [join(source, 'install.mjs'), '--prefix', prefix];
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, ...command, ...args],
      { encoding: 'utf8', cwd: dir, env: { ...process.env, FAKE_TERMINAL: tty ? '1' : '' } });
    assert.equal(result.status, failure === 2 ? 2 : failure ? 1 : 0, result.stderr || result.stdout);
    if (failure instanceof RegExp) return assert.match(result.stderr, failure);
    return JSON.parse(result.stdout);
  }
  release('one');
  return { current, dir, prefix, source, release, run };
}

test('install, same-version no-op, update, failed refresh and rollback preserve the active plugins', t => {
  const { current, dir, release, run } = fixture(t);
  const receipts = () => JSON.parse(readFileSync(join(dir, 'cli.json')));
  const writes = () => readFileSync(join(dir, 'writes'), 'utf8');
  assert.equal(run(all).status, 'installed');
  const first = writes();
  assert.equal(run(all).status, 'unchanged');
  assert.equal(writes(), first);
  release('two');
  assert.equal(run(all).version, 'two');
  release('bad');
  run(all, /simulated failure/);
  assert.equal(receipts().codex.version, 'two');
  assert.equal(receipts().agy.version, 'two');
  assert.equal(readFileSync(join(current, runtime), 'utf8'), 'two');
  assert.equal(run(['--rollback']).version, 'one');
  assert.equal(receipts().codex.version, 'one');
  assert.equal(receipts().agy.version, 'one');
});

test('managed Antigravity upgrades validate preferences even when another host is requested', t => {
  const { dir, release, run } = fixture(t);
  run(all);
  const registered = () => JSON.parse(readFileSync(join(dir, 'cli.json'))).agy;
  const preference = join(dirname(registered().path), '.pstack-session-hook.json');
  rmSync(preference);
  release('two');
  const update = run(['--host', 'codex']);
  assert.equal(update.agySessionHook, 'explicit');
  assert.equal(JSON.parse(readFileSync(preference)), 'explicit');
  put(preference, '"invalid"');
  release('three');
  run(all, /Invalid hook setting/);
  assert.equal(registered().version, 'two');
});

test('Antigravity routing follows the install choice even outside the launcher', t => {
  const { dir, release, run } = fixture(t);
  const hook = (value) => {
    const path = JSON.parse(readFileSync(join(dir, 'cli.json'))).agy.path;
    const result = spawnSync(process.execPath, [join(path, 'hooks/session-start.mjs')], {
      cwd: dir, env: { ...process.env, PSTACK_SESSION_HOOK: value }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const flag = '--agy-session-hook';
  run(['--host', 'codex', flag, 'auto'], /--agy-session-hook/);
  run([...all, flag, 'invalid'], /--agy-session-hook/);
  assert.equal(run(all).agySessionHook, 'explicit');
  assert.deepEqual(hook(), {});
  assert.ok(hook('on').injectSteps);
  assert.equal(run([...all, flag, 'auto']).status, 'configured');
  assert.ok(hook().injectSteps);
  assert.deepEqual(hook('off'), {});
  release('two');
  assert.equal(run(all).agySessionHook, 'auto');
  assert.ok(hook().injectSteps);
  assert.equal(run([...all, flag, 'explicit']).agySessionHook, 'explicit');
  assert.deepEqual(hook(), {});
});

test('Claude launch uses the managed runtime without registering Codex', t => {
  const { current, run } = fixture(t);
  assert.deepEqual(run(['--host', 'claude-code']).hosts, ['claude-code']);
  const child = run(['--run', 'claude-code', '--', '--version']);
  assert.equal(child.runtime, join(current, runtime));
  assert.deepEqual(child.args, ['--plugin-dir', join(current, 'harness/pstack/claude-code'), '--version']);
  put(join(current, runtime), 'modified');
  run(['--run', 'claude-code'], /File changed/);
});

test('first install failure unwinds registrations and foreign registrations stop setup', t => {
  const { dir, run, release, source } = fixture(t);
  release('bad');
  run(all, /simulated failure/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'cli.json'))), {market:null, codex:null});
  put(join(dir, 'cli.json'), JSON.stringify({market: {name: 'pstack-codex', root: source}}));
  run(all, /Marketplace conflict/);
  put(join(source, runtime), 'changed');
  run(['--host', 'claude-code'], /File changed/);
});

test('local additions in a CLI cache block updates without deleting user files', t => {
  const { dir, run, release } = fixture(t);
  run(all);
  const { agy } = JSON.parse(readFileSync(join(dir, 'cli.json')));
  const extra = join(agy.path, 'extra.md');
  put(extra, 'my file');
  release('two');
  run(all, /Unexpected installed file/);
  assert.equal(readFileSync(extra, 'utf8'), 'my file');
});

test('a live lock blocks installation and a forged rollback path is refused', t => {
  const { prefix, run, release } = fixture(t);
  const lock = join(prefix, 'install.lock');
  put(lock, String(process.pid));
  run(all, /already running/);
  rmSync(lock);
  run(all);
  release('two');
  run(all);
  const state = join(prefix, 'state.json');
  const saved = JSON.parse(readFileSync(state));
  saved.previous.directory = '../archive';
  put(state, JSON.stringify(saved));
  run(['--rollback'], /Invalid backup directory/);
});

const guest = ['--host', 'claude-code', '--agy-container', 'demo', '--engine'];
for (const engine of ['docker', 'podman']) {
  test(engine + ' setup resumes after login interruption and skips repeated setup', t => {
    const { run, dir } = fixture(t);
    const args = [...guest, engine];
    assert.equal(run(args, 2).container.status, 'login-required');
    put(join(dir, 'interrupt'), '');
    run(args, /Login interrupted/, true);
    rmSync(join(dir, 'interrupt'));
    assert.equal(run(args, null, true).container.status, 'seed-ready');
    assert.equal(run(args).container.status, 'seed-ready');
    assert.equal(readFileSync(join(dir, 'writes'), 'utf8'),
      'build doctor setup status status login status login status doctor status doctor ');
    put(join(dir, 'engine.json'), 'b'.repeat(64));
    run(args, /Conflicting/);
  });
}

test('invalid options, stopped engines, unsupported kernels and unmanaged profiles never register', t => {
  const { run, dir } = fixture(t);
  const args = [...guest, 'docker'];
  run(guest.slice(0, -1), /--engine/);
  run([...guest, 'remote'], /--engine/);
  put(join(dir, 'offline'), '');
  run(args, /engine stopped/);
  rmSync(join(dir, 'offline'));
  put(join(dir, 'unsupported'), '');
  run(args, /landlock/);
  put(join(dir, 'engine.json'), 'b'.repeat(64));
  run(args, /Conflicting/);
  assert.equal(readFileSync(join(dir, 'writes'), 'utf8'), 'build doctor ');
});
