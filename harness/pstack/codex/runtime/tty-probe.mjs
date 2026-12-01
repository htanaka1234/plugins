import { createInterface } from 'node:readline';

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('PTY_UNAVAILABLE: attach both stdin and stdout to the terminal.');
  process.exitCode = 1;
} else {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let readLine = false;
  terminal.once('close', () => {
    if (!readLine) process.exit(1);
  });
  terminal.question('PTY_READY: type a test line and press Enter: ', (line) => {
    readLine = true;
    terminal.close();
    process.stdout.write(`PTY_INPUT ${JSON.stringify(line)}\n`, () => process.exit(0));
  });
}
