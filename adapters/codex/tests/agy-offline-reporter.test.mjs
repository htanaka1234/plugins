import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('upgrade check rejects real skips, one skipped case and incomplete or duplicate inventories', t => {
  const env = { ...process.env, PSTACK_TEST_AGY_IMAGE: '', PSTACK_TEST_AGY_REAL_IMAGE: '',
    PSTACK_TEST_AGY_FAULT_IMAGE: '' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  function run(...files) {
    const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1',
      '--test-reporter=./agy-offline-reporter.mjs', '--test-name-pattern=^offline ', ...files], {
      cwd: fileURLToPath(new URL('.', import.meta.url)), env, encoding: 'utf8', windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    return result.stdout;
  }
  const output = run('agy-guest.test.mjs', 'agent-providers.test.mjs');
  assert.match(output, /0\/23 offline checks passed/);
  const names = [...output.matchAll(/^skipped (offline .+)$/gm)].map(m => m[1]);
  assert.equal(names.length, 23);
  const dir = mkdtempSync(join(tmpdir(), 'agy-reporter-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'sample.mjs');
  const cases = names.map(name => 'test(' + JSON.stringify(name) + ', () => {});');
  function simulate(lines) {
    writeFileSync(file, ["import test from 'node:test';", ...lines].join('\n'));
    return run(file);
  }
  assert.match(simulate([cases[0].replace('test(', 'test.skip('), ...cases.slice(1)]), /22\/23 offline checks passed/);
  assert.match(simulate(cases.slice(1)), /missing offline /);
  assert.match(simulate([...cases, cases[0]]), /unexpected or duplicate offline /);
});
