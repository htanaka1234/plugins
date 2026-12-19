import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { runManagedProcess } from '../runtime/process.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const helper = new URL('../runtime/process.mjs', import.meta.url).href;

function fixture(t) {
  const temporaryRoot = resolve(here, '../../../dist');
  mkdirSync(temporaryRoot, { recursive: true });
  const directory = mkdtempSync(join(temporaryRoot, 'process 日本語 '));
  t.after(() => {
    const path = relative(temporaryRoot, directory);
    assert.ok(path && !isAbsolute(path) && !path.startsWith(`..${sep}`) && path !== '..');
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  const child = join(directory, 'child.mjs');
  const grandchild = join(directory, 'grand child.mjs');
  const monitor = join(directory, 'monitor.mjs');
  const heartbeat = join(directory, 'heartbeat.txt');
  const ready = join(directory, 'ready.json');
  const interrupt = join(directory, 'interrupt');
  writeFileSync(child, `
    import { spawn } from 'node:child_process';
    const [grandchild, heartbeat, ready] = process.argv.slice(2);
    const worker = spawn(process.execPath, [grandchild, heartbeat, ready], { stdio: 'ignore', windowsHide: true });
    process.on('SIGTERM', () => process.exit(0));
    process.on('SIGINT', () => process.exit(0));
    process.on('SIGHUP', () => process.exit(0));
    worker.once('close', () => process.exit(0));
  `);
  writeFileSync(grandchild, `
    import { appendFileSync, writeFileSync } from 'node:fs';
    const [heartbeat, ready] = process.argv.slice(2);
    process.on('SIGTERM', () => {});
    process.on('SIGINT', () => {});
    process.on('SIGHUP', () => {});
    appendFileSync(heartbeat, '.');
    writeFileSync(ready, JSON.stringify({ child: process.ppid, grandchild: process.pid }));
    const timer = setInterval(() => appendFileSync(heartbeat, '.'), 20);
    setTimeout(() => clearInterval(timer), 12_000);
  `);
  writeFileSync(monitor, `
    import { existsSync } from 'node:fs';
    import { runManagedProcess } from ${JSON.stringify(helper)};
    const [interrupt, signal, ...args] = process.argv.slice(2);
    const listener = setInterval(() => {
      if (existsSync(interrupt)) {
        clearInterval(listener);
        process.emit(signal);
      }
    }, 20);
    try {
      const result = await runManagedProcess({ command: process.execPath, args: [] }, args, { stdio: 'ignore', timeoutMs: 8_000 });
      console.log(JSON.stringify(result));
    } finally {
      clearInterval(listener);
    }
  `);
  return { directory, args: [child, grandchild, heartbeat, ready], heartbeat, ready, monitor, interrupt };
}

async function checkStopped(files) {
  const pids = JSON.parse(readFileSync(files.ready, 'utf8'));
  const before = statSync(files.heartbeat).size;
  await wait(175);
  assert.equal(statSync(files.heartbeat).size, before, 'a descendant kept writing after the supervisor returned');
  for (const pid of Object.values(pids)) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') {
        continue;
      }
      throw error;
    }
    // A terminated Linux child can remain as a zombie until its new parent reaps it.
    if (process.platform === 'linux') {
      try {
        assert.match(readFileSync(`/proc/${pid}/stat`, 'utf8'), /\) Z /, `process ${pid} was still running`);
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      }
    } else {
      assert.fail(`process ${pid} was still running`);
    }
  }
}

test('managed subprocess timeout waits for the real child and grandchild to stop', async (t) => {
  const files = fixture(t);
  const sibling = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => sibling.kill());
  const result = await runManagedProcess({ command: process.execPath, args: [] }, files.args, {
    cwd: files.directory, stdio: 'ignore', timeoutMs: 2_000,
  });
  assert.equal(result.stopped, 'timeout');
  assert.equal(result.stopSignal, 'SIGTERM');
  assert.equal(result.stopError, undefined);
  await checkStopped(files);
  assert.equal(sibling.exitCode, null);
  assert.doesNotThrow(() => process.kill(sibling.pid, 0), 'a separately launched process must survive');
});

for (const signal of ['SIGINT', 'SIGHUP']) {
  test(`managed subprocess ${signal} stops a real process tree before returning`, async (t) => {
    const files = fixture(t);
    const supervisor = spawn(process.execPath, [files.monitor, files.interrupt, signal, ...files.args], {
      cwd: files.directory, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
    });
    const chunks = [];
    supervisor.stdout.on('data', (chunk) => chunks.push(chunk));
    const closed = new Promise((complete, reject) => {
      supervisor.once('error', reject);
      supervisor.once('close', complete);
    });
    for (let attempt = 0; attempt < 150 && !existsSync(files.ready); attempt += 1) {
      await wait(20);
    }
    assert.ok(existsSync(files.ready), 'the supervised grandchild started');
    if (process.platform === 'win32') {
      // Windows kill() terminates Node outright, so dispatch the console event inside the supervisor.
      writeFileSync(files.interrupt, 'interrupt');
    } else {
      assert.ok(supervisor.kill(signal));
    }
    assert.equal(await closed, 0);
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(result.stopped, 'interrupted');
    assert.equal(result.stopSignal, signal);
    assert.equal(result.stopError, undefined);
    await checkStopped(files);
  });
}

for (const code of [0, 7]) {
  test(`POSIX group leader exit ${code} stops a grandchild before returning`, { skip: process.platform === 'win32' }, async (t) => {
    const files = fixture(t);
    const [leader] = files.args;
    writeFileSync(leader, `
      import { spawn } from 'node:child_process';
      import { existsSync } from 'node:fs';
      import { setTimeout as wait } from 'node:timers/promises';
      const [grandchild, heartbeat, ready] = process.argv.slice(2);
      spawn(process.execPath, [grandchild, heartbeat, ready], { stdio: ['ignore', 'inherit', 'ignore'] });
      while (!existsSync(ready)) await wait(20);
      process.exit(${code});
    `);
    const result = await runManagedProcess({ command: process.execPath, args: [] }, files.args, {
      cwd: files.directory, stdio: ['ignore', code === 0 ? 'ignore' : 'pipe', 'ignore'], timeoutMs: 5000,
    });
    assert.equal(result.code, code);
    assert.equal(result.stopped, undefined);
    assert.equal(result.stopError, undefined);
    await checkStopped(files);
  });
}

test('managed subprocess provides its PID synchronously before sending the prompt', async (t) => {
  const files = fixture(t);
  const receipt = join(files.directory, 'launched');
  const command = `
    const fs = require('node:fs');
    const prompt = fs.readFileSync(0, 'utf8');
    if (prompt !== 'hello' || fs.readFileSync(process.argv[1], 'utf8') !== String(process.pid)) process.exitCode = 3;
  `;
  let checked = false;
  const execution = runManagedProcess({ command: process.execPath, args: [] }, ['-e', command, receipt], {
    stdio: ['pipe', 'ignore', 'ignore'], input: 'hello',
    onSpawn(pid) {
      assert.ok(Number.isInteger(pid));
      writeFileSync(receipt, String(pid));
      checked = true;
    },
  });
  assert.ok(checked);
  assert.equal((await execution).code, 0);
});

test('Windows reports an unverified tree at the deadline when an exited root left a pipe open',
  { skip: process.platform !== 'win32' }, async () => {
    const program = `start "" /b "${process.execPath}" -e "setTimeout(() => {}, 4000)" & exit /b 9`;
    const result = await runManagedProcess({ command: process.env.ComSpec, args: [] }, ['/d', '/s', '/c', program],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsVerbatimArguments: true, timeoutMs: 1200 });
    assert.equal(result.code, 9);
    assert.equal(result.stopped, 'timeout');
    assert.match(result.stopError, /root exited.*descendants/);
  });

test('Windows App Server launcher stops an inherited stdout holder and preserves the root exit code',
  { skip: process.platform !== 'win32' }, async (t) => {
    const files = fixture(t);
    const [leader, worker] = files.args;
    writeFileSync(leader, `
      import { spawn } from 'node:child_process';
      import { existsSync } from 'node:fs';
      import { setTimeout as wait } from 'node:timers/promises';
      const [worker, heartbeat, ready] = process.argv.slice(2);
      spawn(process.execPath, [worker, heartbeat, ready], {
        stdio: ['ignore', 'inherit', 'ignore'], detached: true, windowsHide: true,
      }).unref();
      const deadline = Date.now() + 3000;
      while (!existsSync(ready) && Date.now() < deadline) await wait(20);
      process.exit(existsSync(ready) ? 9 : 10);
    `);
    writeFileSync(worker, `console.log('stdout inherited');\n${readFileSync(worker, 'utf8')}`);

    const launcher = join(here, 'windows-app-server.ps1');
    const launch = { command: process.execPath, args: files.args };
    const encoded = Buffer.from(JSON.stringify(launch)).toString('base64');
    let output = '';
    let stderr = '';
    const result = await runManagedProcess({
      command: 'pwsh.exe', args: ['-NoProfile', '-NonInteractive', '-File', launcher, encoded],
    }, [], {
      detached: false, stdio: ['ignore', 'pipe', 'pipe'], timeoutMs: 30_000,
      onSpawn(_pid, child) {
        child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      },
    });
    assert.equal(result.stopped, undefined);
    assert.equal(result.stopError, undefined);
    assert.equal(result.code, 9, stderr);
    assert.match(output, /stdout inherited/);
    assert.ok(Date.now() - statSync(files.ready).mtimeMs < 8_000, 'launcher waited too long for inherited stdout');
    await checkStopped(files);
  });
