import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, extname, join, resolve } from 'node:path';

const efforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

export function codexCommand() {
  const override = process.env.PSTACK_CODEX;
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
      || Object.keys(config).some((key) => !['model', 'effort'].includes(key))) {
    throw new Error(`${path} must be a JSON object with optional model and effort keys.`);
  }
  validateSelection(config);
  return config;
}

function validateSelection({ model, effort }) {
  if (model !== undefined && (typeof model !== 'string' || !/^[\w][\w./:-]*$/.test(model))) {
    throw new Error('The model must be a nonempty Codex model ID.');
  }
  if (effort !== undefined && !efforts.has(effort)) {
    throw new Error(`Unsupported reasoning effort ${JSON.stringify(effort)}. Choose ${[...efforts].join(', ')}.`);
  }
}

export function verifySelection(codex, selection, cwd) {
  validateSelection(selection);
  const { model, effort } = selection;
  if (model === undefined) {
    if (effort !== undefined) {
      throw new Error('Selecting a reasoning effort requires an explicit model in .codex/pstack.json or --model.');
    }
    return;
  }

  const catalog = runCommand(codex, ['debug', 'models', '--bundled'], { cwd, timeout: 15_000 });
  if (catalog.error || catalog.status !== 0) {
    throw new Error(`Cannot verify requested model ${model} with the local Codex catalog. ${catalog.error?.message || catalog.stderr.trim()}`);
  }
  const entry = JSON.parse(catalog.stdout).models?.find((item) => item.slug === model);
  if (!entry) {
    throw new Error(`Model ${model} is absent from this Codex CLI's bundled catalog.`);
  }
  if (effort !== undefined && !entry.supported_reasoning_levels?.some((level) => level.effort === effort)) {
    throw new Error(`Codex's catalog does not list reasoning effort ${effort} for ${model}.`);
  }
}
