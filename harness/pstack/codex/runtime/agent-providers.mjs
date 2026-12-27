import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import https from 'node:https';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { AgentError } from './agent-config.mjs';
import { runManagedProcess } from './process.mjs';

const sessionIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const safeEnvironment = /^(?:PATH|PATHEXT|HOME|USER|USERNAME|LOGNAME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|XDG_(?:CONFIG|DATA|STATE|CACHE|RUNTIME)_HOME|XDG_RUNTIME_DIR|SYSTEMROOT|SYSTEMDRIVE|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_[A-Z_]+|COMSPEC|WSL_DISTRO_NAME|DBUS_SESSION_BUS_ADDRESS)$/i;
const requiredFlags = {
  claude: ['--print', '--output-format', '--permission-mode', '--permission-prompts', '--restricted', '--safe-mode',
    '--strict-mcp-config', '--disable-slash-commands', '--no-chrome', '--tools', '--resume', '--session-id', '--agent',
    '--disallowed-tools', '--settings'],
  agy: ['--print', '--output-format', '--input-format', '--conversation', '--mode', '--sandbox', '--settings', '--disable-slash-commands', '--agent'],
};
const agyTerminalAgent = 'pstack-terminal';
const agyAgentFile = `.agents/agents/${agyTerminalAgent}.md`;
const agyTools = {
  review: ['send_message'],
  worker: ['send_message', 'read_file', 'list_directory', 'find_by_name', 'grep_search', 'write_file', 'edit_file'],
};

export const externalProviders = Object.keys(requiredFlags);

export async function checkExternalTransport(id, { deadline, abortSignal }) {
  if (id !== 'claude' || process.platform !== 'win32' || process.env.CODEX_SANDBOX_NETWORK_DISABLED !== '1') return;
  const interrupted = () => new AgentError('interrupted', 'The owning run was interrupted.');
  const timedOut = () => new AgentError('timeout', 'The agent deadline expired before dispatch.');
  if (abortSignal?.aborted) throw interrupted();
  const remainingMs = deadline - performance.now();
  if (remainingMs <= 0) throw timedOut();

  const checkLimitMs = 4_000;
  const expiry = AbortSignal.timeout(Math.ceil(Math.min(checkLimitMs, remainingMs)));
  const consoleInterrupt = new AbortController();
  const stop = () => consoleInterrupt.abort();
  const signals = abortSignal ? [] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const name of signals) process.on(name, stop);
  const interruption = abortSignal ?? consoleInterrupt.signal;
  const signal = AbortSignal.any([interruption, expiry]);
  try {
    await new Promise((resolve, reject) => {
      const request = https.request('https://api.anthropic.com', { method: 'HEAD', agent: false, signal }, (response) => {
        response.destroy();
        resolve();
      });
      request.once('error', reject);
      request.end();
    });
  } catch {
    if (interruption.aborted) throw interrupted();
    if (performance.now() >= deadline || (expiry.aborted && remainingMs <= checkLimitMs)) throw timedOut();
    throw new AgentError('transport-unavailable', 'The Claude Code first-party endpoint is unreachable from this Windows Desktop shell. Use the standard Desktop approval path or a permitted host.');
  } finally {
    for (const name of signals) process.off(name, stop);
  }
}

function environment() {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => safeEnvironment.test(key))),
    PSTACK_DELEGATION_DEPTH: '1' };
}

function spec(file) {
  return /\.(?:mjs|cjs|js)$/i.test(file)
    ? { command: process.execPath, args: [file] } : { command: file, args: [] };
}

export function externalCommand(id) {
  const override = process.env[`PSTACK_${id.toUpperCase()}`];
  if (override) {
    if (!isAbsolute(override) || /\.(?:cmd|bat|ps1)$/i.test(override)) {
      throw new AgentError('cli-unavailable', `PSTACK_${id.toUpperCase()} must name an absolute executable or Node entry point.`);
    }
    return spec(override);
  }
  const windows = process.platform === 'win32';
  const paths = (process.env.PATH ?? '').split(delimiter).map((path) => path.replace(/^"(.*)"$/, '$1')).filter(isAbsolute);
  const files = paths.flatMap((path) => [
    join(path, windows ? `${id}.exe` : id),
    ...(windows && id === 'claude' && existsSync(join(path, 'claude.cmd'))
      ? [join(path, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')] : []),
  ]);
  for (const file of files) {
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return spec(realpathSync(file));
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(error.code)) throw error;
    }
  }
  throw new AgentError('cli-unavailable', `No executable official ${id} CLI found on PATH.`);
}

function categorize(diagnostic) {
  if (/rate.?limit|quota|usage.limit|429|resource.exhausted|out of credits/i.test(diagnostic)) return 'rate-limit';
  if (/authenticat|unauthenticated|not logged in|sign.in required|\b401\b|invalid.api.key/i.test(diagnostic)) return 'authentication';
  if (/invalid.model|unknown.model|model.*(?:not found|unavailable|not available|not recognized|not supported|does not exist|access denied)|unsupported.effort/i.test(diagnostic)) return 'model-unavailable';
  if (/permission.denied|permission.{0,40}(?:requires|approval)|access.denied|not permitted|operation not permitted/i.test(diagnostic)) return 'permission-denied';
  if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|temporarily.unavailable|\b50[234]\b|network.error/i.test(diagnostic)) return 'transient';
  return 'provider-failed';
}

function safeError(error) {
  const category = ['EACCES', 'EPERM'].includes(error.code) ? 'permission-denied' : 'cli-unavailable';
  return new AgentError(category, `Could not start the official CLI (${category}).`);
}

async function exchange(command, args, { cwd, timeoutMs, abortSignal, onStart, input, onChunk, onDispatch, onOpen } = {}) {
  let stdout = '';
  let stderr = '';
  let sent = false;
  let fault;
  const decoder = new StringDecoder('utf8');
  let totalBytes = 0;
  let processResult;
  try {
    processResult = await runManagedProcess(command, args, {
      cwd, timeoutMs, abortSignal, env: command.env ?? environment(), stdio: ['pipe', 'pipe', 'pipe'],
      onSpawn(pid, child, stop) {
        const fail = (error) => {
          fault ??= error;
          stop();
        };
        const send = (value, keepOpen = false) => {
          if (fault || sent || child.stdin.destroyed || child.stdin.writableEnded) return;
          onDispatch?.();
          sent = true;
          if (keepOpen) child.stdin.write(value, 'utf8');
          else child.stdin.end(value, 'utf8');
        };
        const data = (value) => {
          if (fault) return;
          try {
            if (onChunk) onChunk(value, send, () => child.stdin.end());
            else stdout += value;
          } catch (error) {
            fail(error);
          }
        };
        child.stdout.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > 8 * 1024 * 1024) {
            fail(new AgentError('protocol', 'CLI stdout exceeded the receive limit.', sent));
          } else data(decoder.write(chunk));
        });
        child.stdout.on('end', () => data(decoder.end()));
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-64 * 1024); });
        onStart?.(pid);
        onOpen?.((frame) => child.stdin.write(frame, 'utf8'));
        if (input !== undefined) send(input);
        else if (!onChunk) child.stdin.end();
      },
    });
  } catch (error) {
    if (error instanceof AgentError) throw error;
    if (error.code) throw safeError(error);
    throw error;
  }
  return { stdout, stderr, sent, fault, process: processResult };
}

function expectedOptions(id, { model, effort }) {
  return [...requiredFlags[id], ...(model ? ['--model'] : []), ...(effort ? ['--effort'] : [])];
}

function probeFailure(probe, action) {
  if (probe.process.stopped) {
    return new AgentError(probe.process.stopped, `The ${action} probe stopped (${probe.process.stopped}).`);
  }
  if (probe.process.code !== 0) {
    const category = categorize(probe.stderr);
    return new AgentError(category, `The ${action} probe failed (${category}).`);
  }
  return probe.fault;
}

function agyCustomizationCheck() {
  const home = join(homedir(), '.gemini');
  for (const root of [join(home, 'config'), join(home, 'antigravity-cli')]) {
    if (statSync(join(root, 'plugins.json'), { throwIfNoEntry: false })) {
      throw new AgentError('permission-unsupported', 'Antigravity has a global plugin discovery manifest.');
    }
    const hooks = join(root, 'hooks.json');
    if (statSync(hooks, { throwIfNoEntry: false })) {
      const data = JSON.parse(readFileSync(hooks, 'utf8').replace(/^\uFEFF/, ''));
      if (!data || typeof data !== 'object' || (data.enabled !== false && Object.keys(data).some((key) => key !== 'enabled'))) {
        throw new AgentError('permission-unsupported', 'Antigravity global hooks are configured. Use an official profile without hooks.');
      }
    }
    for (const [directory, label] of [['plugins', 'plugins'], ['mcp_config.json', 'MCP configuration']]) {
      const path = join(root, directory);
      const info = statSync(path, { throwIfNoEntry: false });
      if (!info) continue;
      let active;
      try {
        active = info.isDirectory() ? readdirSync(path).length > 0
          : Object.keys(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')).mcpServers ?? {}).length > 0;
      } catch {
        throw new AgentError('permission-unsupported', `Antigravity global ${label} could not be validated.`);
      }
      if (active) throw new AgentError('permission-unsupported', `Antigravity global ${label} is configured.`);
    }
  }
}

export function prepareProviderWorkspace(id, cwd, kind, create) {
  if (id !== 'agy') return [];
  const path = join(cwd, agyAgentFile);
  const body = ['---', `name: ${agyTerminalAgent}`, 'description: Performs the isolated task supplied by Pstack.',
    'mainAgent: true', 'subagent: false', 'commandExecutionPolicy: off', 'inheritMcp: false',
    'inheritCustomizations: false', 'tools:', ...agyTools[kind].map((tool) => `  - ${tool}`),
    '---', '', 'Use only the task and approved context supplied by the parent.', ''].join('\n');
  if (create) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, body, { flag: 'wx', mode: 0o400 });
  }
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() || relative(path, realpathSync(path)) !== '' ||
      readFileSync(path, 'utf8') !== body) {
    throw new AgentError('permission-unsupported', 'The Antigravity terminal agent definition changed.');
  }
  return [agyAgentFile];
}

async function agyModelAvailability(model, receive) {
  let answer;
  try {
    answer = await receive(['models']);
  } catch (error) {
    if (!(error instanceof AgentError)) throw error;
    return { model, status: 'unknown', category: error.category };
  }
  const failure = probeFailure(answer, 'model catalog');
  if (failure && failure.category !== 'provider-failed') {
    return { model, status: 'unknown', category: failure.category };
  }
  const ids = answer.stdout.split(/\r?\n/).filter((line) => line.trim())
    .map((line) => {
      const row = /^([\w][\w./:+-]*)\t([^\t]+)$/.exec(line);
      return row?.[2].trim() ? row[1] : null;
    });
  if (!failure && ids.length && ids.every(Boolean)) {
    const listed = ids.includes(model);
    return { model, status: listed ? 'available' : 'unavailable', category: listed ? null : 'model-unavailable' };
  }
  const authenticationError = categorize(`${answer.stdout}\n${answer.stderr}`) === 'authentication';
  return { model, status: 'unknown',
    category: authenticationError ? 'authentication' : failure?.category ?? 'model-catalog-unrecognized' };
}

export async function probeExternal(id, { cwd, selection = {}, checkModel = false, timeoutMs = 5000, deadline = Infinity, abortSignal } = {}) {
  const command = externalCommand(id);
  const receive = async (args) => {
    const timeLeft = Math.min(timeoutMs, deadline - performance.now());
    if (timeLeft <= 0) throw new AgentError('timeout', 'The agent deadline expired before the CLI probe.');
    return exchange(command, args, { cwd, timeoutMs: timeLeft, abortSignal });
  };
  const probe = async (args, action) => {
    const answer = await receive(args);
    const error = probeFailure(answer, action);
    if (error) throw error;
    return `${answer.stdout}\n${answer.stderr}`;
  };
  const version = (await probe(['--version'], 'version')).match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0];
  const help = await probe(['--help'], 'capability');
  const flags = new Set(help.match(/--[\w-]+/g));
  const missing = expectedOptions(id, selection).filter((flag) => !flags.has(flag));
  if (!version || missing.length) {
    throw Object.assign(new AgentError('unsupported-version',
      `Unsupported ${id} CLI version or missing options: ${missing.join(', ') || 'unknown version'}.`), { version });
  }
  let modelAvailability;
  if (id === 'agy') {
    try {
      agyCustomizationCheck();
    } catch (error) {
      const problem = error instanceof AgentError ? error
        : new AgentError('permission-unsupported', 'Antigravity global customization could not be checked.');
      throw Object.assign(problem, { version });
    }
    if (checkModel && selection.model) modelAvailability = await agyModelAvailability(selection.model, receive);
  }
  let authentication = 'unknown';
  if (id === 'claude') {
    try {
      const answer = await receive(['auth', 'status', '--json']);
      const error = probeFailure(answer, 'authentication');
      if (error?.category && !['authentication', 'provider-failed'].includes(error.category)) throw error;
      const state = JSON.parse(answer.stdout);
      if (state.loggedIn === false) throw new AgentError('authentication', 'Claude Code reports no active official login.');
      if (error || state.loggedIn !== true) throw new AgentError('authentication', 'Claude Code official login could not be confirmed.');
      if (!['claude.ai', 'oauth_token'].includes(state.authMethod) ||
          /third.party|api.key|bedrock|vertex|foundry/i.test(state.apiProvider ?? '')) {
        throw new AgentError('authentication', 'Claude Code is configured for API credentials or a third-party endpoint.');
      }
      authentication = 'authenticated';
    } catch (error) {
      if (error instanceof AgentError && error.category !== 'provider-failed') {
        throw Object.assign(error, { version });
      }
      throw Object.assign(new AgentError('authentication', 'Claude Code official login could not be confirmed.'), { version });
    }
  }
  return { command, version, authentication, ...(modelAvailability && { modelAvailability }), capabilities: {
    resume: true, model: flags.has('--model'), effort: flags.has('--effort'),
    agentShell: false, osReadOnly: false, permission: 'provider-scoped',
  } };
}

const credentialRules = [
  ['private-key', /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi],
  ['provider-token', /\b(?:sk-(?:ant-)?[\w-]{14,}|gh[pousr]_\w{16,}|github_pat_\w{16,}|AIza[\w-]{30,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+)\b/gi],
  ['bearer-token', /\bBearer\s+[\w.+/-]{12,}/gi],
  ['credential-assignment', /\b(?:api[_-]?key|(?:access|refresh|auth)[_-]?token|client[_-]?secret|secret|password)["']?\s*[:=]\s*(?:"(?:\\.|[^"\\\r\n]){8,}"|'(?:\\.|[^'\\\r\n]){8,}'|\x60(?:\\.|(?!\$\{)[^\x60\\\r\n]){8,}\x60|(?<unquoted>[\w+/-]{16,}={0,2})(?=$|[\s"',;})\]]))/gi],
];

function recognizedCredential({ unquoted } = {}) {
  if (unquoted === undefined) return true;
  const counts = new Map();
  for (const character of unquoted) counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const frequency = count / unquoted.length;
    entropy -= frequency * Math.log2(frequency);
  }
  return entropy >= 3.5;
}

export function findCredential(text) {
  for (const [rule, pattern] of credentialRules) {
    for (const match of text.matchAll(pattern)) {
      if (recognizedCredential(match.groups)) {
        return { rule, line: text.slice(0, match.index).split(/\r\n|\r|\n/).length };
      }
    }
  }
  return null;
}

export function redactSecrets(text) {
  for (const [rule, pattern] of credentialRules) {
    text = rule === 'credential-assignment'
      ? text.replace(pattern, (match, ...args) => recognizedCredential(args.at(-1)) ? '[redacted]' : match)
      : text.replace(pattern, '[redacted]');
  }
  return text;
}

function usageNumbers(value) {
  const keys = ['input_tokens', 'output_tokens', 'thinking_tokens', 'total_tokens', 'cache_read_tokens',
    'cache_creation_input_tokens', 'cache_read_input_tokens'];
  return Object.fromEntries(keys.filter((key) => Number.isFinite(value?.[key]) && value[key] >= 0).map((key) => [key, value[key]]));
}

function actualModel(value) {
  return typeof value === 'string' && /^[\w][\w ./:+-]{0,127}$/.test(value) ? redactSecrets(value) : null;
}

function permissionFailure(stderr) {
  return /\b(?:tool|command|write|read).{0,100}(?:permission denied|requires approval|not allowed|soft.denied)|\bpermission denied\b/i.test(stderr);
}

function normalize(raw, result, failure, id, metadata = {}) {
  const diagnostic = [raw.stderr, raw.stdout, result?.error, result?.subtype,
    Array.isArray(result?.errors) ? result.errors.join(' ') : ''].join('\n');
  let problem = raw.fault ?? failure;
  const stopped = raw.process.stopped;
  if (stopped === 'timeout' || stopped === 'interrupted') {
    problem = new AgentError(stopped, `${id} execution stopped (${stopped}).`, raw.sent);
  }
  if (!problem && (raw.process.code !== 0 || raw.process.stopError)) {
    const category = categorize(diagnostic);
    problem = new AgentError(category, `${id} execution failed (${category}).`, raw.sent);
  }
  if (problem?.category === 'protocol' && !raw.sent && raw.process.code !== 0) {
    const category = categorize(diagnostic);
    if (category !== 'provider-failed') problem = new AgentError(category, `${id} initialization failed (${category}).`);
  }
  const denied = permissionFailure(raw.stderr) || (Array.isArray(result?.permission_denials) && result.permission_denials.length > 0);
  return {
    process: raw.process, response: typeof metadata.response === 'string' ? redactSecrets(metadata.response) : null,
    sessionId: metadata.sessionId ?? null, actualModel: metadata.model ?? null,
    modelSource: metadata.model ? metadata.source ?? 'result' : null, usage: usageNumbers(result?.usage),
    errorCategory: problem?.category ?? (denied ? 'permission-denied' : null),
    error: problem?.message ?? (denied ? 'The provider denied at least one tool operation.' : null),
    mayHaveRun: raw.sent || Boolean(problem?.mayHaveRun), dispatchPhase: raw.sent ? 'sent' : 'before-send',
  };
}

async function claudeAcp(context) {
  const { probe, kind, companion, selection: { model, effort }, cwd, sessionId, prompt } = context;
  const adapter = fileURLToPath(new URL('./claude-acp.mjs', import.meta.url));
  const config = JSON.stringify({ command: probe.command, kind, companion, selection: { model, effort } });
  const frame = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
  let write;
  let pending = '';
  let expected = 1;
  let session;
  let response;
  let result;
  function invalid() {
    throw new AgentError('protocol', 'Invalid Claude ACP response at request ' + expected + '.', expected > 2);
  }
  function receive(line, send) {
    let message;
    try { message = JSON.parse(line); } catch { invalid(); }
    if (message?.jsonrpc !== '2.0' || message.error || expected > 3) invalid();
    if (message.method === 'session/update' && message.id === undefined) {
      const update = message.params?.update;
      if (expected !== 3 || message.params?.sessionId !== session || update?.sessionUpdate !== 'agent_message_chunk' ||
          update.content?.type !== 'text' || typeof update.content.text !== 'string') invalid();
      response = (response ?? '') + update.content.text;
      return;
    }
    const data = message.result;
    if (message.id !== expected || message.method !== undefined || !data || typeof data !== 'object' || Array.isArray(data)) invalid();
    if (expected === 1) {
      if (data.protocolVersion !== 1 || (sessionId && !data.agentCapabilities?.sessionCapabilities?.resume)) invalid();
      probe.capabilities.transport = 'acp';
      write(frame(2, sessionId ? 'session/resume' : 'session/new', { cwd, mcpServers: [], sessionId }));
    } else if (expected === 2) {
      session = sessionId ?? data.sessionId;
      if (typeof session !== 'string' || !sessionIdPattern.test(session) ||
          (data.sessionId !== undefined && data.sessionId !== session)) invalid();
      send(frame(3, 'session/prompt', { sessionId: session, prompt: [{ type: 'text', text: prompt }] }));
    } else {
      if (data.stopReason !== 'end_turn' || !data._meta?.claude) invalid();
      result = { ...data._meta.claude, result: response };
    }
    expected++;
  }
  const raw = await exchange(spec(adapter), [config], {
    ...context,
    onOpen(sendControl) {
      write = sendControl;
      write(frame(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} }));
    },
    onChunk(chunk, send) {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) receive(line, send);
    },
  });
  if (pending || raw.fault) result = undefined;
  return { raw, result, session };
}

async function claudeTurn(context) {
  const { selection } = context;
  const { raw, result, session } = await claudeAcp(context);
  let failure;
  if (result?.is_error || result?.type === 'result' && result.subtype !== 'success') {
    const category = categorize(`${raw.stderr}\n${JSON.stringify(result)}`);
    failure = new AgentError(category, `Claude Code returned a result error (${category}).`, raw.sent);
  } else if (result?.type !== 'result' || typeof result.result !== 'string' || !sessionIdPattern.test(result.session_id)) {
    const category = raw.process.code ? categorize(raw.stderr) : 'protocol';
    failure = new AgentError(category, 'Claude Code did not return a valid result envelope.', raw.sent);
  } else if (result.session_id.toLowerCase() !== session.toLowerCase()) {
    failure = new AgentError('session-mismatch', 'Claude Code reported a different session after dispatch.', raw.sent);
  }
  const models = Object.keys(result?.modelUsage ?? {});
  if (!failure && result.model && models.length && !models.includes(result.model)) {
    failure = new AgentError('model-unverified', 'Claude Code reported conflicting result and usage models.', raw.sent);
  }
  if (context.companion && !failure && (result.is_error !== false || !models.includes(selection.model))) {
    failure = new AgentError('protocol', 'Claude companion did not confirm the requested model and success.', raw.sent);
  }
  return normalize(raw, result, failure, 'claude', {
    response: failure ? null : result.result, sessionId: !failure && !context.companion ? result.session_id : null,
    source: result?.model ? 'result' : 'modelUsage',
    model: actualModel(result?.model ?? (models.length === 1 ? models[0] : null)),
  });
}

function modelArgs({ model, effort }) {
  return [...(model ? [`--model=${model}`] : []), ...(effort ? [`--effort=${effort}`] : [])];
}

// Observed Linux 1.6.1 inventory. Never learn the policy from the guest at dispatch.
const guestTools = [
  'ask_custom_permission', 'ask_permission', 'ask_question', 'browser_click_element',
  'browser_drag_pixel_to_pixel', 'browser_get_dom', 'browser_get_network_request', 'browser_input',
  'browser_list_network_requests', 'browser_mouse_down', 'browser_mouse_up', 'browser_move_mouse',
  'browser_press_key', 'browser_refresh_page', 'browser_resize_window', 'browser_scroll',
  'browser_scroll_dom', 'browser_select_option', 'browser_subagent', 'call_mcp_tool',
  'capture_browser_console_logs', 'capture_browser_screenshot', 'click_browser_pixel', 'command_status',
  'define_subagent', 'delete_knowledge', 'execute_browser_javascript', 'find_by_name', 'finish',
  'generate_image', 'grep_search', 'invoke_subagent', 'list_browser_pages', 'list_dir',
  'list_permissions', 'list_plugin_accounts', 'list_resources', 'manage_inbox', 'manage_subagents',
  'manage_task', 'multi_replace_file_content', 'notebook_edit', 'notebook_execution', 'open_browser_url',
  'read_browser_page', 'read_resource', 'read_url_content', 'replace_file_content', 'run_command',
  'run_workflow', 'schedule', 'search_marketplace', 'search_web', 'sed_file', 'send_command_input',
  'send_message', 'view_file', 'wait', 'wait_5_seconds', 'write_to_file',
];
const guestToolsHash = createHash('sha256').update(JSON.stringify(guestTools)).digest('hex');
const guestFileTools = new Set(['view_file', 'list_dir', 'find_by_name', 'grep_search',
  'write_to_file', 'replace_file_content', 'multi_replace_file_content']);

async function agyTurn(context) {
  const { probe, kind, cwd, selection, prompt, sessionId } = context;
  const review = kind === 'review';
  const container = probe.guestCwd !== undefined;
  if (container && (sessionId || probe.capabilities.policy !== `${kind}-v1`)) {
    throw new AgentError('permission-unsupported', 'Unexpected guest policy.');
  }
  const denied = ['command', 'unsandboxed', 'mcp', 'read_url', 'execute_url', 'download_url'];
  if (review) denied.push('read_file', 'write_file');
  if (container) denied.push(...guestTools.filter(tool => review || !guestFileTools.has(tool)));
  const workerRoot = container && !review ? probe.guestCwd : null;
  const deny = denied.map(action => `${action}(*)`);
  if (!review) deny.push(workerRoot ? `write_file(${workerRoot}/.agents)` : 'write_file(.agents/)');
  const rules = {
    deny,
    allow: workerRoot ? [`read_file(${workerRoot})`, `write_file(${workerRoot})`] : [],
    ask: [],
  };
  const settings = { permissions: rules, toolPermission: 'request-review', allowNonWorkspaceAccess: false,
    useG1Credits: false, modelProvider: '' };
  const args = ['--print=', '--output-format=stream-json', '--input-format=stream-json', '--disable-slash-commands',
    `--agent=${agyTerminalAgent}`,
    ...(container ? [] : ['--sandbox']), `--mode=${review ? 'plan' : 'accept-edits'}`, `--settings=${JSON.stringify(settings)}`,
    ...modelArgs(selection), ...(sessionId ? [`--conversation=${sessionId}`] : [])];
  let partial = '';
  let init;
  let result;
  let guestToolFailed = false;
  let sent = false;
  function consume(line, send, close) {
    let record;
    try { record = JSON.parse(line); } catch {
      throw new AgentError('protocol', 'Antigravity returned malformed JSONL.', sent);
    }
    if (record?.event === 'init' && !init && !result) {
      const id = record.conversation_id;
      if (typeof id !== 'string' || !sessionIdPattern.test(id)) throw new AgentError('protocol', 'Antigravity initialization lacked a conversation ID.');
      if (sessionId && id.toLowerCase() !== sessionId.toLowerCase()) {
        throw new AgentError('session-mismatch', 'Antigravity initialized a different conversation. No task was sent.');
      }
      const { agent, cwd: location, tools, permission_mode: mode } = record.init ?? {};
      if (agent !== agyTerminalAgent) {
        throw new AgentError('permission-unsupported', 'Antigravity did not confirm the requested agent.');
      }
      if (container ? location !== probe.guestCwd : typeof location !== 'string' || !isAbsolute(location) || relative(cwd, location) !== '') {
        throw new AgentError('permission-unsupported', 'Antigravity did not confirm the expected workspace.');
      }
      if (!['request-review', 'strict', review ? 'plan' : 'accept-edits'].includes(mode)) {
        throw new AgentError('permission-unsupported', 'Antigravity did not confirm the expected permission mode.');
      }
      if (!Array.isArray(tools)) {
        throw new AgentError('permission-unsupported', 'Antigravity did not report an initialization tool list.');
      }
      if (selection.model && record.init.model !== selection.model) {
        throw new AgentError('model-unverified', 'Antigravity did not confirm the requested model. No task was sent.');
      }
      if (container) {
        if (mode !== 'request-review' || tools.length !== guestTools.length || tools.some(tool => typeof tool !== 'string')
            || createHash('sha256').update(JSON.stringify([...tools].sort())).digest('hex') !== guestToolsHash) {
          throw new AgentError('permission-unsupported', 'Unexpected Antigravity guest policy or tool inventory. No task was sent.');
        }
        probe.capabilities.toolsSha256 = guestToolsHash;
      } else if (tools.length !== agyTools[kind].length || !agyTools[kind].every(tool => tools.includes(tool))) {
        throw new AgentError('permission-unsupported',
          `Antigravity reported tools that differ from the ${kind} allowlist. No task was sent.`);
      }
      init = record;
      const content = workerRoot ? `Workspace root: ${workerRoot}. Resolve all listed paths under this directory.\n${prompt}` : prompt;
      send(`${JSON.stringify({ event: 'user', message: { content } })}\n`, true);
      sent = true;
    } else if (record?.event === 'result' && !result) {
      result = record.result;
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          (init && (typeof result.conversation_id !== 'string' || !sessionIdPattern.test(result.conversation_id)
          || result.conversation_id.toLowerCase() !== init.conversation_id.toLowerCase()))) {
        throw new AgentError('session-mismatch', 'Antigravity final conversation differed from the initialized session.', sent);
      }
      close();
    } else if (record?.event !== 'step_update' || !init || result) {
      throw new AgentError('protocol', 'Antigravity returned an unexpected stream event.', sent);
    } else if (record.step_update?.conversation_id && record.step_update.conversation_id !== init.conversation_id) {
      throw new AgentError('session-mismatch', 'Antigravity streamed a different conversation after dispatch.', sent);
    } else if (container && record.step_update?.step_type === 'tool') {
      const { tool_name: tool, state } = record.step_update;
      // A command may be reported as DONE even when no command ran. Neither
      // container role permits invoking it. Stop on the first observed event.
      if (tool === 'run_command' || tool === 'send_command_input' || tool === 'command') {
        throw new AgentError('permission-denied', 'Antigravity reported a prohibited guest command tool.', sent);
      }
      // agy 1.6.1 can finish SUCCESS without denied_actions after a rejected edit.
      if (state === 'ERROR') guestToolFailed = true;
    }
  }
  const raw = await exchange(probe.command, args, {
    ...context,
    onChunk(chunk, send, close) {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop();
      for (const line of lines) if (line.trim()) consume(line, send, close);
    },
  });
  let failure;
  if (partial.trim() || !result || !init && result.status === 'SUCCESS') {
    failure = new AgentError('protocol', 'Antigravity returned an incomplete stream.', raw.sent);
  } else if (container && 'denied_actions' in result && !Array.isArray(result.denied_actions)) {
    failure = new AgentError('protocol', 'Antigravity returned an unrecognized denied_actions format.', raw.sent);
  } else if (Array.isArray(result.denied_actions) && result.denied_actions.length > 0) {
    failure = new AgentError('permission-denied', 'Antigravity denied at least one tool operation.', raw.sent);
  } else if (result.status !== 'SUCCESS' || typeof result.response !== 'string') {
    const category = categorize(`${raw.stderr}\n${result.error ?? ''}`);
    failure = new AgentError(category, `Antigravity returned a result error (${category}).`, raw.sent);
  } else if (guestToolFailed) {
    failure = new AgentError('provider-failed', 'Antigravity reported a failed guest tool operation.', raw.sent);
  }
  const initialized = actualModel(init?.init?.model);
  const reported = actualModel(result?.model);
  const confirmed = container && !failure && !raw.fault && sent && initialized && initialized === selection.model;
  if (container && !failure && result?.model != null && initialized && reported !== initialized) {
    failure = new AgentError('vendor-unverified', 'Antigravity changed model after initialization.', sent);
  }
  return normalize(raw, result, failure, 'agy', {
    response: !failure && !raw.fault ? result.response : null,
    sessionId: !failure && !raw.fault ? init.conversation_id : null,
    model: result?.model == null && confirmed ? initialized : reported,
    source: reported ? 'result' : 'container-init',
  });
}

const turns = { claude: claudeTurn, agy: agyTurn };

export function executeExternalTurn(context) {
  return turns[context.selection.provider](context);
}
