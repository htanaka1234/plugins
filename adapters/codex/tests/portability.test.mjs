import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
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

function configureIndexHook(git, scratch, commands) {
  const hooks = join(scratch, 'configured hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'post-index-change'), `#!/bin/sh\n${commands}\n`, { mode: 0o755 });
  git(['config', 'core.hooksPath', hooks]);
  return hooks;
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

test('a review snapshot preserves LF edits to a file configured for CRLF checkout', (t) => {
  const { git, message, repo, scratch } = fixture(t);
  const worktree = join(scratch, 'review worktree');
  const contents = 'top\nedited\nbottom\n';
  writeFileSync(join(repo, message), contents);
  const head = commitAt(repo, 'HEAD');
  addWorktree(repo, worktree, head, join(scratch, 'disabled-hooks'));

  snapshotReview(repo, worktree, head, scratch);

  assert.equal(readFileSync(join(worktree, message), 'utf8'), contents);
  assert.equal(git(['ls-files', '--stage', '-z'], worktree), git(['ls-files', '--stage', '-z']));
});

test('a review snapshot preserves executability on edited files when Git ignores mode changes',
  { skip: process.platform === 'win32' }, (t) => {
    const { git, message, repo, scratch } = fixture(t);
    const worktree = join(scratch, 'review worktree');
    const source = join(repo, message);
    const contents = 'top\r\nedited\r\nbottom\r\n';
    git(['config', 'core.filemode', 'false']);
    writeFileSync(source, contents);
    chmodSync(source, 0o755);
    const head = commitAt(repo, 'HEAD');
    addWorktree(repo, worktree, head, join(scratch, 'disabled-hooks'));

    snapshotReview(repo, worktree, head, scratch);

    const destination = join(worktree, message);
    assert.equal(readFileSync(destination, 'utf8'), contents);
    assert.equal(statSync(destination).mode & 0o100, 0o100);
    assert.equal(git(['ls-files', '--stage', '-z'], worktree), git(['ls-files', '--stage', '-z']));
  });

for (const kind of ['staged', 'intent-to-add']) {
  test(`a review snapshot suppresses post-index-change hooks while copying ${kind} changes`, (t) => {
    const { git, message, repo, scratch } = fixture(t);
    const file = kind === 'staged' ? message : 'new review file.txt';
    const contents = 'review contents\r\n';
    const marker = 'hook-ran';
    const worktree = join(scratch, 'review worktree');
    writeFileSync(join(repo, file), contents);
    git(['add', ...(kind === 'intent-to-add' ? ['--intent-to-add'] : []), '--', file]);
    const hooks = configureIndexHook(git, scratch, `printf 'hook generated\\n' > '${file}'\nprintf 'called\\n' > '${marker}'`);
    const head = commitAt(repo, 'HEAD');
    addWorktree(repo, worktree, head, join(scratch, 'disabled-hooks'));
    snapshotReview(repo, worktree, head, scratch);

    assert.equal(existsSync(join(worktree, marker)), false);
    assert.equal(existsSync(join(repo, marker)), false);
    assert.equal(readFileSync(join(worktree, file), 'utf8'), contents);
    assert.equal(readFileSync(join(repo, file), 'utf8'), contents);
    assert.equal(git(['status', '--porcelain', '-z'], worktree), git(['status', '--porcelain', '-z']));
    assert.equal(git(['config', 'core.hooksPath']).trim(), hooks);
  });
}

test('a review snapshot ignores a source-only timestamp change alongside a real edit', (t) => {
  const { git, message, repo, scratch } = fixture(t);
  const edited = 'edited.txt';
  const contents = 'actual change\r\n';
  const worktree = join(scratch, 'review worktree');
  writeFileSync(join(repo, edited), 'base\r\n');
  git(['add', '--', edited]);
  git(['commit', '-m', 'second tracked file']);
  const head = commitAt(repo, 'HEAD');
  configureIndexHook(git, scratch, "printf 'called\\n' > hook-ran");
  addWorktree(repo, worktree, head, join(scratch, 'disabled-hooks'));
  const touched = new Date('2000-01-01T00:00:00Z');
  utimesSync(join(repo, message), touched, touched);
  writeFileSync(join(repo, edited), contents);
  const indexes = [repo, worktree].map((cwd) =>
    git(['rev-parse', '--path-format=absolute', '--git-path', 'index'], cwd).trim());
  const indexContents = indexes.map((path) => readFileSync(path));

  snapshotReview(repo, worktree, head, scratch);

  assert.equal(readFileSync(join(worktree, edited), 'utf8'), contents);
  assert.deepEqual(readFileSync(join(worktree, message)), readFileSync(join(repo, message)));
  assert.equal(existsSync(join(repo, 'hook-ran')), false);
  assert.equal(existsSync(join(worktree, 'hook-ran')), false);
  assert.deepEqual(indexes.map((path) => readFileSync(path)), indexContents);
});

test('a review snapshot compares file state across branch-specific diff settings', (t) => {
  const { git, message, repo, scratch } = fixture(t);
  const worktree = join(scratch, 'review worktree');
  const renamed = 'renamed review file.txt';
  const edited = 'sections.txt';
  const removed = 'removed.txt';
  const attributes = join(repo, '.gitattributes');
  const lines = ['SECTION Alpha', ...Array.from({ length: 10 }, (_, index) => `ordinary line ${index}`)];
  writeFileSync(attributes, `${readFileSync(attributes, 'utf8')}${edited} diff=reviewstyle\n`);
  writeFileSync(join(repo, edited), `${lines.join('\r\n')}\r\n`);
  writeFileSync(join(repo, removed), 'tracked entry\r\n');
  git(['add', '--', '.gitattributes', edited, removed]);
  git(['commit', '-m', 'review fixture diff driver']);
  git(['switch', '-c', 'pstack-review-source']);
  git(['config', '--local', 'diff.renames', 'true']);
  const branchConfig = join(repo, '.git', 'review-diff.conf');
  git(['config', '--file', branchConfig, 'diff.renames', 'false']);
  git(['config', '--file', branchConfig, 'diff.reviewstyle.xfuncname', '^SECTION .*$']);
  git(['config', '--local', 'includeIf.onbranch:pstack-review-source.path', 'review-diff.conf']);
  git(['mv', '--', message, renamed]);
  lines[9] = 'edited line';
  const editedContents = `${lines.join('\r\n')}\r\n`;
  writeFileSync(join(repo, edited), editedContents);
  unlinkSync(join(repo, removed));
  mkdirSync(join(repo, removed));
  writeFileSync(join(repo, removed, 'untracked.txt'), 'replacement directory\n');
  const head = commitAt(repo, 'HEAD');
  const stagedStatus = ['diff', '--cached', '--name-status', '-z'];
  assert.match(git(stagedStatus), /A\0renamed review file\.txt\0D\0/);
  assert.match(git(['diff', '--', edited]), /@@ SECTION Alpha/);
  addWorktree(repo, worktree, head, join(scratch, 'disabled-hooks'));

  snapshotReview(repo, worktree, head, scratch);

  assert.match(git(stagedStatus, worktree), /^R100\0/);
  assert.doesNotMatch(git(['diff', '--', edited], worktree), /@@ SECTION Alpha/);
  assert.equal(git(['ls-files', '--stage', '-z'], worktree), git(['ls-files', '--stage', '-z']));
  assert.equal(readFileSync(join(worktree, renamed), 'utf8'), readFileSync(join(repo, renamed), 'utf8'));
  assert.equal(readFileSync(join(worktree, edited), 'utf8'), editedContents);
  assert.equal(readFileSync(join(worktree, removed, 'untracked.txt'), 'utf8'), 'replacement directory\n');
});

test('a divergent destination cannot be accepted as a review snapshot', (t) => {
  const { git, message, repo, scratch } = fixture(t);
  const worktree = join(scratch, 'review worktree');
  const head = commitAt(repo, 'HEAD');
  addWorktree(repo, worktree, head, join(scratch, 'disabled-hooks'));
  writeFileSync(join(worktree, message), 'unexpected worktree edit\r\n');

  assert.throws(() => snapshotReview(repo, worktree, head, scratch), /does not match the source worktree/);
  assert.equal(git(['status', '--porcelain', '-z']), '');
});

test('a review snapshot rejects a divergent edit outside the patch context of the same file', (t) => {
  const { git, message, repo, scratch } = fixture(t);
  const worktree = join(scratch, 'review worktree');
  const source = join(repo, message);
  const destination = join(worktree, message);
  const base = 'first\r\ncontext 1\r\ncontext 2\r\ncontext 3\r\nlast\r\n';
  writeFileSync(source, base);
  git(['add', '--', message]);
  git(['commit', '-m', 'fixture with context']);
  const head = commitAt(repo, 'HEAD');
  addWorktree(repo, worktree, head, join(scratch, 'disabled-hooks'));
  const edited = base.replace('first', 'source edit');
  writeFileSync(source, edited);
  const extra = 'destination edit\r\n';
  writeFileSync(destination, base + extra);

  assert.throws(() => snapshotReview(repo, worktree, head, scratch), /does not match the source worktree/);
  assert.equal(readFileSync(destination, 'utf8'), edited + extra);
  assert.equal(readFileSync(source, 'utf8'), edited);
});

test('a review snapshot records and excludes embedded repositories while copying ordinary untracked files', (t) => {
  const { git, repo, scratch } = fixture(t);
  const nested = join(repo, 'independent repository');
  const worktree = join(scratch, 'review worktree');
  mkdirSync(nested);
  git(['init', '--template='], nested);
  writeFileSync(join(nested, 'local.txt'), 'separate work\n');
  writeFileSync(join(repo, 'review.txt'), 'include this change\n');
  assert.ok(git(['ls-files', '--others', '--exclude-standard', '-z']).includes('independent repository/\0'));
  const head = commitAt(repo, 'HEAD');
  addWorktree(repo, worktree, head, join(scratch, 'disabled-hooks'));

  const snapshot = snapshotReview(repo, worktree, head, scratch);

  assert.deepEqual(snapshot.excludedUntracked, ['independent repository/']);
  assert.deepEqual(snapshot.untracked.map(({ path }) => path), ['review.txt']);
  assert.equal(existsSync(join(worktree, 'independent repository')), false);
  assert.equal(readFileSync(join(worktree, 'review.txt'), 'utf8'), 'include this change\n');
  assert.equal(readFileSync(join(nested, 'local.txt'), 'utf8'), 'separate work\n');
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

test('the terminal probe reads a Japanese line through a native Windows pseudoconsole',
  { skip: process.platform !== 'win32' }, async () => {
    const probe = join(here, '../runtime/tty-probe.mjs');
    const text = '日本語確認';
    const output = await new Promise((resolveOutput, reject) => {
      const child = execFile('conhost.exe', ['--headless', '--width', '80', '--height', '24', process.execPath, probe],
        { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
        (error, stdout) => error ? reject(error) : resolveOutput(stdout));
      let received = '';
      const enterText = (chunk) => {
        received += chunk;
        if (received.includes('PTY_READY:')) {
          child.stdout.off('data', enterText);
          child.stdin.write(text + '\r');
        }
      };
      child.stdout.setEncoding('utf8').on('data', enterText);
    });
    assert.ok(output.includes(`PTY_INPUT ${JSON.stringify(text)}`));
  });
