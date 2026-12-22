import { closeSync, createReadStream, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, relative } from 'node:path';
import { codexHome, codexCommand, runCommand, validateSelection, verifyExec } from './common.mjs';
import { runManagedProcess } from './process.mjs';
import { gitEnvironment } from './worktree.mjs';

function selectedModel(selection) {
  return { model: selection.model ?? undefined, effort: selection.effort ?? undefined };
}

export function verifyCodexSession(repo, selection = {}) {
  const codex = codexCommand();
  verifyExec(codex, repo);
  validateSelection(selectedModel(selection));
  return codex;
}

export function markdown(path) {
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
}

export function readPromptInstructions(plugin, skill, { relativeLabels = false } = {}) {
  const instructions = [
    'docs/harness/codex.md',
    'skills/poteto-mode/worker.md',
    'agents/poteto-agent.md',
    'skills/poteto-mode/SKILL.md',
  ];
  if (skill !== 'poteto-mode') {
    instructions.push(`skills/${skill}/SKILL.md`);
  }
  return instructions.map((path) => {
    const absolutePath = join(plugin, path);
    const label = relativeLabels ? path : absolutePath;
    return `\n--- BEGIN ${label} ---\n${markdown(absolutePath)}\n--- END ${label} ---`;
  });
}

export function makePrompt(plugin, result, task, { resumed = false, instructions = readPromptInstructions(plugin, result.skill) } = {}) {
  const { base, sourceHead, kind, worktree } = result;
  const workerScope = resumed
    ? `Continue the task within this independent worktree. It was originally checked out at ${base} and may contain work from earlier turns. Preserve that work and leave the resulting changes here for the parent to inspect and integrate.`
    : `Implement only the task within this independent worktree, checked out clean at ${base}. Run applicable verification, and leave the resulting changes here for the parent to inspect and integrate.`;
  const boundary = kind === 'review'
    ? `Review only. The shell sandbox is read-only. Report only findings with evidence from commands you can run. Flag a verification as unavailable when it needs writes or unavailable tools. This checkout starts at ${sourceHead} and contains a snapshot of staged, unstaged and Git-visible untracked files. Compare to ${base} and inspect untracked files separately.`
    : workerScope;
  const excluded = kind === 'review' ? result.snapshot?.excludedUntracked ?? [] : [];

  return [
    'You are an independent pstack delegate. These invocation and task boundaries apply before the packaged workflows below.',
    `Use this exact pstack installation for all skill and support file reads: ${plugin}`,
    `Restrict work to this checkout: ${worktree}`,
    boundary,
    ...(excluded.length ? [`The review snapshot excludes these untracked nested Git repositories: ${excluded.map((path) => JSON.stringify(path)).join(', ')}. Report these exclusions to the parent.`] : []),
    'The parent owns delegation and integration. Do not launch other agents, commit, push, post, or make other external changes.',
    'Return the requested JSON. Record actual commands and output, keep verification gaps explicit, and return status "blocked" if a required step cannot be completed.',
    `\n--- TASK ---\n${task}`,
    ...instructions,
  ].join('\n');
}

function enabledMcpServers(codex, cwd, options) {
  const response = runCommand(codex, [...options, 'mcp', 'list', '--json'], { cwd, env: gitEnvironment(), timeout: 15_000 });
  if (response.error || response.status !== 0) {
    throw new Error(`Cannot list configured MCP servers for the independent run. ${response.error?.message || response.stderr.trim()}`);
  }
  const servers = JSON.parse(response.stdout);
  if (!Array.isArray(servers) || servers.some((server) => typeof server?.name !== 'string' || typeof server.enabled !== 'boolean')) {
    throw new Error('Codex returned an unexpected MCP server list.');
  }
  return [...new Set(servers.filter(({ enabled }) => enabled).map(({ name }) => name))];
}

export function independentToolOptions(codex, cwd) {
  const options = ['--disable', 'apps', '--disable', 'hooks', '--disable', 'plugins'];
  const enabled = enabledMcpServers(codex, cwd, options);
  if (enabled.every((name) => /^[a-zA-Z0-9_-]+$/.test(name))) {
    return [...options, ...enabled.flatMap((name) => ['-c', `mcp_servers.${name}.enabled=false`])];
  }

  // Codex splits dotted override keys before parsing TOML. Use a single table
  // so dots remain part of the names and separate overrides cannot undo each other.
  const entries = enabled.map((name) => `${JSON.stringify(name).replace(/\u007f/g, '\\u007F')}={enabled=false}`);
  const withOverrides = [...options, '-c', `mcp_servers={${entries.join(',')}}`];
  const problem = `Codex could not safely disable the enabled MCP servers ${enabled.map((name) => JSON.stringify(name)).join(', ')} for this independent run. Disable them in Codex configuration or use a CLI version that accepts the overrides.`;
  let remaining;
  try {
    remaining = enabledMcpServers(codex, cwd, withOverrides);
  } catch (error) {
    throw new Error(problem, { cause: error });
  }
  if (remaining.length) {
    throw new Error(problem);
  }
  return withOverrides;
}

export function prepareCodexSession({ repo, worktree, plugin, kind, selection = {}, allowNetwork = false, codex }) {
  if (!['review', 'worker'].includes(kind)) {
    throw new Error(`Unsupported Codex session kind: ${kind}.`);
  }
  if (typeof allowNetwork !== 'boolean') {
    throw new Error('Worker network access must be enabled with an explicit boolean opt-in.');
  }
  if (kind === 'review' && allowNetwork) {
    throw new Error('Network access is supported only for workers. Reviews are read-only.');
  }
  codex ??= verifyCodexSession(repo, selection);
  const sandbox = kind === 'review' ? 'read-only' : 'workspace-write';
  const toolOptions = independentToolOptions(codex, worktree);
  const prefix = [...toolOptions, '-c', 'shell_environment_policy.set.PSTACK_DELEGATION_DEPTH="1"',
    '--ask-for-approval', 'never', 'exec', '--cd', worktree, '--sandbox', sandbox];
  if (kind === 'worker') {
    prefix.push('-c', 'sandbox_workspace_write.writable_roots=[]', '-c', `sandbox_workspace_write.network_access=${allowNetwork}`);
  }
  const modelOptions = [];
  const { model, effort } = selectedModel(selection);
  if (model !== undefined) {
    modelOptions.push('--model', model);
  }
  if (effort !== undefined) {
    modelOptions.push('-c', `model_reasoning_effort=${JSON.stringify(effort)}`);
  }
  return { codex, worktree, sandbox, prefix, modelOptions, schema: join(plugin, 'runtime', 'result.schema.json') };
}

export async function executeCodexTurn({ context, prompt, artifacts, timeoutMs, sessionId, onSpawn, abortSignal }) {
  const { codex, worktree, prefix, modelOptions, schema } = context;
  const resuming = sessionId !== undefined && sessionId !== null;
  if (resuming && (typeof sessionId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(sessionId))) {
    throw new Error('Resuming requires an explicit Codex session UUID.');
  }
  const args = [...prefix, ...(resuming ? ['resume'] : []), '--json', '--output-schema', schema,
    '--output-last-message', artifacts.message, ...modelOptions, ...(resuming ? [sessionId] : []), '-'];
  const stdout = openSync(artifacts.events, 'wx', 0o600);
  let stderr;
  let execution;
  try {
    stderr = openSync(artifacts.stderr, 'wx', 0o600);
    execution = runManagedProcess(codex, args, {
      cwd: worktree, env: { ...gitEnvironment(), PSTACK_DELEGATION_DEPTH: '1', PSTACK_EXTERNAL_REPO: '' },
      stdio: ['pipe', stdout, stderr], input: prompt, timeoutMs, onSpawn, abortSignal,
    });
  } finally {
    closeSync(stdout);
    if (stderr !== undefined) {
      closeSync(stderr);
    }
  }
  const { code, signal, stopped, stopError } = await execution;
  return { code, signal, stopped, ...(stopError && { stopError }) };
}

export function startupDiagnostic(path) {
  if (process.platform !== 'win32') return;
  let fd;
  try {
    fd = openSync(path, 'r');
    const buffer = Buffer.alloc(8192);
    const offset = Math.max(0, fstatSync(fd).size - buffer.length);
    const count = readSync(fd, buffer, 0, buffer.length, offset);
    if (/^Error: failed to initialize in-process app-server client:[^\r\n]*\(os error 5\)\s*$/m.test(buffer.toString('utf8', 0, count))) {
      return 'Codex app-server startup failed with access denied (OS error 5). See the saved stderr log for details.';
    }
  } catch {
    // The log is supplementary. Preserve the actual process result if it is unavailable.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// exec --json can omit the model. Address only this new thread's rollout by UUIDv7.
export async function codexTurnModel(id, cwd, home = codexHome()) {
  if (!/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[\da-f]{4}-[\da-f]{12}$/i.test(id)) return null;
  const timestamp = parseInt(id.slice(0, 13).replace('-', ''), 16);
  for (const offset of [0, -1000, 1000]) {
    const date = new Date(timestamp + offset);
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
    const path = join(home, 'sessions', ...local.slice(0, 10).split('-'),
      'rollout-' + local.replaceAll(':', '-') + '-' + id + '.jsonl');
    try {
      const input = createReadStream(path, { encoding: 'utf8' });
      let matched = false;
      let turn;
      let model;
      let complete = false;
      try {
        for await (const line of createInterface({ input, crlfDelay: Infinity })) {
          const { type, payload } = JSON.parse(line);
          if (type === 'session_meta') {
            if (matched || payload.id !== id || relative(cwd, payload.cwd)) return null;
            matched = true;
          } else if (type === 'event_msg' && payload.type === 'task_started') {
            if (!matched || turn || !payload.turn_id) return null;
            turn = payload.turn_id;
          } else if (type === 'turn_context') {
            if (!turn || complete || payload.turn_id !== turn || relative(cwd, payload.cwd)
                || (model && model !== payload.model)) return null;
            model = payload.model;
          } else if (type === 'event_msg' && payload.type === 'task_complete') {
            if (!turn || turn !== payload.turn_id || !model || complete) return null;
            complete = true;
          }
        }
      } finally {
        input.destroy();
      }
      return complete && typeof model === 'string' && /^[\w][\w ./:+-]{0,127}$/.test(model) ? model : null;
    } catch (error) {
      if (error.code !== 'ENOENT') return null;
    }
  }
  return null;
}

export async function codexModelEvidence({ model, sessionId }, cwd) {
  const actualModel = model ?? await codexTurnModel(sessionId, cwd);
  return { actualModel, modelSource: model ? 'exec-event' : actualModel ? 'turn_context' : null };
}

export async function readCodexEvents(path, { allowPartial = false } = {}) {
  let sessionId;
  let model;
  let turn;
  let latestAgentMessage;
  let lastMessage;
  function accept(line) {
    if (!line.trim()) {
      return;
    }
    const event = JSON.parse(line);
    if (event.type === 'thread.started') {
      sessionId = event.thread_id;
      if (typeof event.model === 'string') model = event.model;
    } else if (event.type === 'turn.started') {
      turn = undefined;
      latestAgentMessage = undefined;
      lastMessage = undefined;
    } else if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
      latestAgentMessage = event.item.text;
    } else if (['turn.completed', 'turn.failed'].includes(event.type)) {
      turn = event;
      if (typeof event.model === 'string') model = event.model;
      lastMessage = latestAgentMessage;
    }
  }
  let tail = '';
  for await (const chunk of createReadStream(path, { encoding: 'utf8' })) {
    const lines = `${tail}${chunk}`.split('\n');
    tail = lines.pop();
    for (const line of lines) {
      accept(line);
    }
  }
  let partial = false;
  try {
    accept(tail);
  } catch (error) {
    if (!allowPartial || !(error instanceof SyntaxError)) {
      throw error;
    }
    partial = true;
  }
  return { sessionId, turn, lastMessage, partial, ...(model !== undefined && { model }) };
}

export function readAgentReport(path) {
  return validateAgentReport(JSON.parse(markdown(path)));
}

export function validateAgentReport(report) {
  if (!report || !['complete', 'blocked'].includes(report.status) || typeof report.summary !== 'string'
      || !Array.isArray(report.verification) || !Array.isArray(report.findings)) {
    throw new Error('Codex did not return the expected structured result.');
  }
  return report;
}
