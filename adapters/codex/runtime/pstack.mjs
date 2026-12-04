import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { executeCodexTurn, makePrompt, markdown, prepareCodexSession, readAgentReport, readCodexEvents,
  readPromptInstructions, startupDiagnostic, verifyCodexSession } from './codex-session.mjs';
import { readConfig, stateDirectory } from './common.mjs';
import { addReviewWorktree, addWorktree, commitAt, listWorktrees, prepareStateDirectory, projectRoot, worktreeStatus } from './worktree.mjs';

const runtimeDirectory = dirname(fileURLToPath(import.meta.url));
const pluginDirectory = resolve(runtimeDirectory, '..');
const usage = `Usage:
  node pstack.mjs run --kind review|worker --skill <slug> --task-file <markdown> [options]
  node pstack.mjs worktrees [--cwd <path>]

Run options:
  --cwd <path>             Target Git checkout (default: current directory)
  --base <ref>             Worker starting ref or review comparison ref (default: HEAD)
  --state-dir <path>       Run data outside the target worktree (default: CODEX_HOME/pstack/runs)
  --model <slug>           Explicit model supported by your Codex provider
  --effort <level>         Reasoning effort for an explicit model
  --timeout-seconds <n>    Maximum Codex execution time, 1 to 86400 (default: 1800)
  --allow-network         Allow shell network access in a worker (default: off)

Results are JSON. Exit codes: 0 complete, 1 failed, 2 blocked, 130 interrupted.`;

const runOptions = Object.fromEntries([
  'kind', 'skill', 'task-file', 'cwd', 'base', 'state-dir', 'model', 'effort', 'timeout-seconds',
].map((option) => [option, { type: 'string' }]));
runOptions['allow-network'] = { type: 'boolean', default: false };

async function run(options) {
  const kind = options.kind;
  const skill = options.skill;
  if (!['review', 'worker'].includes(kind) || !/^[a-z0-9][a-z0-9-]*$/.test(skill || '') || !options['task-file']) {
    throw new Error('run requires --kind review|worker, --skill <slug>, and --task-file <markdown>.');
  }
  const allowNetwork = options['allow-network'];
  if (kind === 'review' && allowNetwork) throw new Error('--allow-network is only available for worker runs.');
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
  const instructions = readPromptInstructions(plugin, skill);
  const config = readConfig(repo);
  const selection = { model: options.model ?? config.model, effort: options.effort ?? config.effort };
  const codex = verifyCodexSession(repo, selection);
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
    networkAccessRequested: allowNetwork,
    startedAt: new Date().toISOString(),
    artifacts: {
      events: join(runDirectory, 'events.jsonl'),
      stderr: join(runDirectory, 'stderr.log'),
      message: join(runDirectory, 'message.json'),
      result: join(runDirectory, 'result.json'),
    },
  };

  try {
    if (kind === 'review') {
      result.snapshot = addReviewWorktree(repo, result.worktree, sourceHead, runDirectory);
    } else {
      addWorktree(repo, result.worktree, base, join(runDirectory, 'disabled-hooks'));
    }
    const prompt = makePrompt(plugin, result, task, { instructions });
    const context = prepareCodexSession({ repo, worktree: result.worktree, plugin, kind, selection, codex, allowNetwork });
    result.sandbox = context.sandbox;
    result.process = await executeCodexTurn({ context, prompt, artifacts: result.artifacts, timeoutMs: timeoutSeconds * 1_000 });
    if (result.process.stopped) {
      result.status = result.process.stopped === 'interrupted' ? 'interrupted' : 'failed';
      result.error = `Codex execution stopped: ${result.process.stopped}.`;
      if (result.process.stopError) {
        result.error += ` ${result.process.stopError}`;
      }
    }
    result.finalHead = commitAt(result.worktree, 'HEAD');
    result.gitStatus = worktreeStatus(result.worktree);
    if (!result.process.stopped) {
      const { sessionId, turn } = await readCodexEvents(result.artifacts.events);
      result.sessionId = sessionId ?? null;
      if (result.process.code !== 0 || turn?.type !== 'turn.completed' || !sessionId) {
        const startup = !sessionId && result.process.code !== 0 && startupDiagnostic(result.artifacts.stderr);
        throw new Error(turn?.error?.message || startup || 'Codex did not complete a session. See the event and stderr logs.');
      }
      result.report = readAgentReport(result.artifacts.message);
      result.status = result.report.status;
    }
  } catch (error) {
    if (result.process?.stopped) {
      result.error += ` Could not inspect the stopped worktree: ${error.message}`;
    } else {
      result.status = 'failed';
      result.error = error.message;
    }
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
