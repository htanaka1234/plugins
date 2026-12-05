import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync,
  renameSync, rmSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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

export function git(cwd, args, options = {}) {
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

export function removeRunWorktree(repo, path, head, { dryRun = false } = {}) {
  const entry = listWorktrees(repo).slice(1).find(({ worktree }) => relative(path, worktree) === '');
  if (!entry && !lstatSync(path, { throwIfNoEntry: false })) return;
  if (!entry?.detached || entry.locked || !head || entry.HEAD !== head) {
    throw new Error('The checkout is not an unlocked detached worktree at its original commit.');
  }
  if (relative(path, realpathSync(path)) || relative(path, projectRoot(path))) {
    throw new Error('The checkout does not resolve to the recorded worktree.');
  }
  const hooks = join(dirname(path), 'disabled-hooks');
  const status = gitWithoutHooks(path, hooks, ['status', '--porcelain=v1', '-z',
    '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none']);
  if (status) throw new Error('The checkout contains changes or untracked files.');
  const tracked = git(path, ['ls-files', '-v', '-z']);
  if (/(?:^|\0)[a-zS] /.test(tracked)) {
    throw new Error('The checkout index hides paths marked assume-unchanged or skip-worktree.');
  }
  if (!dryRun) gitWithoutHooks(repo, hooks, ['worktree', 'remove', '--', path]);
}

export function addReviewWorktree(repo, path, head, runDirectory) {
  const hooks = join(runDirectory, 'disabled-hooks');
  addWorktree(repo, path, head, hooks);
  try {
    return snapshotReview(repo, path, head, runDirectory);
  } catch (error) {
    try {
      removeRunWorktree(repo, path, head);
      rmdirSync(hooks);
    } catch (cleanupError) {
      throw new Error(`${error.message} Could not finish cleanup of the review worktree at ${path}: ${cleanupError.message}`, { cause: error });
    }
    throw error;
  }
}

// A stat-only change can otherwise make git diff refresh the index and run hooks.
const reviewDiff = ['-c', 'diff.autoRefreshIndex=false', 'diff', '--no-relative', '-O/dev/null',
  '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none'];

function reviewPatches(repo) {
  const patch = [...reviewDiff, '--binary', '--full-index', '--unified=3',
    '--src-prefix=a/', '--dst-prefix=b/', '--submodule=short'];
  return {
    staged: git(repo, [...patch, '--cached', 'HEAD', '--'], { encoding: 'buffer' }),
    unstaged: git(repo, [...patch, '--'], { encoding: 'buffer' }),
  };
}

function reviewChanges(repo) {
  // Compare index entries and tracked worktree changes without comparing patch formatting.
  const index = git(repo, ['ls-files', '--stage', '-z'], { encoding: 'buffer' });
  const fields = git(repo, [...reviewDiff, '--no-renames', '--raw', '--no-abbrev', '-z', '--']).split('\0');
  const entries = [];
  for (let offset = 0; offset + 1 < fields.length; offset += 2) {
    const [indexMode, mode, blob, , status] = fields[offset].slice(1).split(' ');
    const path = fields[offset + 1];
    // A deleted tracked path can have a replacement directory or symlink at the same location.
    const file = status === 'D' ? null : reviewPath(repo, path);
    entries.push({ indexMode, mode, blob, status, path, file });
  }
  const clean = statOnlyPaths(repo, entries);
  const working = entries.filter(({ path }) => !clean.has(path))
    .map(({ status, path, file }) => ({ status, path, sha256: file === null ? null : hashPath(file) }));
  const intendedAdds = working.filter(({ status }) => status === 'A').map(({ path }) => path);
  const untracked = git(repo, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  return { index, working, untracked, intendedAdds };
}

function statOnlyPaths(repo, entries) {
  const clean = new Set();
  const files = [];
  for (const entry of entries) {
    const { indexMode, mode, blob, status, path, file } = entry;
    if (status !== 'M' || indexMode !== mode) continue;
    if (mode === '120000') {
      const input = lstatSync(file).isSymbolicLink() ? readlinkSync(file, { encoding: 'buffer' }) : readFileSync(file);
      if (git(repo, ['hash-object', '--no-filters', '--stdin'], { input }).trim() === blob) clean.add(path);
    } else if (mode === '100644' || mode === '100755') {
      if (lstatSync(file).isFile()) files.push(entry);
    }
  }
  if (files.length) {
    // Batch Git's attribute-aware hashes, which do not refresh the index or store blobs.
    const paths = files.map(({ path }) =>
      '"' + path.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\r', '\\r').replaceAll('\n', '\\n') + '"');
    const blobs = git(repo, ['hash-object', '--stdin-paths'], { input: paths.join('\n') + '\n' }).trim().split(/\r?\n/);
    files.forEach(({ path, blob }, index) => {
      if (blobs[index] === blob) clean.add(path);
    });
  }
  return clean;
}

function sameReviewChanges(left, right) {
  return left.index.equals(right.index) && JSON.stringify(left.working) === JSON.stringify(right.working)
    && JSON.stringify(left.untracked) === JSON.stringify(right.untracked)
    && JSON.stringify(left.intendedAdds) === JSON.stringify(right.intendedAdds);
}

function reviewPath(repo, name) {
  const file = join(repo, name);
  if (!isInside(repo, file) || !isInside(repo, realpathSync(dirname(file)))) {
    throw new Error(`Review path resolves outside its worktree: ${name}`);
  }
  return file;
}

function copyUntracked(repo, worktree, name) {
  const source = reviewPath(repo, name);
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

function restoreTrackedFile(repo, worktree, { status, path, sha256 }) {
  if (status === 'D') return;
  const destination = reviewPath(worktree, path);
  if (!lstatSync(destination, { throwIfNoEntry: false })?.isFile() || hashPath(destination) === sha256) return;
  const source = reviewPath(repo, path);
  const info = lstatSync(source, { throwIfNoEntry: false });
  if (!info?.isFile()) return;

  // The patch uses Git's clean bytes. Check those before restoring the source's raw representation.
  const contents = readFileSync(source);
  const patched = readFileSync(destination);
  const hash = ['hash-object', `--path=${path}`, '--stdin'];
  if (!contents.equals(patched) && git(repo, hash, { input: contents }) !== git(repo, hash, { input: patched })) return;

  // Replace the checkout entry without writing through an existing link.
  const temporary = mkdtempSync(join(dirname(destination), '.pstack-review-'));
  try {
    const replacement = join(temporary, 'file');
    writeFileSync(replacement, contents, { mode: 0o600 });
    if (process.platform !== 'win32') chmodSync(replacement, info.mode & 0o777);
    renameSync(replacement, destination);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export function snapshotReview(repo, worktree, head, runDirectory) {
  if (git(repo, ['ls-files', '--unmerged', '-z'])) {
    throw new Error('Resolve unmerged index entries before creating a review snapshot.');
  }
  const { staged, unstaged } = reviewPatches(repo);
  if ([staged, unstaged].some((patch) => /(?:^|\n)(?:index [^\n]* 160000|(?:new file mode|deleted file mode) 160000|[-+]Subproject commit )/.test(patch.toString()))) {
    throw new Error('The review diff contains changed submodules. Review the submodule worktrees separately.');
  }
  const before = reviewChanges(repo);
  const hooks = join(runDirectory, 'disabled-hooks');
  mkdirSync(hooks, { recursive: true });
  for (const [name, patch] of [['staged', staged], ['unstaged', unstaged]]) {
    if (!patch.length) {
      continue;
    }
    const patchPath = join(runDirectory, `${name}.patch`);
    writeFileSync(patchPath, patch, { mode: 0o600 });
    const index = name === 'staged' ? ['--index'] : [];
    gitWithoutHooks(worktree, hooks, ['apply', '--whitespace=nowarn', ...index, patchPath]);
  }
  for (const change of before.working) restoreTrackedFile(repo, worktree, change);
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
      || untracked.some(({ path, sha256 }) => hashPath(reviewPath(repo, path)) !== sha256)) {
    throw new Error('The source worktree changed while creating its review snapshot. Run the review again.');
  }
  const expected = { ...before, untracked: untracked.map(({ path }) => path) };
  if (commitAt(worktree, 'HEAD') !== head || !sameReviewChanges(expected, reviewChanges(worktree))
      || untracked.some(({ path, sha256 }) => hashPath(reviewPath(worktree, path)) !== sha256)) {
    throw new Error('The review snapshot does not match the source worktree. Run the review again.');
  }
  return {
    staged: staged.length ? createHash('sha256').update(staged).digest('hex') : null,
    unstaged: unstaged.length ? createHash('sha256').update(unstaged).digest('hex') : null,
    intendedAdds: before.intendedAdds,
    untracked,
    excludedUntracked,
  };
}

export function worktreeStatus(cwd) {
  return git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0').filter(Boolean);
}
