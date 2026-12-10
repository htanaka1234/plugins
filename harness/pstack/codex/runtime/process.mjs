import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const gracePeriod = 1_500;
const windowsStopTimeout = 5_000;

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') {
      return false;
    }
    throw error;
  }
}

async function stopTree(child, signal) {
  if (process.platform === 'win32') {
    const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    // Keep libuv's process handle open while the helper acquires the PID. Returning to
    // the event loop here could release an exited child's handle and allow PID reuse.
    const options = { cwd: system, windowsHide: true, timeout: windowsStopTimeout, encoding: 'utf8' };
    const script = `
      $ErrorActionPreference = 'Stop'
      if (-not [Diagnostics.Process].GetMethod('Kill', [type[]]@([bool]))) { exit 125 }
      $child = [Diagnostics.Process]::GetProcessById(${child.pid})
      if ($child.HasExited) { throw 'The root exited before tree termination.' }
      $child.Kill($true)
    `;
    let result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', script], options);
    if (result.error?.code === 'ENOENT' || result.status === 125) {
      result = spawnSync(join(system, 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], options);
    }
    if (result.status === 0) return;
    child.kill('SIGKILL');
    // A surviving descendant can retain a pipe even after the direct child is reaped.
    for (const stream of child.stdio) stream?.destroy();
    const detail = result.error?.message || result.stderr?.trim() || `exit ${result.status}`;
    throw new Error(`Could not confirm that the Windows process tree stopped: ${detail}`);
  }

  if (!signalGroup(child.pid, signal)) {
    return;
  }
  const deadline = performance.now() + gracePeriod;
  while (performance.now() < deadline) {
    await wait(50);
    if (!signalGroup(child.pid, 0)) {
      return;
    }
  }
  signalGroup(child.pid, 'SIGKILL');
}

export function runManagedProcess(spec, args, { input, timeoutMs, onSpawn, abortSignal, ...options } = {}) {
  return new Promise((resolve, reject) => {
    if (abortSignal?.aborted) {
      resolve({ code: null, signal: null, stopped: 'interrupted' });
      return;
    }
    // POSIX cleanup requires an isolated process group.
    const detached = process.platform !== 'win32' || options.detached !== false;
    const child = spawn(spec.command, [...spec.args, ...args], { ...options, detached, windowsHide: true });
    let abnormalExit;
    let persistenceError;
    let stopped;
    let stopSignal;
    let stopping;

    function stop(reason, signal) {
      const exited = child.exitCode !== null || child.signalCode !== null;
      if (stopped || !child.pid) {
        return;
      }
      stopped = reason;
      stopSignal = signal;
      if (exited && process.platform === 'win32') {
        // Only inherited pipes can still be open here. A reused PID cannot identify the old tree.
        stopping = Promise.resolve('The Windows process root exited before cancellation. Its descendants could not be verified.');
        for (const stream of child.stdio) stream?.destroy();
      } else {
        stopping ??= stopTree(child, signal).catch((error) => error.message);
      }
    }

    const interrupt = () => stop('interrupted', 'SIGINT');
    const terminate = () => stop('interrupted', 'SIGTERM');
    const hangup = () => stop('interrupted', 'SIGHUP');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    process.on('SIGHUP', hangup);
    abortSignal?.addEventListener('abort', terminate, { once: true });
    let timer;
    if (Number.isFinite(timeoutMs)) {
      const deadline = performance.now() + timeoutMs;
      function schedule() {
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          stop('timeout', 'SIGTERM');
        } else {
          timer = setTimeout(schedule, Math.min(Math.ceil(remaining), 2_147_483_647));
        }
      }
      schedule();
    }
    child.once('error', (error) => { abnormalExit = error; });
    // A streaming consumer can write after the child has already closed stdin.
    child.stdin?.on('error', () => {});
    if (process.platform !== 'win32') {
      child.once('exit', () => {
        // A grandchild can keep the pipes open after the group leader dies.
        // Start cleanup at exit, before close waits for the remaining handles.
        stopping ??= stopTree(child, 'SIGTERM').catch((error) => error.message);
      });
    }
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      void finish(code, signal);
    });
    if (child.pid) {
      try {
        onSpawn?.(child.pid, child, () => stop('protocol', 'SIGTERM'));
      } catch (error) {
        persistenceError = error instanceof Error ? error : new Error(String(error));
        stop('spawn-callback-failed', 'SIGTERM');
      }
    }
    if (input !== undefined && !persistenceError) {
      child.stdin.end(input, 'utf8');
    }

    async function finish(code, signal) {
      const stopError = await stopping;
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      process.off('SIGHUP', hangup);
      abortSignal?.removeEventListener('abort', terminate);
      if (persistenceError) {
        reject(stopError ? new Error(`${persistenceError.message} ${stopError}`, { cause: persistenceError }) : persistenceError);
      } else if (abnormalExit && !stopped) {
        reject(abnormalExit);
      } else {
        resolve({ code, signal, stopped, stopSignal, ...(stopError && { stopError }) });
      }
    }
  });
}
