import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadAuth, saveAuth } from '../runtime/agy-vault.mjs';

const binding = 'profile-a|docker|test-image';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pstack-vault-'));
  t.after(async () => {
    for (const name of await readdir(dir)) await unlink(join(dir, name));
    await rmdir(dir);
  });
  return dir;
}

test('agy vault distinguishes missing records from malformed records', async t => {
  const dir = await fixture(t);
  assert.equal(await loadAuth(dir, binding), null);
  await assert.rejects(saveAuth(dir, binding, Buffer.alloc(0)), /Invalid agy/);
  const path = join(dir, 'auth.enc');
  await writeFile(path, '');
  await assert.rejects(loadAuth(dir, binding), /Invalid vault/);
  await writeFile(path, Buffer.alloc(131073));
  await assert.rejects(saveAuth(dir, binding, randomBytes(32)), /Invalid vault/);
  assert.equal((await readFile(path)).length, 131073);
});

test('DPAPI restores binary agy credentials and rejects cross-profile use and corruption',
  { skip: process.platform !== 'win32' }, async t => {
    const dir = await fixture(t);
    const path = join(dir, 'auth.enc');
    const token = Buffer.concat([Buffer.from([0, 255, 10, 13]), randomBytes(631)]);
    await saveAuth(dir, binding, token);
    assert.equal((await readFile(path)).includes(token), false);
    assert.deepEqual(await loadAuth(dir, binding), token);
    await assert.rejects(loadAuth(dir, 'profile-b|docker|test-image'), /credential store/);
    const replacement = randomBytes(631);
    await saveAuth(dir, binding, replacement);
    assert.deepEqual(await loadAuth(dir, binding), replacement);
    assert.deepEqual(await readdir(dir), ['auth.enc']);
    const record = await readFile(path);
    record[record.length - 1] ^= 1;
    await writeFile(path, record);
    await assert.rejects(loadAuth(dir, binding), /credential store/);
  });

test('Unix vault keeps its encryption key out of argv and fails closed if the key store is locked',
  { skip: !['darwin', 'linux'].includes(process.platform) }, async t => {
    const dir = await fixture(t);
    const token = randomBytes(631);
    let key, locked = false;
    t.mock.method(childProcess, 'spawnSync', (file, args, { input }) => {
      assert.equal(file, process.platform === 'linux' ? '/usr/bin/secret-tool' : '/usr/bin/security');
      if (locked) return { status: 1, stderr: 'sensitive diagnostics' };
      if (input) {
        key = input.match(/[0-9a-f]{64}/)[0];
        assert.ok(!args.join(' ').includes(key));
        return { status: 0 };
      }
      assert.ok(!args.join(' ').includes(key));
      return { status: 0, stdout: Buffer.from(key + '\n') };
    });
    await saveAuth(dir, binding, token);
    const data = await readFile(join(dir, 'auth.enc'));
    assert.ok(!data.includes(token) && !data.includes(Buffer.from(key, 'hex')));
    assert.deepEqual(await loadAuth(dir, binding), token);
    await assert.rejects(loadAuth(dir, 'wrong-binding'));
    locked = true;
    await assert.rejects(saveAuth(dir, binding, randomBytes(16)), /^Error: OS credential store unavailable\.$/);
    assert.deepEqual(await readFile(join(dir, 'auth.enc')), data);
  });
