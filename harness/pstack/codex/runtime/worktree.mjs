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

export function addWorktree(repo, path, head, hooks) {
  mkdirSync(hooks);
  git(repo, ['-c', `core.hooksPath=${hooks}`, 'worktree', 'add', '--detach', path, head]);
  if (projectRoot(path) !== realpathSync(path)) {
    throw new Error('The new checkout does not resolve to its own Git worktree. Check the repository Git configuration.');
  }
}

function reviewChanges(repo) {
  const diff = ['diff', '--binary', '--full-index', '--unified=3', '--no-color', '--no-ext-diff', '--no-textconv',
    '--src-prefix=a/', '--dst-prefix=b/', '--ignore-submodules=none', '--submodule=short'];
  const staged = git(repo, [...diff, '--cached', 'HEAD', '--'], { encoding: 'buffer' });
  const unstaged = git(repo, [...diff, '--'], { encoding: 'buffer' });
  const untracked = git(repo, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  const intendedAdds = git(repo, ['diff', '--no-renames', '--name-only', '--diff-filter=A', '-z', '--'])
    .split('\0').filter(Boolean);
  return { staged, unstaged, untracked, intendedAdds };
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
  for (const [name, patch] of [['staged', before.staged], ['unstaged', before.unstaged]]) {
    if (!patch.length) {
      continue;
    }
    const patchPath = join(runDirectory, `${name}.patch`);
    writeFileSync(patchPath, patch, { mode: 0o600 });
    const index = name === 'staged' ? ['--index'] : [];
    git(worktree, ['apply', '--whitespace=nowarn', ...index, patchPath]);
  }
  const untracked = before.untracked.map((path) => {
    const destination = copyUntracked(repo, worktree, path);
    return { path, sha256: hashPath(destination) };
  });
  if (before.intendedAdds.length) {
    git(worktree, ['--literal-pathspecs', 'add', '--intent-to-add', '--pathspec-from-file=-', '--pathspec-file-nul'],
      { input: `${before.intendedAdds.join('\0')}\0` });
  }
  const after = reviewChanges(repo);
  if (commitAt(repo, 'HEAD') !== head || !before.staged.equals(after.staged)
      || !before.unstaged.equals(after.unstaged) || JSON.stringify(before.untracked) !== JSON.stringify(after.untracked)
      || JSON.stringify(before.intendedAdds) !== JSON.stringify(after.intendedAdds)
      || untracked.some(({ path, sha256 }) => hashPath(untrackedSource(repo, path)) !== sha256)) {
    throw new Error('The source worktree changed while creating its review snapshot. Run the review again.');
  }
  return {
    staged: before.staged.length ? createHash('sha256').update(before.staged).digest('hex') : null,
    unstaged: before.unstaged.length ? createHash('sha256').update(before.unstaged).digest('hex') : null,
    intendedAdds: before.intendedAdds,
    untracked,
  };
}

export function worktreeStatus(cwd) {
  return git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0').filter(Boolean);
}
