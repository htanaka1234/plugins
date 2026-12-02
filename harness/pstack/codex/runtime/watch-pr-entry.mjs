import { setTimeout as delay } from 'node:timers/promises';
import { main } from './watch-pr/cli.ts';
import { renderPretty } from './watch-pr/render.ts';
import { deadlineExit, remainingWatchTime, WatchDeadlineReached, watchDeadline, watchTiming } from './watch-pr-deadline.mjs';
import { VerifiedGitHubReader } from './watch-pr-reader.mjs';

process.env.GH_PROMPT_DISABLED = '1';
const args = process.argv.slice(2);
const deadline = watchDeadline();
const bounded = Number.isFinite(deadline);
const { pretty, jsonArgs } = watchTiming(args);
try {
  process.exitCode = await main(bounded ? jsonArgs : args, {
    reader: new VerifiedGitHubReader(),
    clock: {
      now: () => performance.now() / 1_000,
      observedAt: () => new Date().toISOString(),
      async sleep(seconds) {
        await delay(Math.min(seconds * 1_000, remainingWatchTime(deadline), 2_147_483_647));
        remainingWatchTime(deadline);
      },
    },
    stdout(value) {
      if (!bounded) {
        process.stdout.write(value);
        return;
      }
      remainingWatchTime(deadline);
      if (!value.startsWith('{')) {
        process.stdout.write(value); // Commander help text.
        return;
      }
      const verdict = JSON.parse(value);
      if (pretty) {
        process.stdout.write(`${JSON.stringify({ verdict, text: renderPretty(verdict) })}\n`);
      } else {
        process.stdout.write(value);
      }
    },
    stderr: (value) => process.stderr.write(value),
  });
} catch (error) {
  if (!(error instanceof WatchDeadlineReached)) {
    throw error;
  }
  // The wrapper stops the whole process tree at the deadline. Leave Bun and gh
  // connected long enough for that cleanup, even if the bounded read rejected first.
  await delay(7_000);
  process.exitCode = deadlineExit;
}
