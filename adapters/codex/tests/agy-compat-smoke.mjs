// Explicitly invoked on a trusted local image. Never open a registered profile.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { diagnoseImage, local } from '../runtime/agy-engine.mjs';
import { approvedGuestVersion, inspectImage } from '../runtime/agy-release.mjs';
import { checkGuestHelp } from './agy-compat-help.mjs';
import { checkGuestBehavior } from './agy-compat-behavior.mjs';

const [, , engine, image, expected] = process.argv;
if (process.argv.length !== 5 || !/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(image)
    || !/^\d+\.\d+\.\d+$/.test(expected)) {
  throw Error('Usage: node tests/agy-compat-smoke.mjs docker|podman LOCAL_IMAGE EXPECTED_VERSION');
}
const cli = await local(engine);
const { Id } = await inspectImage(cli, image);
await diagnoseImage(cli, Id, (name, status, detail) => {
  assert.equal(status, 'ready', detail);
  console.log(name, detail);
});
const id = await cli.run(['run', '-d', '--pull=never', '--network=none', '--ipc=private',
  '--read-only', ...(engine === 'podman' ? ['--read-only-tmpfs=false'] : []),
  '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=10001:10001',
  '--pids-limit=512', '--memory=4g', '--tmpfs=/home:rw,mode=1777,size=512m',
  '--tmpfs=/tmp:rw,mode=1777,size=256m', Id]);
assert.match(id, /^[a-f0-9]{64}$/);
try {
  const guest = (args, input) => cli.run(['exec', '-i', id, '/opt/pstack/guest', ...args], input);
  assert.equal(await guest(['ready']), 'empty');
  assert.equal(await guest(['exec-policy']), 'exec-once-v1');
  const help = await cli.run(['exec', id, '/bin/sh', '-c', 'exec /usr/local/bin/agy --no-server --help 2>&1']);
  checkGuestHelp(help);
  await checkGuestBehavior(cli, id);
  await guest(['restore'], 'dummy');
  assert.equal(await guest(['ready', 'jobs-v1']), 'ready jobs-v1');
  assert.equal(await guest(['worker-limits']), 'medium-v1');
  const job = randomBytes(16).toString('hex');
  const owner = process.pid + '.' + randomBytes(32).toString('hex');
  const version = await guest(['open', job, owner, 'run', '10', '--version']);
  assert.equal(version, expected);
  await guest(['retire', job, owner]);
  assert.deepEqual(JSON.parse(await guest(['jobs'])), []);
  console.log(engine, Id, version, 'offline checks passed');
} finally {
  await cli.run(['rm', '-f', id]);
}
// Distinguish a compatible candidate awaiting review from a failed check.
if (expected !== approvedGuestVersion) {
  console.error('Guest version requires manual review');
  process.exitCode = 2;
} else {
  console.log('Guest version approved');
}
