// Run from a trusted local Docker image. No registered profile or external prompt.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { local } from '../runtime/agy-engine.mjs';
import { approvedGuestVersion, inspectImage } from '../runtime/agy-release.mjs';

const [, , image, version] = process.argv;
if (process.argv.length !== 4 || !/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(image)
    || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw Error('Usage: node agy-offline-suite.mjs LOCAL_DOCKER_IMAGE EXPECTED_VERSION');
}
const cwd = fileURLToPath(new URL('.', import.meta.url));
const docker = await local('docker');
const podman = await local('podman');
await podman.run(['ps', '-q']);
const source = await inspectImage(docker, image);
const base = 'localhost/pstack-agy:check-' + randomUUID();
const fault = base + '-fault';

function transferProcess(cli, args, stdio) {
  const child = spawn(cli.command, [...cli.args, ...args], {
    env: cli.env, stdio, windowsHide: true, timeout: 180000,
  });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(Error(cli.engine + ' image transfer failed')));
  });
  return { child, done };
}

function check(cli, args, env, expectedStatus = 0) {
  const result = spawnSync(process.execPath, args, { cwd, env, windowsHide: true, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== expectedStatus) {
    console.error(cli.engine, args[0], 'failed');
    process.exitCode = 1;
    return false;
  }
  return true;
}

const unapproved = version !== approvedGuestVersion;
try {
  await docker.run(['tag', source.Id, base]);
  await docker.run(['build', '--network=none', '--pull=false', '--build-arg', 'BASE=' + base,
    '-t', fault, fileURLToPath(new URL('fixtures/agy-faults/', import.meta.url))], undefined, 180000);
  for (const tag of [base, fault]) {
    const save = transferProcess(docker, ['save', tag], ['ignore', 'pipe', 'inherit']);
    const load = transferProcess(podman, ['load'], ['pipe', 'inherit', 'inherit']);
    const results = await Promise.allSettled([save.done, load.done, pipeline(save.child.stdout, load.child.stdin)]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  for (const cli of [docker, podman]) {
    const real = (await inspectImage(cli, base)).Id;
    const peer = (await inspectImage(cli, fault)).Id;
    const env = { ...cli.env, PSTACK_TEST_AGY_ENGINE: cli.engine, PSTACK_TEST_AGY_IMAGE: real,
      PSTACK_TEST_AGY_REAL_IMAGE: real, PSTACK_TEST_AGY_FAULT_IMAGE: peer };
    if (cli.engine === 'docker') env.DOCKER_CONTEXT = cli.args[1];
    else if (cli.args[0] === '--connection') env.CONTAINER_CONNECTION = cli.args[1];
    console.log(cli.engine, 'compatibility smoke');
    const smoke = check(cli, ['agy-compat-smoke.mjs', cli.engine, real, version], env, unapproved ? 2 : 0);
    process.send?.({ engine: cli.engine, image: real, smoke });
    console.log(cli.engine, 'offline recovery and isolation');
    const offline = check(cli, ['--test', '--test-concurrency=1', '--test-reporter=./agy-offline-reporter.mjs',
      '--test-name-pattern=^offline ', 'agy-guest.test.mjs', 'agent-providers.test.mjs'], env);
    process.send?.({ engine: cli.engine, offline });
  }
} finally {
  for (const cli of [podman, docker]) {
    for (const tag of [fault, base]) {
      try {
        await cli.run(['image', 'rm', tag]);
      } catch {
        console.error(cli.engine, 'could not remove temporary tag', tag);
        process.exitCode = 1;
      }
    }
  }
}
if (unapproved && !process.exitCode) process.exitCode = 2;
