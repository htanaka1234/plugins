import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { runCommand } from './common.mjs';

const gitCommand = { command: 'git', args: [] };
let repoEnvironment;

export function gitEnvironment() {
  if (!repoEnvironment) {
    const local = runCommand(gitCommand, ['rev-parse', '--local-env-vars']);
    if (local.error || local.status !== 0) {
      throw new Error(`Cannot read Git's repository-local environment names. ${local.error?.message || local.stderr.trim()}`);
    }
    const localNames = new Set(local.stdout.trim().split(/\r?\n/));
    repoEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => {
      const name = key.toUpperCase();
      return !localNames.has(name) && !/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(name);
    }));
  }
  return repoEnvironment;
}

function git(cwd, args, options = {}) {
  const result = runCommand(gitCommand, args, {
    cwd,
    env: { ...gitEnvironment(), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    ...options,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.error?.message || result.stderr.toString().trim()}`);
  }
  return result.stdout;
}

export function projectRoot(cwd) {
  return realpathSync(git(cwd, ['rev-parse', '--show-toplevel']).replace(/\r?\n$/, ''));
}

export function commitAt(cwd, ref) {
  return git(cwd, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim();
}

export function listWorktrees(cwd) {
  const worktrees = [];
  let entry = {};
  for (const field of git(cwd, ['worktree', 'list', '--porcelain', '-z']).split('\0')) {
    if (!field) {
      if (entry.worktree) {
        worktrees.push(entry);
        entry = {};
      }
      continue;
    }
    const [key] = field.split(' ', 1);
    entry[key] = field.slice(key.length + 1) || true;
  }
  return worktrees;
}

function isInside(parent, path) {
  const remainder = relative(parent, path);
  return remainder === '' || (!isAbsolute(remainder) && remainder !== '..' && !remainder.startsWith(`..${sep}`));
}

export function resolveStateDirectory(repo, directory, protectedArea = 'target Git worktree') {
  // Also resolve an existing ancestor so a symlink cannot disguise a path inside the repository.
  let ancestor = directory;
  for (;;) {
    try {
      const physicalDirectory = join(realpathSync(ancestor), relative(ancestor, directory));
      if (isInside(repo, physicalDirectory)) {
        throw new Error(`The pstack state directory must be outside the ${protectedArea}.`);
      }
      return physicalDirectory;
    } catch (error) {
      if (error.code !== 'ENOENT' || ancestor === dirname(ancestor)) {
        throw error;
      }
      ancestor = dirname(ancestor);
    }
  }
}

export function prepareStateDirectory(repo, directory) {
  const physicalDirectory = resolveStateDirectory(repo, directory);
  mkdirSync(physicalDirectory, { recursive: true, mode: 0o700 });
  return realpathSync(physicalDirectory);
}

function gitWithoutHooks(cwd, hooks, args, options) {
  return git(cwd, ['-c', `core.hooksPath=${hooks}`, ...args], options);
}

export function addWorktree(repo, path, head, hooks) {
  mkdirSync(hooks);
  gitWithoutHooks(repo, hooks, ['worktree', 'add', '--detach', path, head]);
  if (projectRoot(path) !== realpathSync(path)) {
    throw new Error('The new checkout does not resolve to its own Git worktree. Check the repository Git configuration.');
  }
}

function reviewChanges(repo) {
  // A stat-only change can otherwise make git diff refresh the index and run hooks.
  const diff = ['-c', 'diff.autoRefreshIndex=false', 'diff'];
  const patch = [...diff, '--binary', '--full-index', '--unified=3', '--no-color', '--no-ext-diff', '--no-textconv',
    '--src-prefix=a/', '--dst-prefix=b/', '--ignore-submodules=none', '--submodule=short'];
  const staged = git(repo, [...patch, '--cached', 'HEAD', '--'], { encoding: 'buffer' });
  const unstaged = git(repo, [...patch, '--'], { encoding: 'buffer' });
  const untracked = git(repo, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  const intendedAdds = git(repo, [...diff, '--no-renames', '--name-only', '--diff-filter=A', '-z', '--'])
    .split('\0').filter(Boolean);
  return { staged, unstaged, untracked, intendedAdds };
}

function sameReviewChanges(left, right) {
  return left.staged.equals(right.staged) && left.unstaged.equals(right.unstaged)
    && JSON.stringify(left.untracked) === JSON.stringify(right.untracked)
    && JSON.stringify(left.intendedAdds) === JSON.stringify(right.intendedAdds);
}

function untrackedSource(repo, name) {
  const file = join(repo, name);
  if (!isInside(repo, file) || !isInside(repo, realpathSync(dirname(file)))) {
    throw new Error(`Untracked path resolves outside the source worktree: ${name}`);
  }
  return file;
}

function copyUntracked(repo, worktree, name) {
  const source = untrackedSource(repo, name);
  const destination = join(worktree, name);
  const info = lstatSync(source);
  // Git reports an embedded repository as one untracked directory entry.
  if (info.isDirectory()) return null;
  mkdirSync(dirname(destination), { recursive: true });
  if (info.isSymbolicLink()) {
    const target = readlinkSync(source);
    const type = process.platform === 'win32' && statSync(source, { throwIfNoEntry: false })?.isDirectory()
      ? 'dir' : 'file';
    symlinkSync(target, destination, type);
  } else if (info.isFile()) {
    copyFileSync(source, destination);
    if (process.platform !== 'win32') {
      chmodSync(destination, info.mode & 0o777);
    }
  } else {
    throw new Error(`Cannot snapshot untracked path ${name}. It is not a regular file or symbolic link.`);
  }
  return destination;
}

function hashPath(file) {
  const info = lstatSync(file);
  const digest = createHash('sha256');
  if (info.isSymbolicLink()) {
    digest.update('link\0').update(readlinkSync(file));
  } else if (info.isFile()) {
    // Executability matters on POSIX; group/other permission differences do not change Git's view.
    digest.update(info.mode & 0o100 ? 'exec\0' : 'file\0').update(readFileSync(file));
  } else {
    throw new Error(`Cannot fingerprint ${file}. It is not a regular file or symbolic link.`);
  }
  return digest.digest('hex');
}

export function snapshotReview(repo, worktree, head, runDirectory) {
  if (git(repo, ['ls-files', '--unmerged', '-z'])) {
    throw new Error('Resolve unmerged index entries before creating a review snapshot.');
  }
  const before = reviewChanges(repo);
  if ([before.staged, before.unstaged].some((patch) => /(?:^|\n)(?:index [^\n]* 160000|(?:new file mode|deleted file mode) 160000|[-+]Subproject commit )/.test(patch.toString()))) {
    throw new Error('The review diff contains changed submodules. Review the submodule worktrees separately.');
  }
  const hooks = join(runDirectory, 'disabled-hooks');
  mkdirSync(hooks, { recursive: true });
  for (const [name, patch] of [['staged', before.staged], ['unstaged', before.unstaged]]) {
    if (!patch.length) {
      continue;
    }
    const patchPath = join(runDirectory, `${name}.patch`);
    writeFileSync(patchPath, patch, { mode: 0o600 });
    const index = name === 'staged' ? ['--index'] : [];
    gitWithoutHooks(worktree, hooks, ['apply', '--whitespace=nowarn', ...index, patchPath]);
  }
  const untracked = [];
  const excludedUntracked = [];
  for (const path of before.untracked) {
    const destination = copyUntracked(repo, worktree, path);
    if (destination === null) {
      excludedUntracked.push(path);
    } else {
      untracked.push({ path, sha256: hashPath(destination) });
    }
  }
  if (before.intendedAdds.length) {
    gitWithoutHooks(worktree, hooks, ['--literal-pathspecs', 'add', '--intent-to-add', '--pathspec-from-file=-', '--pathspec-file-nul'],
      { input: `${before.intendedAdds.join('\0')}\0` });
  }
  if (commitAt(repo, 'HEAD') !== head || !sameReviewChanges(before, reviewChanges(repo))
      || untracked.some(({ path, sha256 }) => hashPath(untrackedSource(repo, path)) !== sha256)) {
    throw new Error('The source worktree changed while creating its review snapshot. Run the review again.');
  }
  const expected = { ...before, untracked: untracked.map(({ path }) => path) };
  if (commitAt(worktree, 'HEAD') !== head || !sameReviewChanges(expected, reviewChanges(worktree))
      || untracked.some(({ path, sha256 }) => hashPath(untrackedSource(worktree, path)) !== sha256)) {
    throw new Error('The review snapshot does not match the source worktree. Run the review again.');
  }
  return {
    staged: before.staged.length ? createHash('sha256').update(before.staged).digest('hex') : null,
    unstaged: before.unstaged.length ? createHash('sha256').update(before.unstaged).digest('hex') : null,
    intendedAdds: before.intendedAdds,
    untracked,
    excludedUntracked,
  };
}

export function worktreeStatus(cwd) {
  return git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0').filter(Boolean);
}
