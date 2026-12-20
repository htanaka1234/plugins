import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { diagnoseImage } from '../runtime/agy-engine.mjs';

const context = new URL('../runtime/agy-guest/', import.meta.url);
const dockerfile = readFileSync(new URL('Dockerfile', context), 'utf8') + `
FROM guest
COPY --chmod=755 <<'EOF' /usr/local/bin/agy
#!/usr/bin/python3
import sys
from pathlib import Path

_, flag, action = sys.argv
assert flag == '--no-server'
assert Path('/home/tester/seed/auth').read_text() == 'dummy'
try:
    Path('/home/tester/seed/boot').read_bytes()
except PermissionError:
    print('boot denied')
else:
    sys.exit('Landlock allowed access outside the job')
if action == 'edit':
    file = Path('src/input')
    assert file.read_text() == 'before'
    file.write_text('after')
elif action == 'extra':
    Path('unapproved').touch()
EOF
`;

function docker(args, input, status = 0) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', timeout: 300_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, status, `${args.join(' ')}\n${result.stderr}`);
  return status ? result.stderr : result.stdout.trim();
}

test('guest boots, isolates a job and collects only approved edits', async (t) => {
  const image = 'pstack-guest-test:' + randomUUID();
  docker(['build', '-t', image, '-f', '-', fileURLToPath(context)], dockerfile);
  let id;
  t.after(() => {
    if (id) docker(['rm', '-f', id]);
    docker(['image', 'rm', image]);
  });
  const checks = [];
  await diagnoseImage({ engine: 'docker', run: args => docker(args) }, image, (name, status, detail) => {
    t.diagnostic(`${name}: ${detail}`);
    assert.equal(status, 'ready', detail);
    checks.push(name);
  });
  assert.deepEqual(checks, ['agy-docker-image', 'agy-docker-landlock']);
  id = docker(['run', '-d', '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--tmpfs=/home:rw,mode=1777,size=512m',
    '--tmpfs=/tmp:rw,mode=1777,size=256m', image]);
  const job = randomUUID().replaceAll('-', '');
  const guest = (args, input, status) => docker(['exec', '-i', id, '/opt/pstack/guest', ...args], input, status);
  assert.equal(guest(['ready']), 'empty');
  guest(['restore'], 'dummy');
  assert.equal(guest(['ready']), 'ready');
  docker(['exec', id, 'cat', '/home/tester/seed/boot']);
  assert.equal(guest(['run', job, '10', 'probe']), 'boot denied');

  const encode = value => Buffer.from(value).toString('base64');
  const manifest = JSON.stringify([['src/input', null, false]]);
  guest(['seed-work', job, '10'], JSON.stringify([['src/input', encode('before'), false]]));
  guest(['run', job, '10', 'edit']);
  assert.deepEqual(JSON.parse(guest(['collect-work', job, '10'], manifest)), [encode('after')]);
  guest(['run', job, '10', 'extra']);
  assert.match(guest(['collect-work', job, '10'], manifest, 1), /Invalid agy worker workspace/);
});
