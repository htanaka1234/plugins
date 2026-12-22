import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diagnoseImage, reapUnregistered, setupEngine, stateDir, verifyContainer, withEngine } from '../runtime/agy-engine.mjs';
import { refreshImage } from '../runtime/agy-release.mjs';

const record = { id: 'a'.repeat(64), image: 'sha256:' + 'b'.repeat(64), gen: '1'.repeat(32) };

test('doctor requires a native Linux image and Landlock ABI 6', async () => {
  const info = { Id: record.image, Os: 'linux', Architecture: 'arm64', Config: { Entrypoint: ['/opt/pstack/guest', 'boot'] } };
  let abi, run, platform = 'linux/amd64';
  const cli = { engine: 'docker', async run(args) {
    if (args[0] === 'version') return platform;
    if (args[0] === 'image') return JSON.stringify([info]);
    run = args;
    return abi;
  } };
  const check = async () => {
    const checks = [];
    await diagnoseImage(cli, 'local:latest', (id, status, detail) => checks.push({ id, status, detail }));
    return checks.at(-1);
  };
  assert.match((await check()).detail, /arm64/);
  assert.equal(run, undefined);
  info.Architecture = 'amd64';
  for (abi of ['-1', '5', '', 'invalid']) {
    const result = await check();
    assert.equal(result.id, 'agy-docker-landlock');
    assert.equal(result.status, 'prepare');
  }
  abi = '6';
  assert.equal((await check()).status, 'ready');
  assert.ok(run.includes(record.image));
  assert.ok(run.includes('--network=none'));
  assert.ok(run.includes('--pull=never'));
  platform = 'linux/arm64';
  info.Architecture = 'arm64';
  assert.equal((await check()).status, 'ready');
  platform = 'linux/s390x';
  info.Architecture = 's390x';
  assert.equal((await check()).status, 'prepare');
});

test('Docker cold start verifies the amd64 release and rebuilds stale images', t => coldStart(t, 'docker', 'amd64', 'arm64'));
test('Podman cold start verifies the arm64 release and rebuilds stale images', t => coldStart(t, 'podman', 'arm64', 'amd64'));

async function coldStart(t, engine, arch, other) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const release = { version: '1.6.1', sha512: 'c'.repeat(128) };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(new URL(url).pathname, '/manifests/linux_' + arch + '.json');
    return Response.json(release);
  });
  const image = 'sha256:' + 'e'.repeat(64);
  let installed = release.version;
  let built = release.version;
  let builds = 0;
  let installedArch = arch, builtArch = arch;
  const cli = { engine, async run(args) {
    if (args[0] === (engine === 'docker' ? 'version' : 'info')) return 'linux/' + arch;
    if (args[0] === 'run') return args.at(-2) === image ? built : installed;
    if (args[0] === 'build') {
      builds++;
      assert.equal(args[args.indexOf('--platform') + 1], 'linux/' + arch);
      assert.ok(args.includes('EXPECTED_SHA512=' + release.sha512));
      writeFileSync(args[args.indexOf('--iidfile') + 1], image);
      return '';
    }
    const id = args[2];
    const architecture = id === image ? builtArch : installedArch;
    if (!architecture) throw Error('missing');
    return JSON.stringify([{ Id: id, Os: 'linux', Architecture: architecture, Config: { Entrypoint: ['/opt/pstack/guest', 'boot'] } }]);
  } };
  const refresh = (current = record) => refreshImage(cli, dir, 'test', current, false, () => {});
  assert.equal((await refresh()).id, record.id);
  assert.equal(builds, 0);
  installed = '1.9.0';
  const updated = await refresh({ ...record, egress: 'allowlist' });
  assert.equal(updated.egress, 'allowlist');
  assert.equal(updated.image, image);
  assert.equal(updated.id, undefined);
  assert.equal(builds, 1);
  installed = release.version;
  await refresh({ ...record, sha512: 'f'.repeat(128) });
  assert.equal(builds, 2);
  installedArch = undefined;
  assert.equal((await refresh()).image, image);
  installedArch = other;
  assert.equal((await refresh()).image, image);
  builtArch = other;
  await assert.rejects(refresh(), { buildStage: 'image-inspect', mayHaveRun: false });
  builtArch = installedArch = arch;
  built = '1.8.0';
  installed = '1.9.0';
  await assert.rejects(refresh(), { buildStage: 'guest-version', mayHaveRun: false });
  release.version = '99.0.0';
  await assert.rejects(refresh(), { category: 'unsupported-version', mayHaveRun: false });
  release.sha512 = 'broken';
  await assert.rejects(refresh(), /official agy release/);
  assert.equal(builds, 6);
}

test('Windows keeps existing profiles and puts new ones under LocalAppData', { skip: process.platform !== 'win32' }, t => {
  const home = mkdtempSync(join(tmpdir(), 'agy-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const local = join(home, 'AppData', 'Local');
  const engine = new URL('../runtime/agy-engine.mjs', import.meta.url);
  const profile = () => execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { stateDir } from '${engine.href}'; process.stdout.write(stateDir('personal', 'docker'))`],
    { encoding: 'utf8', env: { ...process.env, USERPROFILE: home, LOCALAPPDATA: local } });
  assert.equal(profile(), join(local, 'pstack-agy', 'personal', 'docker'));
  mkdirSync(join(home, '.pstack-agy'));
  assert.equal(profile(), join(home, '.pstack-agy', 'personal', 'docker'));
});

function fixture() {
  return {
    Id: record.id, Image: record.image, Name: '/pstack-agy-' + record.gen, Mounts: [],
    Config: {
      Labels: { 'pstack.agy': record.gen }, User: '10001:10001', WorkingDir: '/tmp',
      Entrypoint: ['/opt/pstack/guest', 'boot'], Cmd: null,
    },
    HostConfig: {
      ReadonlyRootfs: true, Privileged: false, NetworkMode: 'bridge', IpcMode: 'private',
      PidMode: '', UTSMode: '', CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'],
      Tmpfs: { '/home': 'rw,mode=1777,size=512m', '/tmp': 'rw,mode=1777,size=256m' },
      Memory: 4294967296, PidsLimit: 512,
    },
  };
}

test('same-name and same-label substitutes cannot receive credentials', () => {
  verifyContainer(fixture(), record);
  for (const field of ['Id', 'Name', 'Image']) {
    assert.throws(() => verifyContainer({ ...fixture(), [field]: 'a'.repeat(63) }, record));
  }
  const c = fixture();
  c.Config.Labels['pstack.agy'] = '0'.repeat(32);
  assert.throws(() => verifyContainer(c, record));
});

test('Podman 4 flattened entrypoints require matching executable and argument boundaries', () => {
  const c = fixture();
  c.Image = 'b'.repeat(64);
  c.HostConfig.CapDrop = ['CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_FOWNER', 'CAP_FSETID', 'CAP_KILL',
    'CAP_NET_BIND_SERVICE', 'CAP_SETFCAP', 'CAP_SETGID', 'CAP_SETPCAP', 'CAP_SETUID', 'CAP_SYS_CHROOT'];
  c.Config.Entrypoint = '/opt/pstack/guest boot';
  c.Path = '/opt/pstack/guest';
  c.Args = ['boot'];
  const pinned = { ...record, image: c.Image };
  verifyContainer(c, pinned);
  assert.throws(() => verifyContainer({ ...c, Path: c.Config.Entrypoint, Args: [] }, pinned));
  assert.throws(() => verifyContainer({ ...c, Args: ['boot', 'extra'] }, pinned));
});

test('offline guests reject unexpected networks and allowlist requires a generation-specific read-only socket', () => {
  const c = fixture();
  const offline = { ...record, egress: 'none' };
  const filtered = { ...record, egress: 'allowlist' };
  assert.throws(() => verifyContainer(c, offline));
  assert.throws(() => verifyContainer(c, filtered));
  assert.throws(() => verifyContainer(c, { ...record, egress: 'unknown' }));
  c.HostConfig.NetworkMode = 'none';
  verifyContainer(c, offline);
  c.NetworkSettings = { Networks: { none: {}, extra: {} } };
  assert.throws(() => verifyContainer(c, offline));
  delete c.NetworkSettings.Networks.extra;
  c.Config.Env = ['PSTACK_AGY_EGRESS=allowlist', 'GODEBUG=tlsechgrease=0', 'HTTPS_PROXY=http://127.0.0.1:3128',
    'https_proxy=http://127.0.0.1:3128', 'NO_PROXY=localhost,127.0.0.1', 'no_proxy=localhost,127.0.0.1'];
  assert.throws(() => verifyContainer(c, filtered));
  c.Mounts = [{ Type: 'volume', Name: 'pstack-agy-' + record.gen + '-socket', Destination: '/opt/pstack/socket', RW: false }];
  verifyContainer(c, filtered);
  assert.throws(() => verifyContainer({ ...c, Config: { ...c.Config,
    Env: c.Config.Env.filter(item => !item.startsWith('GODEBUG=')) } }, filtered));
  c.HostConfig.Binds = [c.Mounts[0].Name + ':/opt/pstack/socket:ro,rprivate,nosuid,nodev,rbind'];
  verifyContainer(c, filtered);
  c.HostConfig.Binds.push('/etc:/mnt');
  assert.throws(() => verifyContainer(c, filtered));
  delete c.HostConfig.Binds;
  assert.throws(() => verifyContainer(c, offline));
  for (const change of [{ RW: true }, { Name: 'foreign' }, { Destination: '/home' }, { Type: 'bind' }]) {
    assert.throws(() => verifyContainer({ ...c, Mounts: [{ ...c.Mounts[0], ...change }] }, filtered));
  }
});

test('unsafe effective settings are rejected before container start', () => {
  const c = fixture();
  for (const [field, value] of Object.entries({
    Privileged: true, ReadonlyRootfs: false, NetworkMode: 'host', PidMode: 'host', IpcMode: 'host',
    CapDrop: ['CAP_SETUID'], CapAdd: ['SYS_ADMIN'], Devices: [{}], SecurityOpt: ['no-new-privileges', 'seccomp=unconfined'],
    Binds: ['/etc:/mnt'], PortBindings: { '22/tcp': [{}] }, Tmpfs: { ...c.HostConfig.Tmpfs, '/opt': 'rw' },
    PidsLimit: 0, Memory: 0,
  })) {
    assert.throws(() => verifyContainer({ ...c, HostConfig: { ...c.HostConfig, [field]: value } }, record), /Unsafe/, field);
  }
  assert.throws(() => verifyContainer({ ...c, Mounts: [{}] }, record));
  for (const [field, value] of Object.entries({ User: '0', Entrypoint: ['sh'], Cmd: ['other'], WorkingDir: '/' })) {
    assert.throws(() => verifyContainer({ ...c, Config: { ...c.Config, [field]: value } }, record));
  }
});

test('profile paths and setup arguments cannot select arbitrary directories or CLI flags', async () => {
  for (const name of ['.', '..', '../bad', 'person/other', 'con', 'a:b', 'a\\b', '', 'a'.repeat(33)]) {
    assert.throws(() => stateDir(name, 'docker'));
  }
  assert.throws(() => stateDir('personal', '../outside'));
  await assert.rejects(setupEngine('personal', 'podman', '--format'), /local agy image/);
});

test('cancelled startup never reaches the engine callback', async () => {
  for (const options of [{ deadline: 0 }, { abortSignal: AbortSignal.abort() }]) {
    await assert.rejects(withEngine('personal', 'auto', () => assert.fail(), options), /timeout|abort/i);
  }
});

function recoveryFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const active = { ...record, gen: '2'.repeat(32), id: 'c'.repeat(64) };
  const file = suffix => join(dir, record.gen + '.' + suffix);
  const marker = file('unresolved');
  const pending = file(record.id + '.reaping');
  const done = file(record.id + '.reaped');
  const cid = file('cid');
  const registration = join(dir, 'engine.json');
  writeFileSync(registration, JSON.stringify(active));
  writeFileSync(marker, record.gen);
  writeFileSync(cid, record.id);
  const engine = {
    target: { ...fixture(), State: { Running: false, Status: 'created' } },
    calls: [],
    async run(args) {
      this.calls.push(args);
      if (args[0] === 'ps') {
        if (this.offline) throw Error('offline');
        if (args.includes('label=pstack.agy=' + record.gen)) return this.candidates;
        return this.target?.Id === record.id ? record.id : '';
      }
      if (args[0] === 'container') {
        this.onInspect?.();
        return JSON.stringify([this.target]);
      }
      if (args[0] !== 'rm') throw Error('unexpected command');
      this.intentAtRemoval = readFileSync(pending, 'utf8');
      if (this.failBefore) throw Error('removal failed');
      this.target = null;
      if (this.failAfter) throw Error('lost response');
      return record.id;
    },
  };
  return { active, engine, marker, pending, done, cid, registration,
    run: () => reapUnregistered(engine, dir, active), removals: () => engine.calls.filter(a => a[0] === 'rm') };
}

test('missing cidfile requires a unique generation match and verified never-started guest', async t => {
  const f = recoveryFixture(t);
  rmSync(f.cid);
  const target = f.engine.target;
  for (const candidates of ['', record.id.slice(0, 12), record.id + '\n' + f.active.id, f.active.id]) {
    f.engine.candidates = candidates;
    await f.run();
  }
  f.engine.candidates = record.id;
  for (const candidate of [
    { ...target, Config: { ...target.Config, Labels: {} } },
    { ...target, State: { Running: true, Status: 'running' } },
    { ...target, State: { Running: false, Status: 'exited' } },
    { ...target, Name: '/other' },
  ]) {
    f.engine.target = candidate;
    await f.run();
  }
  assert.deepEqual(f.removals(), []);
  assert.ok(!existsSync(f.cid));
  f.engine.target = target;
  f.engine.onInspect = () => writeFileSync(f.cid, f.active.id);
  await f.run();
  assert.deepEqual(f.removals(), []);
  assert.equal(readFileSync(f.cid, 'utf8'), f.active.id);
  rmSync(f.cid);
  f.engine.onInspect = undefined;
  f.engine.failAfter = true;
  await f.run();
  await f.run();
  assert.deepEqual(f.removals(), [['rm', record.id]]);
  assert.ok(existsSync(f.done));
});

test('delayed full cidfile enables one removal and a lost response resumes without a second rm', async t => {
  const f = recoveryFixture(t);
  for (const value of ['', record.id.slice(0, 32), f.active.id, record.id + 'x']) {
    writeFileSync(f.cid, value);
    await f.run();
  }
  assert.deepEqual(f.engine.calls, []);
  writeFileSync(f.cid, record.id + '\n');
  f.engine.failAfter = true;
  await f.run();
  assert.equal(f.engine.intentAtRemoval, record.gen);
  assert.ok(existsSync(f.pending) && !existsSync(f.done));
  f.engine.offline = true;
  await f.run();
  assert.ok(existsSync(f.pending));
  f.engine.offline = false;
  await f.run();
  await f.run();
  assert.ok(existsSync(f.done) && !existsSync(f.pending));
  assert.deepEqual(f.removals(), [['rm', record.id]]);
});

test('failed removal retries only the recorded full ID after revalidation', async t => {
  const f = recoveryFixture(t);
  f.engine.failBefore = true;
  await f.run();
  f.engine.failBefore = false;
  writeFileSync(f.cid, 'd'.repeat(64));
  await f.run();
  writeFileSync(f.cid, record.id);
  f.engine.target.State.Status = 'exited';
  await f.run();
  assert.equal(f.removals().length, 1);
  assert.ok(existsSync(f.pending));
  f.engine.target.State.Status = 'created';
  await f.run();
  assert.equal(f.removals().length, 2);
  assert.ok(existsSync(f.done));
});

test('absence alone cannot finalize a generation, and identity or state changes block removal', async t => {
  const f = recoveryFixture(t);
  const target = f.engine.target;
  for (const candidate of [null, { ...target, Id: 'd'.repeat(64) }, { ...target, Image: 'other' },
    { ...target, State: { Running: true, Status: 'running' } },
    { ...target, State: { ...target.State, StartedAt: '2026-01-01T00:00:00Z' } }]) {
    f.engine.target = candidate;
    await f.run();
  }
  f.engine.target = target;
  f.engine.onInspect = () => writeFileSync(f.registration, JSON.stringify(record));
  await f.run();
  assert.deepEqual(f.removals(), []);
  assert.ok(existsSync(f.marker) && !existsSync(f.done) && !existsSync(f.pending));
});

