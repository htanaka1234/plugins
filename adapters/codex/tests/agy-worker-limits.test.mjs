import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { captureScope, importWorkerFiles, medium, readScope } from '../runtime/agent-scope.mjs';
import { git } from '../runtime/worktree.mjs';

test('worker reads only literal committed blobs in scope order and rejects unsafe tree entries', t => {
  const repo = mkdtempSync(join(tmpdir(), 'pstack-tree-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ['init', '--quiet', '--template=']);
  mkdirSync(join(repo, 'src'));
  const text = '日本語\nembedded newlines\n';
  for (const [name, data] of Object.entries({
    'src/[a]': text, 'src/a': 'not selected', '空 白': '', 'copy': text,
    'bad': Buffer.from([255]), 'binary': 'x\0y', 'private': 'password = 8bF3S6mX4ngEtsK2dcY7vJxU',
  })) writeFileSync(join(repo, name), data);
  git(repo, ['-c', 'core.autocrlf=false', 'add', '--all']);
  git(repo, ['update-index', '--chmod=+x', 'copy']);
  const oid = git(repo, ['rev-parse', ':src/a']).trim();
  git(repo, ['update-index', '--add', '--cacheinfo', '120000,' + oid + ',link']);
  git(repo, ['-c', 'user.name=test', '-c', 'user.email=test@localhost', 'commit', '--no-gpg-sign', '-m', 'tree']);
  writeFileSync(join(repo, 'copy'), 'local only');
  const capture = paths => captureScope(repo, 'HEAD', paths, 'worker').entries;
  assert.deepEqual(capture(['空 白', 'missing', 'src/[a]', 'copy']), [
    { path: '空 白', head: { mode: '100644', content: '' } },
    { path: 'missing', head: null },
    { path: 'src/[a]', head: { mode: '100644', content: text } },
    { path: 'copy', head: { mode: '100755', content: text } },
  ]);
  assert.deepEqual(capture(['new']), [{ path: 'new', head: null }]);
  for (const name of ['bad', 'binary', 'private', 'link', 'src']) {
    assert.throws(() => capture(['copy', name]), { category: 'scope-rejected' });
  }
});

for (const [name, limits, count, size] of [['default', undefined, 64, 131072], ['medium', medium, 128, 262144]]) {
  test(name + ' enforces path and byte limits before dispatch and before any write', t => {
    const repo = mkdtempSync(join(tmpdir(), 'pstack-limits-'));
    t.after(() => rmSync(repo, { recursive: true, force: true }));
    const scope = join(repo, 'scope.json');
    const names = Array.from({ length: count }, (_, i) => 'file' + i);
    writeFileSync(scope, JSON.stringify(names).padEnd(65536));
    assert.equal(readScope(scope, limits).length, count);
    writeFileSync(scope, JSON.stringify(names).padEnd(65537));
    assert.throws(() => readScope(scope, limits), /manifest is too large/);
    writeFileSync(scope, JSON.stringify([...names, 'extra']));
    assert.throws(() => readScope(scope, limits), limits ? /at most 128.*Split/ : /at most 64.*Split.*--agy-worker-limits medium/);

    git(repo, ['init', '--quiet', '--template=']);
    const text = 'a'.repeat(size);
    const paths = ['a', 'b', 'c', 'd'];
    for (const path of paths) writeFileSync(join(repo, path), text);
    writeFileSync(join(repo, 'extra'), 'x');
    writeFileSync(join(repo, 'large'), text + 'x');
    git(repo, ['add', '--all']);
    git(repo, ['-c', 'user.name=test', '-c', 'user.email=test@localhost', 'commit', '--no-gpg-sign', '-m', 'limits']);
    const capture = paths => captureScope(repo, 'HEAD', paths, 'worker', 'HEAD', limits);
    assert.equal(capture(paths).entries.length, 4);
    assert.throws(() => capture(['large']), /exceeds.*Exclude/);
    assert.throws(() => capture([...paths, 'extra']), /combined.*Split/);

    const encoded = Buffer.alloc(size, 98).toString('base64');
    const entries = names.map(path => ({ path }));
    const files = names.map((_, i) => i < 4 ? encoded : null);
    const collect = values => importWorkerFiles(repo, entries, values, limits);
    for (const bad of [Buffer.alloc(size + 1, 98).toString('base64'), '/w==', 'AA==']) {
      assert.throws(() => collect([encoded, bad, ...files.slice(2)]), /exceeds|UTF-8|binary/);
    }
    assert.throws(() => collect([...files.slice(0, -1), 'YQ==']), /oversized/);
    assert.throws(() => readFileSync(join(repo, names[0])), { code: 'ENOENT' });
    collect(files);
    assert.equal(readFileSync(join(repo, names[3]), 'base64'), encoded);
  });
}
