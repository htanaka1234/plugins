import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assertOrchestrator } from './agent-config.mjs';
import { codexModelEvidence, executeCodexTurn, makePrompt, markdown, prepareCodexSession, readAgentReport, readCodexEvents, startupDiagnostic, validateAgentReport } from './codex-session.mjs';
import { readConfig } from './common.mjs';
import { pidIsAlive, readState, withRunLock, writeState } from './continuation-state.mjs';
import { addReviewWorktree, addWorktree, commitAt, prepareStateDirectory, projectRoot, resolveStateDirectory, worktreeStatus } from './worktree.mjs';

const plugin = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const slug = /^[a-z0-9][a-z0-9-]{0,63}$/;
const exitCodes = { complete: 0, failed: 1, blocked: 2, limited: 3, 'needs-review': 4, interrupted: 130 };
const defaultTimeoutSeconds = 1_800;
const maxTimeoutSeconds = 86_400;
const usage = `Usage:
  node continue.mjs start --plan <file.json> [--cwd <repo>] [--kind worker|review]
      [--base <ref>] [--state-dir <path>] [--max-attempts <n>] [--timeout-seconds <n>]
      [--allow-network]
  node continue.mjs resume --run <run-directory> [--retry-incomplete]
      [--assume-stopped] [--timeout-seconds <n>] [--message-file <file.md>]
  node continue.mjs status --run <run-directory>

Plans specify ordered steps with an id, taskFile, and optional skill. A new timeout on
resume renews the deadline without changing the launch budget. Use --assume-stopped
only after confirming that the previous attempt's process tree has stopped.
Use Ctrl+C to stop a foreground run.`;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const host = `${process.platform}/${process.env.WSL_DISTRO_NAME ?? ''}/${hostname()}`;
const sessionHome = () => resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
const statePath = (directory) => join(directory, 'run.json');

function positiveInteger(value, fallback, maximum, option) {
  const number = Number(value ?? fallback);
  if (!Number.isInteger(number) || number < 1 || number > maximum) {
    throw new Error(`--${option} must be an integer from 1 to ${maximum}.`);
  }
  return number;
}

function readPlan(path) {
  const plan = JSON.parse(markdown(path));
  if (!Array.isArray(plan?.steps) || !plan.steps.length) {
    throw new Error('The plan must have a nonempty steps array.');
  }
  const ids = new Set();
  return plan.steps.map((step) => {
    if (!step || typeof step !== 'object') throw new Error('Every step must be an object.');
    const { id, skill = 'poteto-mode', taskFile } = step;
    if (typeof id !== 'string' || !slug.test(id) || ids.has(id)) {
      throw new Error('Step IDs must be distinct lowercase slugs.');
    }
    if (typeof skill !== 'string' || !slug.test(skill) || typeof taskFile !== 'string' || !taskFile.trim()) {
      throw new Error(`Step ${id} needs a taskFile and a valid skill name.`);
    }
    ids.add(id);
    const task = markdown(resolve(dirname(path), taskFile));
    if (!task.trim()) throw new Error(`Step ${id} has an empty task file.`);
    return { id, skill, task };
  });
}

function readResumeMessage(path) {
  if (path === undefined) return undefined;
  const message = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(resolve(path)));
  if (!message.trim()) throw new Error('--message-file needs nonempty UTF-8 Markdown.');
  return message;
}

function addStepMessage(directory, step, message) {
  const digest = sha256(message);
  if (step.messages?.some((item) => item.sha256 === digest)) return;
  const file = `messages/${step.id}-${randomUUID()}.md`;
  const path = join(directory, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, message, { flag: 'wx', mode: 0o600, flush: true });
  (step.messages ??= []).push({ file, sha256: digest, addedAt: new Date().toISOString() });
}

function readStepMessages(directory, step) {
  return (step.messages ?? []).map(({ file, sha256: digest }) => {
    if (dirname(file) !== 'messages') throw new Error(`Saved message for step ${step.id} has an invalid path.`);
    const path = join(directory, file);
    const message = markdown(path);
    if (sha256(message) !== digest) throw new Error(`Saved message for step ${step.id} has changed.`);
    return `Supplemental user message (${path}):\n${message}`;
  });
}

function instructionDigest(steps) {
  const paths = new Set([
    'plugin.json', 'docs/harness/codex.md', 'agents/poteto-agent.md', 'skills/poteto-mode/worker.md',
    'skills/poteto-mode/SKILL.md', ...steps.map(({ skill }) => `skills/${skill}/SKILL.md`),
  ]);
  return sha256(JSON.stringify([...paths].map((path) => [path, sha256(readFileSync(join(plugin, path)))])));
}

function save(directory, state) {
  state.updatedAt = new Date().toISOString();
  writeState(statePath(directory), state);
}

function finish(directory, state, status, reason = null) {
  state.status = status;
  state.reason = reason;
  save(directory, state);
  return { state, code: exitCodes[status] };
}

async function start(values) {
  if (!values.plan) throw new Error('start requires --plan <file.json>.');
  const kind = values.kind ?? 'worker';
  if (!['worker', 'review'].includes(kind)) throw new Error('--kind must be worker or review.');
  const allowNetwork = values['allow-network'] ?? false;
  if (allowNetwork && kind !== 'worker') throw new Error('--allow-network is only available for worker continuations.');
  const maxAttempts = positiveInteger(values['max-attempts'], 8, 1_000, 'max-attempts');
  const timeoutSeconds = positiveInteger(values['timeout-seconds'], defaultTimeoutSeconds, maxTimeoutSeconds, 'timeout-seconds');
  const steps = readPlan(resolve(values.plan));
  const instructionsSha256 = instructionDigest(steps);
  const repo = projectRoot(resolve(values.cwd || '.'));
  const sourceHead = commitAt(repo, 'HEAD');
  const base = values.base ? commitAt(repo, values.base) : sourceHead;
  const config = readConfig(repo);
  const home = sessionHome();
  const storage = resolveStateDirectory(plugin, resolve(values['state-dir'] ?? join(home, 'pstack', 'continuations')), 'installed plugin');
  const directory = mkdtempSync(join(prepareStateDirectory(repo, storage), 'continuation-'));
  mkdirSync(join(directory, 'steps'));
  const now = Date.now();
  const state = {
    schemaVersion: 1, id: basename(directory), host, plugin, instructionsSha256, sessionHome: home,
    kind, allowNetwork, repo, sourceHead, base, worktree: join(directory, 'worktree'),
    requestedModel: config.model ?? null, requestedReasoningEffort: config.effort ?? null,
    startedAt: new Date(now).toISOString(), deadline: new Date(now + timeoutSeconds * 1_000).toISOString(),
    limits: { maxAttempts, timeoutSeconds }, status: 'preparing', reason: null, initialized: false,
    steps: steps.map(({ id, skill, task }) => {
      const file = `steps/${id}.md`;
      writeFileSync(join(directory, file), task, { mode: 0o600 });
      return { id, skill, file, taskSha256: sha256(task), status: 'pending' };
    }),
    attempts: [],
  };
  save(directory, state);
  console.error(`Run directory: ${directory}`);
  return runPlan(directory);
}

function load(directory) {
  const state = readState(statePath(directory));
  if (state?.schemaVersion !== 1 || state.id !== basename(directory) || state.worktree !== join(directory, 'worktree')
      || !Array.isArray(state.steps) || !state.steps.length || !Array.isArray(state.attempts)
      || (state.allowNetwork !== undefined && typeof state.allowNetwork !== 'boolean')
      || !Number.isFinite(Date.parse(state.deadline)) || !Number.isInteger(state.limits?.maxAttempts)) {
    throw new Error('The continuation record is incomplete or has an unsupported format.');
  }
  return state;
}

function initializeWorktree(directory, state) {
  if (state.initialized) {
    if (projectRoot(state.worktree) !== realpathSync(state.worktree)
        || state.worktreeMetadataSha256 !== sha256(readFileSync(join(state.worktree, '.git')))) {
      throw new Error('The saved worktree is no longer available at its recorded path.');
    }
    return;
  }
  if (existsSync(state.worktree)) {
    throw new Error('The initial worktree was interrupted before its snapshot was saved. Inspect it before starting another run.');
  }
  if (state.kind === 'review') {
    state.snapshot = addReviewWorktree(state.repo, state.worktree, state.sourceHead, directory);
  } else {
    addWorktree(state.repo, state.worktree, state.base, join(directory, 'disabled-hooks'));
  }
  state.worktreeMetadataSha256 = sha256(readFileSync(join(state.worktree, '.git')));
  state.initialized = true;
  state.status = 'ready';
  save(directory, state);
}

function attemptFiles(directory, number) {
  const path = join(directory, 'attempts', String(number));
  return { path, events: join(path, 'events.jsonl'), stderr: join(path, 'stderr.log'), message: join(path, 'message.json') };
}

async function readTurn(directory, attempt) {
  const files = attemptFiles(directory, attempt.number);
  if (!existsSync(files.events)) return {};
  const events = await readCodexEvents(files.events, { allowPartial: true });
  if (attempt.sessionId && events.sessionId && attempt.sessionId !== events.sessionId) {
    throw new Error('Codex reported a different session from the one requested for this attempt.');
  }
  if (!events.sessionId || events.turn?.type !== 'turn.completed') return events;
  // An abruptly terminated runner may lose the last-message file after a full
  // terminal event has already arrived. Recover only from structured evidence.
  let report;
  try {
    report = readAgentReport(files.message);
  } catch (error) {
    if (!events.lastMessage) throw error;
    report = validateAgentReport(JSON.parse(events.lastMessage));
  }
  return { ...events, report };
}

function captureWorktree(state, attempt) {
  try {
    attempt.finalHead = commitAt(state.worktree, 'HEAD');
    attempt.gitStatus = worktreeStatus(state.worktree);
  } catch (error) {
    attempt.inspectionError = error.message;
  }
}

async function recordTurn(state, step, attempt, turn) {
  Object.assign(attempt, await codexModelEvidence(turn, state.worktree));
  attempt.sessionId = turn.sessionId ?? attempt.sessionId;
  attempt.finishedAt = new Date().toISOString();
  captureWorktree(state, attempt);
  if (turn.report) {
    attempt.report = turn.report;
    attempt.status = turn.report.status;
    if (turn.report.status === 'complete' && state.requestedModel && attempt.actualModel !== state.requestedModel) {
      attempt.status = 'needs-review';
      attempt.errorCategory = 'model-unverified';
      attempt.error = 'The reported model does not confirm the configured selection.';
    } else if (turn.report.status === 'complete') {
      step.status = 'complete';
      step.completedBy = attempt.number;
    }
  }
}

function previousProcessIsAlive(pid) {
  if (pid === null) return false;
  if (pidIsAlive(pid)) return true;
  if (process.platform === 'win32') return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

function activeProcessReason(attempt, assumeStopped) {
  if (assumeStopped || !previousProcessIsAlive(attempt.pid)) return null;
  return `Attempt ${attempt.number} still has a live process. Wait for it to stop, or use --assume-stopped only after confirming its process tree has stopped.`;
}

async function reconcileInterruptedLaunch(directory, state, step, attempt, { retryIncomplete, assumeStopped }) {
  const activeReason = activeProcessReason(attempt, assumeStopped);
  if (activeReason) return activeReason;
  let turn = {};
  try {
    turn = await readTurn(directory, attempt);
  } catch (error) {
    attempt.evidenceError = error.message;
  }
  if (turn.report?.status === 'complete') {
    await recordTurn(state, step, attempt, turn);
    attempt.recovered = true;
    save(directory, state);
    return null;
  }
  // A dead runner may have left descendants behind on Windows. Without a
  // recorded child PID there is an ambiguous launch window on either host.
  const stopUnconfirmed = !assumeStopped && (process.platform === 'win32' || attempt.pid === null);
  if (!retryIncomplete && (stopUnconfirmed || attempt.evidenceError)) {
    return `The prior launch could not be reconciled. Inspect attempt ${attempt.number} and confirm that its processes have stopped before using --retry-incomplete.`;
  }
  await recordTurn(state, step, attempt, turn);
  if (!turn.report) attempt.status = 'interrupted';
  save(directory, state);
  return null;
}

async function finalizeAttempt(directory, state, step, attempt) {
  let turn = {};
  try {
    turn = await readTurn(directory, attempt);
  } catch (error) {
    attempt.evidenceError = error.message;
  }
  const { code, stopped, stopError } = attempt.process;
  if (stopError || (code !== 0 && !stopped && turn.report?.status === 'complete')) {
    attempt.status = 'needs-review';
    attempt.error = stopError ?? 'Codex returned a complete report but its process failed. Reconcile this attempt before resuming.';
  } else if (!turn.report) {
    attempt.status = stopped === 'interrupted' ? 'interrupted' : stopped === 'timeout' ? 'limited' : 'failed';
    const startup = !stopped && code !== 0 && !turn.sessionId ? startupDiagnostic(attemptFiles(directory, attempt.number).stderr) : undefined;
    attempt.error = attempt.evidenceError ?? turn.turn?.error?.message ?? startup ?? 'Codex did not produce a completed structured report.';
  }
  await recordTurn(state, step, attempt, ['needs-review', 'failed'].includes(attempt.status) ? { ...turn, report: null } : turn);
}

async function launch(directory, state, step, context, previous, isInterrupted) {
  const task = markdown(join(directory, step.file));
  if (sha256(task) !== step.taskSha256) throw new Error(`Saved task ${step.id} has changed.`);
  const priorContext = previous
    ? `Review the current worktree and the saved evidence from attempt ${previous.number} at ${attemptFiles(directory, previous.number).path}. Reconcile edits and verification already performed for this step before taking further action.`
    : 'Start this step from the current worktree and its existing changes.';
  const completed = state.steps.filter(({ status }) => status === 'complete').map(({ id }) => id);
  const instructions = [
    `Continuation step: ${step.id}. ${priorContext}`,
    `Completed steps: ${completed.length ? completed.join(', ') : 'none'}. Leave their finished work in place and do not repeat those steps.`,
  ];
  const messages = readStepMessages(directory, step);
  const sessionId = previous?.sessionId ?? undefined;
  const number = state.attempts.length + 1;
  const files = attemptFiles(directory, number);
  const attempt = {
    number, stepId: step.id, pid: null, sessionId: sessionId ?? null,
    requestedProvider: 'codex', actualProvider: null, requestedModel: state.requestedModel, actualModel: null,
    modelSource: null, egress: state.allowNetwork ? 'enabled' : 'disabled', scopeCount: null,
    status: 'running', startedAt: new Date().toISOString(), sandbox: context.sandbox, artifacts: files,
    ...(step.messages?.length && { messageFiles: step.messages.map(({ file, sha256 }) => ({ file, sha256 })) }),
  };
  let prompt;
  if (sessionId) {
    const excluded = state.snapshot?.excludedUntracked ?? [];
    prompt = [
      ...instructions,
      `Continue in ${state.worktree} with the original plan and scope from this session. The fixed task is saved at ${join(directory, step.file)}.`,
      `If the earlier workflow instructions are unavailable, consult ${join(plugin, 'skills', step.skill, 'SKILL.md')} and ${join(plugin, 'docs', 'harness', 'codex.md')} from this installation.`,
      ...(excluded.length ? [`The review snapshot excluded these untracked paths: ${JSON.stringify(excluded)}. Report that coverage in your result.`] : []),
      'Use any supplemental user messages as context for this step. Preserve the original execution boundaries and leave integration to the parent.',
      'Return the required JSON with verification evidence. Report blocked or unavailable checks explicitly.',
      `Original task:\n${task}`,
      ...messages,
    ].join('\n\n');
  } else {
    const brief = [...instructions, task, ...messages].join('\n\n');
    prompt = makePrompt(plugin, { ...state, skill: step.skill }, brief, { resumed: Boolean(previous || completed.length) });
  }
  mkdirSync(dirname(files.path), { recursive: true });
  mkdirSync(files.path, { recursive: true });
  state.attempts.push(attempt);
  state.status = 'running';
  state.reason = null;
  save(directory, state);
  await yieldTurn();
  const remainingMs = Date.parse(state.deadline) - Date.now();
  if (isInterrupted() || remainingMs <= 0) {
    state.attempts.pop();
    return { status: isInterrupted() ? 'interrupted' : 'limited', error: 'Stopped before launching Codex.' };
  }
  try {
    attempt.process = await executeCodexTurn({
      context, prompt, artifacts: files, timeoutMs: remainingMs, sessionId,
      onSpawn(pid) { attempt.pid = pid; attempt.actualProvider = 'codex'; save(directory, state); },
    });
    // Record the process outcome before inspecting the report so a restart
    // cannot lose a failure to confirm that a Windows process tree stopped.
    save(directory, state);
  } catch (error) {
    // The launch itself can be ambiguous after a failure to save the PID.
    attempt.error = error.message;
    attempt.status = 'needs-review';
    return attempt;
  }

  await finalizeAttempt(directory, state, step, attempt);
  return attempt;
}

function limit(state) {
  if (Date.now() >= Date.parse(state.deadline)) return 'The run deadline has elapsed.';
  if (state.attempts.length >= state.limits.maxAttempts) return 'The run has used all allowed Codex launches.';
  return null;
}

async function runPlan(directory, { retryIncomplete = false, assumeStopped = false, timeoutSeconds, message } = {}) {
  return withRunLock(directory, async () => {
    const state = load(directory);
    if (state.steps.every(({ status }) => status === 'complete')) {
      return state.status === 'complete' ? { state, code: 0 } : finish(directory, state, 'complete');
    }
    if (state.host !== host || state.sessionHome !== sessionHome() || state.plugin !== plugin) {
      throw new Error('Resume on the same host with the original plugin directory and CODEX_HOME.');
    }
    if (state.instructionsSha256 !== instructionDigest(state.steps)) {
      throw new Error('The saved run requires its original plugin instructions.');
    }
    if (timeoutSeconds !== undefined) {
      state.deadline = new Date(Date.now() + timeoutSeconds * 1_000).toISOString();
      state.limits.timeoutSeconds = timeoutSeconds;
      save(directory, state);
    }
    let interrupted = false;
    const interrupt = () => { interrupted = true; };
    process.env.CODEX_HOME = state.sessionHome;
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    process.on('SIGHUP', interrupt);
    try {
      let context;
      let pendingMessage = message;
      for (const step of state.steps) {
        if (step.status === 'complete') continue;
        const previous = state.attempts.findLast((attempt) => attempt.stepId === step.id);
        if (previous?.status === 'running') {
          if (previous.process) {
            await finalizeAttempt(directory, state, step, previous);
          } else {
            const reason = await reconcileInterruptedLaunch(directory, state, step, previous, { retryIncomplete, assumeStopped });
            if (reason) return finish(directory, state, 'needs-review', reason);
          }
          if (step.status === 'complete') { save(directory, state); continue; }
        }

        if (interrupted) return finish(directory, state, 'interrupted', 'Stopped before starting another step.');
        if (pendingMessage !== undefined) {
          addStepMessage(directory, step, pendingMessage);
          pendingMessage = undefined;
          save(directory, state);
        }
        const exhausted = limit(state);
        if (exhausted) return finish(directory, state, 'limited', exhausted);
        if (previous && (previous.status === 'needs-review' || !previous.sessionId)) {
          if (!retryIncomplete) {
            return finish(directory, state, 'needs-review', `Inspect attempt ${previous.number} and resolve its current work before using --retry-incomplete.`);
          }
          if (!previous.process || previous.process.stopError) {
            const reason = activeProcessReason(previous, assumeStopped);
            if (reason) return finish(directory, state, 'needs-review', reason);
          }
        }
        try {
          if (!context) {
            initializeWorktree(directory, state);
            context = prepareCodexSession({
              repo: state.repo, worktree: state.worktree, plugin, kind: state.kind,
              allowNetwork: state.allowNetwork ?? false,
              selection: { model: state.requestedModel, effort: state.requestedReasoningEffort },
            });
          }
        } catch (error) {
          return finish(directory, state, 'failed', error.message);
        }
        const remainingMs = Date.parse(state.deadline) - Date.now();
        if (interrupted) return finish(directory, state, 'interrupted', 'Stopped before starting another step.');
        if (remainingMs <= 0) return finish(directory, state, 'limited', 'The run deadline has elapsed.');
        const attempt = await launch(directory, state, step, context, previous, () => interrupted);
        if (attempt.status !== 'complete') {
          return finish(directory, state, attempt.status, attempt.error ?? attempt.report?.summary);
        }
        state.status = 'ready';
        save(directory, state);
        if (interrupted || attempt.process?.stopped === 'interrupted') interrupted = true;
      }
      return finish(directory, state, 'complete');
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
      process.off('SIGHUP', interrupt);
    }
  });
}

const strings = (...names) => Object.fromEntries(names.map((name) => [name, { type: 'string' }]));

async function main([command, ...args]) {
  if (!command || command === '--help' || args.includes('--help')) {
    console.log(usage);
    return 0;
  }
  let result;
  if (command === 'start' || command === 'resume') assertOrchestrator();
  if (command === 'start') {
    const options = { ...strings('plan', 'cwd', 'kind', 'base', 'state-dir', 'max-attempts', 'timeout-seconds'),
      'allow-network': { type: 'boolean' } };
    const { values } = parseArgs({ args, options });
    result = await start(values);
  } else if (command === 'resume' || command === 'status') {
    const options = command === 'resume'
      ? { ...strings('run', 'message-file', 'timeout-seconds'),
        'retry-incomplete': { type: 'boolean' }, 'assume-stopped': { type: 'boolean' } }
      : strings('run');
    const { values } = parseArgs({ args, options });
    if (!values.run) throw new Error(`${command} requires --run <run-directory>.`);
    const directory = realpathSync(resolve(values.run));
    const timeout = values['timeout-seconds'];
    result = command === 'status' ? { state: load(directory), code: 0 }
      : await runPlan(directory, {
        retryIncomplete: values['retry-incomplete'],
        assumeStopped: values['assume-stopped'],
        timeoutSeconds: timeout === undefined ? undefined : positiveInteger(timeout, undefined, maxTimeoutSeconds, 'timeout-seconds'),
        message: readResumeMessage(values['message-file']),
      });
  } else {
    throw new Error(`Unknown command ${command}. See --help.`);
  }
  process.stdout.write(`${JSON.stringify(result.state, null, 2)}\n`);
  return result.code;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = error.code === 'PSTACK_RUN_LOCKED' ? 4 : 1;
}
