import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync,
  rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';

const ownerFile = /^owner-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/;
const collision = new Set(['EACCES', 'EEXIST', 'ENOTEMPTY', 'EPERM']);
const host = { hostname: hostname(), platform: process.platform, distro: process.env.WSL_DISTRO_NAME ?? '' };

export function readState(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function unlinkIfPresent(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function syncDirectory(directory) {
  // Win32 does not expose a directory handle that Node can fsync portably.
  if (process.platform === 'win32') return;
  const fd = openSync(directory, 'r');
  try {
    fsyncSync(fd);
  } catch (error) {
    // Some mounted filesystems do not support syncing a directory handle.
    if (!['EINVAL', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
  } finally {
    closeSync(fd);
  }
}

export function writeState(path, state) {
  const json = JSON.stringify(state, null, 2);
  if (json === undefined) throw new TypeError('Run state must be JSON-serializable.');
  const directory = dirname(path);
  const temporary = join(directory, `.${basename(path)}.${randomUUID()}.tmp`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, `${json}\n`, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // Keep the old file in place until the same-filesystem replacement succeeds.
    renameSync(temporary, path);
    syncDirectory(directory);
  } finally {
    unlinkIfPresent(temporary);
  }
}

function validPid(pid) {
  return Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff;
}

export function pidIsAlive(pid) {
  if (!validPid(pid)) throw new TypeError('Expected a positive process ID.');
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

function locked(message) {
  return Object.assign(new Error(message), { code: 'PSTACK_RUN_LOCKED' });
}

function removeEmptyDirectory(path) {
  try {
    rmdirSync(path);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
  }
}

function release(directory, filename) {
  unlinkIfPresent(join(directory, filename));
  removeEmptyDirectory(directory);
}

function recover(lock) {
  let entries;
  try {
    if (!lstatSync(lock).isDirectory()) throw locked('The run lock is not a directory with a verifiable owner.');
    entries = readdirSync(lock, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (entries.length === 0) {
    // The published directory always has an owner. Empty means release or stale recovery was interrupted.
    removeEmptyDirectory(lock);
    return;
  }
  const [entry] = entries;
  if (entries.length !== 1 || !entry.isFile() || !ownerFile.test(entry.name)) {
    throw locked('The run lock does not have a verifiable owner.');
  }
  let owner;
  try {
    owner = readState(join(lock, entry.name));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    if (error instanceof SyntaxError) throw locked('The run lock owner record is not valid JSON.');
    throw error;
  }
  if (!validPid(owner?.pid) || Object.keys(host).some((key) => owner[key] !== host[key])) {
    throw locked('The run lock owner is outside this host environment or cannot be verified.');
  }
  if (pidIsAlive(owner.pid)) throw locked(`The run is already in use by process ${owner.pid}.`);

  // Remove only the unique owner we inspected. A replacement lock has a different
  // filename, and rmdir cannot remove it while it still has an owner.
  release(lock, entry.name);
}

export async function withRunLock(runDir, fn) {
  const lock = join(runDir, '.lock');
  const candidate = mkdtempSync(join(runDir, '.lock-'));
  const filename = `owner-${randomUUID()}.json`;
  let published = false;
  try {
    writeState(join(candidate, filename), { ...host, pid: process.pid });
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        renameSync(candidate, lock);
        published = true;
        break;
      } catch (error) {
        if (!collision.has(error.code)) throw error;
        recover(lock);
      }
    }
    if (!published) throw locked('Could not acquire the run lock. Retry the command.');
    return await fn();
  } finally {
    release(published ? lock : candidate, filename);
  }
}
