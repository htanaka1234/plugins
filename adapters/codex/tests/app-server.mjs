import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { codexCommand } from '../runtime/common.mjs';
import { runManagedProcess } from '../runtime/process.mjs';

function appServerCommand(configArgs) {
  const codex = codexCommand();
  const launch = { command: codex.command, args: [...codex.args, ...configArgs, 'app-server', '--listen', 'stdio://'] };
  if (process.platform !== 'win32') return launch;
  const script = fileURLToPath(new URL('./windows-app-server.ps1', import.meta.url));
  const encoded = Buffer.from(JSON.stringify(launch)).toString('base64');
  return { command: 'pwsh.exe', args: ['-NoProfile', '-NonInteractive', '-File', script, encoded] };
}

// A fresh stdio connection models an App Server restart. The process deadline
// also applies if a protocol version stops answering one of the requests.
export async function withAppServer({ cwd, env, configArgs = [], timeoutMs = 30_000 }, visit) {
  const pending = new Map();
  let nextId = 0;
  let child;
  let completedTurn;
  let tokenUsage;
  const itemCounts = new Map();
  const finished = runManagedProcess(appServerCommand(configArgs), [], {
    cwd, env, timeoutMs, detached: false, stdio: ['pipe', 'pipe', 'ignore'],
    onSpawn(_pid, process) {
      child = process;
      child.stdin.on('error', () => {});
      createInterface({ input: child.stdout }).on('line', (line) => {
        const message = JSON.parse(line);
        if (message.method === 'turn/completed') completedTurn?.resolve(message.params);
        if (message.method === 'thread/tokenUsage/updated') tokenUsage = message.params;
        if (message.method === 'item/completed') {
          const { turnId, item } = message.params;
          if (!itemCounts.has(turnId)) itemCounts.set(turnId, {});
          const counts = itemCounts.get(turnId);
          counts[item.type] = (counts[item.type] ?? 0) + 1;
        }
        const waiter = pending.get(message.id);
        if (!waiter) return;
        pending.delete(message.id);
        if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
        else waiter.resolve(message.result);
      });
    },
  });
  const stopped = finished.then((result) => {
    throw new Error(`App Server closed (exit ${result.code}, ${result.stopped ?? 'EOF'}).`);
  });
  stopped.catch(() => {});
  function send(message) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  function request(method, params) {
    const id = ++nextId;
    const waiter = Promise.withResolvers();
    pending.set(id, { ...waiter, method });
    send({ id, method, params });
    return Promise.race([stopped, waiter.promise]);
  }
  async function turn(threadId, input) {
    completedTurn = Promise.withResolvers();
    const started = await request('turn/start', { threadId, input });
    const completed = await Promise.race([stopped, completedTurn.promise]);
    assert.equal(completed.threadId, threadId);
    assert.equal(completed.turn.id, started.turn.id);
    assert.equal(completed.turn.status, 'completed', completed.turn.error?.message);
    return {
      itemCounts: itemCounts.get(started.turn.id) ?? {},
      tokenUsage: tokenUsage?.turnId === started.turn.id ? tokenUsage.tokenUsage : null,
    };
  }
  try {
    if (!child) await stopped;
    await request('initialize', {
      clientInfo: { name: 'pstack-acceptance', version: '1' }, capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });
    return await visit({ request, turn });
  } finally {
    child?.stdin.end();
    const result = await finished;
    assert.equal(result.stopError, undefined, result.stopError);
    assert.equal(result.stopped, undefined, `App Server stopped: ${result.stopped}`);
    assert.equal(result.code, 0, `App Server exit: ${result.stopped ?? result.signal ?? result.code}`);
  }
}
