import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { addWorktree, commitAt, listWorktrees, snapshotReview } from '../runtime/worktree.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scratchRoot = resolve(here, '../../../dist');

function fixture(t) {
  mkdirSync(scratchRoot, { recursive: true });
  const scratch = mkdtempSync(join(scratchRoot, 'pstack \u65e5\u672c\u8a9e '));
  t.after(() => {
    const target = relative(realpathSync(scratchRoot), realpathSync(scratch));
    assert.ok(target && !isAbsolute(target) && target !== '..' && !target.startsWith(`..${sep}`));
    rmSync(scratch, { recursive: true, force: true, maxRetries: 4 });
  });
  const repo = join(scratch, '\u4f5c\u696d \u5834\u6240');
  mkdirSync(repo);
  const git = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '--template=']);
  git(['config', 'user.email', 'portability-test@example.invalid']);
  git(['config', 'user.name', 'pstack portability test']);
  git(['config', 'commit.gpgsign', 'false']);
  git(['config', 'core.autocrlf', 'true']);
  writeFileSync(join(repo, '.gitattributes'), '*.txt text eol=crlf\n');
  const message = '\u65e5\u672c\u8a9e text.txt';
  writeFileSync(join(repo, message), 'top\r\nbase\r\nbottom\r\n');
  git(['add', '.']);
  git(['commit', '-m', 'fixture']);
  return { git, message, repo, scratch };
}

test('a worktree review preserves CRLF working bytes and the LF-normalized Git index', (t) => {
  const { git, message, repo, scratch } = fixture(t);
  const staged = 'top\r\nstaged\r\nbottom\r\n';
  const unstaged = 'top\r\nstaged\r\nunstaged\r\n';
  const worktree = join(scratch, '\u30ec\u30d3\u30e5\u30fc \u4f5c\u696d');
  writeFileSync(join(repo, message), staged);
  git(['add', '--', message]);
  writeFileSync(join(repo, message), unstaged);
  const head = commitAt(repo, 'HEAD');
  addWorktree(repo, worktree, head, join(scratch, 'empty hooks'));
  snapshotReview(repo, worktree, head, scratch);

  assert.equal(readFileSync(join(worktree, message), 'utf8'), unstaged);
  assert.equal(git(['show', `:${message}`], worktree), staged.replaceAll('\r\n', '\n'));
  assert.equal(git(['status', '--porcelain', '-z'], worktree), git(['status', '--porcelain', '-z']));
  assert.ok(listWorktrees(repo).some((entry) => entry.detached && realpathSync(entry.worktree) === realpathSync(worktree)));
});

test('doctor uses the requested Git root even inside a shell with Git overrides', (t) => {
  const { repo, scratch } = fixture(t);
  const other = join(scratch, 'ambient checkout');
  mkdirSync(join(other, '.codex'), { recursive: true });
  writeFileSync(join(other, '.codex', 'pstack.json'), 'invalid json');
  const output = spawnSync(process.execPath, [join(here, '../runtime/doctor.mjs'), '--cwd', repo,
    '--state-dir', join(scratch, 'managed state'), '--json'], {
    cwd: scratch, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: other, PSTACK_CODEX: join(scratch, 'missing exe') },
  });
  assert.equal(output.status, 1, output.stderr); // The source doctor and absent CLI do not satisfy all package checks.
  const { checks } = JSON.parse(output.stdout);
  const byId = Object.fromEntries(checks.map((check) => [check.id, check]));
  assert.equal(byId['git-worktree'].status, 'ready');
  assert.equal(byId['git-worktree'].detail, realpathSync(repo));
  assert.equal(byId['model-config'].status, 'ready');
  assert.equal(byId['state-directory'].status, 'ready');
});

test('the terminal probe rejects piped input and output', () => {
  const output = spawnSync(process.execPath, [join(here, '../runtime/tty-probe.mjs')], {
    input: 'not a terminal\n', encoding: 'utf8', windowsHide: true,
  });
  assert.equal(output.status, 1);
  assert.match(output.stderr, /^PTY_UNAVAILABLE:/);
  assert.equal(output.stdout, '');
});
