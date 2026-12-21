import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkGuestHelp } from './agy-compat-help.mjs';
import { checkOfflineResult } from './agy-compat-behavior.mjs';

test('guest compatibility rejects unexpected activity before authentication', () => {
  const usage = { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 };
  const record = changes => ({ code: 1, stderr: '', stdout: JSON.stringify({ event: 'result', result: {
    status: 'ERROR', finished_reason: 'error', error: 'authentication failed or timed out',
    conversation_id: '', response: '', num_turns: 0, usage, ...changes,
  } }) + '\n' });
  const valid = record();
  checkOfflineResult(valid, false);
  for (const change of [{ num_turns: 1 }, { conversation_id: 'new' }, { status: 'SUCCESS' },
    { response: 'unexpected' }, { usage: { ...usage, input_tokens: 1 } }, { usage: {} }]) {
    assert.throws(() => checkOfflineResult(record(change), false), /Expected/);
  }
  assert.throws(() => checkOfflineResult({ ...valid, code: 0 }, false), /exit/);
  assert.throws(() => checkOfflineResult({ ...valid, stdout: valid.stdout.repeat(2) }, false), /one stream/);
  assert.throws(() => checkOfflineResult({ ...valid, stdout: 'private diagnostic\n' }, false),
    { message: 'Expected one stream-json result line' });
  assert.throws(() => checkOfflineResult(valid, true), /settings/);
  checkOfflineResult({ code: 1, stdout: '', stderr: 'Error: --settings must be a JSON object' }, true);
});

test('guest compatibility requires unambiguous choices for each CLI option', () => {
  const help = [
    '--no-server', '--print', '--agent', '--disable-slash-commands', '--settings', '--model',
    '--input-format Input (text, stream-json). Requires --output-format stream-json',
    '--output-format Output (text, json, stream-json) (default text)',
    '--mode Mode (accept-edits, auto, plan)',
  ].join('\n');
  checkGuestHelp(help);
  assert.throws(() => checkGuestHelp(help.replace('text, stream-json', 'text')), /--input-format/);
  assert.throws(() => checkGuestHelp(help.replace('json, stream-json', 'json, stream-json-v2')), /--output-format/);
  assert.throws(() => checkGuestHelp(help.replace('plan)', 'no-plan)')), /--mode/);
  assert.throws(() => checkGuestHelp(help + '\n--settings Deprecated'), /--settings/);
  assert.throws(() => checkGuestHelp(help.replace('--print', '--print-timeout')), /--print/);
});

const image = process.env.PSTACK_TEST_AGY_IMAGE;
const engine = process.env.PSTACK_TEST_AGY_ENGINE ?? 'podman';
const isolation = ['--rm', '--pull=never', '--network=none', '--read-only',
  ...(engine === 'podman' ? ['--read-only-tmpfs=false'] : []),
  '--cap-drop=ALL', '--security-opt=no-new-privileges', '--tmpfs=/home:rw,mode=1777,size=512m',
  '--tmpfs=/tmp:rw,mode=1777,size=256m'];

const realImage = process.env.PSTACK_TEST_AGY_REAL_IMAGE;
const faultImage = process.env.PSTACK_TEST_AGY_FAULT_IMAGE;
test('offline guest denies subsequent program launches but allows scoped edits', { skip: !faultImage }, t => {
  assert.ok(['docker', 'podman'].includes(engine));
  const cli = (args, input) => execFileSync(engine, args, { input, encoding: 'utf8', timeout: 60000 }).trim();
  const id = cli(['run', '-d', ...isolation, '--pids-limit=512', faultImage]);
  assert.match(id, /^[a-f0-9]{64}$/);
  t.after(() => cli(['rm', '-f', id]));
  const check = readFileSync(new URL('./fixtures/agy-command/control.py', import.meta.url));
  t.diagnostic(cli(['exec', '-i', id, 'python3', '-I', '-'], check));
});

test('offline real CLI keeps its marker through triple supervisor loss', { skip: !realImage }, t => {
  assert.ok(['docker', 'podman'].includes(engine));
  const cli = (args, input) => execFileSync(engine, args, {
    input, encoding: 'utf8', timeout: 60000, windowsHide: true,
  }).trim();
  const id = cli(['run', '-d', ...isolation, '--pids-limit=512', realImage]);
  assert.match(id, /^[a-f0-9]{64}$/);
  t.after(() => cli(['rm', '-f', id]));
  const probe = readFileSync(new URL('./fixtures/agy-real-fd.py', import.meta.url));
  t.diagnostic(engine + ' ' + cli(['exec', '-i', id, 'python3', '-I', '-'], probe));
});

test('offline guest starts agy under Landlock and round-trips scoped files', { skip: !image }, t => {
  assert.ok(['docker', 'podman'].includes(engine));
  const output = execFileSync(engine, ['run', ...isolation, '--entrypoint=/bin/sh', image, '-ec', `
    guest=/opt/pstack/guest
    job=0123456789abcdef0123456789abcdef
    $guest boot &
    echo fixture | $guest restore
    $guest run $job 15 --version
    echo '[["src/a","YQ==",false],["b",null,false],["c","Yw==",true]]' | $guest seed-work $job 15
    $guest run $job 15 --version >/dev/null
    cd "$HOME/jobs/$job/work"
    test "$(cat src/a)" = a
    test "$(stat -c %a c)" = 700
    test ! -e .git
    printf edit > src/a
    printf new > b
    unlink c
    collect() {
      echo '[["src/a",null,false],["b",null,false],["c",null,true]]' | $guest collect-work $job 15
    }
    collect
    touch extra
    if collect 2>/dev/null; then exit 2; fi
    unlink extra
    unlink b
    ln -s "$HOME/seed/auth" b
    if collect 2>/dev/null; then exit 3; fi
    cd /tmp
    $guest clean $job
    test ! -e "$HOME/jobs/$job"
  `], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  const [version, edits] = output.trim().split('\n');
  assert.match(version, /^\d+\.\d+\.\d+$/);
  t.diagnostic('agy --version under Landlock: ' + version);
  assert.deepEqual(JSON.parse(edits), ['ZWRpdA==', 'bmV3', null]);
});

test('offline guest preserves a workspace on ownership mismatch or lost supervision', { skip: !image }, () => {
  assert.ok(['docker', 'podman'].includes(engine));
  execFileSync(engine, ['run', ...isolation, '--entrypoint=/bin/sh', image, '-ec', `
    guest=/opt/pstack/guest
    job=123456789abcdef0123456789abcdef0
    owner=123.$(printf '%064d' 0)
    $guest boot &
    echo fixture | $guest restore
    $guest open "$job" "$owner" run 15 --version
    if $guest retire "$job" "456.$(printf '%064d' 0)" 2>/dev/null; then exit 2; fi
    if $guest clean "$job" 2>/dev/null; then exit 3; fi
    test ! -e "$HOME/leases/$job/cancel"
    $guest execute "$job" "$owner" run 15 --version
    # A stale listing cannot authorize deletion of a replacement directory.
    $guest jobs
    mv "$HOME/jobs/$job" "$HOME/jobs/saved"
    mkdir "$HOME/jobs/$job"
    touch "$HOME/jobs/$job/unrelated"
    if $guest retire "$job" "$owner" 2>/dev/null; then exit 6; fi
    test -f "$HOME/jobs/$job/unrelated"
    test -d "$HOME/jobs/saved/work"
    mv "$HOME/jobs/$job" "$HOME/jobs/replacement"
    mv "$HOME/jobs/saved" "$HOME/jobs/$job"
    # A legacy busy record has no kernel lifetime proof.
    touch "$HOME/leases/$job/busy"
    if $guest retire "$job" "$owner" 2>/dev/null; then exit 4; fi
    test -d "$HOME/jobs/$job/work"
    test -f "$HOME/leases/$job/busy"
    if $guest execute "$job" "$owner" run 15 --version 2>/dev/null; then exit 5; fi
  `], { timeout: 30000, windowsHide: true });
});

test('offline medium transfer pins the policy and rejects over-limit edits', { skip: !image }, t => {
  assert.ok(['docker', 'podman'].includes(engine));
  const cli = (args, input) => execFileSync(engine, args, { input, encoding: 'utf8', timeout: 30000,
    windowsHide: true, maxBuffer: 2 ** 21, stdio: 'pipe' }).trim();
  const id = cli(['run', '-d', ...isolation, image]);
  assert.match(id, /^[0-9a-f]{64}$/);
  t.after(() => cli(['stop', '-t', '1', id]));
  const guest = (args, input) => cli(['exec', '-i', id, '/opt/pstack/guest', ...args], input);
  assert.equal(guest(['worker-limits']), 'medium-v1');
  guest(['restore'], 'fixture');
  const job = randomUUID().replaceAll('-', '');
  const call = (op, rows) => guest([op, job, '15'], JSON.stringify(rows));
  const chunk = Buffer.alloc(256 * 1024, 97).toString('base64');
  const rows = Array.from({ length: 128 }, (_, i) => ['src/資料' + i, i < 4 ? chunk : null, false]);
  const manifest = rows.map(([path]) => [path, null, false]);
  const invalid = /Invalid agy worker workspace/;
  guest(['run', job, '15', '--version']);
  // The guest reads at most MAX_PACKET + 1. Sending more can race a closed
  // stdin pipe and mask the actual rejection with a host-side EPIPE.
  const oversized = JSON.stringify([['a', null, false]]).padEnd(2 ** 20 + 1);
  assert.throws(() => guest(['seed-work', job, '15'], oversized), invalid);
  assert.throws(() => call('seed-work', manifest.slice(0, 65)), invalid);
  assert.throws(() => call('seed-work', rows.slice(0, 1)), invalid);
  assert.throws(() => call('seed-work-medium-v1', [...manifest, ['extra', null, false]]), invalid);
  assert.throws(() => call('seed-work-medium-v1', [['a', Buffer.alloc(262145).toString('base64'), false]]), invalid);
  assert.throws(() => call('seed-work-medium-v1', [...rows.slice(0, 4), ['b', 'YQ==', false]]), invalid);
  const seed = ['seed-work-medium-v1', job, '15'];
  const json = JSON.stringify(rows);
  const packet = json + ' '.repeat(2 ** 21 - Buffer.byteLength(json));
  assert.throws(() => guest(seed, packet + ' '), invalid);
  guest(seed, packet);
  guest(['run', job, '15', '--version']);
  const edit = script => cli(['exec', '-w', '/home/tester/jobs/' + job + '/work', id, 'sh', '-ec', script]);
  edit('printf b >> src/資料0');
  assert.throws(() => call('collect-work-medium-v1', manifest), invalid);
  edit('truncate -s 262144 src/資料0 && printf b > src/資料4');
  assert.throws(() => call('collect-work-medium-v1', manifest), invalid);
  edit('truncate -s 262143 src/資料0');
  const files = JSON.parse(call('collect-work-medium-v1', manifest));
  assert.equal(files.length, 128);
  assert.equal(files[1], chunk);
  assert.equal(files[4], 'Yg==');
  assert.equal(files.reduce((n, s) => n + (s ? Buffer.from(s, 'base64').length : 0), 0), 2 ** 20);
  guest(['clean', job]);
  guest(['run', job, '15', '--version']);
  call('seed-work-medium-v1', manifest.slice(0, 1));
  assert.throws(() => call('collect-work', manifest.slice(0, 1)), invalid);
  guest(['clean', job]);
  // The live pricing comparison must see both extra and missing final LFs.
  guest(['run', job, '15', '--version']);
  const pricing = 'export const minimum = 250;\n' +
    'export const charge = (rate, kg) => Math.max(minimum, Math.ceil(rate * kg));';
  const variants = ['', '\n', '\n\n', '\r\n'].map((end, i) => [
    'region' + i + '/pricing.mjs', Buffer.from(pricing + end).toString('base64'), false,
  ]);
  call('seed-work-medium-v1', variants);
  const collected = call('collect-work-medium-v1', variants.map(([path]) => [path, null, false]));
  assert.deepEqual(JSON.parse(collected), variants.map(([, content]) => content));
  guest(['clean', job]);
});
