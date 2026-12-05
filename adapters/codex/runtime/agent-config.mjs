import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { readState } from './continuation-state.mjs';

export const providerIds = ['codex', 'claude', 'agy'];
export const agentRoles = ['planner', 'architect', 'implementer', 'debugger', 'reviewer', 'adversary', 'judge', 'verifier'];
export const browserRelayRole = 'browser-relay';
const selector = /^[a-z0-9][a-z0-9-]*$/;
const modelId = /^[\w][\w ./:+-]{0,127}$/;
const effortId = /^[\w][\w-]{0,31}$/;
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

function bounded(value, name, ceiling, minimum = 1) {
  if (!Number.isInteger(value) || value < minimum || value > ceiling) {
    throw new Error(`${name} must be an integer from ${minimum} to ${ceiling}.`);
  }
}

export function validateAgentConfig(config) {
  const { providers = {}, roles = {}, workflows = {}, budget = {}, external, fallback } = config;
  if (external !== undefined && typeof external !== 'boolean') throw new Error('external must be a boolean.');
  identifier(fallback, 'fallback', (value) => ['none', 'codex'].includes(value));
  for (const [id, value] of Object.entries(object(providers, 'providers', providerIds))) {
    selection(value, `providers.${id}`, ['enabled']);
    if (typeof value.enabled !== 'boolean') throw new Error(`providers.${id}.enabled must be a boolean.`);
  }
  for (const [id, value] of Object.entries(object(roles, 'roles', [...agentRoles, browserRelayRole]))) {
    selection(value, `roles.${id}`, id === browserRelayRole ? [] : ['provider']);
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
  const { kind, role = kind === 'worker' ? 'implementer' : 'reviewer', workflow, excludeProviders = [] } = request;
  identifier(role, 'agent role', (value) => agentRoles.includes(value));
  identifier(workflow, 'workflow', (value) => selector.test(value));
  identifier(request.provider, 'provider', (value) => providerIds.includes(value));
  if (!Array.isArray(excludeProviders) || excludeProviders.some((id) => !providerIds.includes(id))) {
    throw new Error('Invalid excluded provider.');
  }
  const flow = Object.hasOwn(config.workflows ?? {}, workflow) ? config.workflows[workflow] : undefined;
  const routes = [request, flow?.roles?.[role], flow, config.roles?.[role]].filter(Boolean);
  const provider = routes.find((route) => route.provider)?.provider ?? 'codex';
  if (excludeProviders.includes(provider)) throw new AgentError('incompatible-provider', `${provider} is excluded for this task.`);
  if (config.providers?.[provider]?.enabled === false ||
      (provider !== 'codex' && (config.external === false || config.providers?.[provider]?.enabled !== true))) {
    throw new AgentError('provider-disabled', `${provider} is disabled for this repository.`);
  }
  const candidates = [...routes.filter((route, index) => {
    const inherited = routes.slice(index).find((entry) => entry.provider)?.provider ?? provider;
    return index === 0 || inherited === provider;
  }), config.providers?.[provider], provider === 'codex' ? config : undefined].filter(Boolean);
  const model = candidates.find((route) => route.model !== undefined)?.model;
  const effort = candidates.find((route) => route.effort !== undefined)?.effort;
  selection({ model, effort }, 'selection');
  return { provider, role, workflow: workflow ?? null, model, effort };
}

export function assertExternalAuthorization(repo, request) {
  const trusted = process.env.PSTACK_EXTERNAL_REPO;
  let matches = false;
  if (trusted && isAbsolute(trusted)) {
    try {
      matches = relative(repo, realpathSync(trusted)) === '';
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!request.allowExternal && !matches) {
    throw new AgentError('external-consent-required', 'Authorize source sharing with --allow-external or PSTACK_EXTERNAL_REPO.');
  }
  if (request.externalAccess !== 'scoped' || request.allowNetwork) {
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
