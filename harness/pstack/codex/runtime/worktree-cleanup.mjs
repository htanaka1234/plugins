import { lstatSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { stateDirectory } from './common.mjs';
import { readState, withRunLock } from './continuation-state.mjs';
import { git, listWorktrees, removeRunWorktree, resolveStateDirectory } from './worktree.mjs';

export async function cleanupWorktrees(repo, { stateDir, olderThan, dryRun = false }) {
  const days = Number(olderThan ?? 0);
  if (!Number.isSafeInteger(days) || days < 0 || (olderThan !== undefined && !/^\d+$/.test(olderThan))) {
    throw new Error('--older-than must be a non-negative whole number of days.');
  }
  const runs = stateDirectory();
  const roots = (stateDir ? [resolve(stateDir)] : [runs, join(dirname(runs), 'continuations')])
    .map((root) => resolveStateDirectory(repo, root));
  const cutoff = Date.now() - days * 86_400_000;
  const worktrees = [];

  for (const entry of listWorktrees(repo).slice(1)) {
    const worktree = resolve(entry.worktree);
    const directory = dirname(worktree);
    const id = basename(directory);
    if (basename(worktree) !== 'worktree' || !/^(?:review|worker|continuation)-[a-z0-9]+$/i.test(id)
        || !roots.some((root) => relative(root, dirname(directory)) === '')) continue;
    const record = { worktree, status: 'retained' };
    worktrees.push(record);
    try {
      if (!lstatSync(directory).isDirectory() || relative(directory, resolveStateDirectory(repo, directory))) {
        throw new Error('The run directory does not resolve to its recorded path.');
      }
      const continuation = id.startsWith('continuation-');
      const file = join(directory, continuation ? 'run.json' : 'result.json');
      if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
        throw new Error('A saved run record is unavailable.');
      }
      const eligibleRun = () => {
        const run = readState(file);
        if (run?.id !== id || run.repo !== repo || relative(worktree, run.worktree ?? '')
            || (continuation ? run.schemaVersion !== 1 : !id.startsWith(`${run.kind}-`))) {
          throw new Error('The saved record does not match this worktree.');
        }
        if (run.worktreeCleanup?.status === 'kept') {
          record.status = 'kept';
          return;
        }
        const finished = Date.parse(continuation ? run.updatedAt : run.finishedAt);
        const failedReview = !continuation && run.kind === 'review' && run.worktreeCleanup?.status === 'retained';
        if ((!failedReview && run.status !== 'complete') || !Number.isFinite(finished)) {
          throw new Error('The run has no eligible completion record.');
        }
        if (finished > cutoff) throw new Error('The run is newer than the requested age.');
        if (run.process?.stopError || run.attempts?.some(({ process }) => !process || process.stopError)) {
          throw new Error('The run could not confirm that its processes stopped.');
        }
        return run;
      };
      const remove = (run) => {
        removeRunWorktree(repo, worktree, run.kind === 'review' ? run.sourceHead : run.base, { dryRun });
        record.status = dryRun ? 'would-remove' : 'removed';
      };
      const run = eligibleRun();
      if (!run) continue;
      if (dryRun) {
        if (lstatSync(join(directory, '.lock'), { throwIfNoEntry: false })) throw new Error('The run is locked.');
        remove(run);
      } else {
        await withRunLock(directory, () => {
          const latest = eligibleRun();
          if (latest) remove(latest);
        });
      }
    } catch (error) {
      record.reason = error.message;
    }
  }

  if (!dryRun) git(repo, ['worktree', 'prune']);
  return { dryRun, worktrees };
}
