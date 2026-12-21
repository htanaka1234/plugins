import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, realpathSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { AgentError, assertExternalAuthorization, executionBudget, resolveAgent, withContainerDefault } from './agent-config.mjs';
import { checkExternalTransport, executeExternalTurn, externalProviders, prepareProviderWorkspace, probeExternal } from './agent-providers.mjs';
import { captureScope, importWorkerFiles, medium, readScope, scopedDiff, scopedPrompt, seedScopeWorkspace } from './agent-scope.mjs';
import { markdown, readPromptInstructions } from './codex-session.mjs';
import { readConfig, stateDirectory } from './common.mjs';
import { readState, withRunLock, writeState } from './continuation-state.mjs';
import { commitAt, prepareStateDirectory, projectRoot, resolveStateDirectory } from './worktree.mjs';

const host = { hostname: hostname(), platform: process.platform, distro: process.env.WSL_DISTRO_NAME ?? null };
const fallbackErrors = new Set(['cli-unavailable', 'unsupported-version', 'authentication', 'model-unavailable']);
const sessionIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const hash = (text) => createHash('sha256').update(text).digest('hex');

function workspaceIdentity(path) {
  const { dev, ino, birthtimeMs } = statSync(path, { bigint: true });
  return [dev, ino, birthtimeMs].join(':');
}

export function runMetadata(request, selection) {
  return {
    taskId: request.id ?? null, panelIndex: request.panelIndex, parentRunId: request.parentRunId ?? null,
    requestedProvider: request.requestedProvider ?? selection.provider, actualProvider: null,
    requestedModel: request.originalSelection ? request.originalSelection.model : selection.model ?? null,
    requestedReasoningEffort: request.originalSelection ? request.originalSelection.effort : selection.effort ?? null,
    ...(request.originalSelection && { selectedModel: selection.model ?? null }),
    ...(request.excludeProviders && { excludeProviders: request.excludeProviders }),
    ...(request.excludeVendors && { excludeVendors: request.excludeVendors }),
    actualModel: null, modelSource: null, cliVersion: null, role: selection.role, workflow: selection.workflow,
    sessionId: null, response: null, changedFiles: [], verification: [],
    error: null, errorCategory: null, exitCode: null,
  };
}

export function timeoutSeconds(request, budget, fallback = budget.workerTimeoutSeconds) {
  const value = request.timeoutSeconds === undefined ? fallback : Number(request.timeoutSeconds);
  if (!Number.isInteger(value) || value < 1 || value > 86_400) {
    throw new Error('--timeout-seconds must be an integer from 1 to 86400.');
  }
  return Math.min(value, budget.workerTimeoutSeconds, budget.timeoutSeconds);
}

function blockedStatus(category) {
  if (category === 'interrupted') return 'interrupted';
  return ['external-consent-required', 'permission-unsupported', 'permission-denied', 'unsupported-version', 'provider-disabled',
    'incompatible-provider', 'cli-unavailable', 'authentication', 'model-unavailable', 'rate-limit', 'budget', 'scope-rejected',
    'session-unavailable', 'transport-unavailable'].includes(category) ? 'blocked' : 'failed';
}

function recordFailure(result, error) {
  result.cliVersion ??= error.version ?? null;
  result.errorCategory = error.category ?? 'adapter-failed';
  result.error = error instanceof AgentError ? error.message : 'The adapter could not prepare or inspect this run.';
  result.status = blockedStatus(result.errorCategory);
  result.mayHaveRun ||= Boolean(error.mayHaveRun);
}

export function exitStatus(result) {
  return { complete: 0, failed: 1, blocked: 2, interrupted: 130 }[result.status] ?? 1;
}

export function makeCallBudget(maxCalls, initial = 0, onReserve) {
  let count = initial;
  return {
    reserve(taskId) {
      if (count >= maxCalls) throw new AgentError('budget', 'The agent call budget is exhausted.');
      count++;
      onReserve?.(taskId);
    },
    get count() { return count; },
  };
}

export async function runExternal(request, { repo, selection, plugin, budget, callBudget, deadline, providerSettings,
  abortSignal, approvedScope, resume, beforeDispatch, inspectResult } = {}) {
  const state = prepareStateDirectory(repo, resolve(request.stateDir ?? stateDirectory()));
  const runDirectory = mkdtempSync(join(state, 'agent-'));
  const worktree = resume?.worktree ?? join(runDirectory, 'workspace');
  const result = {
    id: basename(runDirectory), kind: request.kind, skill: request.skill, repo, worktree, host, base: null, sourceHead: null,
    ...runMetadata(request, selection), resumeOf: resume?.runId ?? null,
    scope: [], snapshot: null, baseline: null, dispatchPhase: 'before-send', mayHaveRun: false, attempts: [],
    startedAt: new Date().toISOString(), permission: 'scoped', osReadOnly: false,
    unverified: ['The parent must verify all agent claims, test results and proposed changes.'],
    artifacts: {
      result: join(runDirectory, 'result.json'), diagnostic: join(runDirectory, 'diagnostic.json'),
      diff: null,
    },
  };
  let baseline = resume?.baseline;
  const container = request.agyContainer !== undefined;
  // Batch capture may precede the child run. All marks use the same process clock.
  const timeline = container && request.kind === 'worker' ? { origin: performance.timeOrigin } : undefined;
  const limits = request.agyWorkerLimits === 'medium' ? { profile: request.agyContainer, ...medium } : undefined;
  let release;
  const cwd = worktree;
  try {
    assertExternalAuthorization(repo, request, providerSettings);
    if (container) {
      result.permission = 'agy-container';
      if (selection.provider !== 'agy' || !['review', 'worker'].includes(request.kind) || resume
          || (selection.role === 'judge' && (!request.excludeProviders?.length || !request.excludeVendors?.length))
          || (request.kind !== 'review' && (selection.role === 'judge' || request.excludeProviders?.length || request.excludeVendors?.length))) {
        throw new AgentError('permission-unsupported', 'The agy container supports fresh reviews and workers. Judges require a review with author provider and vendor exclusions.');
      }
    }
    if (!externalProviders.includes(selection.provider)) throw new AgentError('incompatible-provider', 'Unsupported external provider.');
    const sourceHead = resume?.sourceHead ??
      (request.kind === 'review' ? approvedScope?.sourceHead : undefined) ?? commitAt(repo, 'HEAD');
    result.sourceHead = sourceHead;
    result.base = resume?.base ?? (request.base ? commitAt(repo, request.base) : sourceHead);
    result.scope = resume?.scope ?? approvedScope?.entries.map(entry => entry.path) ?? readScope(request.scopeFile, limits);
    if (request.kind === 'worker' && !result.scope.length) {
      throw new AgentError('scope-rejected', 'An editable task requires a nonempty approved source scope.');
    }
    const scope = resume ? { id: resume.snapshot.id, entries: [] }
      : approvedScope ?? captureScope(repo, result.base, result.scope, request.kind, result.sourceHead, limits);
    result.snapshot = { id: scope.id };
    if (timeline) {
      timeline.scopeStart = scope.scopeStart;
      timeline.scopeEnd = scope.scopeEnd;
      timeline.prepareStart = performance.now();
    }
    if (limits) result.workerLimits = limits;
    const task = request.task ?? markdown(request.taskFile);
    if (!task.trim()) throw new AgentError('scope-rejected', 'The task file is empty.');
    result.taskSha256 = hash(task);
    const instructions = request.companion ? [] : readPromptInstructions(plugin, request.skill, { relativeLabels: true });
    const prompt = scopedPrompt({ task, taskFile: request.taskFile, scope: resume && request.kind === 'worker'
      ? { ...scope, entries: result.scope.map((path) => ({ path })) } : scope,
    kind: request.kind, role: selection.role, instructions, companion: request.companion });
    if (timeline) timeline.seedStart = performance.now();
    if (!resume) baseline = await seedScopeWorkspace(cwd, scope, request.companion ? 'review' : request.kind);
    if (timeline) timeline.seedEnd = performance.now();
    result.baseline = baseline;
    const controls = prepareProviderWorkspace(selection.provider, cwd, request.kind, !resume);
    if (baseline && resume) scopedDiff(cwd, baseline, result.scope, join(runDirectory, 'before.diff'), controls);
    const target = providerSettings?.container;
    const profile = target?.profile === request.agyContainer && target?.engine === request.agyEngine
      ? target?.registration ?? request.agyContainer : request.agyContainer;
    if (timeline) timeline.guestStart = performance.now();
    const probe = container
      ? await (await import('./agy-container.mjs')).prepareContainer({ ...request, agyContainer: profile }, { selection, deadline, abortSignal, limits, timeline })
      : await probeExternal(selection.provider, { cwd, selection, deadline, abortSignal });
    release = probe.release;
    result.cliVersion = probe.version;
    result.authentication = probe.authentication;
    result.capabilities = probe.capabilities;
    await checkExternalTransport(selection.provider, { deadline, abortSignal });
    for (let retry = 0; retry <= budget.maxRetries; retry++) {
      const timeLeft = deadline - performance.now();
      if (abortSignal?.aborted) throw new AgentError('interrupted', 'The owning run was interrupted.');
      if (timeLeft <= 0) throw new AgentError('timeout', 'The agent deadline expired before dispatch.');
      callBudget.reserve(request.id);
      if (probe.transfer) {
        result.guestWorkspace = 'seeding';
        writeState(result.artifacts.result, { ...result, status: 'running' });
        timeline.transferStart = performance.now();
        await probe.transfer('seed-work', scope.entries);
        timeline.transferEnd = performance.now();
        result.guestWorkspace = 'seeded';
      }
      Object.assign(result, await executeExternalTurn({
        probe, cwd, kind: request.kind, selection, prompt, sessionId: resume?.sessionId, companion: request.companion,
        timeoutMs: deadline - performance.now(), abortSignal,
        onStart() { result.actualProvider = selection.provider; },
        onDispatch() {
          if (abortSignal?.aborted) throw new AgentError('interrupted', 'The owning run was interrupted.');
          if (performance.now() >= deadline) throw new AgentError('timeout', 'The agent deadline expired before dispatch.');
          beforeDispatch?.();
          if (timeline) timeline.dispatch = performance.now();
          result.dispatchPhase = 'sent';
          result.mayHaveRun = true;
          writeState(result.artifacts.result, { ...result, status: 'running' });
        },
      }));
      if (timeline) timeline.turnEnd = performance.now();
      result.exitCode = result.process.code;
      result.attempts.push({ errorCategory: result.errorCategory, dispatchPhase: result.dispatchPhase, exitCode: result.exitCode });
      if (probe.transfer && !result.errorCategory) {
        importWorkerFiles(cwd, scope.entries, await probe.transfer('collect-work', scope.entries), limits);
        timeline.collectEnd = performance.now();
        result.guestWorkspace = 'collected';
      }
      if (container || request.companion || result.errorCategory !== 'transient' || result.mayHaveRun) break;
    }
    result.status = result.errorCategory ? blockedStatus(result.errorCategory) : 'complete';
  } catch (error) {
    recordFailure(result, error);
  } finally {
    if (release) {
      try { await release(); } catch {
        result.unverified.push('Guest workspace cleanup was not confirmed. Stop the container after active tasks finish.');
        if (result.status === 'complete') recordFailure(result, new AgentError('transport-unavailable', 'Guest cleanup failed.', true));
      }
    }
  }
  if (baseline && result.mayHaveRun && (!container || result.guestWorkspace === 'collected')) {
    try {
      if (timeline) timeline.diffStart = performance.now();
      const controls = prepareProviderWorkspace(selection.provider, cwd, request.kind, false);
      const evidence = scopedDiff(cwd, baseline, result.scope, join(runDirectory, 'changes.diff'), controls, limits);
      if (timeline) timeline.diffEnd = performance.now();
      result.changedFiles = evidence.changedFiles;
      result.artifacts.diff = evidence.diff;
    } catch (error) {
      result.unverified.push('The retained workspace could not be exported as a scope-checked diff.');
      if (result.status === 'complete') recordFailure(result, error);
      else if (error instanceof AgentError) result.unverified.push(error.message);
    }
  }
  inspectResult?.(request, result);
  result.finishedAt = new Date().toISOString();
  writeState(result.artifacts.diagnostic, {
    timeline, process: result.process ?? null, attempts: result.attempts, errorCategory: result.errorCategory,
    dispatchPhase: result.dispatchPhase, mayHaveRun: result.mayHaveRun,
  });
  writeState(result.artifacts.result, result);
  if (!container && !resume && result.status === 'complete' && sessionIdPattern.test(result.sessionId)) {
    writeState(join(runDirectory, 'session.json'), {
      runId: result.id, repo, worktree, host, selection, kind: request.kind, skill: request.skill,
      excludeProviders: request.excludeProviders ?? [], excludeVendors: request.excludeVendors ?? [],
      sessionId: result.sessionId, base: result.base, sourceHead: result.sourceHead, baseline,
      workspaceIdentity: workspaceIdentity(worktree),
      snapshot: result.snapshot, scope: result.scope, status: 'ready', latestRunId: result.id,
    });
  }
  return result;
}

export async function dispatchRun(request, { plugin, runCodex, deadline = Infinity, abortSignal,
  selection, repo = projectRoot(resolve(request.cwd ?? '.')), config = readConfig(repo), approvedScope, callBudget,
  assertSelection, inspectResult } = {}) {
  const budget = executionBudget(config);
  const selected = selection ?? resolveAgent(config, request);
  if (selected.provider === 'agy') request = withContainerDefault(request, config);
  if (request.agyContainer !== undefined && selected.provider !== 'agy') {
    throw new AgentError('incompatible-provider', '--agy-container requires the agy provider.');
  }
  if (request.agyWorkerLimits !== undefined && (request.agyWorkerLimits !== 'medium' ||
      request.agyContainer === undefined || request.kind !== 'worker' || request.companion ||
      (request.parentRunId && !approvedScope))) {
    throw new AgentError('permission-unsupported', '--agy-worker-limits medium requires an agy container worker.');
  }
  assertSelection?.(request, selected);
  const standaloneCodex = selected.provider === 'codex' && !config.budget && !request.parentRunId;
  const limits = standaloneCodex ? { workerTimeoutSeconds: 86400, timeoutSeconds: 86400 } : budget;
  const workerDeadline = Math.min(deadline, performance.now() + timeoutSeconds(request, limits, budget.workerTimeoutSeconds) * 1000);
  const calls = callBudget ?? makeCallBudget(budget.maxCalls);
  if (selected.provider === 'codex') {
    calls.reserve();
    return runCodex(request, { repo, selection: selected, deadline: workerDeadline, abortSignal, approvedScope });
  }
  const result = await runExternal(request, { repo, selection: selected, plugin, budget, providerSettings: config.providers[selected.provider],
    deadline: workerDeadline, abortSignal, callBudget: calls, approvedScope, inspectResult });
  if (request.agyContainer !== undefined || config.fallback !== 'codex' || request.provider || request.parentRunId
      || request.excludeProviders?.length || request.excludeVendors?.length
      || !fallbackErrors.has(result.errorCategory) || result.mayHaveRun || config.providers?.codex?.enabled === false) return result;
  const codex = resolveAgent(config, { ...request, provider: 'codex', model: undefined, effort: undefined });
  calls.reserve();
  return runCodex({ ...request, requestedProvider: selected.provider, fallbackFrom: result.id,
    originalSelection: { model: result.requestedModel, effort: result.requestedReasoningEffort } }, {
    repo, selection: codex, deadline: workerDeadline, abortSignal, approvedScope,
  });
}

export async function resumeExternal(request, { plugin, assertSelection, inspectResult }) {
  const repo = projectRoot(resolve(request.cwd ?? '.'));
  const state = resolveStateDirectory(repo, resolve(request.stateDir ?? stateDirectory()));
  const directory = realpathSync(request.runDirectory);
  if (relative(state, dirname(directory)) !== '' || !/^agent-[a-zA-Z0-9]+$/.test(basename(directory))) {
    throw new AgentError('session-unavailable', 'Resume requires an original agent run directory directly under the configured state directory.');
  }
  return withRunLock(directory, async () => {
    const sessionFile = join(directory, 'session.json');
    if (!lstatSync(sessionFile, { throwIfNoEntry: false })?.isFile()) {
      throw new AgentError('session-unavailable', 'The run has no eligible external session checkpoint.');
    }
    const session = readState(sessionFile);
    const workspace = join(directory, 'workspace');
    if (session.repo !== repo || session.worktree !== workspace || !session.host ||
        Object.keys(host).some((key) => session.host[key] !== host[key]) || !sessionIdPattern.test(session.sessionId) ||
        session.runId !== basename(directory) || relative(workspace, realpathSync(workspace)) !== '' ||
        session.workspaceIdentity !== workspaceIdentity(workspace) ||
        !externalProviders.includes(session.selection?.provider) || session.status !== 'ready') {
      throw new AgentError('session-unavailable', 'The saved session cannot be verified, or an earlier turn may already have executed.');
    }
    const config = readConfig(repo);
    const { selection, excludeProviders, excludeVendors } = session;
    if (!(Array.isArray(excludeProviders) && Array.isArray(excludeVendors)) &&
        (selection.role === 'judge' || excludeProviders !== undefined || excludeVendors !== undefined)) {
      throw new AgentError('vendor-unverified', 'The saved session does not preserve the judge exclusions.');
    }
    const resumedRequest = { ...request, cwd: repo, kind: session.kind, skill: session.skill,
      stateDir: state, parentRunId: session.runId, excludeProviders, excludeVendors };
    resolveAgent(config, { ...selection, workflow: selection.workflow ?? undefined, excludeProviders });
    assertSelection(resumedRequest, selection);
    const providerSettings = config.providers[selection.provider];
    if (providerSettings.container) {
      throw new AgentError('permission-unsupported', 'Cannot resume a host session with a container default. Start a fresh task.');
    }
    assertExternalAuthorization(repo, resumedRequest, providerSettings);
    const budget = executionBudget(config);
    const result = await runExternal(resumedRequest, {
      repo, selection, plugin, budget, providerSettings, resume: session, callBudget: makeCallBudget(budget.maxCalls),
      deadline: performance.now() + timeoutSeconds(request, budget) * 1000,
      inspectResult,
      beforeDispatch() { writeState(sessionFile, { ...session, status: 'in-flight' }); },
    });
    if (result.status === 'complete' || !result.mayHaveRun) {
      writeState(sessionFile, { ...session, latestRunId: result.id });
    } else {
      writeState(sessionFile, { ...session, status: 'uncertain', latestRunId: result.id });
    }
    return result;
  });
}
