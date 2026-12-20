import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { manifestFor, packageEntry } from '../package-pstack.mjs';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const sha256 = data => createHash('sha256').update(data).digest('hex');

test('package rejects links, submodules and paths outside the release', () => {
  const file = 'harness/pstack/codex/plugin.json';
  for (const entry of [`120000 blob abc\t${file}`, `160000 commit abc\t${file}`,
    '100644 blob abc\tharness/pstack/codex/../other',
    '100644 blob abc\tharness/pstack/codex-old/README.md',
    '100644 blob abc\t.adapters/secret']) {
    assert.throws(() => packageEntry(entry), /package/);
  }
});

test('release reproduces, matches the committed inventory and runs outside the checkout', t => {
  const temp = mkdtempSync(join(tmpdir(), 'pstack package '));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: 128 * 1024 * 1024 });
  const commit = git('rev-parse', 'HEAD').toString().trim();
  const installer = 'adapters/cli/install.mjs';
  const preview = !git('ls-tree', commit, '--', installer).length;
  const full = git('-c', 'core.autocrlf=false', '-c', 'tar.umask=0022', 'archive', '--format=tar', commit);
  const baseline = gzipSync(full, { level: 9 }).length;
  function build(name) {
    const output = join(temp, name);
    execFileSync(process.execPath, ['scripts/package-pstack.mjs', output, ...(preview ? ['--preview'] : [])], { cwd });
    const file = join(output, 'pstack.tar.gz');
    const bytes = readFileSync(file);
    assert.equal(readFileSync(file + '.sha256', 'utf8'), sha256(bytes) + '  pstack.tar.gz\n');
    return bytes;
  }
  const release = build('first');
  assert.equal(release[9], 255);
  assert.equal(sha256(build('second')), sha256(release));
  assert.ok(release.length < baseline);
  const root = join(temp, 'extracted');
  mkdirSync(root);
  execFileSync('tar', ['-xzf', join(temp, 'first', 'pstack.tar.gz')], { cwd: root });
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json')));
  assert.equal(manifest.commit, commit);
  const expected = git('ls-tree', '-rz', '--name-only', commit, '--', '.agents/plugins/marketplace.json',
    'harness/pstack/codex/', 'harness/pstack/claude-code/', 'harness/pstack/antigravity/')
    .toString().split('\0').filter(Boolean).concat('install.mjs').sort();
  const files = new Map();
  const sizes = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    assert.ok(entry.isFile());
    const file = join(entry.parentPath, entry.name);
    const path = relative(root, file).split(sep).join('/');
    if (path === 'manifest.json') continue;
    const data = readFileSync(file);
    assert.equal(sha256(data), manifest.files[path], path);
    files.set(path, data);
    const host = path.split('/')[2] ?? path;
    const size = sizes[host] ??= { bytes: 0, images: 0 };
    size.bytes += data.length;
    if (/\.(jpg|png|svg|webp|gif)$/i.test(path)) size.images += data.length;
  }
  if (preview) for (const name of ['handoff', 'repair']) {
    const path = 'harness/pstack/codex/runtime/' + name + '.mjs';
    if (!expected.includes(path)) expected.push(path);
  }
  assert.deepEqual([...files.keys()].sort(), expected.sort());
  assert.deepEqual(manifestFor(commit, files, preview), manifest);
  const source = preview ? Buffer.from(readFileSync(join(cwd, installer), 'utf8').replaceAll('\r\n', '\n'))
    : git('show', commit + ':' + installer);
  assert.deepEqual(files.get('install.mjs'), source);
  execFileSync(process.execPath, ['--check', 'install.mjs'], { cwd: root });
  const help = execFileSync(process.execPath, ['harness/pstack/codex/runtime/pstack.mjs', '--help'], { cwd: root });
  assert.match(help.toString(), /Usage:/);
  assert.match(help.toString(), /--handoff/);
  execFileSync(process.execPath, ['--input-type=module', '-e',
    'import { repairLoop, defaultRepairPolicy } from "./harness/pstack/codex/runtime/repair.mjs";' +
    'if (defaultRepairPolicy !== "conditional") throw Error("Unexpected release policy");'], { cwd: root });
  t.diagnostic(JSON.stringify({ commit, baseline, release: release.length, sha256: sha256(release), sizes }));

  for (const missing of ['install.mjs', '.agents/plugins/marketplace.json', 'harness/pstack/claude-code/.claude-plugin/plugin.json',
    'harness/pstack/antigravity/assets/logo.png', 'harness/pstack/codex/runtime/pstack.mjs']) {
    const broken = new Map(files);
    broken.delete(missing);
    assert.throws(() => manifestFor(commit, broken), /Missing/);
  }
  files.set('.agents/plugins/marketplace.json', Buffer.from('{"plugins":[{"name":"other"}]}'));
  assert.throws(() => manifestFor(commit, files), /Invalid Codex marketplace/);
});
