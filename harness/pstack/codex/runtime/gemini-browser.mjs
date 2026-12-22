import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { AgentError, assertExternalAuthorization, assertOrchestrator, browserRelayRole, executionBudget } from './agent-config.mjs';
import { redactSecrets } from './agent-providers.mjs';
import { timeoutSeconds } from './agent-run.mjs';
import { captureScope, readScope, scopedPrompt } from './agent-scope.mjs';
import { readConfig, stateDirectory, validateSelection } from './common.mjs';
import { readState, withRunLock, writeState } from './continuation-state.mjs';
import { commitAt, prepareStateDirectory, projectRoot, resolveStateDirectory } from './worktree.mjs';

const provider = 'gemini-web';
const origin = 'https://gemini.google.com';
const runPrefix = 'gemini-browser-';
const maxTextBytes = 2 * 1024 * 1024;
const controls = new Set(['chrome-extension', 'computer-use']);
const failures = new Set(['browser-unavailable', 'authentication', 'timeout', 'dispatch-uncertain']);
const commonOptions = { cwd: { type: 'string' }, 'state-dir': { type: 'string' } };
const runOption = { run: { type: 'string' } };
const commandOptions = {
  prepare: {
    'task-file': { type: 'string' }, 'scope-file': { type: 'string' }, 'allow-external': { type: 'boolean' },
    'external-access': { type: 'string' }, base: { type: 'string' }, 'timeout-seconds': { type: 'string' },
  },
  claim: runOption,
  record: {
    ...runOption, control: { type: 'string' }, 'page-url': { type: 'string' },
    'response-file': { type: 'string' }, 'actual-model': { type: 'string' }, failure: { type: 'string' },
  },
  status: runOption,
};
const usage = `Usage: node gemini-browser.mjs <prepare|claim|record|status> --cwd <repo> [--state-dir <dir>]
  prepare --task-file <file> --scope-file <file> --allow-external --external-access scoped [--base <ref>] [--timeout-seconds <n>]
  claim --run <directory>
  record --run <directory> (--control <chrome-extension|computer-use> --page-url <url> --response-file <file> [--actual-model <label>] | --failure <reason>)
  status --run <directory>`;
const hash = (text) => createHash('sha256').update(text).digest('hex');

function readText(path, label) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  const invalid = () => new AgentError('invalid-text', `${label} must be nonempty UTF-8 text in a regular file of at most 2 MiB.`);
  if (!info?.isFile() || info.size > maxTextBytes) throw invalid();
  const bytes = readFileSync(path);
  if (bytes.length > maxTextBytes) throw invalid();
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw invalid();
  }
  if (!text.trim() || text.includes('\0')) throw invalid();
  return text;
}

function sharingConfig(repo) {
  const config = readConfig(repo);
  if (config.external === false) throw new AgentError('provider-disabled', 'External sharing is disabled for this repository.');
  return config;
}

function prepare(repo, state, options) {
  const config = sharingConfig(repo);
  if (!options['allow-external']) {
    throw new AgentError('external-consent-required', 'Authorize sharing this task and scope with Gemini Web using --allow-external.');
  }
  assertExternalAuthorization(repo, { allowExternal: true, externalAccess: options['external-access'] });
  if (!options['task-file']) throw new Error('prepare requires --task-file.');
  const { model = 'gpt-6.2-sol', effort = 'medium' } = config.roles?.[browserRelayRole] ?? {};
  validateSelection({ model, effort });
  const seconds = timeoutSeconds({ timeoutSeconds: options['timeout-seconds'] }, executionBudget(config));
  const sourceHead = commitAt(repo, 'HEAD');
  const base = options.base ? commitAt(repo, options.base) : sourceHead;
  const paths = readScope(options['scope-file']);
  const scope = captureScope(repo, base, paths, 'review', sourceHead);
  const task = readText(options['task-file'], 'Task');
  const prompt = scopedPrompt({ task, taskFile: options['task-file'], scope, kind: 'review', role: 'reviewer', instructions: [] });
  if (redactSecrets(prompt) !== prompt) throw new AgentError('scope-rejected', 'The browser prompt contains a recognized credential.');
  const runDirectory = mkdtempSync(join(prepareStateDirectory(repo, state), runPrefix));
  const now = Date.now();
  const result = {
    id: basename(runDirectory), kind: 'review', repo, runDirectory, base, sourceHead, snapshot: { id: scope.id }, scope: paths,
    requestedProvider: provider, actualProvider: null, actualModel: null,
    controller: { model, reasoningEffort: effort }, permission: 'scoped', sandbox: 'browser', egress: 'host', scopeCount: paths.length,
    destination: `${origin}/app`, control: null, pageUrl: null, response: null, errorCategory: null, promptSha256: hash(prompt),
    startedAt: new Date(now).toISOString(), deadlineAt: new Date(now + seconds * 1000).toISOString(),
    status: 'prepared', dispatchPhase: 'before-send', mayHaveRun: false,
    artifacts: { result: join(runDirectory, 'result.json') },
  };
  writeFileSync(join(runDirectory, 'prompt.txt'), prompt, { flag: 'wx', mode: 0o600 });
  writeState(result.artifacts.result, result);
  return result;
}

function readResult(repo, directory) {
  const path = join(directory, 'result.json');
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new AgentError('browser-run-unavailable', 'The browser run receipt is missing.');
  }
  const result = readState(path);
  if (result?.requestedProvider !== provider || result.id !== basename(directory) || result.repo !== repo || result.runDirectory !== directory) {
    throw new AgentError('browser-run-unavailable', 'The browser run does not belong to this checkout.');
  }
  return { control: null, ...result };
}

function claim(repo, directory, result) {
  if (result.status !== 'prepared') throw new AgentError('browser-run-unavailable', 'This browser run has already been claimed.');
  if (!(Date.parse(result.deadlineAt) > Date.now())) throw new AgentError('timeout', 'The browser run expired before dispatch.');
  sharingConfig(repo);
  const prompt = readText(join(directory, 'prompt.txt'), 'Prepared prompt');
  if (hash(prompt) !== result.promptSha256) throw new AgentError('scope-rejected', 'The approved browser prompt changed.');
  const updating = { ...result, status: 'dispatching', dispatchPhase: 'unknown', mayHaveRun: true };
  writeState(join(directory, 'result.json'), updating);
  return { ...updating, prompt };
}

function pageUrl(value) {
  const url = URL.parse(value);
  if (url?.origin !== origin || url.username || url.password || !/^\/app(?:\/[a-zA-Z0-9_-]+)?$/.test(url.pathname)) {
    throw new AgentError('invalid-browser-receipt', 'The response must come from the Gemini web app over HTTPS.');
  }
  return `${origin}${url.pathname}`;
}

function record(directory, result, options) {
  if (result.status !== 'dispatching') throw new AgentError('browser-run-unavailable', 'Recording requires a claimed browser run.');
  const { control, failure } = options;
  const url = options['page-url'];
  const responseFile = options['response-file'];
  const model = options['actual-model'];
  const invalid = failure === undefined ? !controls.has(control) || !url || !responseFile
    : !failures.has(failure) || control !== undefined || url !== undefined || responseFile !== undefined || model !== undefined;
  if (invalid) {
    throw new AgentError('invalid-browser-receipt', 'Specify a Chrome control method, Gemini page URL and response file or one known browser failure.');
  }
  const actualModel = model?.trim() ?? null;
  if (actualModel !== null && (!actualModel || actualModel.length > 128 ||
      /[\p{Cc}\p{Zl}\p{Zp}]/u.test(model) || redactSecrets(actualModel) !== actualModel)) {
    throw new AgentError('invalid-browser-receipt', 'The actual model must be a short, single-line label from the Gemini reply.');
  }
  const completed = failure ? { status: 'failed', errorCategory: failure } : {
    status: 'complete', dispatchPhase: 'sent', actualProvider: provider, actualModel, control,
    pageUrl: pageUrl(url), response: redactSecrets(readText(responseFile, 'Browser response')),
  };
  const receipt = { ...result, ...completed, finishedAt: new Date().toISOString() };
  writeState(join(directory, 'result.json'), receipt);
  return receipt;
}

async function main([command, ...args]) {
  if (!command || command === '--help' || args.includes('--help')) {
    console.log(usage);
    return;
  }
  if (!Object.hasOwn(commandOptions, command)) throw new Error('Unknown command. Use --help.');
  assertOrchestrator();
  const { values } = parseArgs({ args, options: { ...commonOptions, ...commandOptions[command] } });
  const repo = projectRoot(resolve(values.cwd ?? '.'));
  const state = resolve(values['state-dir'] ?? stateDirectory());
  if (command === 'prepare') return prepare(repo, state, values);
  const directory = values.run && realpathSync(values.run);
  if (!directory || relative(resolveStateDirectory(repo, state), dirname(directory)) !== ''
      || !basename(directory).startsWith(runPrefix)) {
    throw new AgentError('browser-run-unavailable', 'Use a browser run directory directly under the configured state directory.');
  }
  if (command === 'status') return readResult(repo, directory);
  return withRunLock(directory, () => {
    const result = readResult(repo, directory);
    return command === 'claim' ? claim(repo, directory, result) : record(directory, result, values);
  });
}

try {
  const output = await main(process.argv.slice(2));
  if (output) console.log(JSON.stringify(output));
} catch (error) {
  if (error instanceof AgentError) {
    console.log(JSON.stringify({ status: 'blocked', errorCategory: error.category, error: error.message }));
    process.exitCode = 2;
  } else {
    console.error(redactSecrets(error.message));
    process.exitCode = 1;
  }
}
