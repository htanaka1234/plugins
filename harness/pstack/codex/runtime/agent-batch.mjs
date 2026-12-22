import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { AgentError, assertExternalAuthorization, configuredRole, executionBudget, resolveAgent, withContainerDefault } from './agent-config.mjs';
import { dispatchRun, makeCallBudget } from './agent-run.mjs';
import { captureScope, medium, readScope } from './agent-scope.mjs';
import { readConfig, stateDirectory } from './common.mjs';
import { markdown } from './codex-session.mjs';
import { readState, withRunLock, writeState } from './continuation-state.mjs';
import { commitAt, prepareStateDirectory, projectRoot } from './worktree.mjs';

const taskKeys = ['id', 'kind', 'skill', 'taskFile', 'role', 'provider', 'model', 'effort', 'scopeFile', 'base',
  'panelIndex', 'signals', 'timeoutSeconds', 'excludeProviders', 'excludeVendors'];
const vendors = { codex: 'openai', claude: 'anthropic', agy: 'google' };

export function modelVendor(model) {
  if (typeof model !== 'string') return null;
  if (/^(?:claude)(?:[ ./-]|$)/i.test(model)) return 'anthropic';
  if (/^(?:gemini)(?:[ ./-]|$)/i.test(model)) return 'google';
  if (/^(?:gpt|o[134])(?:[ ./-]|$)/i.test(model)) return 'openai';
  return null;
}

function reference(root, value) {
  if (typeof value !== 'string' || !value || isAbsolute(value)) throw new Error('Batch file references must be relative to the plan.');
  const target = realpathSync(resolve(root, value));
  const path = relative(root, target);
  if (!path || path === '..' || path.startsWith('../') || path.startsWith('..\\') || isAbsolute(path)) {
    throw new Error('A batch file reference leaves the plan directory.');
  }
  return target;
}

function planAt(path) {
  const plan = readState(path);
  if (!plan || typeof plan !== 'object' || Object.keys(plan).some((key) => !['workflow', 'requireDistinctProviders', 'tasks'].includes(key)) ||
      !/^[a-z0-9][a-z0-9-]*$/.test(plan.workflow ?? '') || !Array.isArray(plan.tasks) || !plan.tasks.length || plan.tasks.length > 32) {
    throw new Error('The batch plan needs a workflow and one to 32 tasks.');
  }
  if (plan.requireDistinctProviders !== undefined &&
      (!Number.isInteger(plan.requireDistinctProviders) || plan.requireDistinctProviders < 2 || plan.requireDistinctProviders > 3)) {
    throw new Error('requireDistinctProviders must be 2 or 3 when provided.');
  }
  const seen = new Set();
  for (const task of plan.tasks) {
    if (!task || typeof task !== 'object' || Object.keys(task).some((key) => !taskKeys.includes(key)) ||
        typeof task.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/.test(task.id) ||
        seen.has(task.id) || !['review', 'worker'].includes(task.kind) || !/^[a-z0-9][a-z0-9-]*$/.test(task.skill ?? '')) {
      throw new Error('Batch tasks require unique IDs, review or worker kind, and a skill name.');
    }
    seen.add(task.id);
    task.taskFile = reference(dirname(path), task.taskFile);
    if (task.scopeFile !== undefined) task.scopeFile = reference(dirname(path), task.scopeFile);
  }
  return plan;
}

function judgeExclusions(request) {
  const { excludeProviders = [], excludeVendors = [] } = request;
  if (!Array.isArray(excludeVendors) || excludeVendors.some((vendor) => !Object.values(vendors).includes(vendor))) {
    throw new AgentError('incompatible-provider', 'Unknown author model vendor.');
  }
  if (excludeProviders.includes('agy') && !excludeVendors.length) {
    throw new AgentError('vendor-unverified', 'Identify the observed author vendor when excluding an Antigravity author.');
  }
  return [...excludeVendors, ...excludeProviders.filter((id) => id !== 'agy').map((id) => vendors[id])];
}

export function assertJudgeSelection(request, selection) {
  const excluded = judgeExclusions(request);
  if (selection.workflow === 'arena' && selection.role === 'judge' &&
      (request.kind !== 'review' || !request.excludeProviders?.length || !request.excludeVendors?.length)) {
    throw new AgentError('vendor-unverified', 'Arena judging requires a review with observed author providers and vendors.');
  }
  if (!excluded.length) return;
  const vendor = selection.provider === 'claude' ? 'anthropic' : modelVendor(selection.model);
  if (!vendor || excluded.includes(vendor)) {
    throw new AgentError('incompatible-provider', 'The judge requires a pinned, identifiable model from a different vendor.');
  }
}

export function enforceJudgeResult(request, result) {
  result.actualVendor = modelVendor(result.actualModel);
  const excluded = judgeExclusions(request);
  if (result.status !== 'complete') return result;
  if (excluded.length && (!result.actualVendor || excluded.includes(result.actualVendor))) {
    result.status = 'blocked';
    result.errorCategory = 'vendor-unverified';
    result.error = 'The observed judge model could not be verified as a different vendor.';
  } else if ((result.requestedModel || request.panelIndex !== undefined || (excluded.length && request.agyContainer))
      && (!result.actualModel || result.actualModel !== result.requestedModel)) {
    result.status = 'blocked';
    result.errorCategory = 'model-unverified';
    result.error = 'The reported model does not confirm the configured selection.';
  }
  return result;
}

function hasDistinctProviderVendors(results, required) {
  if (required === 0) return true;
  if (results.length < required) return false;
  return results.some(({ actualProvider, actualVendor }, index) => {
    if (!actualProvider || !actualVendor) return false;
    const remaining = results.slice(index + 1).filter((result) =>
      result.actualProvider !== actualProvider && result.actualVendor !== actualVendor);
    return hasDistinctProviderVendors(remaining, required - 1);
  });
}

function expandPanels(plan, config) {
  const groups = new Map();
  plan.tasks = plan.tasks.flatMap((task) => {
    const role = task.role ?? (task.kind === 'worker' ? 'implementer' : 'reviewer');
    const panel = configuredRole(config, plan.workflow, role);
    if (!Array.isArray(panel)) return [task];
    const excluded = judgeExclusions(task);
    const eligible = panel.flatMap(({ provider = 'codex', model }, index) =>
      task.excludeProviders?.includes(provider) || excluded.includes(modelVendor(model)) ? [] : [index]);
    if (!eligible.length) throw new Error('No eligible panel member for ' + task.id);
    const key = JSON.stringify([role, task.kind, task.skill, task.taskFile, task.scopeFile, task.base, eligible]);
    if (task.panelIndex === undefined) {
      if (groups.has(key)) throw new Error('Duplicate panel template for ' + task.id);
      groups.set(key, new Set());
      if (task.provider || task.model) throw new Error('Specify panelIndex for a pinned panel task: ' + task.id);
      return eligible.map((panelIndex) => ({ ...task, id: task.id + '-' + panelIndex, panelIndex }));
    }
    if (!groups.has(key)) groups.set(key, new Set(eligible));
    if (!groups.get(key).delete(task.panelIndex)) throw new Error('Duplicate or ineligible panelIndex for ' + task.id);
    return [task];
  });
  for (const missing of groups.values()) {
    if (missing.size) throw new Error('Missing panelIndex: ' + [...missing].join(', '));
  }
  const ids = plan.tasks.map(({ id }) => id);
  if (ids.length > 32 || new Set(ids).size !== ids.length || ids.some((id) => id.length > 64)) {
    throw new Error('Expanded panels require at most 32 unique task IDs of up to 64 characters.');
  }
}

function addParallelCompanions(plan, config) {
  const rule = config.parallelCompanion;
  if (!rule) return;
  const groups = new Map();
  for (const task of plan.tasks) {
    if (task.role === 'judge' || task.excludeProviders || task.excludeVendors) continue;
    let selected;
    try {
      selected = resolveAgent(config, { ...task, workflow: plan.workflow });
    } catch {
      continue;
    }
    const key = JSON.stringify([task.kind, selected.role, task.skill, task.taskFile, task.scopeFile, task.base]);
    if (!groups.has(key)) groups.set(key, new Map());
    groups.get(key).set(selected.provider + '/' + selected.model, task);
  }
  for (const group of groups.values()) {
    if (!rule.whenModels.every((model) => group.has('codex/' + model)) || group.has(rule.provider + '/' + rule.model)) continue;
    const { kind, role, skill, taskFile, scopeFile, base } = group.get('codex/' + rule.whenModels[0]);
    const id = 'companion-' + plan.tasks.length;
    if (plan.tasks.length >= 32 || plan.tasks.some((task) => task.id === id)) {
      throw new Error('Cannot allocate parallel companion ' + id + '.');
    }
    plan.tasks.push({ id, kind, role, skill, taskFile, scopeFile, base, provider: rule.provider,
      model: rule.model, effort: rule.effort, companion: true });
  }
}

// Reserve the worst case for both directions before any worker is dispatched.
// Completed workers keep their reservations when a batch is recovered.
function mediumBatch(options, plan, scopePaths, budget) {
  if (options.agyWorkerLimits !== 'medium' || !options.agyContainer || !['docker', 'podman'].includes(options.agyEngine)) {
    throw new AgentError('permission-unsupported', 'A medium batch requires an agy container with a pinned docker or podman engine.');
  }
  const maxPaths = 2 * medium.paths;
  const maxBytes = 2 * medium.totalBytes;
  const paths = new Set();
  let reservedBytes = 0;
  for (const task of plan.tasks) {
    if (task.kind !== 'worker' || task.companion) {
      throw new AgentError('permission-unsupported', 'Medium batches only support agy container workers.');
    }
    const names = scopePaths.get(task.id);
    if (!names?.length) throw new AgentError('scope-rejected', 'Every medium worker needs a nonempty scope.');
    for (const name of names) {
      const key = name.normalize('NFC').toLowerCase();
      if (paths.has(key)) throw new AgentError('scope-rejected', 'Medium worker write scopes overlap.');
      paths.add(key);
    }
    reservedBytes += Math.min(medium.totalBytes, names.length * medium.fileBytes);
  }
  for (const path of paths) {
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      if (paths.has(path.slice(0, i))) throw new AgentError('scope-rejected', 'Medium worker file and directory paths overlap.');
    }
  }
  if (paths.size > maxPaths) throw new AgentError('budget', 'Medium batch exceeds 256 paths.');
  if (reservedBytes > maxBytes) throw new AgentError('budget', 'Medium batch reservations exceed 2 MiB per direction.');
  if (plan.tasks.length > budget.maxCalls) throw new AgentError('budget', 'Medium batch exceeds the configured call budget.');
  return { policy: 'medium-batch-v1', worker: { profile: options.agyContainer, ...medium }, engine: options.agyEngine,
    maxPaths, maxBytes, paths: paths.size, reservedBytes, concurrency: Math.min(2, budget.concurrency, budget.perProvider.agy) };
}

export async function runBatch(options, context) {
  const plan = planAt(realpathSync(options.plan));
  const repo = projectRoot(resolve(options.cwd ?? '.'));
  const config = readConfig(repo);
  options = withContainerDefault(options, config);
  expandPanels(plan, config);
  addParallelCompanions(plan, config);
  const budget = executionBudget(config);
  const state = prepareStateDirectory(repo, resolve(options.stateDir ?? stateDirectory()));
  const directory = options.resumeBatch ? realpathSync(options.resumeBatch) : mkdtempSync(join(state, 'batch-'));
  if (relative(state, dirname(directory)) !== '' || !/^batch-[a-zA-Z0-9]+$/.test(basename(directory))) {
    throw new AgentError('session-unavailable', 'Batch recovery requires an original batch directory under the configured state directory.');
  }
  return withRunLock(directory, () => runBatchTasks(options, context, {
    plan, repo, config, budget, state, directory,
  }));
}

async function runBatchTasks(options, context, { plan, repo, config, budget, state, directory }) {
  const parentRunId = basename(directory);
  const file = join(directory, 'result.json');
  const batchHead = commitAt(repo, 'HEAD');
  const host = [hostname(), process.platform, process.env.WSL_DISTRO_NAME ?? null];
  const briefs = new Map(plan.tasks.map(({ id, taskFile }) => [id, markdown(taskFile)]));
  const expanded = options.agyWorkerLimits !== undefined;
  const scopePaths = new Map(plan.tasks.filter(({ scopeFile }) => scopeFile)
    .map(({ id, scopeFile }) => [id, readScope(scopeFile, expanded ? medium : undefined)]));
  const limits = expanded ? mediumBatch(options, plan, scopePaths, budget) : undefined;
  const identity = [plan, config, [...briefs], [...scopePaths]];
  if (options.agyContainer !== undefined) identity.push(['agy-container-v1', options.agyContainer, options.agyEngine ?? 'auto']);
  const bases = new Map();
  if (limits) {
    for (const task of plan.tasks) bases.set(task.id, task.base ? commitAt(repo, task.base) : batchHead);
    identity.push(limits, [...bases]);
  }
  const recovered = options.resumeBatch ? readState(file) : null;
  // Old batches only recorded the aggregate count. Keep their conservative
  // dispatching semantics; never infer which in-flight job spent a call.
  const tracked = limits && (!recovered || Object.hasOwn(recovered, 'reservedTaskIds'));
  if (tracked) identity.push('per-task-reservations-v1');
  const signature = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  if (limits && options.resumeBatch && (!recovered || JSON.stringify(recovered.batchLimits) !== JSON.stringify(limits) ||
      !Array.isArray(recovered.tasks) || recovered.tasks.length !== plan.tasks.length ||
      plan.tasks.some(({ id }, i) => recovered.tasks[i]?.taskId !== id))) {
    throw new AgentError('session-unavailable', 'The saved medium batch policy or task inventory changed.');
  }
  if (recovered && (recovered.id !== parentRunId || recovered.repo !== repo || recovered.sourceHead !== batchHead ||
      recovered.signature !== signature || JSON.stringify(recovered.host) !== JSON.stringify(host) ||
      !Number.isInteger(recovered.calls) || recovered.calls < 0 || recovered.calls > budget.maxCalls ||
      !Number.isFinite(recovered.deadlineAt) || !Array.isArray(recovered.tasks))) {
    throw new AgentError('session-unavailable', 'The batch host, scope, task, checkout or budget identity changed.');
  }
  const savedIds = tracked && recovered ? recovered.reservedTaskIds : [];
  const reserved = new Set(Array.isArray(savedIds) ? savedIds : []);
  if (tracked && recovered) {
    const inconsistent = recovered.tasks.some(task => {
      const spent = reserved.has(task.taskId);
      const exposed = task.guestWorkspace || task.mayHaveRun || task.dispatchPhase === 'sent';
      if (['queued', 'preparing'].includes(task.status)) return spent || exposed;
      return !spent && (exposed || ['complete', 'dispatching'].includes(task.status));
    });
    if (!Array.isArray(savedIds) || savedIds.length !== recovered.calls || reserved.size !== recovered.calls ||
        savedIds.some(id => !bases.has(id)) || inconsistent) {
      throw new AgentError('session-unavailable', 'The batch call reservations and task states disagree.');
    }
  }
  const deadlineAt = recovered?.deadlineAt ?? Date.now() + budget.timeoutSeconds * 1000;
  const deadline = performance.now() + (deadlineAt - Date.now());
  const outcomes = new Map((recovered?.tasks ?? []).map((task) => [task.taskId, task]));
  const calls = makeCallBudget(budget.maxCalls, recovered?.calls ?? 0, taskId => {
    if (tracked) {
      // Publish the task and its call count together before any guest transfer.
      reserved.add(taskId);
      outcomes.get(taskId).status = 'dispatching';
    }
    persist();
  });
  const controller = new AbortController();
  const abort = () => controller.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, abort);
  const live = new Map();
  const pending = [];
  const counts = new Map();
  const scopes = new Map();
  const reviewSnapshots = new Map();
  const swarmPaths = new Set();
  let arenaBrief;
  const sharedReview = ['arena', 'interrogate'].includes(plan.workflow);

  function failed(request, error) {
    outcomes.set(request.id, { taskId: request.id, requestedProvider: request.provider ?? null, actualProvider: null,
      status: error.category === 'interrupted' ? 'interrupted' : 'blocked',
      errorCategory: error.category ?? 'task-invalid', error: error.message, mayHaveRun: false });
  }

  function persist(final = false) {
    const evidence = plan.tasks.map(({ id, panelIndex }) => {
      const outcome = outcomes.get(id);
      return outcome && { ...outcome, panelIndex };
    }).filter(Boolean);
    const completed = evidence.filter(({ status }) => status === 'complete');
    const providerCount = new Set(completed.map(({ actualProvider }) => actualProvider).filter(Boolean)).size;
    const vendorCount = new Set(completed.map(({ actualVendor }) => actualVendor).filter(Boolean)).size;
    const crossVendor = plan.requireDistinctProviders === undefined ? null : {
      required: plan.requireDistinctProviders, observedProviders: providerCount, observedVendors: vendorCount,
      fulfilled: hasDistinctProviderVendors(completed, plan.requireDistinctProviders),
    };
    const status = !final ? 'running' : controller.signal.aborted ? 'interrupted'
      : completed.length === plan.tasks.length && (crossVendor === null || crossVendor.fulfilled) ? 'complete' : 'blocked';
    const panels = plan.tasks.filter((task) => task.panelIndex !== undefined);
    const missing = panels.filter(({ id }) => outcomes.get(id)?.status !== 'complete').map(({ id }) => id);
    const result = { id: parentRunId, workflow: plan.workflow, repo, sourceHead: batchHead, status, result: file,
      calls: calls.count, host, deadlineAt, signature, ...(limits && { batchLimits: limits }),
      ...(tracked && { reservedTaskIds: [...reserved] }), crossVendor, missingPanelTasks: missing, tasks: evidence };
    writeState(file, result);
    return result;
  }

  try {
    for (const task of plan.tasks) {
      const request = { ...task, ...options, id: task.id, task: briefs.get(task.id),
        stateDir: state, workflow: plan.workflow, parentRunId, cwd: repo };
      const previous = outcomes.get(task.id);
      try {
        const selection = resolveAgent(config, request);
        if (limits && (selection.provider !== 'agy' || selection.role === 'judge' ||
            request.excludeProviders?.length || request.excludeVendors?.length)) {
          throw new AgentError('permission-unsupported', 'Medium batches only support agy container workers.');
        }
        if (selection.provider !== 'agy') {
          delete request.agyContainer;
          delete request.agyEngine;
        }
        assertJudgeSelection(request, selection);
        const paths = scopePaths.get(task.id) ?? null;
        if (selection.provider !== 'codex' && !paths) throw new AgentError('scope-rejected', 'Specify an approved scope for this external task.');
        const base = bases.get(task.id) ?? (request.base ? commitAt(repo, request.base) : batchHead);
        request.base = base;
        if (sharedReview && request.role !== 'judge') {
          const key = JSON.stringify({ kind: request.kind, paths, base });
          if (reviewSnapshots.has(request.kind) && reviewSnapshots.get(request.kind) !== key) {
            throw new AgentError('snapshot-mismatch', 'Comparable candidates must use the same base, scope and task kind.');
          }
          reviewSnapshots.set(request.kind, key);
        }
        if (plan.workflow === 'arena' && request.role !== 'judge') {
          const brief = request.task;
          arenaBrief ??= brief;
          if (arenaBrief !== brief) throw new AgentError('snapshot-mismatch', 'Arena candidates must receive the same task file content.');
        }
        if (!limits && plan.workflow === 'swarm' && request.kind === 'worker' && !request.companion) {
          if (!paths?.length) throw new AgentError('scope-rejected', 'Swarm workers require a nonempty approved write scope.');
          if (paths.some((file) => swarmPaths.has(file.toLowerCase()))) {
            throw new AgentError('scope-rejected', 'Swarm worker write scopes overlap.');
          }
          for (const file of paths) swarmPaths.add(file.toLowerCase());
        }
        const key = JSON.stringify({ paths, base, kind: request.kind });
        // A guest can receive files before prompt dispatch. Never spend its reservation twice.
        const retryable = (tracked && previous?.status === 'preparing') ||
          (previous?.status === 'interrupted' && previous.mayHaveRun === false &&
            !previous.guestWorkspace && !reserved.has(task.id));
        const terminal = previous && previous.status !== 'queued' && !retryable;
        if (terminal && previous.status !== 'dispatching') {
          if (previous.status === 'complete') enforceJudgeResult(request, previous);
          continue;
        }
        if (previous?.status === 'dispatching') {
          outcomes.set(task.id, { ...previous, status: 'blocked', mayHaveRun: true,
            errorCategory: 'dispatch-uncertain', error: 'A prior attempt was dispatched and requires manual reconciliation.' });
          continue;
        }
        if (selection.provider !== 'codex') assertExternalAuthorization(repo, request, config.providers[selection.provider]);
        if (paths && !scopes.has(key)) scopes.set(key, captureScope(repo, base, paths, request.kind, batchHead, limits?.worker));
        const scope = scopes.get(key);
        const snapshotId = scope?.id ?? null;
        if (previous && (limits || previous.snapshotId) && snapshotId !== previous.snapshotId) {
          throw new AgentError('snapshot-mismatch', 'The approved snapshot changed since the previous batch attempt.');
        }
        outcomes.set(task.id, { taskId: task.id, provider: selection.provider, status: 'queued', snapshotId });
        pending.push({ request, selection, scope });
      } catch (error) {
        if (limits) throw error;
        failed(request, error);
      }
    }
    if (limits && pending.length > budget.maxCalls - calls.count) {
      throw new AgentError('budget', 'The remaining call budget cannot cover all pending medium workers.');
    }
    persist();
    while (pending.length || live.size) {
      if (controller.signal.aborted || performance.now() >= deadline || calls.count >= budget.maxCalls) {
        const category = controller.signal.aborted ? 'interrupted' : 'budget';
        for (const { request, scope } of pending.splice(0)) {
          failed(request, new AgentError(category, 'The batch stopped before dispatching this task.'));
          outcomes.get(request.id).snapshotId = scope?.id ?? null;
        }
      }
      while (live.size < (limits?.concurrency ?? budget.concurrency) && pending.length) {
        const index = pending.findIndex(({ selection: { provider } }) => (counts.get(provider) ?? 0) < budget.perProvider[provider]);
        if (index < 0) break;
        const [{ request, selection, scope }] = pending.splice(index, 1);
        const provider = selection.provider;
        counts.set(provider, (counts.get(provider) ?? 0) + 1);
        outcomes.set(request.id, { ...outcomes.get(request.id), status: tracked ? 'preparing' : 'dispatching' });
        persist();
        const call = dispatchRun(request, { ...context, repo, config, selection, deadline, abortSignal: controller.signal,
          callBudget: calls, approvedScope: scope }).then(
          (result) => outcomes.set(request.id, { ...result, snapshotId: scope?.id ?? null }),
          (error) => {
            if (!reserved.has(request.id)) return failed(request, error);
            outcomes.set(request.id, { ...outcomes.get(request.id), status: 'blocked', mayHaveRun: true,
              errorCategory: 'dispatch-uncertain', error: 'A reserved attempt failed before its result could be saved.' });
          },
        ).finally(() => {
          counts.set(provider, counts.get(provider) - 1);
          live.delete(request.id);
          persist();
        });
        live.set(request.id, call);
      }
      if (live.size) await Promise.race(live.values());
    }
    const nativeReviews = [...outcomes.values()].filter((item) => item.kind === 'review' && item.snapshot?.staged !== undefined);
    if (sharedReview && new Set(nativeReviews.map(({ snapshot }) => JSON.stringify(snapshot))).size > 1) {
      for (const run of nativeReviews) {
        run.status = 'blocked';
        run.errorCategory = 'snapshot-mismatch';
        run.error = 'The native reviewers received different Git snapshots.';
      }
    }
    return persist(true);
  } finally {
    if (live.size) {
      abort();
      await Promise.allSettled(live.values());
    }
    for (const signal of signals) process.off(signal, abort);
  }
}
