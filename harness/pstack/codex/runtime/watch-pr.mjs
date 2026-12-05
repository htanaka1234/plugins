import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { runManagedProcess } from './process.mjs';
import { deadlineEnvironment, deadlineExit, watchNow, watchTiming } from './watch-pr-deadline.mjs';
import { resolveStateDirectory } from './worktree.mjs';

const runtimeDirectory = dirname(fileURLToPath(import.meta.url));
const defaultPlugin = dirname(runtimeDirectory);
const entry = 'watch-pr-entry.mjs';
const watcherDirectory = '.watchers';
const cacheName = /^([a-f0-9]{64})(\.invalid-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?$/;
const adapterFiles = [entry, 'watch-pr-reader.mjs', 'watch-pr-deadline.mjs'];
const packageFiles = ['package.json', 'bun.lock', ...['cli', 'github', 'policy', 'render', 'types'].map((name) => `watch-pr/${name}.ts`)];
const usage = `Usage:
  node watch-pr.mjs setup [--state-dir <path>]
  node watch-pr.mjs run [--cwd <repo>] [--state-dir <path>] -- <watch-pr flags>`;

export function defaultWatchPrStateDirectory() {
  return resolve(process.env.CODEX_HOME || join(homedir(), '.codex'), 'pstack', 'watch-pr');
}

export function bunCommand() {
  const command = process.env.PSTACK_BUN || (process.platform === 'win32' ? 'bun.exe' : 'bun');
  if (['.js', '.mjs', '.cjs'].includes(extname(command).toLowerCase())) {
    return { command: process.execPath, args: [resolve(command)] };
  }
  return { command, args: [] };
}

function installation({ stateDir = defaultWatchPrStateDirectory(), pluginDir = defaultPlugin } = {}) {
  const plugin = realpathSync(pluginDir);
  const scripts = join(plugin, 'skills', 'poteto-mode', 'scripts');
  const files = new Map(packageFiles.map((name) => [name, readFileSync(join(scripts, name))]));
  for (const name of adapterFiles) {
    files.set(name, readFileSync(join(plugin, 'runtime', name)));
  }
  const dependencies = JSON.parse(files.get('package.json')).dependencies;
  const commander = dependencies?.commander;
  if (!commander || Object.keys(dependencies).length !== 1 || !/^\d+\.\d+\.\d+$/.test(commander)) {
    throw new Error('The bundled watch-pr package must pin its sole production dependency, commander.');
  }
  const hash = createHash('sha256').update(`watch-pr-v2/${process.platform}/${process.arch}\0`);
  for (const [name, contents] of files) {
    hash.update(`${name}\0${contents.length}\0`).update(contents);
  }
  const digest = hash.digest('hex');
  const physicalState = resolveStateDirectory(plugin, resolve(stateDir), 'installed plugin');
  return { stateDir: physicalState, cacheDir: join(physicalState, digest), digest, files, commander };
}

function hasCommander(directory, expectedVersion) {
  const manifest = readFileSync(join(directory, 'node_modules', 'commander', 'package.json'), 'utf8');
  return JSON.parse(manifest).version === expectedVersion;
}

function isReady({ cacheDir, digest, files, commander }) {
  try {
    return lstatSync(cacheDir).isDirectory()
      && lstatSync(join(cacheDir, watcherDirectory)).isDirectory()
      && readFileSync(join(cacheDir, '.ready'), 'utf8') === digest
      && [...files].every(([name, bytes]) => readFileSync(join(cacheDir, name)).equals(bytes))
      && hasCommander(cacheDir, commander);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code) || error instanceof SyntaxError) {
      return false;
    }
    throw error;
  }
}

export function watchPrReadiness(options) {
  const prepared = installation(options);
  const ready = isReady(prepared);
  return { ready, stateDir: prepared.stateDir, cacheDir: prepared.cacheDir,
    reason: ready ? null : 'Run the watch-pr setup command to prepare this package version.' };
}

function release(lock, ownerName) {
  unlinkSync(join(lock, ownerName));
  try {
    rmdirSync(lock);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) {
      throw error;
    }
  }
}

function reclaimAbandonedLock(lock) {
  try {
    if (!lstatSync(lock).isDirectory()) {
      throw new Error(`The watch-pr setup lock is not a directory: ${lock}`);
    }
    const names = readdirSync(lock);
    if (!names.length) {
      rmdirSync(lock);
      return;
    }
    const [ownerName] = names;
    if (names.length !== 1 || !/^owner-[a-f0-9-]+\.json$/.test(ownerName)) {
      return;
    }
    const owner = JSON.parse(readFileSync(join(lock, ownerName), 'utf8'));
    if (owner.host !== hostname() || !Number.isInteger(owner.pid) || owner.pid < 1) {
      return;
    }
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') {
        release(lock, ownerName);
      }
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) {
      throw error;
    }
  }
}

async function acquireSetupLock(prepared, waitForLock = true) {
  const lock = `${prepared.cacheDir}.lock`;
  const candidate = mkdtempSync(join(prepared.stateDir, 'lock-'));
  const ownerName = `owner-${randomUUID()}.json`;
  writeFileSync(join(candidate, ownerName), JSON.stringify({ pid: process.pid, host: hostname() }), { mode: 0o600 });
  const until = Date.now() + 120_000;
  try {
    while (Date.now() < until) {
      try {
        renameSync(candidate, lock);
        return () => release(lock, ownerName);
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) {
          throw error;
        }
      }
      if (!waitForLock) return null;
      reclaimAbandonedLock(lock);
      await wait(150);
    }
    throw new Error('Another watch-pr setup is still in progress. Try setup again after it finishes.');
  } finally {
    try {
      release(candidate, ownerName);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
  }
}

function watchOutput({ deadline, pretty, mode }) {
  let buffered = '';
  let terminal;
  let sequence = 0;
  function forward(line, newline) {
    let event;
    let output = `${line}${newline}`;
    try {
      event = JSON.parse(line);
    } catch {
      process.stdout.write(output);
      return;
    }
    if (event?.verdict && typeof event.text === 'string') {
      output = event.text;
      event = event.verdict;
    }
    if (watchNow() >= deadline) {
      return;
    }
    if (event?.terminal) {
      terminal = output;
    } else {
      if (Number.isInteger(event?.sequence)) {
        sequence = Math.max(sequence, event.sequence);
      }
      process.stdout.write(output);
    }
  }
  return {
    attach(_pid, child) {
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        const lines = `${buffered}${chunk}`.split('\n');
        buffered = lines.pop();
        for (const line of lines) {
          forward(line, '\n');
        }
      });
    },
    finish(result) {
      if (buffered) {
        forward(buffered, '');
      }
      if (result.stopped === 'timeout' || result.code === deadlineExit
          || (result.stopped !== 'interrupted' && watchNow() >= deadline)) {
        if (pretty) {
          process.stdout.write('TIMEOUT: GitHub status remained unavailable\n');
        } else {
          const verdict = {
            schemaVersion: 1, sequence: sequence + 1, observedAt: new Date().toISOString(), mode,
            kind: 'TIMEOUT', terminal: true, exitCode: 5,
            reason: { kind: 'status-unavailable', failure: {
              kind: 'command-exit', retryable: true, code: -1,
              detail: 'The watch-pr deadline expired before GitHub status could be confirmed.',
            } },
          };
          process.stdout.write(`${JSON.stringify(verdict)}\n`);
        }
        return 5;
      }
      if (terminal && !result.stopped) {
        process.stdout.write(terminal);
      }
      return undefined;
    },
  };
}

async function executeBun(args, cwd, env = process.env, watch) {
  const output = watch && watchOutput(watch);
  if (watch && watchNow() >= watch.deadline) {
    return { code: output.finish({ stopped: 'timeout' }) };
  }
  let result;
  try {
    result = await runManagedProcess(bunCommand(), args, {
      cwd, env,
      stdio: output ? ['inherit', 'pipe', 'inherit'] : 'inherit',
      timeoutMs: watch && Math.max(0, watch.deadline - watchNow()),
      onSpawn: output?.attach,
    });
  } catch (error) {
    throw new Error(`Cannot start Bun: ${error.message}`);
  }
  if (result.stopError) {
    console.error(result.stopError);
  }
  const outputStatus = output?.finish(result);
  if (outputStatus !== undefined) {
    return { code: outputStatus, stopError: result.stopError };
  }
  const signal = result.stopSignal ?? result.signal;
  if (result.stopped || result.code === null) {
    const code = signal === 'SIGHUP' ? 129 : signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1;
    return { code, stopError: result.stopError };
  }
  return { code: result.code, stopError: result.stopError };
}

function removeCacheDirectory(state, directory) {
  const physical = realpathSync(directory);
  const child = relative(state, physical);
  if (!child || isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`) || relative(directory, physical)) {
    throw new Error(`Cannot verify the cache directory in the watch-pr state: ${physical}`);
  }
  rmSync(physical, { recursive: true, maxRetries: 2 });
}

function cacheInUse(directory) {
  const watchers = join(directory, watcherDirectory);
  const info = lstatSync(watchers, { throwIfNoEntry: false });
  return info ? !info.isDirectory() || readdirSync(watchers).length > 0 : false;
}

async function pruneCaches(prepared, setupStartedAt) {
  const { stateDir, cacheDir, digest: current } = prepared;
  const currentReady = lstatSync(join(cacheDir, '.ready'), { throwIfNoEntry: false });
  if (!currentReady?.isFile()) return;
  const cutoff = Math.min(currentReady.mtimeMs, setupStartedAt);
  for (const directory of readdirSync(stateDir, { withFileTypes: true })) {
    const match = directory.isDirectory() && cacheName.exec(directory.name);
    if (!match) continue;
    const [, digest, quarantine] = match;
    if (digest === current && !quarantine) continue;
    try {
      const unlock = await acquireSetupLock({ stateDir, cacheDir: join(stateDir, digest) }, false);
      if (!unlock) continue;
      try {
        const path = join(stateDir, directory.name);
        if (cacheInUse(path)) continue;
        if (!quarantine) {
          const ready = join(path, '.ready');
          const info = lstatSync(ready, { throwIfNoEntry: false });
          if (!info?.isFile() || info.mtimeMs >= cutoff
              || !lstatSync(join(path, watcherDirectory), { throwIfNoEntry: false })?.isDirectory()
              || readFileSync(ready, 'utf8') !== digest) continue;
        }
        removeCacheDirectory(stateDir, path);
      } finally {
        unlock();
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(`Could not prune watch-pr cache ${directory.name}. ${error.message}`);
    }
  }
}

async function setup(prepared) {
  if (isReady(prepared)) {
    return 0;
  }
  mkdirSync(prepared.stateDir, { recursive: true, mode: 0o700 });
  const unlock = await acquireSetupLock(prepared);
  try {
    if (isReady(prepared)) {
      return 0;
    }
    if (cacheInUse(prepared.cacheDir)) {
      throw new Error('The watch-pr cache is in use. Retry setup after the watchers finish.');
    }
    const scratch = mkdtempSync(join(prepared.stateDir, 'install-'));
    let published = false;
    try {
      for (const [name, bytes] of prepared.files) {
        const path = join(scratch, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
      }
      const { code } = await executeBun(['install', '--frozen-lockfile', '--production', '--ignore-scripts', '--linker', 'hoisted'], scratch,
        { ...process.env, BUN_INSTALL_CACHE_DIR: join(prepared.stateDir, 'bun-cache') });
      if (code !== 0) {
        return code;
      }
      if (!hasCommander(scratch, prepared.commander)) {
        throw new Error(`Bun did not install the pinned commander version ${prepared.commander}.`);
      }
      mkdirSync(join(scratch, watcherDirectory));
      writeFileSync(join(scratch, '.ready'), prepared.digest, { mode: 0o600 });
      try {
        renameSync(prepared.cacheDir, `${prepared.cacheDir}.invalid-${randomUUID()}`);
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      }
      renameSync(scratch, prepared.cacheDir);
      published = true;
      return 0;
    } finally {
      if (!published) {
        removeCacheDirectory(prepared.stateDir, scratch);
      }
    }
  } finally {
    unlock();
  }
}

async function main(argv) {
  const startedAt = watchNow();
  const [command, ...args] = argv;
  const separator = args.indexOf('--');
  const ownArgs = separator < 0 ? args : args.slice(0, separator);
  if (!command || command === '--help' || ownArgs.includes('--help')) {
    console.log(usage);
    return 0;
  }
  const options = { 'state-dir': { type: 'string' } };
  if (command === 'run') {
    options.cwd = { type: 'string' };
  }
  if ((command === 'run' && separator < 0) || (command === 'setup' && separator >= 0)
      || !['setup', 'run'].includes(command)) {
    throw new Error(usage);
  }
  const { values } = parseArgs({ args: ownArgs, options });
  const prepared = installation({ stateDir: values['state-dir'] });
  if (command === 'setup') {
    const setupStartedAt = Date.now();
    const code = await setup(prepared);
    if (code === 0) {
      await pruneCaches(prepared, setupStartedAt);
      console.log(`watch-pr ready: ${prepared.cacheDir}`);
    }
    return code;
  }
  requireCache(prepared);
  const watchArgs = args.slice(separator + 1);
  const { timeoutMs, mode, pretty } = watchTiming(watchArgs);
  const deadline = timeoutMs > 0 ? startedAt + timeoutMs : Infinity;
  const watch = Number.isFinite(deadline) ? { deadline, mode, pretty } : undefined;
  const unlock = await acquireSetupLock(prepared);
  let watcher;
  try {
    requireCache(prepared);
    watcher = mkdtempSync(join(prepared.cacheDir, watcherDirectory, 'run-'));
  } finally {
    unlock();
  }
  let result;
  try {
    result = await executeBun(['--no-install', join(prepared.cacheDir, entry), ...watchArgs], resolve(values.cwd || '.'),
      { ...process.env, ...deadlineEnvironment(deadline), GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' }, watch);
    return result.code;
  } finally {
    if (!result?.stopError) rmdirSync(watcher);
  }
}

function requireCache(prepared) {
  if (!isReady(prepared)) {
    throw new Error('watch-pr setup is required for this package version. Run the setup command with the same --state-dir.');
  }
}

function isEntryPoint() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) {
      return false;
    }
    throw error;
  }
}

if (isEntryPoint()) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
