import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, extname, join, resolve } from 'node:path';

const efforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

export function codexCommand() {
  const override = process.env.PSTACK_CODEX || process.env.CODEX_APP_RUNTIME_CLI_PATH;
  if (override) {
    if (['.js', '.mjs', '.cjs'].includes(extname(override).toLowerCase())) {
      return { command: process.execPath, args: [resolve(override)] };
    }
    return { command: override, args: [] };
  }
  if (process.platform !== 'win32') {
    return { command: 'codex', args: [] };
  }

  const paths = (process.env.PATH || '').split(delimiter).filter(Boolean);
  for (const path of paths) {
    const native = join(path, 'codex.exe');
    if (existsSync(native)) {
      return { command: native, args: [] };
    }
    const npmLauncher = join(path, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(npmLauncher)) {
      return { command: process.execPath, args: [npmLauncher] };
    }
  }
  return { command: 'codex.exe', args: [] };
}

export function runCommand(spec, args, options = {}) {
  return spawnSync(spec.command, [...spec.args, ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    ...options,
  });
}

export function verifyExec(codex, cwd) {
  const help = runCommand(codex, ['exec', '--help'], { cwd, timeout: 15_000 });
  if (help.error || help.status !== 0) {
    throw new Error(`Cannot run Codex CLI. ${help.error?.message || help.stderr.trim()}`);
  }
  const missing = ['--json', '--sandbox', '--cd', '--output-schema', '--output-last-message']
    .filter((flag) => !help.stdout.includes(flag));
  if (missing.length) {
    throw new Error(`This Codex CLI lacks required exec options: ${missing.join(', ')}.`);
  }
}

export function stateDirectory() {
  return resolve(process.env.CODEX_HOME || join(homedir(), '.codex'), 'pstack', 'runs');
}

export function readConfig(projectRoot) {
  const path = join(projectRoot, '.codex', 'pstack.json');
  let config;
  try {
    config = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {};
    }
    throw new Error(`Cannot read ${path}: ${error.message}`);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)
      || Object.keys(config).some((key) => !['model', 'effort', 'providers', 'roles', 'workflows', 'budget', 'external', 'fallback'].includes(key))) {
    throw new Error(`${path} must be a JSON object with supported Pstack settings.`);
  }
  validateSelectionShape(config);
  validateAgentConfig(config);
  return config;
}

function validateSelectionShape({ model, effort }) {
  if (model !== undefined && (typeof model !== 'string' || !/^[\w][\w./:-]*$/.test(model))) {
    throw new Error('The model must be a nonempty Codex model ID.');
  }
  if (effort !== undefined && !efforts.has(effort)) {
    throw new Error(`Unsupported reasoning effort ${JSON.stringify(effort)}. Choose ${[...efforts].join(', ')}.`);
  }
}

export function validateSelection(selection) {
  validateSelectionShape(selection);
  const { model, effort } = selection;
  if (model === undefined && effort !== undefined) {
    throw new Error('Selecting a reasoning effort requires an explicit model in .codex/pstack.json or --model.');
  }
}

export function diagnoseSelection(codex, selection, cwd) {
  const { model, effort } = selection;
  validateSelection(selection);
  if (model === undefined) {
    return 'Codex configuration (no pstack model override).';
  }
  const label = `${model} / ${effort ?? 'Codex default'}`;
  const catalog = runCommand(codex, ['debug', 'models'], { cwd, timeout: 5_000 });
  let models;
  if (!catalog.error && catalog.status === 0) {
    try {
      models = JSON.parse(catalog.stdout)?.models;
    } catch {
      // The catalog is advisory. The configured provider validates the selection when it runs.
    }
  }
  if (!Array.isArray(models)) {
    return `${label}. The current Codex catalog could not be read; the provider validates model and effort at execution.`;
  }
  const entry = models.find((item) => item?.slug === model);
  if (!entry) {
    return `${label}. Model absent from the current Codex catalog; the configured provider validates it at execution.`;
  }
  if (effort !== undefined && (!Array.isArray(entry.supported_reasoning_levels)
      || !entry.supported_reasoning_levels.some((level) => level?.effort === effort))) {
    return `${label}. The current Codex catalog does not list this effort for the model; the provider validates it at execution.`;
  }
  return `${label}. The current Codex catalog lists this selection; service access is tested at execution.`;
}
import { validateAgentConfig } from './agent-config.mjs';
