import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { readState } from './continuation-state.mjs';

export const providerIds = ['codex', 'claude', 'agy'];
export const agentRoles = ['planner', 'architect', 'implementer', 'debugger', 'reviewer', 'adversary', 'judge', 'verifier'];
export const browserRelayRole = 'browser-relay';
const selector = /^[a-z0-9][a-z0-9-]*$/;
const modelId = /^[\w][\w ./:+-]{0,127}$/;
const effortId = /^[\w][\w-]{0,31}$/;
const codexEfforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const roleModelRoutes = {
  feature: { workflow: 'feature', roles: ['implementer'] },
  refactoring: { workflow: 'refactoring', roles: ['implementer'] },
  'bug-fix': { workflow: 'bug-fix', roles: ['implementer', 'debugger'] },
  'perf-issue': { workflow: 'perf-issue', roles: ['implementer'] },
  hillclimb: { workflow: 'hillclimb', roles: ['implementer'] },
  'judgment-and-prose': { multi: true, workflow: 'judgment-and-prose', roles: ['reviewer', 'judge'] },
  'strongest-judgment': { multi: true, workflow: 'strongest-judgment', roles: ['reviewer', 'judge'] },
  'arena-runners': { workflow: 'arena', roles: ['architect', 'implementer'], panel: true },
  'arena-cross-judge-pool': { workflow: 'arena', roles: ['judge'], panel: true },
  'swarm-workers': { workflow: 'swarm', roles: ['implementer'] },
  'interrogate-reviewers': { workflow: 'interrogate', roles: ['adversary'], panel: true },
  'thermos-reviewers': { multi: true, workflow: 'thermos', roles: ['reviewer'] },
  'no-comments-reviewer': { workflow: 'no-comments', roles: ['reviewer'] },
};
const defaults = {
  concurrency: 3, maxCalls: 8, maxRetries: 0, timeoutSeconds: 3600, workerTimeoutSeconds: 1800,
  perProvider: { codex: 2, claude: 2, agy: 2 },
};
const ceilings = { concurrency: 8, maxCalls: 32, maxRetries: 2, timeoutSeconds: 86400, workerTimeoutSeconds: 86400 };

export class AgentError extends Error {
  constructor(category, message, mayHaveRun = false) {
    super(message);
    this.category = category;
    this.mayHaveRun = mayHaveRun;
  }
}

function object(value, name, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object.`);
  if (keys && Object.keys(value).some((key) => !keys.includes(key))) throw new Error(`Unknown key in ${name}.`);
  return value;
}

function identifier(value, name, valid) {
  if (value !== undefined && (typeof value !== 'string' || !valid(value))) throw new Error(`Invalid ${name}.`);
}

function selection(value, name, extra = []) {
  object(value, name, ['model', 'effort', ...extra]);
  identifier(value.provider, 'provider', (id) => providerIds.includes(id));
  identifier(value.model, 'model', (id) => modelId.test(id));
  identifier(value.effort, 'effort', (id) => effortId.test(id));
}

export function validateSelectionShape({ model, effort }) {
  if (model !== undefined && (typeof model !== 'string' || !/^[\w][\w./:-]*$/.test(model))) {
    throw new Error('The model must be a nonempty Codex model ID.');
  }
  if (effort !== undefined && !codexEfforts.has(effort)) {
    throw new Error(`Unsupported reasoning effort ${JSON.stringify(effort)}. Choose ${[...codexEfforts].join(', ')}.`);
  }
}

const effortLevels = [...codexEfforts];
const signals = ['cross-subsystem', 'unknown-cause', 'concurrency', 'complex-state', 'repeated-failure',
  'architecture', 'design-decision', 'independent-review', 'requirements', 'global-optimization', 'disagreement'];

function checkSignals(values) {
  if (!Array.isArray(values) || values.some((value) => !signals.includes(value))) {
    throw new Error('Invalid task signal. Choose ' + signals.join(', ') + '.');
  }
}

function validateRoleModels(roleModels) {
  object(roleModels, 'roleModels', ['defaultEffort', 'modelDefaults', ...Object.keys(roleModelRoutes)]);
  identifier(roleModels.defaultEffort, 'roleModels.defaultEffort', (effort) => codexEfforts.has(effort));
  const { modelDefaults = {} } = roleModels;
  for (const [model, settings] of Object.entries(object(modelDefaults, 'roleModels.modelDefaults'))) {
    const name = 'roleModels.modelDefaults.' + model;
    object(settings, name, ['effort', 'promotions']);
    validateSelectionShape({ model, effort: settings.effort });
    const { promotions = {} } = settings;
    for (const effort of Object.values(object(promotions, name + '.promotions', signals))) {
      validateSelectionShape({ effort });
    }
  }
  for (const [key, route] of Object.entries(roleModelRoutes)) {
    const value = roleModels[key];
    if (value === undefined) continue;
    const name = 'roleModels.' + key;
    const panel = Array.isArray(value);
    if (route.panel && !panel || panel && !value.length) throw new Error(name + ' needs a nonempty panel.');
    if (panel && !route.panel && !route.multi) throw new Error(name + ' needs one model.');
    for (const [index, entry] of (panel ? value : [value]).entries()) {
      const label = name + '[' + index + ']';
      object(entry, label, ['provider', 'model', 'effort']);
      identifier(entry.provider, label + '.provider', (id) => providerIds.includes(id));
      if (typeof entry.model !== 'string' || !modelId.test(entry.model)) throw new Error('Invalid model in ' + label);
      validateSelectionShape(entry);
    }
  }
}

function roleModelSelection(entry, settings, taskSignals) {
  const defaults = Object.hasOwn(settings.modelDefaults ?? {}, entry.model) ? settings.modelDefaults[entry.model] : {};
  let effort = entry.effort ?? defaults.effort ?? settings.defaultEffort;
  for (const signal of taskSignals) {
    const target = defaults.promotions?.[signal];
    if (effortLevels.indexOf(target) > effortLevels.indexOf(effort)) effort = target;
  }
  return effort === undefined ? entry : { ...entry, effort };
}

export function resolveRoleModels(config, taskSignals = []) {
  checkSignals(taskSignals);
  const settings = config.roleModels ?? {};
  const result = { ...settings };
  if (config.parallelCompanion) result.parallelCompanion = config.parallelCompanion;
  for (const key of Object.keys(roleModelRoutes)) {
    if (settings[key]) result[key] = [settings[key]].flat().map((entry) => roleModelSelection(entry, settings, taskSignals));
  }
  return result;
}

function bounded(value, name, ceiling, minimum = 1) {
  if (!Number.isInteger(value) || value < minimum || value > ceiling) {
    throw new Error(`${name} must be an integer from ${minimum} to ${ceiling}.`);
  }
}

function validateProviders(providers, trustedDefaults = false) {
  for (const [id, value] of Object.entries(object(providers, 'providers', trustedDefaults ? ['claude', 'agy'] : providerIds))) {
    const name = 'providers.' + id;
    const keys = id === 'codex' ? ['enabled'] : ['enabled', 'sharing'];
    if (trustedDefaults && id === 'agy') keys.push('container');
    selection(value, name, keys);
    if (value.container !== undefined) {
      const { profile, engine, registration } = object(value.container, name + '.container', ['profile', 'engine', 'registration']);
      identifier(registration, name + '.container.registration', (id) => /^[a-z][a-z0-9_-]{0,31}$/.test(id));
      if (typeof profile !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(profile) || !['docker', 'podman'].includes(engine)) {
        throw new Error('providers.agy.container requires a profile and docker or podman engine.');
      }
    }
    if (value.enabled !== undefined && typeof value.enabled !== 'boolean') throw new Error(name + '.enabled must be a boolean.');
    identifier(value.sharing, name + '.sharing', (mode) => ['ask', 'scoped', 'deny'].includes(mode));
  }
}

export function validateAgentConfig(config, global = false) {
  const { providers = {}, roles = {}, roleModels = {}, workflows = {}, budget = {}, external, fallback } = config;
  if (external !== undefined && typeof external !== 'boolean') throw new Error('external must be a boolean.');
  identifier(fallback, 'fallback', (value) => ['none', 'codex'].includes(value));
  validateProviders(providers, global);
  if (config.repositories !== undefined) {
    for (const [path, override] of Object.entries(object(config.repositories, 'repositories'))) {
      if (!isAbsolute(path)) throw new Error('Repository overrides require absolute Git root paths.');
      object(override, 'repositories.' + path, ['providers', 'external']);
      if (override.external !== undefined && typeof override.external !== 'boolean') throw new Error('external must be a boolean.');
      if (override.providers !== undefined) validateProviders(override.providers, true);
    }
  }
  for (const [id, value] of Object.entries(object(roles, 'roles', [...agentRoles, browserRelayRole]))) {
    selection(value, `roles.${id}`, id === browserRelayRole ? [] : ['provider']);
  }
  validateRoleModels(roleModels);
  if (config.parallelCompanion !== undefined) {
    const rule = object(config.parallelCompanion, 'parallelCompanion', ['whenModels', 'provider', 'model', 'effort', 'mode']);
    if (rule.provider !== 'claude' || rule.mode !== 'isolated-patch' || !/^claude-[\w.-]+$/.test(rule.model ?? '') ||
        !Array.isArray(rule.whenModels) || rule.whenModels.length !== 2 || new Set(rule.whenModels).size !== 2 ||
        rule.whenModels.some((model) => typeof model !== 'string' || !modelId.test(model))) {
      throw new Error('Invalid parallelCompanion rule.');
    }
    validateSelectionShape(rule);
  }
  for (const [id, value] of Object.entries(object(workflows, 'workflows'))) {
    identifier(id, 'workflow', (value) => selector.test(value));
    selection(value, `workflows.${id}`, ['provider', 'roles']);
    for (const [role, settings] of Object.entries(object(value.roles ?? {}, `workflows.${id}.roles`, agentRoles))) {
      selection(settings, `workflows.${id}.roles.${role}`, ['provider']);
    }
  }
  for (const [key, value] of Object.entries(object(budget, 'budget', [...Object.keys(ceilings), 'perProvider']))) {
    if (key === 'perProvider') {
      for (const [id, limit] of Object.entries(object(value, 'budget.perProvider', providerIds))) {
        bounded(limit, `budget.perProvider.${id}`, ceilings.concurrency);
      }
    } else {
      bounded(value, `budget.${key}`, ceilings[key], key === 'maxRetries' ? 0 : 1);
    }
  }
}

export function executionBudget(config) {
  const budget = config.budget ?? {};
  return { ...defaults, ...budget, perProvider: { ...defaults.perProvider, ...budget.perProvider } };
}

export function resolveAgent(config, request) {
  const { kind, role = kind === 'worker' ? 'implementer' : 'reviewer', workflow, panelIndex, excludeProviders = [] } = request;
  identifier(role, 'agent role', (value) => agentRoles.includes(value));
  identifier(workflow, 'workflow', (value) => selector.test(value));
  identifier(request.provider, 'provider', (value) => providerIds.includes(value));
  if (!Array.isArray(excludeProviders) || excludeProviders.some((id) => !providerIds.includes(id))) {
    throw new Error('Invalid excluded provider.');
  }
  const flow = Object.hasOwn(config.workflows ?? {}, workflow) ? config.workflows[workflow] : undefined;
  if (panelIndex === undefined && !request.provider && !request.model && Array.isArray(configuredRole(config, workflow, role))) {
    throw new Error('Use batch for the configured panel or --panel-index for one member.');
  }
  const seat = resolveRoleModel(config, workflow, role, panelIndex, request.signals);
  if (panelIndex !== undefined && ((request.provider && request.provider !== seat.provider) || (request.model && request.model !== seat.model))) {
    throw new AgentError('incompatible-provider', 'panelIndex conflicts with the requested provider or model.');
  }
  const routes = [request, panelIndex !== undefined ? seat : undefined, flow?.roles?.[role], flow,
    panelIndex === undefined ? seat : undefined, config.roles?.[role]].filter(Boolean);
  const routeProvider = (index) => routes.slice(index).find((route) => route.provider)?.provider;
  const provider = routeProvider(0) ?? 'codex';
  if (excludeProviders.includes(provider)) throw new AgentError('incompatible-provider', provider + ' is excluded for this task.');
  if (config.providers?.[provider]?.enabled === false ||
      (provider !== 'codex' && (config.external === false || config.providers?.[provider]?.enabled !== true))) {
    throw new AgentError('provider-disabled', provider + ' is disabled for this repository.');
  }
  const candidates = routes.filter((route, index) => index === 0 || (routeProvider(index) ?? provider) === provider);
  candidates.push(config.providers?.[provider] ?? {});
  if (provider === 'codex') candidates.push(config);
  const source = candidates.find((route) => route.model !== undefined);
  let model = source?.model;
  let effort = candidates.find((route) => route.effort !== undefined && (route !== seat || model === seat.model))?.effort;
  if (provider === 'agy' && /^gemini-(4-neon|helium)$/.test(model) && effort) {
    if (!['low', 'medium', 'high', 'xhigh'].includes(effort)) throw new Error('Unsupported Gemini effort.');
    model += '-' + effort;
    effort = undefined;
  }
  selection({ model, effort }, 'selection');
  return { provider, role, workflow: workflow ?? null, model, effort };
}

export function configuredRole(config, workflow, role) {
  const key = Object.keys(roleModelRoutes).find((key) => {
    const route = roleModelRoutes[key];
    return route.workflow === workflow && route.roles.includes(role);
  });
  return config.roleModels?.[key];
}

function resolveRoleModel(config, workflow, role, panelIndex, taskSignals = []) {
  checkSignals(taskSignals);
  const indexed = panelIndex !== undefined;
  if (indexed && (!Number.isSafeInteger(panelIndex) || panelIndex < 0)) {
    throw new Error('panelIndex must be a nonnegative integer.');
  }
  const value = configuredRole(config, workflow, role);
  const entry = Array.isArray(value) ? value[panelIndex] : indexed ? undefined : value;
  if (indexed && !entry) throw new Error('No configured panelIndex ' + panelIndex + ' for ' + workflow + '/' + role);
  return entry && { provider: 'codex', ...roleModelSelection(entry, config.roleModels, taskSignals) };
}

export function withContainerDefault(request, config) {
  const target = config.providers?.agy?.container;
  if (!target || (request.agyContainer !== undefined && request.agyContainer !== target.profile)) return request;
  if (request.agyEngine !== undefined && request.agyEngine !== target.engine) return request;
  return { ...request, agyContainer: target.profile, agyEngine: target.engine };
}

export function assertExternalAuthorization(repo, request, { sharing = 'ask', container } = {}) {
  if (sharing === 'deny') throw new AgentError('external-consent-required', 'Sharing is denied for this provider.');
  const preapproved = sharing === 'scoped' && (request.agyContainer === undefined ||
    (request.agyContainer === container?.profile && request.agyEngine === container?.engine));
  const trusted = process.env.PSTACK_EXTERNAL_REPO;
  let matches = false;
  if (trusted && isAbsolute(trusted)) {
    try {
      matches = relative(repo, realpathSync(trusted)) === '';
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!preapproved && !request.allowExternal && !matches) {
    throw new AgentError('external-consent-required', 'Authorize source sharing with --allow-external or PSTACK_EXTERNAL_REPO.');
  }
  if ((request.externalAccess ?? (preapproved ? 'scoped' : undefined)) !== 'scoped' || request.allowNetwork) {
    throw new AgentError('permission-unsupported', 'This provider requires --external-access scoped and supports no worker shell or network access.');
  }
}

export function assertOrchestrator() {
  if (process.env.PSTACK_DELEGATION_DEPTH || inActiveWorktree()) {
    throw new AgentError('delegation-depth', 'Terminal workers cannot start another Pstack agent run.');
  }
}

function inActiveWorktree() {
  for (let path = realpathSync('.'); path !== dirname(path); path = dirname(path)) {
    if (basename(path) !== 'worktree') continue;
    const directory = dirname(path);
    const id = basename(directory);
    if (!/^(?:review|worker|continuation)-[a-z0-9]+$/i.test(id)) continue;
    try {
      const run = readState(join(directory, id.startsWith('continuation-') ? 'run.json' : 'result.json'));
      if (run?.status === 'running' && run.id === id && typeof run.worktree === 'string'
          && relative(path, run.worktree) === '') return true;
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }
  return false;
}
