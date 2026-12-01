import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { codexCommand, readConfig, runCommand, stateDirectory, verifyExec, verifySelection } from './common.mjs';
import { addWorktree, commitAt, gitEnvironment, listWorktrees, prepareStateDirectory, projectRoot, snapshotReview, worktreeStatus } from './worktree.mjs';

const runtimeDirectory = dirname(fileURLToPath(import.meta.url));
const pluginDirectory = resolve(runtimeDirectory, '..');
const schema = join(runtimeDirectory, 'result.schema.json');
const usage = `Usage:
  node pstack.mjs run --kind review|worker --skill <slug> --task-file <markdown> [options]
  node pstack.mjs worktrees [--cwd <path>]

Run options:
  --cwd <path>             Target Git checkout (default: current directory)
  --base <ref>             Worker starting ref or review comparison ref (default: HEAD)
  --state-dir <path>       Run data outside the target worktree (default: CODEX_HOME/pstack/runs)
  --model <slug>           Explicit Codex model from the local catalog
  --effort <level>         Reasoning effort for an explicit model
  --timeout-seconds <n>    Maximum Codex execution time, 1 to 86400 (default: 1800)

Results are JSON. Exit codes: 0 complete, 1 failed, 2 blocked, 130 interrupted.`;

const runOptions = Object.fromEntries([
  'kind', 'skill', 'task-file', 'cwd', 'base', 'state-dir', 'model', 'effort', 'timeout-seconds',
].map((option) => [option, { type: 'string' }]));

function markdown(path) {
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
}

function makePrompt(plugin, result, task) {
  const { base, sourceHead, kind, skill, worktree } = result;
  const instructions = [
    'docs/harness/codex.md',
    'skills/poteto-mode/worker.md',
    'agents/poteto-agent.md',
    'skills/poteto-mode/SKILL.md',
  ];
  if (skill !== 'poteto-mode') {
    instructions.push(`skills/${skill}/SKILL.md`);
  }
  const contents = instructions.map((path) => {
    const absolutePath = join(plugin, path);
    return `\n--- BEGIN ${absolutePath} ---\n${markdown(absolutePath)}\n--- END ${absolutePath} ---`;
  });
  const boundary = kind === 'review'
    ? `Review only. The shell sandbox is read-only. Report only findings with evidence from commands you can run. Flag a verification as unavailable when it needs writes or unavailable tools. This checkout starts at ${sourceHead} and contains a snapshot of staged, unstaged and Git-visible untracked files. Compare to ${base} and inspect untracked files separately.`
    : `Implement only the task within this independent worktree, checked out clean at ${base}. Run applicable verification, and leave the resulting changes here for the parent to inspect and integrate.`;

  return [
    'You are an independent pstack delegate. These invocation and task boundaries apply before the packaged workflows below.',
    `Use this exact pstack installation for all skill and support file reads: ${plugin}`,
    `Restrict work to this checkout: ${worktree}`,
    boundary,
    'The parent owns delegation and integration. Do not launch other agents, commit, push, post, or make other external changes.',
    'Return the requested JSON. Record actual commands and output, keep verification gaps explicit, and return status "blocked" if a required step cannot be completed.',
    `\n--- TASK ---\n${task}`,
    ...contents,
  ].join('\n');
}

function localToolOptions(codex, cwd) {
  const options = ['--disable', 'apps', '--disable', 'hooks', '--disable', 'plugins'];
  const response = runCommand(codex, [...options, 'mcp', 'list', '--json'], { cwd, env: gitEnvironment(), timeout: 15_000 });
  if (response.error || response.status !== 0) {
    throw new Error(`Cannot list configured MCP servers for the independent run. ${response.error?.message || response.stderr.trim()}`);
  }
  const servers = JSON.parse(response.stdout);
  if (!Array.isArray(servers)) {
    throw new Error('Codex returned an unexpected MCP server list.');
  }
  for (const server of servers) {
    if (server.enabled === false) {
      continue;
    }
    if (server.enabled !== true || typeof server.name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(server.name)) {
      throw new Error('Codex returned an MCP server that cannot be disabled by name.');
    }
    options.push('-c', `mcp_servers.${server.name}.enabled=false`);
  }
  return options;
}

function executeCodex(codex, args, cwd, prompt, artifacts, timeoutSeconds) {
  return new Promise((resolveRun, rejectRun) => {
    const stdout = openSync(artifacts.events, 'wx', 0o600);
    let stderr;
    let child;
    try {
      stderr = openSync(artifacts.stderr, 'wx', 0o600);
      child = spawn(codex.command, [...codex.args, ...args], {
        cwd, env: gitEnvironment(), stdio: ['pipe', stdout, stderr], windowsHide: true, detached: true,
      });
    } finally {
      closeSync(stdout);
      if (stderr !== undefined) {
        closeSync(stderr);
      }
    }
    let stopped;
    let killTimer;
    function stop(reason) {
      if (stopped || !child.pid) {
        return;
      }
      stopped = reason;
      if (process.platform === 'win32') {
        const killed = spawnSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
          windowsHide: true, stdio: 'ignore', timeout: 5_000,
        });
        if (killed.status !== 0 && child.exitCode === null) {
          child.kill();
        }
      } else {
        const killGroup = (signal) => {
          try {
            process.kill(-child.pid, signal);
          } catch (error) {
            if (error.code !== 'ESRCH') {
              child.kill(signal);
            }
          }
        };
        killGroup('SIGTERM');
        killTimer = setTimeout(() => killGroup('SIGKILL'), 1_500);
      }
    }
    const interrupt = () => stop('interrupted');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    const timer = setTimeout(() => stop('timeout'), timeoutSeconds * 1_000);
    child.stdin.on('error', () => {}); // Early CLI failure is reported through its exit and stderr.
    child.stdin.end(prompt, 'utf8');
    child.once('error', rejectRun);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
      // Let a scheduled group kill finish even when the direct child exited first.
      if (!stopped) {
        clearTimeout(killTimer);
      }
      resolveRun({ code, signal, stopped });
    });
  });
}

async function readEvents(path) {
  let sessionId;
  let turn;
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) {
      continue;
    }
    const event = JSON.parse(line);
    if (event.type === 'thread.started') {
      sessionId = event.thread_id;
    } else if (['turn.completed', 'turn.failed'].includes(event.type)) {
      turn = event;
    }
  }
  return { sessionId, turn };
}

function agentReport(path) {
  const report = JSON.parse(markdown(path));
  if (!report || !['complete', 'blocked'].includes(report.status) || typeof report.summary !== 'string'
      || !Array.isArray(report.verification) || !Array.isArray(report.findings)) {
    throw new Error('Codex did not return the expected structured result.');
  }
  return report;
}

async function run(options) {
  const kind = options.kind;
  const skill = options.skill;
  if (!['review', 'worker'].includes(kind) || !/^[a-z0-9][a-z0-9-]*$/.test(skill || '') || !options['task-file']) {
    throw new Error('run requires --kind review|worker, --skill <slug>, and --task-file <markdown>.');
  }
  const timeoutSeconds = Number(options['timeout-seconds'] ?? 1_800);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 86_400) {
    throw new Error('--timeout-seconds must be an integer from 1 to 86400.');
  }
  const repo = projectRoot(resolve(options.cwd || '.'));
  const task = markdown(resolve(options['task-file']));
  if (!task.trim()) {
    throw new Error('The task file is empty.');
  }
  const plugin = realpathSync(pluginDirectory);
  const config = readConfig(repo);
  const selection = { model: options.model ?? config.model, effort: options.effort ?? config.effort };
  const codex = codexCommand();
  verifyExec(codex, repo);
  verifySelection(codex, selection, repo);
  const sourceHead = commitAt(repo, 'HEAD');
  const base = options.base ? commitAt(repo, options.base) : sourceHead;
  const state = prepareStateDirectory(repo, resolve(options['state-dir'] || stateDirectory()));
  const runDirectory = mkdtempSync(join(state, `${kind}-`));
  const result = {
    id: runDirectory.slice(state.length + 1), kind, skill, plugin, repo, sourceHead, base,
    worktree: join(runDirectory, 'worktree'),
    taskSha256: createHash('sha256').update(task).digest('hex'),
    requestedModel: selection.model ?? null,
    requestedReasoningEffort: selection.effort ?? null,
    startedAt: new Date().toISOString(),
    artifacts: {
      events: join(runDirectory, 'events.jsonl'),
      stderr: join(runDirectory, 'stderr.log'),
      message: join(runDirectory, 'message.json'),
      result: join(runDirectory, 'result.json'),
    },
  };

  try {
    const prompt = makePrompt(plugin, result, task);
    addWorktree(repo, result.worktree, kind === 'review' ? sourceHead : base, join(runDirectory, 'disabled-hooks'));
    if (kind === 'review') {
      result.snapshot = snapshotReview(repo, result.worktree, sourceHead, runDirectory);
    }
    const sandbox = kind === 'review' ? 'read-only' : 'workspace-write';
    const toolOptions = localToolOptions(codex, result.worktree);
    const args = [...toolOptions, '--ask-for-approval', 'never', 'exec', '--cd', result.worktree, '--sandbox', sandbox,
      '--json', '--output-schema', schema, '--output-last-message', result.artifacts.message];
    if (kind === 'worker') {
      args.push('-c', 'sandbox_workspace_write.writable_roots=[]', '-c', 'sandbox_workspace_write.network_access=false');
    }
    if (selection.model !== undefined) {
      args.push('--model', selection.model);
    }
    if (selection.effort !== undefined) {
      args.push('-c', `model_reasoning_effort=${JSON.stringify(selection.effort)}`);
    }
    result.sandbox = sandbox;
    result.process = await executeCodex(codex, [...args, '-'], result.worktree, prompt, result.artifacts, timeoutSeconds);
    result.finalHead = commitAt(result.worktree, 'HEAD');
    result.gitStatus = worktreeStatus(result.worktree);
    if (result.process.stopped) {
      result.status = result.process.stopped === 'interrupted' ? 'interrupted' : 'failed';
      result.error = `Codex execution stopped: ${result.process.stopped}.`;
    } else {
      const { sessionId, turn } = await readEvents(result.artifacts.events);
      result.sessionId = sessionId ?? null;
      if (result.process.code !== 0 || turn?.type !== 'turn.completed' || !sessionId) {
        throw new Error(turn?.error?.message || 'Codex did not complete a session. See the event and stderr logs.');
      }
      result.report = agentReport(result.artifacts.message);
      result.status = result.report.status;
    }
  } catch (error) {
    result.status = 'failed';
    result.error = error.message;
  }
  result.finishedAt = new Date().toISOString();
  const json = `${JSON.stringify(result, null, 2)}\n`;
  writeFileSync(result.artifacts.result, json, { mode: 0o600 });
  process.stdout.write(json);
  return { complete: 0, failed: 1, blocked: 2, interrupted: 130 }[result.status];
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || args.includes('--help')) {
    console.log(usage);
    return 0;
  }
  if (command === 'worktrees') {
    const { values } = parseArgs({ args, options: { cwd: { type: 'string' } } });
    console.log(JSON.stringify(listWorktrees(resolve(values.cwd || '.')), null, 2));
    return 0;
  }
  if (command !== 'run') {
    throw new Error(`Unknown command ${command}. See --help.`);
  }
  const { values } = parseArgs({ args, options: runOptions });
  return run(values);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
