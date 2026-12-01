import { setTimeout as delay } from 'node:timers/promises';
import { main } from './watch-pr/cli.ts';
import { VerifiedGitHubReader } from './watch-pr-reader.mjs';

process.env.GH_PROMPT_DISABLED = '1';
process.exitCode = await main(process.argv.slice(2), {
  reader: new VerifiedGitHubReader(),
  clock: {
    now: () => performance.now() / 1_000,
    observedAt: () => new Date().toISOString(),
    sleep: (seconds) => delay(seconds * 1_000),
  },
  stdout: (value) => process.stdout.write(value),
  stderr: (value) => process.stderr.write(value),
});
