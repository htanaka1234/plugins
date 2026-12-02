const deadlineVariable = 'PSTACK_WATCH_PR_DEADLINE_MS';
const maximumTimer = 2_147_483_647;
const valued = new Set(['--owner', '--repo', '--pr', '--stack-prs', '--interval', '--sweep-interval', '--timeout', '--max-query-errors']);
export const deadlineExit = 124; // Private Bun-to-wrapper signal; the public timeout status remains 5.

export function watchTiming(argv) {
  let seconds = 0;
  let mode = 'single';
  let pretty = false;
  let help = false;
  const jsonArgs = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') {
      jsonArgs.push(...argv.slice(index));
      break;
    }
    const equal = arg.indexOf('=');
    const name = equal === -1 ? arg : arg.slice(0, equal);
    if (arg === '--pretty') {
      pretty = true;
      continue;
    }
    jsonArgs.push(arg);
    if (valued.has(name)) {
      const value = equal === -1 ? argv[++index] : arg.slice(equal + 1);
      if (equal === -1 && value !== undefined) {
        jsonArgs.push(value);
      }
      if (name === '--timeout') {
        seconds = Number(value);
      }
    } else if (arg === '--stack' || arg === '--queued-stack') {
      mode = arg.slice(2);
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    }
  }
  return { timeoutMs: !help && Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : 0, mode, pretty, jsonArgs };
}

export function watchNow() {
  return performance.timeOrigin + performance.now();
}

export function deadlineEnvironment(deadline) {
  return { [deadlineVariable]: Number.isFinite(deadline) ? String(deadline) : '' };
}

export function watchDeadline() {
  return Number(process.env[deadlineVariable]) || Infinity;
}

export class WatchDeadlineReached extends Error {}

export function remainingWatchTime(deadline = watchDeadline()) {
  const milliseconds = deadline - watchNow();
  if (milliseconds <= 0) {
    throw new WatchDeadlineReached('The watch-pr deadline expired.');
  }
  return milliseconds;
}

function atDeadline(deadline, callback) {
  let timer;
  function schedule() {
    const left = deadline - watchNow();
    if (left <= 0 && timer !== undefined) {
      callback();
    } else {
      timer = setTimeout(schedule, Math.min(Math.max(1, Math.ceil(left)), maximumTimer));
    }
  }
  schedule();
  return () => clearTimeout(timer);
}

export async function readBeforeWatchDeadline(read, deadline = watchDeadline()) {
  if (!Number.isFinite(remainingWatchTime(deadline))) {
    return read();
  }
  let cancel;
  try {
    const result = await Promise.race([
      read(),
      new Promise((_, reject) => {
        cancel = atDeadline(deadline, () => reject(new WatchDeadlineReached('The watch-pr deadline expired.')));
      }),
    ]);
    remainingWatchTime(deadline);
    return result;
  } finally {
    cancel?.();
  }
}
