import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { approvedGuestVersion, buildGuestCandidate, requireGuestVersion } from '../runtime/agy-release.mjs';
import { checkUpdate } from './agy-update-check.mjs';

function fixture(t, version) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const release = { version, sha512: 'c'.repeat(128) };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.endsWith('/manifests/linux_' + arch + '.json'));
    assert.equal(options.redirect, 'error');
    return Response.json(release);
  });
  const calls = [];
  const image = 'sha256:' + 'a'.repeat(64);
  const deps = {
    connect: async engine => ({ engine, async run(args) {
      calls.push([engine, ...args]);
      if (args[0] === 'version' || args[0] === 'info') return 'linux/' + arch;
      assert.deepEqual(args.slice(0, 2), ['image', 'rm']);
      assert.equal(args[2], calls[2][1]);
    } }),
    build: async (cli, directory, target, tag) => {
      assert.equal(cli.engine, 'docker');
      assert.equal(directory, dir);
      assert.deepEqual(target, { arch, release });
      assert.match(tag, /^localhost\/pstack-agy:candidate-[0-9a-f]{32}$/);
      calls.push(['build', tag]);
      return image;
    },
    run: async (id, expected, engines) => {
      assert.equal(id, image);
      assert.equal(expected, version);
      for (const engine of ['docker', 'podman']) engines[engine] = { smoke: true, offline: true, image };
      calls.push(['suite']);
      return version === approvedGuestVersion ? 0 : 2;
    },
  };
  return { calls, release, deps, async check(force = false) {
    const report = await checkUpdate(dir, force, deps);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')), report);
    const summary = readFileSync(join(dir, 'report.md'), 'utf8');
    assert.ok(summary.includes(report.decision));
    if (report.buildStage) assert.ok(summary.includes('イメージ準備の失敗箇所 ' + report.buildStage));
    assert.ok(!summary.includes('private diagnostic'));
    return report;
  } };
}

test('current manifest requires no engine or credentials', async t => {
  const f = fixture(t, approvedGuestVersion);
  assert.equal((await f.check()).decision, 'current');
  assert.deepEqual(f.calls, []);
});

test('force tests the current version and cleans up only the candidate', async t => {
  const f = fixture(t, approvedGuestVersion);
  assert.equal((await f.check(true)).decision, 'verified-current');
  assert.equal(f.calls.length, 5);
});

test('successful newer candidate still requires review and cannot dispatch', async t => {
  const f = fixture(t, '1.10.0');
  const result = await f.check();
  assert.equal(result.decision, 'review-required');
  assert.equal(result.removed, true);
  assert.deepEqual(f.calls.map(call => call[0]), ['docker', 'podman', 'build', 'suite', 'docker']);
  assert.throws(() => requireGuestVersion(result.release.version), { category: 'unsupported-version' });
});

test('candidate build pins the archive and cannot target the managed tag', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-build-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = { arch: 'amd64', release: { version: '99.0.0', sha512: 'b'.repeat(128) } };
  const tag = 'localhost/pstack-agy:candidate-' + 'a'.repeat(32);
  const id = 'sha256:' + 'c'.repeat(64);
  let reported = target.release.version;
  const cli = { async run(args) {
    if (args[0] === 'build') {
      assert.equal(args[args.indexOf('--tag') + 1], tag);
      assert.ok(args.includes('EXPECTED_SHA512=' + target.release.sha512));
      writeFileSync(args[args.indexOf('--iidfile') + 1], id);
      return;
    }
    if (args[0] === 'image') return JSON.stringify([{ Id: id, Os: 'linux', Architecture: 'amd64',
      Config: { Entrypoint: ['/opt/pstack/guest', 'boot'] } }]);
    assert.equal(args[0], 'run');
    assert.ok(args.includes('--network=none'));
    return reported;
  } };
  assert.throws(() => buildGuestCandidate(cli, dir, target, 'localhost/pstack-agy:latest'), /candidate tag/);
  assert.equal(await buildGuestCandidate(cli, dir, target, tag), id);
  reported = '0.0.1';
  await assert.rejects(buildGuestCandidate(cli, dir, target, tag), { buildStage: 'guest-version' });
});

test('candidate build reports the original phase even when tag removal fails', async t => {
  const f = fixture(t, '99.0.0');
  f.deps.build = buildGuestCandidate;
  const calls = [];
  f.deps.connect = async engine => ({ engine, async run(args) {
    if (args[0] === 'version' || args[0] === 'info') return 'linux/' + (process.arch === 'arm64' ? 'arm64' : 'amd64');
    calls.push(args[0]);
    throw Error('private diagnostic');
  } });
  const report = await f.check();
  assert.deepEqual(calls, ['build', 'image']);
  assert.equal(report.decision, 'blocked');
  assert.equal(report.failure, 'transport-unavailable');
  assert.equal(report.buildStage, 'build');
  assert.equal(report.removed, false);
  assert.ok(report.temporaryTag);
  assert.ok(!JSON.stringify(report).includes('private diagnostic'));
});

test('an invalid iidfile blocks inspection without leaking its contents', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-iid-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = { async run(args) {
    writeFileSync(args[args.indexOf('--iidfile') + 1], 'private diagnostic');
  } };
  await assert.rejects(buildGuestCandidate(cli, dir, { arch: 'amd64', release: { sha512: 'a'.repeat(128) } },
    'localhost/pstack-agy:candidate-' + 'b'.repeat(32)), { buildStage: 'image-id', message: /stage: image-id/ });
});

for (const problem of ['rollback', 'digest', 'failed', 'missing', 'cleanup']) {
  test('update decision blocks ' + problem, async t => {
    const f = fixture(t, problem === 'rollback' ? '0.9.9' : '99.0.0');
    if (problem === 'digest') f.release.sha512 = 'invalid';
    if (problem === 'failed') f.deps.run = async () => 1;
    if (problem === 'missing') f.deps.run = async () => 2;
    if (problem === 'cleanup') {
      const connect = f.deps.connect;
      f.deps.connect = async engine => {
        const cli = await connect(engine);
        return { engine, run: args => {
          if (args[0] === 'image') throw Error('private diagnostic');
          return cli.run(args);
        } };
      };
    }
    const result = await f.check();
    assert.equal(result.decision, 'blocked');
    if (problem === 'rollback' || problem === 'digest') assert.deepEqual(f.calls, []);
    else if (problem === 'cleanup') {
      assert.equal(result.removed, false);
      assert.ok(!JSON.stringify(result).includes('private diagnostic'));
    } else assert.equal(result.removed, true);
  });
}
