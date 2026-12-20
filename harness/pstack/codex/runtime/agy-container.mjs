import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { AgentError } from './agent-config.mjs';
import { setupEngine, stateDir, withEngine } from './agy-engine.mjs';
import { loadAuth, saveAuth } from './agy-vault.mjs';

const guest = '/opt/pstack/guest';
const authFailure = () => new AgentError('authentication',
  'Container authentication unavailable. Check the OS credential store and run agy-container login for this profile and engine.');

function checkTarget(profile, engine, auto = false) {
  if (!profile || !/^[a-z][a-z0-9_-]{0,31}$/.test(profile)
      || !['docker', 'podman'].includes(engine) && !(auto && engine === 'auto')) {
    throw new AgentError('permission-unsupported', 'Specify a lowercase profile name and a supported engine.');
  }
}

async function guarded(action) {
  try { return await action(); } catch (error) {
    if (error instanceof AgentError) throw error;
    throw new AgentError('transport-unavailable', 'Check the local engine, registered image and agy-container status.');
  }
}

function identity(profile, target) {
  return [stateDir(profile, target.engine), JSON.stringify([profile, target.engine, target.image])];
}

// Tokens are binary. Never use the text command wrapper or include child diagnostics.
async function login(profile, target) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new AgentError('authentication', 'Login requires an interactive terminal.');
  const options = { env: target.env, cwd: dirname(target.command), windowsHide: true };
  const exec = [...target.args, 'exec'];
  const session = spawnSync(target.command, [...exec, '-it', target.id, guest, 'login'],
    { ...options, stdio: 'inherit', timeout: 600000 });
  if (session.status !== 0) throw authFailure();
  const result = spawnSync(target.command, [...exec, target.id, guest, 'export'],
    { ...options, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 65536, timeout: 15000 });
  try {
    if (result.status !== 0 || result.error) throw authFailure();
    await saveAuth(...identity(profile, target), result.stdout, target.versioned);
  } catch {
    throw authFailure();
  } finally {
    result.stdout?.fill(0);
  }
}

async function seedState(target) {
  const state = (await target.run(['exec', target.id, guest, 'ready'])).trim();
  if (!['ready', 'empty'].includes(state)) throw new AgentError('protocol', 'Unexpected agy guest readiness response.');
  return state;
}

async function restore(profile, target) {
  if (await seedState(target) === 'ready') return;
  let token;
  try {
    token = await loadAuth(...identity(profile, target), target.versioned);
    if (!token) throw authFailure();
    await target.run(['exec', '-i', target.id, guest, 'restore'], token, 15000);
    if (await seedState(target) !== 'ready') throw authFailure();
  } catch {
    throw authFailure();
  } finally {
    token?.fill(0);
  }
}

function requireOnline(target) {
  if (target.egress === 'none') {
    throw new AgentError('permission-unsupported', 'Egress none supports offline checks only. Login and tasks require a networked profile.');
  }
}

export async function manageContainer(action, { profile, engine, image, egress }) {
  checkTarget(profile, engine);
  if (egress !== undefined && (action !== 'setup' || !['bridge', 'allowlist', 'none'].includes(egress))) {
    throw new AgentError('permission-unsupported', 'Use --egress bridge|allowlist|none only with agy-container setup.');
  }
  if (!['setup', 'status', 'start', 'stop', 'login', 'rebuild'].includes(action)
      || (action === 'setup' ? !image : image !== undefined)) {
    throw new AgentError('permission-unsupported', 'Use setup --image <local-image>, status, login, start, rebuild or stop.');
  }
  return guarded(async () => {
    if (action === 'setup') {
      const pinned = await setupEngine(profile, engine, image, egress ?? 'bridge');
      return { profile, engine, image: pinned.image, egress: pinned.egress };
    }
    return withEngine(profile, engine, async target => {
      if (action === 'login') {
        requireOnline(target);
        await login(profile, target);
      }
      if ((action === 'start' || action === 'rebuild') && target.egress !== 'none') await restore(profile, target);
      return { profile, engine, image: target.image, egress: target.egress, version: target.version, running: target.running, recovery: target.recovery,
        seed: target.running ? await seedState(target) : null };
    }, { action });
  });
}

export async function prepareContainer({ agyContainer: profile, agyEngine: engine = 'auto', kind },
  { selection, deadline, abortSignal }) {
  checkTarget(profile, engine, true);
  if (selection.effort) throw new AgentError('unsupported-version', 'Use an agy model ID with the effort suffix.');
  const remaining = () => {
    if (abortSignal?.aborted) throw new AgentError('interrupted', 'Container task interrupted.');
    const ms = Math.ceil(deadline - performance.now());
    if (ms <= 0) throw new AgentError('timeout', 'Container task deadline expired.');
    return ms;
  };
  remaining();
  const target = await guarded(() => withEngine(profile, engine, async current => {
    remaining();
    requireOnline(current);
    await restore(profile, current);
    return current;
  }, { deadline, abortSignal })).catch(error => {
    remaining();
    throw error;
  });
  // Keep the profile lock out of the inference path. Pin every exec to the inspected full ID.
  const job = randomBytes(16).toString('hex');
  const prefix = ['exec', '-i', target.id, guest, 'run', job];
  const release = () => target.run(['exec', target.id, guest, 'clean', job], undefined, 10000);
  const probe = (...args) => target.run([...prefix, '15', ...args], undefined, Math.min(remaining(), 15000));
  async function transfer(action, entries) {
    const timeout = Math.min(remaining(), 15000);
    const manifest = entries.map(({ path, head }) => [path,
      action === 'seed-work' && head ? Buffer.from(head.content).toString('base64') : null, head?.mode === '100755']);
    try {
      const output = await target.run(['exec', '-i', target.id, guest, action, job, String(Math.ceil(timeout / 1000))],
        JSON.stringify(manifest), timeout);
      remaining();
      if (action === 'collect-work') return JSON.parse(output);
    } catch {
      remaining();
      throw new AgentError('transport-unavailable', `Guest ${action} failed. Check the worker image and approved file scope.`);
    }
  }
  try {
    const version = (await probe('--version')).trim();
    if (!/^\d+\.\d+\.\d+$/.test(version) || target.version && target.version !== version) {
      throw new AgentError('unsupported-version', 'Unexpected Antigravity guest version.');
    }
    await probe('login', '--status').catch(() => { throw authFailure(); });
    const seconds = String(Math.ceil(remaining() / 1000));
    return {
      command: { command: target.command, args: [...target.args, ...prefix, seconds], env: target.env },
      guestCwd: '/home/tester/jobs/' + job + '/work', release,
      version, authentication: 'authenticated',
      ...(kind === 'worker' && { transfer }),
      capabilities: { permission: 'agy-container', engine: target.engine, policy: kind === 'worker' ? 'worker-v1' : 'review-v1',
        model: true, effort: false, resume: false, osReadOnly: false },
    };
  } catch (error) {
    await release().catch(() => {});
    remaining();
    if (error instanceof AgentError) throw error;
    throw new AgentError('transport-unavailable', 'Guest probe failed. Check the guest image and Linux Landlock support.');
  }
}
