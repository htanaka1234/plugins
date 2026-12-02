import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { pidIsAlive, readState, withRunLock, writeState } from '../runtime/continuation-state.mjs';

const storageModule = new URL('../runtime/continuation-state.mjs', import.meta.url).href;
const scratchRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../dist');

function fixture(t) {
  mkdirSync(scratchRoot, { recursive: true });
  const directory = mkdtempSync(join(scratchRoot, 'continuation \u65e5\u672c\u8a9e '));
  t.after(() => {
    const target = relative(realpathSync(scratchRoot), realpathSync(directory));
    assert.ok(target && !isAbsolute(target) && target !== '..' && !target.startsWith(`..${sep}`));
    rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
  });
  return directory;
}

const childImports = `const storage = await import(process.argv[1]); const directory = process.argv[2];`;

function abandonLock(directory) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `${childImports}
    await storage.withRunLock(directory, () => process.exit(0));`, storageModule, directory], {
    encoding: 'utf8', windowsHide: true, timeout: 10_000,
  });
  assert.equal(child.status, 0, child.stderr || child.error?.message);
  assert.equal(pidIsAlive(child.pid), false);
}

test('state replacement preserves UTF-8 and a serialization failure leaves the prior value intact', (t) => {
  const directory = fixture(t);
  const path = join(directory, '\u72b6\u614b state.json');
  const first = { generation: 1, result: 'before' };
  const second = { generation: 2, result: '\u5408\u683c with spaces' };
  writeState(path, first);
  assert.deepEqual(readState(path), first);
  writeState(path, second);
  assert.throws(() => writeState(path, undefined), /JSON-serializable/);
  assert.deepEqual(readState(path), second);
  assert.equal(readFileSync(path, 'utf8'), `${JSON.stringify(second, null, 2)}\n`);
  assert.deepEqual(readdirSync(directory), ['\u72b6\u614b state.json']);
});

test('a live owner excludes another caller and releases its lock when the callback fails', async (t) => {
  const directory = fixture(t);
  const failure = new Error('callback failed');
  assert.equal(pidIsAlive(process.pid), true);
  for (const pid of [-1, 0, undefined, 0x80000000]) assert.throws(() => pidIsAlive(pid), TypeError);

  await assert.rejects(withRunLock(directory, async () => {
    await assert.rejects(withRunLock(directory, () => assert.fail('entered live lock')), { code: 'PSTACK_RUN_LOCKED' });
    throw failure;
  }), failure);
  assert.equal(await withRunLock(directory, async () => 'can resume'), 'can resume');
  assert.deepEqual(readdirSync(directory), []);
});

test('concurrent processes recovering a dead owner give exactly one contender the lock', async (t) => {
  const directory = fixture(t);
  abandonLock(directory);
  const gate = join(directory, 'release');
  const contenders = [1, 2].map(() => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `${childImports}
      const { existsSync } = await import('node:fs');
      const { setTimeout: delay } = await import('node:timers/promises');
      try {
        await storage.withRunLock(directory, async () => {
          console.log('acquired');
          const until = Date.now() + 10_000;
          while (!existsSync(process.argv[3]) && Date.now() < until) await delay(10);
          if (!existsSync(process.argv[3])) throw new Error('Test did not release the acquired lock.');
        });
      } catch (error) {
        if (error.code !== 'PSTACK_RUN_LOCKED') throw error;
        console.log('blocked');
      }`, storageModule, directory, gate], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const firstLine = new Promise((done) => {
      child.stdout.once('data', (chunk) => done(chunk.toString().trim()));
      child.once('error', (error) => done(error.message));
      child.once('close', () => done(stderr));
    });
    const exit = new Promise((done) => child.once('close', (code) => done({ code, stderr })));
    return { child, firstLine, exit };
  });
  try {
    const verdicts = await Promise.all(contenders.map(({ firstLine }) => firstLine));
    assert.deepEqual(verdicts.sort(), ['acquired', 'blocked']);
  } finally {
    writeFileSync(gate, 'release');
  }
  const exits = await Promise.all(contenders.map(({ exit }) => exit));
  assert.deepEqual(exits.map(({ code }) => code), [0, 0], JSON.stringify(exits));
  assert.equal(existsSync(join(directory, '.lock')), false);
});

test('a dead owner recorded on a different host is never reclaimed', async (t) => {
  const directory = fixture(t);
  abandonLock(directory);
  const lock = join(directory, '.lock');
  const [filename] = readdirSync(lock);
  const path = join(lock, filename);
  const owner = readState(path);
  writeState(path, { ...owner, hostname: `${owner.hostname}.foreign` });
  await assert.rejects(withRunLock(directory, () => assert.fail('entered another host lock')), { code: 'PSTACK_RUN_LOCKED' });
  assert.deepEqual(readdirSync(lock), [filename]);
});
