import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build, engineArch, imageVersion, inspectImage, refreshImage, requireGuestVersion } from './agy-release.mjs';
import { AgentError } from './agent-config.mjs';

const windows = process.platform === 'win32';
const linux = process.platform === 'linux';
const homeRoot = join(homedir(), '.pstack-agy');
const root = windows && process.env.LOCALAPPDATA && !existsSync(homeRoot)
  ? join(process.env.LOCALAPPDATA, 'pstack-agy') : homeRoot;
const engines = ['podman', 'docker'];
const modes = ['bridge', 'allowlist', 'none'];
const fullID = /^[a-f0-9]{64}$/;
const self = fileURLToPath(import.meta.url);

export function stateDir(profile, engine) {
  if (!engines.includes(engine) || typeof profile !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(profile) ||
      /^(con|prn|aux|nul|com\d|lpt\d)$/.test(profile)) throw Error('Invalid agy container profile or engine');
  return join(root, profile, engine);
}

function directory(profile, engine, create) {
  const dir = stateDir(profile, engine);
  for (const path of [root, join(root, profile), dir]) {
    if (!existsSync(path) && !create) return;
    if (!existsSync(path)) {
      mkdirSync(path, { mode: 0o700 });
      if (windows && path === root) {
        const system = join(process.env.SystemRoot, 'System32');
        const sid = execFileSync(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).match(/S-1-[\d-]+/)[0];
        execFileSync(join(system, 'icacls.exe'), [path, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'], { windowsHide: true });
      }
    }
    const stat = lstatSync(path);
    if (!stat.isDirectory() || !windows && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error('Unsafe agy profile directory');
  }
  if (windows) {
    // Node's mode bits do not describe NTFS permissions. Check inherited grants too.
    const script = [
      "$ErrorActionPreference='Stop'",
      '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User',
      '$p=$env:PSTACK_PROFILE_DIR',
      'foreach($i in 1..3){',
      ' $acl=[IO.Directory]::GetAccessControl($p)',
      ' if($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid){exit 1}',
      ' foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){',
      "  if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference -ne $sid){exit 1}",
      ' }',
      ' $p=[IO.Path]::GetDirectoryName($p)',
      '}',
    ].join('\n');
    try {
      execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { env: { ...process.env, PSTACK_PROFILE_DIR: dir }, timeout: 10000, windowsHide: true, stdio: 'ignore' });
    } catch { throw Error('Unsafe agy profile ACL or unable to verify it'); }
  }
  return dir;
}

// An exclusive loopback bind is released by the OS even on a hard kill. No listener survives the operation.
async function locked(key, fn, check = () => {}) {
  const port = 31000 + createHash('sha256').update(root).digest().readUInt16BE() % 7500 + (key === 'create' ? 7500 : 0);
  const limit = Date.now() + 150000;
  for (;;) {
    check();
    const server = createServer(socket => socket.destroy());
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host: '127.0.0.1', port, exclusive: true }, resolve);
      });
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || Date.now() > limit) throw Error('Cannot acquire agy engine lock');
      await sleep(100 + Math.random() * 150);
      continue;
    }
    try { return await fn(); } finally { server.close(); }
  }
}

function client(engine) {
  const docker = engine === 'docker';
  const command = windows
    ? [join(process.env.LOCALAPPDATA, 'Programs', docker ? 'DockerDesktop/resources/bin/docker.exe' : 'Podman/podman.exe'),
       join(process.env.ProgramFiles, docker ? 'Docker/Docker/resources/bin/docker.exe' : 'RedHat/Podman/podman.exe')]
    : ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/opt/podman/bin', '/Applications/Docker.app/Contents/Resources/bin'].map(dir => join(dir, engine));
  const exe = command.find(path => existsSync(path));
  if (!exe) throw Error('Missing local ' + engine + ' executable');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DOCKER|CONTAINER|PODMAN|CONTAINERS|NODE_OPTIONS|NODE_PATH|SSH_AUTH_SOCK)/i.test(k)));
  const args = docker ? ['--context', linux ? 'default' : 'desktop-linux'] : linux ? ['--remote=false'] : [];
  const invoke = (argv, input, timeout = 20000, maxBuffer = 2 ** 20) => new Promise((resolve, reject) => {
    const p = execFile(exe, argv, { env, cwd: homedir(), windowsHide: true, timeout, maxBuffer },
      (err, stdout) => err ? reject(Error(engine + ' ' + argv[args.length] + ' failed')) : resolve(stdout.trim()));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
  const run = (argv, input, timeout, maxBuffer) => invoke([...args, ...argv], input, timeout, maxBuffer);
  return { engine, command: exe, env, args, run, invoke };
}

export async function local(engine, connection) {
  if (!engines.includes(engine)) throw Error('Invalid agy engine');
  const cli = client(engine);
  if (engine === 'docker') {
    const host = await cli.run(['context', 'inspect', cli.args[1], '--format', '{{.Endpoints.docker.Host}}']);
    if (windows ? host !== 'npipe:////./pipe/dockerDesktopLinuxEngine' : !host.startsWith('unix:///')) throw Error('Local Docker required');
  } else if (!linux) {
    const rows = JSON.parse(await cli.invoke(['system', 'connection', 'list', '--format', 'json']));
    const row = rows.find(r => connection ? r.Name === connection : r.Default);
    if (!row?.IsMachine || !/^podman-machine-default(-root)?$/.test(row.Name) ||
        !/^ssh:\/\/(user|root)@127\.0\.0\.1:\d+\//.test(row.URI)) throw Error('Local default Podman machine required');
    cli.args.push('--connection', row.Name);
  }
  return cli;
}

async function online(cli) {
  try { await cli.run(['ps', '-q', '--last', '1'], undefined, 5000); return true; } catch { return false; }
}

async function start(cli) {
  if (linux) throw Error('Start the local engine or enable WSL integration first');
  await cli.invoke(cli.engine === 'docker' ? ['desktop', 'start'] : ['machine', 'start', 'podman-machine-default'], undefined, 90000);
  for (let n = 0; n < 30; n++) {
    if (await online(cli)) return;
    await sleep(500);
  }
  throw Error('Engine did not become ready');
}

function read(dir) {
  const path = join(dir, 'engine.json');
  if (!existsSync(path)) return;
  if (!lstatSync(path).isFile()) throw Error('Unsafe engine registration');
  const record = JSON.parse(readFileSync(path, 'utf8'));
  if (!('egress' in record)) record.egress = 'bridge';
  if (!modes.includes(record.egress)) throw Error('Invalid registered egress mode');
  if (!/^(sha256:)?[a-f0-9]{64}$/.test(record.image) || (record.id && !fullID.test(record.id)) ||
      (record.gen && !/^[a-f0-9]{32}$/.test(record.gen))) throw Error('Invalid engine registration');
  return record;
}

function write(dir, record) {
  const tmp = join(dir, randomUUID());
  writeFileSync(tmp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  renameSync(tmp, join(dir, 'engine.json'));
}

function validateImageName(image) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(image) || typeof image !== 'string') throw Error('Specify a local agy image');
}

export async function diagnoseImage(cli, image, record) {
  const prefix = 'agy-' + cli.engine;
  let info, arch;
  try {
    validateImageName(image);
    arch = await engineArch(cli);
    info = await inspectImage(cli, image);
  } catch {
    return record(prefix + '-image', 'prepare', 'Check the Linux amd64 or arm64 engine, local agy image and guest entrypoint.');
  }
  const platform = info.Os + '/' + info.Architecture;
  if (platform !== 'linux/' + arch) return record(prefix + '-image', 'prepare', platform + ' detected. Rebuild for linux/' + arch + '.');
  record(prefix + '-image', 'ready', platform);
  let abi;
  try {
    abi = await cli.run(['run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
      '--security-opt=no-new-privileges', '--user=10001:10001', '--entrypoint=/usr/bin/perl',
      info.Id, '-e', 'print syscall(444,0,0,1)'], undefined, 10000);
  } catch {
    return record(prefix + '-landlock', 'prepare', 'Could not run the Landlock probe in the guest image.');
  }
  const ready = /^\d+$/.test(abi) && Number(abi) >= 6;
  const version = /^\d+$/.test(abi) ? 'ABI ' + abi : 'ABI unavailable';
  record(prefix + '-landlock', ready ? 'ready' : 'prepare',
    ready ? version : version + '. Check the engine kernel and syscall policy. Landlock ABI 6 or later is required.');
}

export async function diagnoseEngine(engine, { profile, image }, record) {
  const prefix = 'agy-' + engine;
  let registration;
  if (profile) {
    try {
      const dir = directory(profile, engine, false);
      if (dir) registration = read(dir);
    } catch {
      return record(prefix + '-profile', 'prepare', 'Check the profile registration and directory permissions.');
    }
  }
  let cli;
  try {
    cli = await local(engine, registration?.connection);
    if (!await online(cli)) throw Error();
  } catch {
    return record(prefix, 'prepare', 'Install and start the local ' + engine + ' engine and check its connection.');
  }
  record(prefix, 'ready', 'Local engine is running.');
  if (profile && !registration) return record(prefix + '-profile', 'prepare', 'Register this profile with agy-container setup.');
  await diagnoseImage(cli, registration?.image ?? image, record);
}

export async function buildGuest(engine, dir) {
  if (!engines.includes(engine)) throw Error('Invalid agy engine');
  const cli = await local(engine);
  if (!await online(cli)) throw Error('Start the local ' + engine + ' engine first.');
  return build(cli, dir);
}

export async function setupEngine(profile, engine, image, requestedEgress) {
  if (requestedEgress !== undefined && !modes.includes(requestedEgress)) throw Error('Invalid egress mode');
  validateImageName(image);
  return locked('engine', async () => {
    const dir = directory(profile, engine, true);
    const existing = read(dir);
    const egress = requestedEgress ?? existing?.egress ?? 'allowlist';
    if (existing && existing.egress !== egress) {
      throw new AgentError('permission-unsupported', 'Egress is pinned. Use a new profile for a different mode.');
    }
    const cli = await local(engine, existing?.connection);
    if (!await online(cli)) await start(cli);
    const info = await inspectImage(cli, image);
    if (info.Os !== 'linux' || info.Architecture !== await engineArch(cli)) throw Error('Invalid agy image for this engine');
    if (existing && existing.image !== info.Id) throw Error('Image already pinned. Use a new profile');
    if (!existing) write(dir, { image: info.Id, egress, connection: cli.args[0] === '--connection' ? cli.args[1] : undefined });
    return { engine, image: info.Id, egress };
  });
}

const name = gen => 'pstack-agy-' + gen;
const cidPath = (dir, gen) => join(dir, gen + '.cid');

const socketDir = '/opt/pstack/socket';
const proxyScript = '/opt/pstack/egress.py';
const proxyEnv = ['PSTACK_AGY_EGRESS=allowlist', 'GODEBUG=tlsechgrease=0', 'HTTPS_PROXY=http://127.0.0.1:3128',
  'https_proxy=http://127.0.0.1:3128', 'NO_PROXY=localhost,127.0.0.1', 'no_proxy=localhost,127.0.0.1'];

function spec({ gen, egress = 'bridge' }, proxy) {
  if (!modes.includes(egress) || proxy && egress !== 'allowlist') throw Error('Invalid egress configuration');
  return {
    name: name(gen) + (proxy ? '-proxy' : ''),
    network: proxy || egress === 'bridge' ? 'bridge' : 'none',
    volume: egress === 'allowlist' ? name(gen) + '-socket' : null,
    env: !proxy && egress === 'allowlist' ? proxyEnv : [],
    entrypoint: proxy ? ['/usr/bin/python3'] : ['/opt/pstack/guest', 'boot'],
    cmd: proxy ? ['-I', proxyScript, 'proxy'] : [],
  };
}

export function verifyContainer(c, { id, image, gen, egress }, proxy = false) {
  const expected = spec({ gen, egress }, proxy);
  const h = c.HostConfig;
  const config = c.Config;
  const empty = obj => !Object.keys(obj ?? {}).length;
  // Podman 4 flattens Entrypoint. Check the executable and argument boundaries too.
  const validEntrypoint = typeof config.Entrypoint === 'string'
    ? !image.startsWith('sha256:') && config.Entrypoint === expected.entrypoint.join(' ') &&
      c.Path === expected.entrypoint[0] && JSON.stringify(c.Args) === JSON.stringify([...expected.entrypoint.slice(1), ...expected.cmd])
    : JSON.stringify(config.Entrypoint) === JSON.stringify(expected.entrypoint);
  // Podman expands ALL to the default capability set in inspect.
  const dropped = image.startsWith('sha256:') ? ['ALL'] : ['CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_FOWNER',
    'CAP_FSETID', 'CAP_KILL', 'CAP_NET_BIND_SERVICE', 'CAP_SETFCAP', 'CAP_SETGID', 'CAP_SETPCAP', 'CAP_SETUID', 'CAP_SYS_CHROOT'];
  const mount = c.Mounts?.[0];
  const safeMount = expected.volume ? c.Mounts?.length === 1 && mount.Type === 'volume' &&
    mount.Name === expected.volume && mount.Destination === socketDir && mount.RW === proxy : empty(c.Mounts);
  // Podman also lists the named volume in HostConfig.Binds.
  const safeBinds = empty(h.Binds) || expected.volume && h.Binds.length === 1 &&
    h.Binds[0].startsWith(expected.volume + ':' + socketDir + ':');
  if (!fullID.test(id) || c.Id !== id || c.Image !== image || c.Name.replace(/^\//, '') !== expected.name ||
      config.Labels?.['pstack.agy'] !== gen || config.User !== '10001:10001' || config.WorkingDir !== '/tmp' ||
      !validEntrypoint ||
      JSON.stringify(config.Cmd ?? []) !== JSON.stringify(expected.cmd) || !safeMount || !safeBinds ||
      !expected.env.every(item => config.Env?.includes(item)) ||
      !h.ReadonlyRootfs || h.Privileged !== false || h.PublishAllPorts || h.NetworkMode !== expected.network ||
      expected.network === 'none' && Object.keys(c.NetworkSettings?.Networks ?? {}).some(net => net !== 'none') ||
      !['', 'private'].includes(h.PidMode) || h.IpcMode !== 'private' || !['', 'private'].includes(h.UTSMode) ||
      ![h.PortBindings, h.Devices, h.CapAdd, h.VolumesFrom, c.EffectiveCaps].every(empty) ||
      !dropped.every(cap => h.CapDrop?.includes(cap)) || JSON.stringify(h.SecurityOpt) !== '["no-new-privileges"]' ||
      Object.keys(h.Tmpfs ?? {}).sort().join() !== '/home,/tmp' || h.Memory !== 4294967296 || h.PidsLimit !== 512)
    throw Error('Unsafe agy container configuration');
}

async function present(cli, id) {
  const found = await cli.run(['ps', '-a', '--no-trunc', '--filter', 'id=' + id, '--format', '{{.ID}}']);
  if (found && found !== id) throw Error('Ambiguous container identity');
  return found === id;
}

async function inspect(cli, record, proxy = false) {
  if (!await present(cli, record.id)) return;
  const [c] = JSON.parse(await cli.run(['container', 'inspect', record.id]));
  verifyContainer(c, record, proxy);
  if (!c.State || typeof c.State.Status !== 'string') throw Error('Missing container state');
  return c.State;
}

function smallFile(path, limit) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isFile() && stat.nlink === 1 && stat.size <= limit) return readFileSync(path, 'utf8');
}

function savedId(dir, gen) {
  return smallFile(cidPath(dir, gen), 66)?.match(/^([a-f0-9]{64})(?:\r?\n)?$/)?.[1];
}

const unresolved = /^([a-f0-9]{32})\.unresolved$/;
const removing = /^([a-f0-9]{32})\.([a-f0-9]{64})\.reaping$/;

// Called under the engine lock, after confirming the current container. Only an
// existing removal intent allows absence to count as completed recovery.
export async function reapUnregistered(cli, dir, current, check = () => {}) {
  const files = readdirSync(dir);
  for (const file of files) {
    const intent = removing.exec(file);
    const gen = (intent ?? unresolved.exec(file))?.[1];
    if (!gen || gen === current.gen || !current.id || !current.gen) continue;
    check();
    try {
      const marker = join(dir, file);
      const cid = cidPath(dir, gen);
      const missing = !lstatSync(cid, { throwIfNoEntry: false });
      if (missing && (intent || smallFile(marker, 32) !== gen)) continue;
      const id = missing
        ? await cli.run(['ps', '-a', '--no-trunc', '--filter', 'label=pstack.agy=' + gen, '--format', '{{.ID}}'])
        : savedId(dir, gen);
      if (!fullID.test(id) || id === current.id || (intent && id !== intent[2])) continue;
      const pending = join(dir, gen + '.' + id + '.reaping');
      const done = join(dir, gen + '.' + id + '.reaped');
      const unchanged = path => {
        const registered = read(dir);
        return registered?.id === current.id && registered.gen === current.gen &&
          registered.image === current.image && registered.connection === current.connection &&
          registered.egress === (current.egress ?? 'bridge') && smallFile(path, 32) === gen && !existsSync(done);
      };
      if (!unchanged(marker) || (!intent && existsSync(pending))) continue;
      const state = await inspect(cli, { ...current, id, gen });
      if (state) {
        if (state.Running !== false || !['created', 'configured'].includes(state.Status) ||
            (state.StartedAt && !state.StartedAt.startsWith('0001-01-01'))) continue;
        check();
        if (!unchanged(marker)) continue;
        if (missing) writeFileSync(cid, id, { flag: 'wx', mode: 0o600 });
        if (savedId(dir, gen) !== id) continue;
        // Atomic rename binds this generation to the verified full ID before rm.
        if (!intent) renameSync(marker, pending);
        if (!unchanged(pending) || savedId(dir, gen) !== id) continue;
        await cli.run(['rm', id]);
        if (await present(cli, id)) continue;
      } else if (!intent) continue;
      if (unchanged(pending) && savedId(dir, gen) === id) renameSync(pending, done);
    } catch {
      // Keep ambiguous generations visible in status. Never retry by name or force.
      check();
    }
  }
}

async function prepare(cli, dir, create) {
  let record = read(dir);
  if (record.id) {
    if (await inspect(cli, record) || !create) return;
  } else if (record.gen) {
    const path = cidPath(dir, record.gen);
    if (existsSync(path)) {
      if (!lstatSync(path).isFile()) throw Error('Unsafe cidfile');
      const id = readFileSync(path, 'utf8').trim();
      if (fullID.test(id)) {
        const state = await inspect(cli, { ...record, id });
        if (state) {
          if (!['created', 'configured'].includes(state.Status)) throw Error('Unexpected unregistered container state');
          write(dir, { ...record, id });
          return;
        }
      }
    }
  }
  if (!create) return;
  // A surviving CLI can still finish writing the old generation's cidfile.
  if (record.gen && !record.id) {
    const marker = join(dir, record.gen + '.unresolved');
    if (!existsSync(marker)) writeFileSync(marker, record.gen, { flag: 'wx', mode: 0o600 });
  }
  const gen = randomUUID().replaceAll('-', '');
  record = { ...record, gen, id: null };
  write(dir, record);
  const cid = cidPath(dir, gen);
  const id = await createContainer(cli, record, cid);
  if (!fullID.test(id) || readFileSync(cid, 'utf8').trim() !== id) throw Error('Engine cidfile mismatch');
  const state = await inspect(cli, { ...record, id });
  if (!['created', 'configured'].includes(state?.Status)) throw Error('Unexpected new container state');
  write(dir, { ...record, id });
}

async function createContainer(cli, record, cid) {
  const proxy = !cid;
  const target = spec(record, proxy);
  const mount = 'type=volume,src=' + target.volume + ',dst=' + socketDir + (proxy ? '' : ',readonly');
  return cli.run(['create', '--pull=never', '--name', target.name, '--label', 'pstack.agy=' + record.gen,
    ...(proxy ? ['--rm', '--stop-timeout=1', '--entrypoint', target.entrypoint[0]] : ['--cidfile', cid]),
    ...(target.volume ? ['--mount', mount] : []), ...target.env.flatMap(item => ['--env', item]),
    '--network=' + target.network, '--ipc=private', '--user', '10001:10001', '--read-only',
    ...(cli.engine === 'podman' ? ['--read-only-tmpfs=false'] : []),
    '--cap-drop', 'ALL', '--security-opt=no-new-privileges', '--pids-limit=512', '--memory=4g',
    '--tmpfs=/home:rw,mode=1777,size=512m', '--tmpfs=/tmp:rw,mode=1777,size=256m', '-w', '/tmp', record.image, ...target.cmd]);
}

async function manageProxy(cli, record, start) {
  const target = spec(record, true);
  let id = await cli.run(['ps', '-a', '--no-trunc', '--filter', 'name=^/?' + target.name + '$', '--format', '{{.ID}}']);
  if (!id && !start) return;
  if (!id) id = await createContainer(cli, record);
  if (!fullID.test(id)) throw Error('Invalid proxy identity');
  const proxy = { ...record, id };
  const state = await inspect(cli, proxy, true);
  if (!state) throw Error('Missing agy proxy');
  if (state.Running !== start) {
    await cli.run([start ? 'start' : 'stop', id]);
    if (start && !(await inspect(cli, proxy, true))?.Running) throw Error('Proxy failed to start');
  }
}

async function delegate(profile, engine) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [self, '--prepare', profile, engine], {
      cwd: homedir(), detached: true, windowsHide: true, stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(Error('agy container creation or validation failed')));
  });
}

if (process.argv[1] === self && process.argv[2] === '--prepare') {
  const [, , , profile, engine] = process.argv;
  await locked('create', async () => {
    const dir = directory(profile, engine, false);
    await prepare(await local(engine, read(dir).connection), dir, true);
  });
}

async function choose(profile, engine, mayStart, check) {
  let stopped;
  const registered = (engine === 'auto' ? engines : [engine]).flatMap(candidate => {
    const dir = directory(profile, candidate, false);
    const record = dir && read(dir);
    return record ? [{ candidate, dir, record }] : [];
  });
  if (new Set(registered.map(({ record }) => record.egress)).size > 1) {
    throw new AgentError('permission-unsupported', 'Egress differs across engines. Specify --agy-engine explicitly.');
  }
  for (const { candidate, dir, record } of registered) {
    const cli = await local(candidate, record.connection);
    check();
    if (await online(cli)) return { cli, dir };
    stopped ??= { cli, dir };
  }
  if (!stopped) throw Error('Run agy-container setup for this profile first');
  if (!mayStart) throw Error('agy container engine offline');
  check();
  await start(stopped.cli);
  return stopped;
}

export async function withEngine(profile, engine, callback, options = {}) {
  const { action = 'start', deadline = Infinity, abortSignal } = options;
  const check = () => {
    abortSignal?.throwIfAborted();
    if (performance.now() >= deadline) throw Error('agy container startup timeout');
  };
  const create = action !== 'status' && action !== 'stop';
  return locked('engine', async () => {
    if (options.timeline) options.timeline.lockAcquired = performance.now();
    const { cli, dir } = await choose(profile, engine, create, check);
    check();
    const current = read(dir);
    let state = current.id && await inspect(cli, current);
    if (create && state?.Running) {
      requireGuestVersion(current.version ?? await imageVersion(cli, current.image));
    }
    if (state?.Running && action === 'rebuild') {
      throw new AgentError('permission-unsupported', 'Stop this agy container before rebuilding it.');
    }
    if (create && !state?.Running) {
      if (current.egress === 'allowlist' && current.gen) await manageProxy(cli, current, false);
      const next = await refreshImage(cli, dir, profile, current, action === 'rebuild', check);
      check();
      if (next.image !== current.image) {
        writeFileSync(join(dir, 'previous-' + randomUUID() + '.json'), JSON.stringify(current), { flag: 'wx', mode: 0o600 });
        state = null;
      }
      write(dir, next);
    }
    if (!state && create) {
      check();
      await delegate(profile, cli.engine);
    }
    check();
    const record = read(dir);
    if (!state && record.id) state = await inspect(cli, record);
    if (!state && create) throw Error('Missing agy container');
    const id = state ? record.id : null;
    if (create) await reapUnregistered(cli, dir, record, check);
    if (state && (create && !state.Running || action === 'stop' && state.Running)) {
      check();
      await cli.run([create ? 'start' : 'stop', id]);
      state = await inspect(cli, record);
      if (state?.Running !== create) throw Error('Unexpected agy container state');
    }
    check();
    if (record.egress === 'allowlist' && record.gen) {
      if (action === 'stop') await manageProxy(cli, record, false);
      if (create) {
        await manageProxy(cli, record, true);
        try {
          await cli.run(['exec', id, '/usr/bin/python3', '-I', proxyScript, 'check']);
        } catch {
          await manageProxy(cli, record, false);
          throw new AgentError('transport-unavailable', 'Egress proxy unavailable. Stop the guest and rebuild with the bundled image.');
        }
      }
    }
    check();
    const files = action === 'status' ? readdirSync(dir) : [];
    const recovery = action === 'status' ? {
      pending: !record.id && record.gen ? name(record.gen) : null,
      registeredMissing: Boolean(record.id && !state),
      unresolved: files.filter(file => unresolved.test(file)).map(file => name(file.slice(0, 32))).sort(),
      reaping: files.filter(file => removing.test(file)).map(file => name(file.slice(0, 32))).sort(),
    } : undefined;
    return callback({ ...cli, image: record.image, version: record.version, versioned: record.versioned,
      id, egress: record.egress, running: !!state?.Running, recovery });
  }, check);
}

