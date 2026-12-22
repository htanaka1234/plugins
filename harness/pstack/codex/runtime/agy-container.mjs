import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readlinkSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname } from 'node:path';
import { AgentError } from './agent-config.mjs';
import { setupEngine, stateDir, withEngine } from './agy-engine.mjs';
import { requireGuestVersion } from './agy-release.mjs';
import { loadAuth, saveAuth } from './agy-vault.mjs';
import { pidIsAlive } from './continuation-state.mjs';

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

async function seedState(target, negotiate = false) {
  const state = (await target.run(['exec', target.id, guest, 'ready', ...(negotiate ? ['jobs-v1'] : [])])).trim();
  if (negotiate && state === 'ready jobs-v1') {
    target.supervised = true;
    return 'ready';
  }
  if (!['ready', 'empty'].includes(state)) throw new AgentError('protocol', 'Unexpected agy guest readiness response.');
  return state;
}

async function requireExecPolicy(target, timeout = 15000) {
  const policy = await target.run(['exec', target.id, guest, 'exec-policy'], undefined, timeout)
    .catch(() => null);
  if (policy !== 'exec-once-v1') {
    throw new AgentError('unsupported-version', 'Rebuild the agy guest image for command isolation.');
  }
}

async function restore(profile, target, timeout) {
  await requireExecPolicy(target, timeout);
  if (await seedState(target, true) === 'ready') return;
  let token;
  try {
    token = await loadAuth(...identity(profile, target), target.versioned);
    if (!token) throw authFailure();
    await target.run(['exec', '-i', target.id, guest, 'restore'], token, 15000);
    if (await seedState(target, true) !== 'ready') throw authFailure();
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

// A reused host PID only delays collection. Never signal a host process.
function ownerTag(profile, target, job, pid) {
  const ns = process.platform === 'linux' ? readlinkSync('/proc/self/ns/pid') : null;
  const context = [hostname(), process.platform, process.env.WSL_DISTRO_NAME, ns, homedir(),
    profile, target.engine, target.id, job, pid];
  return pid + '.' + createHash('sha256').update(JSON.stringify(context)).digest('hex');
}

async function manageJobs(target, profile, requested) {
  if (!target.running) throw new AgentError('session-unavailable', 'Inspect jobs only on a running guest.');
  const rows = JSON.parse(await target.run(['exec', target.id, guest, 'jobs']).catch(() => {
    throw new AgentError('unsupported-version', 'Guest job inventory unavailable. Check or rebuild the guest image.');
  }));
  const jobs = rows.map(({ job, owner, busy, workspace, recovered }) => {
    if (!/^[a-f0-9]{32}$/.test(job) || typeof job !== 'string') throw Error('Invalid guest job');
    const pid = Number(owner?.split('.')[0]);
    let status = 'unverified';
    if (Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff && owner === ownerTag(profile, target, job, pid)) {
      status = pidIsAlive(pid) ? 'active' : 'orphan';
    }
    return { job, status, busy, workspace, recovered: recovered === true };
  });
  const result = { profile, engine: target.engine, container: target.id };
  if (!requested) return { ...result, jobs };
  const matches = jobs.filter(item => item.job === requested);
  if (matches.length !== 1 || matches[0].status !== 'orphan') {
    throw new AgentError('session-unavailable', 'Only one verified orphan can be reaped. Check agy-container jobs.');
  }
  const { owner } = rows.find(row => row.job === requested);
  await target.run(['exec', target.id, guest, 'retire', requested, owner], undefined, 10000).catch(() => {
    throw new AgentError('transport-unavailable', 'Guest cleanup unconfirmed. Check jobs again. If supervision was lost, stop the container only after other jobs finish.');
  });
  return { ...result, reaped: requested };
}

export async function manageContainer(action, { profile, engine, image, egress, job }) {
  checkTarget(profile, engine);
  if (action === 'reap' ? typeof job !== 'string' || !/^[a-f0-9]{32}$/.test(job) : job !== undefined) {
    throw new AgentError('permission-unsupported', 'Specify one full --job ID with reap only.');
  }
  if (egress !== undefined && (action !== 'setup' || !['bridge', 'allowlist', 'none'].includes(egress))) {
    throw new AgentError('permission-unsupported', 'Use --egress bridge|allowlist|none only with agy-container setup.');
  }
  if (!['setup', 'status', 'start', 'stop', 'login', 'rebuild', 'jobs', 'reap'].includes(action)
      || (action === 'setup' ? !image : image !== undefined)) {
    throw new AgentError('permission-unsupported', 'Use setup --image <local-image>, status, login, start, rebuild or stop.');
  }
  return guarded(async () => {
    if (action === 'jobs' || action === 'reap') {
      return withEngine(profile, engine, target => manageJobs(target, profile, job), { action: 'status' });
    }
    if (action === 'setup') {
      const pinned = await setupEngine(profile, engine, image, egress);
      return { profile, engine, image: pinned.image, egress: pinned.egress };
    }
    return withEngine(profile, engine, async target => {
      if (action === 'login') {
        requireOnline(target);
        await requireExecPolicy(target);
        await login(profile, target);
      }
      if ((action === 'start' || action === 'rebuild') && target.egress !== 'none') await restore(profile, target);
      return { profile, engine, image: target.image, egress: target.egress, version: target.version, running: target.running, recovery: target.recovery,
        seed: target.running ? await seedState(target) : null };
    }, { action });
  });
}

export async function prepareContainer({ agyContainer: profile, agyEngine: engine = 'auto', kind },
  { selection, deadline, abortSignal, limits, timeline }) {
  checkTarget(profile, engine, true);
  if (selection.effort) throw new AgentError('unsupported-version', 'Use an agy model ID with the effort suffix.');
  const remaining = () => {
    if (abortSignal?.aborted) throw new AgentError('interrupted', 'Container task interrupted.');
    const ms = Math.ceil(deadline - performance.now());
    if (ms <= 0) throw new AgentError('timeout', 'Container task deadline expired.');
    return ms;
  };
  remaining();
  if (timeline) timeline.lockStart = performance.now();
  const target = await guarded(() => withEngine(profile, engine, async current => {
    if (timeline) timeline.engineReady = performance.now();
    remaining();
    requireOnline(current);
    await restore(profile, current, Math.min(remaining(), 15000));
    return current;
  }, { deadline, abortSignal, timeline })).catch(error => {
    remaining();
    throw error;
  });
  if (timeline) timeline.lockEnd = performance.now();
  // Keep the profile lock out of the inference path. Pin every exec to the inspected full ID.
  const job = randomBytes(16).toString('hex');
  const owner = target.supervised && ownerTag(profile, target, job, process.pid);
  const command = (operation, open = false) => ['exec', '-i', target.id, guest,
    ...(owner ? [open ? 'open' : 'execute', job, owner, operation] : [operation, job])];
  const release = () => target.run(['exec', target.id, guest,
    ...(owner ? ['retire', job, owner] : ['clean', job])], undefined, 10000);
  const probe = (open, ...args) => target.run([...command('run', open), '15', ...args], undefined, Math.min(remaining(), 15000));
  async function transfer(action, entries) {
    const timeout = Math.min(remaining(), 15000);
    const manifest = entries.map(({ path, head }) => [path,
      action === 'seed-work' && head ? Buffer.from(head.content).toString('base64') : null, head?.mode === '100755']);
    try {
      const payload = JSON.stringify(manifest);
      const operation = limits ? `${action}-${limits.policy}` : action;
      const maxPacket = limits?.packetBytes ?? 2 ** 20;
      if (Buffer.byteLength(payload) > maxPacket) throw new Error('Oversized worker packet');
      const output = await target.run([...command(operation), String(Math.ceil(timeout / 1000))],
        payload, timeout, action === 'collect-work' ? maxPacket : undefined);
      remaining();
      if (action === 'collect-work') return JSON.parse(output);
    } catch {
      remaining();
      throw new AgentError('transport-unavailable', `Guest ${action} failed. Check the worker image and approved file scope.`);
    }
  }
  try {
    if (limits) {
      const policy = await target.run(['exec', target.id, guest, 'worker-limits'], undefined, Math.min(remaining(), 15000))
        .catch(() => null);
      if (policy !== limits.policy) throw new AgentError('unsupported-version', 'Rebuild the agy image for medium worker limits.');
    }
    const version = (await probe(true, '--version')).trim();
    requireGuestVersion(version);
    if (target.version && target.version !== version) {
      throw new AgentError('unsupported-version', 'Unexpected Antigravity guest version.');
    }
    if (timeline) timeline.loginStart = performance.now();
    await probe(false, 'login', '--status').catch(() => { throw authFailure(); });
    if (timeline) timeline.loginEnd = performance.now();
    const seconds = String(Math.ceil(remaining() / 1000));
    return {
      command: { command: target.command, args: [...target.args, ...command('run'), seconds], env: target.env },
      guestCwd: '/home/tester/jobs/' + job + '/work', release,
      version, authentication: 'authenticated',
      ...(kind === 'worker' && { transfer }),
      capabilities: { permission: 'agy-container', engine: target.engine, egress: target.egress,
        policy: kind === 'worker' ? 'worker-v1' : 'review-v1',
        ...(owner && { guestJob: job }),
        model: true, effort: false, resume: false, osReadOnly: false },
    };
  } catch (error) {
    await release().catch(() => {});
    remaining();
    if (error instanceof AgentError) throw error;
    throw new AgentError('transport-unavailable', 'Guest probe failed. Check the guest image and Linux Landlock support.');
  }
}
