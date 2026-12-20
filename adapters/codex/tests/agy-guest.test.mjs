import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

const image = process.env.PSTACK_TEST_AGY_IMAGE;
test('offline guest starts agy under Landlock and round-trips scoped files', { skip: !image }, t => {
  const engine = process.env.PSTACK_TEST_AGY_ENGINE ?? 'podman';
  assert.ok(['docker', 'podman'].includes(engine));
  const output = execFileSync(engine, ['run', '--rm', '--pull=never', '--network=none', '--read-only',
    ...(engine === 'podman' ? ['--read-only-tmpfs=false'] : []),
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--tmpfs=/home:rw,mode=1777,size=512m',
    '--tmpfs=/tmp:rw,mode=1777,size=256m', '--entrypoint=/bin/sh', image, '-ec', `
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
