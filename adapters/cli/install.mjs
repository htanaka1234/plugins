import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const source = dirname(fileURLToPath(import.meta.url));
const names = { codex: 'codex', 'claude-code': 'claude', antigravity: 'agy' };
const marketplace = 'pstack-codex';
const plugin = 'pstack@pstack-codex';
const runtime = 'harness/pstack/codex/runtime/pstack.mjs';
const tree = host => 'harness/pstack/' + host;
const hash = data => createHash('sha256').update(data).digest('hex');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const same = (a, b) => realpathSync.native(a) === realpathSync.native(b);
function save(path, data) {
  const tmp = path + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, path);
}

function checkInventory(root, files, prefix = '') {
  if (!lstatSync(root).isDirectory()) throw new Error('Not a managed directory: ' + root);
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name).slice(root.length + 1).split(sep).join('/');
    if (!entry.isFile() || (!(path === 'manifest.json' && !prefix) && !Object.hasOwn(files, prefix + path))) {
      throw new Error('Unexpected installed file: ' + path + ' in ' + root);
    }
  }
}

function releasePath(prefix, name) {
  if (!/^release-[a-f0-9-]{36}$/.test(name)) throw new Error('Invalid backup directory');
  return join(prefix, name);
}

function verify(root, expected, destination) {
  const manifest = readFileSync(join(root, 'manifest.json'));
  const digest = hash(manifest);
  const base = realpathSync.native(root) + sep;
  if (expected && digest !== expected) throw new Error('Manifest changed: ' + root);
  const { files, version, versions } = JSON.parse(manifest);
  if (expected) checkInventory(root, files);
  for (const path of ['install.mjs', runtime, '.agents/plugins/marketplace.json',
    ...Object.keys(names).map(host => tree(host) + '/plugin.json')]) {
    if (!files[path]) throw new Error('Missing manifest entry: ' + path);
  }
  for (const [path, checksum] of Object.entries(files)) {
    if (!/^[a-z0-9_./-]+$/i.test(path) || path.split('/').some(p => !p || p.endsWith('.')) ||
        !(path === 'install.mjs' || path === '.agents/plugins/marketplace.json' ||
          Object.keys(names).some(host => path.startsWith(tree(host) + '/')))) {
      throw new Error('Invalid manifest path: ' + path);
    }
    const file = join(root, path);
    const stat = lstatSync(file);
    if (!stat.isFile() || !realpathSync.native(file).startsWith(base)) throw new Error('Invalid file: ' + path);
    const data = readFileSync(file);
    if (hash(data) !== checksum) throw new Error('File changed: ' + path);
    if (destination) {
      mkdirSync(dirname(join(destination, path)), { recursive: true });
      writeFileSync(join(destination, path), data, { mode: stat.mode & 0o777, flag: 'wx' });
    }
  }
  if (destination) writeFileSync(join(destination, 'manifest.json'), manifest);
  return { digest, version, versions, files };
}

function cli(host, args, options = {}) {
  const command = names[host] + (process.platform === 'win32' ? '.exe' : '');
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 60000, ...options });
  if (result.error) throw result.error;
  if (options.stdio === 'inherit') return result.status ?? 1;
  if (result.status !== 0) throw new Error(command + ' ' + args.join(' ') + ' failed: ' + (result.stderr || result.stdout));
  return result.stdout;
}

const codex = (...args) => JSON.parse(cli('codex', ['plugin', ...args, '--json']));
const agy = (...args) => cli('antigravity', ['plugin', ...args]);
const market = () => codex('marketplace', 'list').marketplaces.find(m => m.name === marketplace);
const installed = () => codex('list', '--marketplace', marketplace).installed.find(p => p.pluginId === plugin);
const agyPlugin = () => JSON.parse(agy('list', '--json')).find(p => p.name === 'pstack');

function checkCopy(host, path, release) {
  const prefix = tree(host) + '/';
  checkInventory(path, release.files, prefix);
  for (const [key, digest] of Object.entries(release.files)) {
    if (key.startsWith(prefix) && hash(readFileSync(join(path, key.slice(prefix.length)))) !== digest) {
      throw new Error('Conflicting installed file: ' + key + ' in ' + path);
    }
  }
}

function checkRegistrations(current, hosts, old, release) {
  for (const host of hosts) {
    cli(host, ['--version']);
    const owned = old?.paths[host];
    if (host === 'codex') {
      const m = market();
      if (m && (!owned || !same(m.root, current))) throw new Error('Marketplace conflict: ' + m.root + ' vs ' + current);
      if (owned && (!m || !installed()?.enabled)) throw new Error('Missing or disabled ' + plugin);
    } else if (host === 'antigravity') {
      const existing = agyPlugin();
      if (existing && (!owned || !same(existing.path, owned))) throw new Error('Antigravity conflict: ' + existing.path);
      if (owned && !existing?.enabled) throw new Error('Missing or disabled Antigravity pstack');
    }
    if (owned) checkCopy(host, owned, release);
  }
}

function register(current, host, release) {
  if (host === 'claude-code') return;
  let receipt;
  if (host === 'codex') {
    if (!market()) codex('marketplace', 'add', current);
    receipt = codex('add', plugin);
  } else {
    agy('install', join(current, tree(host)));
    receipt = agyPlugin();
  }
  const path = host === 'codex' ? receipt.installedPath : receipt?.path;
  if (!path || receipt.version !== release.versions[host]) throw new Error('Unexpected installation result for ' + host);
  checkCopy(host, path, release);
  return path;
}

function restore(prefix, current, journal) {
  const { old, backup, touched, rollback, digest } = json(journal);
  const prior = releasePath(prefix, backup);
  const next = rollback ? releasePath(prefix, old.previous.directory) : join(prefix, 'failed-' + randomUUID());
  const failed = existsSync(current) && (!old || existsSync(prior)) ? verify(current, digest) : null;
  if (existsSync(prior)) verify(prior, old.digest);
  for (const host of touched) {
    if (host === 'codex') {
      const m = market();
      if (m && !same(m.root, current)) throw new Error('Marketplace changed during recovery');
    }
    if (host === 'antigravity') {
      const ag = agyPlugin();
      if (ag && !old?.paths.antigravity) checkCopy(host, ag.path, failed);
      if (ag && old?.paths.antigravity && !same(ag.path, old.paths.antigravity)) throw new Error('Antigravity path changed during recovery');
    }
  }
  if (existsSync(prior)) {
    if (existsSync(current)) renameSync(current, next);
    renameSync(prior, current);
  }
  const release = old && verify(current, old.digest);
  for (const host of touched.reverse()) {
    if (old?.hosts.includes(host)) register(current, host, release);
    else if (host === 'codex' && market()) {
      if (!same(market().root, current)) throw new Error('Marketplace changed during recovery');
      if (installed()) codex('remove', plugin);
      codex('marketplace', 'remove', marketplace);
    } else if (host === 'antigravity' && agyPlugin()) agy('uninstall', 'pstack');
  }
  if (!old && existsSync(current)) renameSync(current, join(prefix, 'failed-' + randomUUID()));
  unlinkSync(journal);
}

function hookPreference(pluginPath, choice) {
  const path = join(dirname(pluginPath), '.pstack-session-hook.json');
  const saved = existsSync(path) ? json(path) : undefined;
  if (saved !== undefined && !['explicit', 'auto'].includes(saved)) throw new Error('Invalid hook setting: ' + path);
  const value = choice ?? saved ?? 'explicit';
  return { path, value, changed: saved !== value };
}

function install(prefix, requested, rollback, hook) {
  const current = join(prefix, 'current');
  const state = join(prefix, 'state.json');
  const journal = join(prefix, 'pending.json');
  const old = existsSync(state) ? json(state) : null;
  if (existsSync(journal)) {
    if (old?.transaction === json(journal).transaction) unlinkSync(journal);
    else restore(prefix, current, journal);
  }
  if (!old && existsSync(current)) throw new Error('Unmanaged directory: ' + current);
  if (rollback && !old?.previous) throw new Error('No previous release');
  const hosts = [...new Set([...(old?.hosts ?? []), ...requested])];
  const before = old && verify(current, old.digest);
  checkRegistrations(current, hosts, old, before);
  let preference = old?.paths.antigravity && hookPreference(old.paths.antigravity, hook);
  const from = rollback ? releasePath(prefix, old.previous.directory) : source;
  if (!rollback && old && hosts.length === old.hosts.length && hash(readFileSync(join(from, 'manifest.json'))) === old.digest) {
    verify(from, old.digest);
    if (preference?.changed) save(preference.path, preference.value);
    return { status: preference?.changed ? 'configured' : 'unchanged', version: old.version, digest: old.digest,
      hosts, agySessionHook: preference?.value };
  }
  const stage = rollback ? from : mkdtempSync(join(prefix, 'stage-'));
  try {
    const release = rollback ? verify(from, old.previous.digest) : verify(from, undefined, stage);
    const { version, digest } = release;
    const transaction = randomUUID();
    const backup = 'release-' + transaction;
    const pending = { transaction, old, backup, touched: [], rollback, digest };
    const paths = { ...old?.paths };
    save(journal, pending);
    try {
      if (old) renameSync(current, join(prefix, backup));
      renameSync(stage, current);
      for (const host of hosts) {
        if (old?.digest === digest && old.hosts.includes(host)) continue;
        pending.touched.push(host);
        save(journal, pending);
        paths[host] = register(current, host, release);
      }
      if (paths.antigravity) {
        preference = hookPreference(paths.antigravity, hook);
        if (preference.changed) save(preference.path, preference.value);
      }
      const previous = old?.digest === digest ? old.previous : old && { directory: backup, digest: old.digest };
      save(state, { transaction, version, digest, hosts, paths, previous });
    } catch (error) {
      try { restore(prefix, current, journal); }
      catch (failure) { throw new Error(error.message + '; recovery pending: ' + failure.message); }
      throw error;
    }
    unlinkSync(journal);
    return { status: rollback ? 'restored' : 'installed', version, digest, hosts, agySessionHook: preference?.value };
  } finally {
    if (!rollback) rmSync(stage, { recursive: true, force: true });
  }
}

function acquire(lock) {
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('Invalid installer lock: ' + lock);
    try {
      process.kill(pid, 0);
      throw new Error('Installer already running: ' + pid);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
    unlinkSync(lock);
  }
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
}

async function prepareGuest(prefix, current, profile, engine) {
  const dir = dirname(join(current, runtime));
  const { buildGuest, stateDir } = await import(pathToFileURL(join(dir, 'agy-engine.mjs')));
  const { readGlobalConfig } = await import(pathToFileURL(join(dir, 'common.mjs')));
  const target = readGlobalConfig().providers?.agy?.container;
  if (target?.engine === engine && target.registration && [target.profile, target.registration].includes(profile)) {
    throw new Error('Configured agy alias conflicts with ' + profile + '. Choose a dedicated profile.');
  }
  const registered = existsSync(join(stateDir(profile, engine), 'engine.json'));
  const receipt = join(prefix, 'agy-' + engine + '-' + profile + '.json');
  const saved = existsSync(receipt) ? json(receipt) : null;
  const conflict = () => { throw new Error('Conflicting ' + engine + ' registration for ' + profile + '. Choose a new profile.'); };
  if (registered && !saved) conflict();
  const args = ['--profile', profile, '--engine', engine];
  const action = (name, extra = []) => {
    const login = name === 'login';
    const r = spawnSync(process.execPath, [join(dir, 'pstack.mjs'), 'agy-container', name, ...args, ...extra],
      { cwd: current, encoding: 'utf8', stdio: login ? 'inherit' : 'pipe', timeout: login ? 0 : 180000 });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(login ? 'Login interrupted. Repeat the install command in a terminal.' :
      'agy-container ' + name + ' failed. ' + r.stderr.trim());
    if (login) return;
    const result = JSON.parse(r.stdout);
    if (result.profile !== profile || result.engine !== engine || result.registration) conflict();
    return result;
  };
  function doctor(flag, value) {
    const r = spawnSync(process.execPath, [join(dir, 'doctor.mjs'), flag, value, '--agy-engine', engine, '--json'],
      { cwd: current, encoding: 'utf8', timeout: 180000 });
    if (r.error) throw r.error;
    // The bundle can be used without Codex or Git. Only the guest checks gate setup.
    if (![0, 1].includes(r.status)) throw new Error('agy doctor failed: ' + r.stderr.trim());
    const { checks } = JSON.parse(r.stdout);
    const key = 'agy-' + engine;
    for (const id of [key, key + '-image', key + '-landlock', 'agy-credential-store']) {
      const check = checks.find(c => c.id === id);
      if (check?.status !== 'ready') throw new Error(id + ': ' + (check?.detail ?? 'missing doctor check'));
    }
  }
  const image = saved?.image ?? await buildGuest(engine, prefix);
  if (!/^(sha256:)?[a-f0-9]{64}$/.test(image)) conflict();
  if (!registered) {
    doctor('--agy-image', image);
    save(receipt, { image });
    if (action('setup', ['--image', image]).image !== image) conflict();
  }
  let status = action('status');
  if (status.image !== image) conflict();
  if (!status.running && saved?.authenticated) status = action('start');
  if (status.seed !== 'ready') {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      process.exitCode = 2;
      return { profile, engine, image, status: 'login-required',
        resume: 'Repeat the same install command in an interactive terminal.' };
    }
    action('login');
    status = action('status');
  }
  if (!status.running || status.seed !== 'ready') throw new Error('Guest login is not ready');
  doctor('--agy-container', profile);
  save(receipt, { image: status.image, authenticated: true });
  return { profile, engine, image: status.image, status: 'seed-ready' };
}

async function main() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node.js 22 or later required');
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    prefix: { type: 'string' }, host: { type: 'string' }, rollback: { type: 'boolean' }, run: { type: 'string' },
    'agy-container': { type: 'string' }, engine: { type: 'string' }, 'agy-session-hook': { type: 'string' },
  } });
  const profile = values['agy-container'];
  if (profile !== undefined || values.engine !== undefined) {
    if (!values.host || !['docker', 'podman'].includes(values.engine) || !profile ||
        !/^[a-z][a-z0-9_-]{0,31}$/.test(profile) || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(profile)) {
      throw new Error('Use --host HOSTS --agy-container PROFILE --engine docker|podman with a lowercase profile name');
    }
  }
  const hosts = values.host?.split(',') ?? [];
  const hook = values['agy-session-hook'];
  if (hook !== undefined && (!hosts.includes('antigravity') || !['explicit', 'auto'].includes(hook))) {
    throw new Error('Use --agy-session-hook explicit|auto with --host antigravity');
  }
  if ([values.host, values.run, values.rollback].filter(Boolean).length !== 1 ||
      (!values.run && positionals.length) || hosts.some(h => !Object.hasOwn(names, h))) {
    throw new Error('Usage: node install.mjs [--prefix PATH] (--host codex,claude-code,antigravity [--agy-session-hook explicit|auto] | --rollback | --run HOST -- [args])');
  }
  const prefix = resolve(values.prefix ?? (values.run ? dirname(source) : join(homedir(), '.pstack-cli')));
  const current = join(prefix, 'current');
  const lock = join(prefix, 'install.lock');
  if (values.run) {
    if (existsSync(lock) || existsSync(join(prefix, 'pending.json'))) throw new Error('Finish installation before launching');
    const state = json(join(prefix, 'state.json'));
    if (!state.hosts.includes(values.run)) throw new Error('Host not installed: ' + values.run);
    verify(current, state.digest);
    const args = values.run === 'claude-code' ? ['--plugin-dir', join(current, tree(values.run)), ...positionals] : positionals;
    process.exitCode = cli(values.run, args, { stdio: 'inherit', timeout: 0,
      env: { ...process.env, PSTACK_RUNTIME: join(current, runtime) } });
    return;
  }
  mkdirSync(prefix, { recursive: true, mode: 0o700 });
  acquire(lock);
  try {
    const result = install(prefix, hosts, values.rollback, hook);
    if (profile) result.container = await prepareGuest(prefix, current, profile, values.engine);
    console.log(JSON.stringify({ ...result, launcher: join(current, 'install.mjs') }));
  } finally {
    unlinkSync(lock);
  }
}

try { await main(); } catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
