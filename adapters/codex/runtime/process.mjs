import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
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
    const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    try {
      await exec(taskkill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: windowsStopTimeout });
      return;
    } catch (error) {
      child.kill('SIGKILL');
      const detail = error.killed ? `taskkill did not finish within ${windowsStopTimeout / 1_000} seconds.`
        : error.stderr?.trim() || error.message;
      throw new Error(`Could not confirm that the Windows process tree stopped: ${detail}`);
    }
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

export function runManagedProcess(spec, args, { input, timeoutMs, onSpawn, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, [...spec.args, ...args], { ...options, detached: true, windowsHide: true });
    let abnormalExit;
    let persistenceError;
    let stopped;
    let stopSignal;
    let stopping;

    function stop(reason, signal) {
      if (stopped || !child.pid || child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      stopped = reason;
      stopSignal = signal;
      stopping = stopTree(child, signal).catch((error) => error.message);
    }

    const interrupt = () => stop('interrupted', 'SIGINT');
    const terminate = () => stop('interrupted', 'SIGTERM');
    const hangup = () => stop('interrupted', 'SIGHUP');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    process.on('SIGHUP', hangup);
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
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      void finish(code, signal);
    });
    if (child.pid) {
      try {
        onSpawn?.(child.pid, child);
      } catch (error) {
        persistenceError = error instanceof Error ? error : new Error(String(error));
        stop('spawn-callback-failed', 'SIGTERM');
      }
    }
    if (input !== undefined && !persistenceError) {
      // The command can reject its arguments and exit before consuming stdin.
      child.stdin.on('error', () => {});
      child.stdin.end(input, 'utf8');
    }

    async function finish(code, signal) {
      const stopError = await stopping;
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      process.off('SIGHUP', hangup);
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
