import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { codexModelEvidence, executeCodexTurn, makePrompt, markdown, prepareCodexSession, readAgentReport, readCodexEvents,
  readPromptInstructions, startupDiagnostic, verifyCodexSession } from './codex-session.mjs';
import { readConfig, readGlobalConfig, runCommand, stateDirectory } from './common.mjs';
import { addWorktree, commitAt, git, gitEnvironment, listWorktrees, prepareStateDirectory, projectRoot, removeRunWorktree,
  snapshotReview, worktreeStatus } from './worktree.mjs';
import { cleanupWorktrees } from './worktree-cleanup.mjs';
import { withRunLock, writeState } from './continuation-state.mjs';
import { AgentError, assertOrchestrator, resolveRoleModels } from './agent-config.mjs';
import { assertJudgeSelection, enforceJudgeResult, runBatch } from './agent-batch.mjs';
import { dispatchRun, exitStatus, resumeExternal, runMetadata } from './agent-run.mjs';
import { captureScope, readScope, scopedDiff, scopedPrompt, seedScopeWorkspace } from './agent-scope.mjs';
import { makeHandoff, validateMaxBytes } from './handoff.mjs';

const runtimeDirectory = dirname(fileURLToPath(import.meta.url));
const pluginDirectory = resolve(runtimeDirectory, '..');
const allowlistNote = 'The allowlist permits all paths on www.googleapis.com for the /oauth2/v2/userinfo eligibility check. ' +
  'The proxy cannot filter encrypted paths.';
const usage = `Usage:
  node pstack.mjs role-models [--cwd <path> | --global] [--signal <name> ...]
  node pstack.mjs access [--cwd <path> | --global]
  node pstack.mjs run --kind review|worker --skill <slug> --task-file <markdown> [options]
  node pstack.mjs batch --plan <json> [--resume-batch <batch-directory>] [--cwd <path>] [--state-dir <path>]
  node pstack.mjs resume --run <agent-directory> --task-file <markdown> [--cwd <path>] [--state-dir <path>] [--allow-external --external-access scoped]
  node pstack.mjs worktrees [--cwd <path>]
  node pstack.mjs cleanup [--cwd <path>] [--state-dir <path>] [--older-than <days>] [--dry-run]

Run options:
  --handoff                Emit the completed response in an integrity-checked envelope
  --handoff-max-bytes <n>  Split only as needed to fit n bytes per compact JSON chunk (minimum 128)
  --cwd <path>             Target Git checkout (default: current directory)
  --base <ref>             Worker starting ref or review comparison ref (default: HEAD)
  --state-dir <path>       Run data outside the target worktree (default: CODEX_HOME/pstack/runs)
  --provider <id>          codex, claude, or agy (default: configured selection)
  --role <role>            Route by role (default: reviewer or implementer)
  --workflow <slug>        Apply workflow-specific routing
  --signal <name>          Raise role effort for a task condition (repeatable)
  --panel-index <n>        Select one zero-based panel entry
  --model <slug>           Explicit model supported by the selected provider
  --effort <level>         Reasoning effort for an explicit model
  --timeout-seconds <n>    Maximum worker time within the configured budget
  --allow-network         Allow shell network access in a Codex worker (default: off)
  --keep-worktree         Retain the linked worktree of a native Codex review
  --allow-external        Authorize sending the task and approved context to external CLI vendors
  --external-access scoped  Acknowledge vendor tool-level isolation
  --agy-worker-limits medium  Expand limits for agy container workers (run or worker-only batch).
  --agy-container <profile>  Opt in to Linux container reviews or workers (run/batch only).
                             Shares a login and permits guest networking. No session resume.
  --agy-engine <engine>      auto, docker or podman (default auto). Medium batches require docker or podman.

Manage a trusted local image and login outside the repository
  node pstack.mjs agy-container setup --profile <name> --engine docker|podman --image <local-image> [--egress bridge|allowlist|none]
  --egress defaults to allowlist for new registrations. Existing registrations keep their mode.
  ${allowlistNote}
  Use bridge for unrestricted outbound access or none for offline checks only.
  node pstack.mjs agy-container login|status|start|stop|rebuild|jobs --profile <name> --engine docker|podman
  node pstack.mjs agy-container reap --job <full-job-id> --profile <name> --engine docker|podman
  --scope-file <json>      Approved literal project-relative files for sharing (JSON array)
  --exclude-provider <id>  Exclude an author CLI and vendor from judging (repeatable)
  --exclude-vendor <id>    Observed author model vendor: openai, anthropic, or google (repeatable)

Results are JSON. Exit codes: 0 complete, 1 failed, 2 blocked, 130 interrupted.`;

const optionsFor = (...keys) => Object.fromEntries(keys.map((option) => [option, { type: 'string' }]));
const signal = { type: 'string', multiple: true };
const sharedOptions = {
  ...optionsFor('cwd', 'state-dir', 'external-access'),
  'allow-external': { type: 'boolean' },
};
const dispatchOptions = { ...sharedOptions, ...optionsFor('agy-container', 'agy-engine', 'agy-worker-limits') };
const runOptions = { ...dispatchOptions, ...optionsFor('kind', 'skill', 'task-file', 'base', 'model', 'effort',
  'timeout-seconds', 'provider', 'role', 'workflow', 'scope-file', 'panel-index', 'handoff-max-bytes'), signal,
  'allow-network': { type: 'boolean' }, 'keep-worktree': { type: 'boolean' }, 'exclude-provider': { type: 'string', multiple: true },
  'exclude-vendor': { type: 'string', multiple: true }, handoff: { type: 'boolean' } };

function requestOptions(values) {
  if (values['handoff-max-bytes'] !== undefined) {
    if (!values.handoff) throw new Error('--handoff-max-bytes requires --handoff.');
    if (!/^\d+$/.test(values['handoff-max-bytes'])) throw new Error('Invalid --handoff-max-bytes.');
    values.handoffMaxBytes = validateMaxBytes(Number(values['handoff-max-bytes']));
    delete values['handoff-max-bytes'];
  }
  if (values['panel-index'] !== undefined) {
    if (!/^\d+$/.test(values['panel-index'])) throw new Error('Invalid --panel-index.');
    values.panelIndex = Number(values['panel-index']);
    delete values['panel-index'];
  }
  const names = { 'task-file': 'taskFile', 'state-dir': 'stateDir', 'scope-file': 'scopeFile',
    'allow-network': 'allowNetwork', 'keep-worktree': 'keepWorktree', 'allow-external': 'allowExternal', 'external-access': 'externalAccess',
    'timeout-seconds': 'timeoutSeconds', 'exclude-provider': 'excludeProviders', 'exclude-vendor': 'excludeVendors',
    'agy-container': 'agyContainer', 'agy-engine': 'agyEngine', 'agy-worker-limits': 'agyWorkerLimits', signal: 'signals',
    run: 'runDirectory', 'resume-batch': 'resumeBatch' };
  if (values['agy-engine'] !== undefined && values['agy-container'] === undefined) {
    throw new Error('--agy-engine requires --agy-container.');
  }
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [names[key] ?? key, value]));
}

async function runCodex(request, { repo, selection, deadline, abortSignal, approvedScope }) {
  const { kind, skill, allowNetwork = false } = request;
  const task = request.task ?? markdown(resolve(request.taskFile));
  if (!task.trim()) {
    throw new Error('The task file is empty.');
  }
  const plugin = realpathSync(pluginDirectory);
  const instructions = readPromptInstructions(plugin, skill);
  const sourceHead = commitAt(repo, 'HEAD');
  const base = request.base ? commitAt(repo, request.base) : sourceHead;
  const scope = approvedScope ?? (request.scopeFile
    ? captureScope(repo, base, readScope(request.scopeFile), kind, sourceHead) : null);
  const state = prepareStateDirectory(repo, resolve(request.stateDir ?? stateDirectory()));
  const runDirectory = mkdtempSync(join(state, `${kind}-`));
  const result = {
    id: runDirectory.slice(state.length + 1), kind, skill, plugin, repo, sourceHead, base,
    ...runMetadata(request, selection), scopeCount: scope?.entries.length ?? null,
    worktree: join(runDirectory, 'worktree'),
    taskSha256: createHash('sha256').update(task).digest('hex'),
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
    const codex = verifyCodexSession(repo, selection);
    if (scope && kind === 'review' && scope.sourceHead !== sourceHead) {
      throw new AgentError('snapshot-mismatch', 'The source HEAD changed after capturing the review scope.');
    }
    const scopedBaseline = scope ? await seedScopeWorkspace(result.worktree, scope, kind) : null;
    if (scope) {
      result.scope = scope.entries.map(({ path }) => path);
      result.snapshot = { id: scope.id };
    } else {
      addWorktree(repo, result.worktree, kind === 'review' ? sourceHead : base, join(runDirectory, 'disabled-hooks'));
      if (kind === 'review') result.snapshot = snapshotReview(repo, result.worktree, sourceHead, runDirectory);
    }
    const prompt = scope
      ? scopedPrompt({ task, scope, kind, role: selection.role, instructions, native: true })
      : makePrompt(plugin, result, task, { instructions });
    const context = prepareCodexSession({ repo, worktree: result.worktree, plugin, kind, selection, codex, allowNetwork });
    if (scope) context.prefix.push('--skip-git-repo-check');
    result.sandbox = context.sandbox;
    result.egress = allowNetwork ? 'enabled' : 'disabled';
    result.osReadOnly = context.sandbox === 'read-only';
    result.actualProvider = 'codex';
    const version = runCommand(codex, ['--version'], { cwd: repo, timeout: 3000 });
    result.cliVersion = version.status === 0 ? version.stdout?.match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0] ?? null : null;
    if (abortSignal?.aborted) throw new AgentError('interrupted', 'The owning batch was interrupted.');
    const timeoutMs = deadline - performance.now();
    if (timeoutMs <= 0) throw new AgentError('timeout', 'The agent deadline expired before dispatch.');
    writeState(result.artifacts.result, { ...result, status: 'running' });
    result.mayHaveRun = true;
    result.process = await executeCodexTurn({ context, prompt, artifacts: result.artifacts, timeoutMs, abortSignal });
    result.exitCode = result.process.code;
    if (result.process.stopped) {
      result.status = result.process.stopped === 'interrupted' ? 'interrupted' : 'failed';
      result.error = `Codex execution stopped: ${result.process.stopped}.`;
      result.errorCategory = result.process.stopped;
      if (result.process.stopError) {
        result.error += ` ${result.process.stopError}`;
      }
    }
    result.finalHead = scope ? scopedBaseline ?? sourceHead : commitAt(result.worktree, 'HEAD');
    if (!scope) result.gitStatus = worktreeStatus(result.worktree);
    if (!result.process.stopped) {
      const { sessionId, turn, model } = await readCodexEvents(result.artifacts.events);
      result.sessionId = sessionId ?? null;
      Object.assign(result, await codexModelEvidence({ model, sessionId }, result.worktree));
      if (result.process.code !== 0 || turn?.type !== 'turn.completed' || !sessionId) {
        const startup = !sessionId && result.process.code !== 0 && startupDiagnostic(result.artifacts.stderr);
        throw new Error(turn?.error?.message || startup || 'Codex did not complete a session. See the event and stderr logs.');
      }
      result.report = readAgentReport(result.artifacts.message);
      result.status = result.report.status;
      result.response = result.report.summary;
      result.verification = result.report.verification;
    }
    if (kind === 'worker' && scope) {
      const evidence = scopedDiff(result.worktree, scopedBaseline, result.scope, join(runDirectory, 'changes.diff'));
      result.changedFiles = evidence.changedFiles;
      result.artifacts.diff = evidence.diff;
    } else if (kind === 'worker') {
      const diffFlags = ['--binary', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--full-index'];
      const tracked = git(result.worktree, ['diff', ...diffFlags, base, '--'], { encoding: 'buffer' });
      const untracked = git(result.worktree, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
      const patches = [tracked];
      const retained = [];
      let patchBytes = tracked.length;
      for (const path of untracked) {
        const file = lstatSync(join(result.worktree, path), { throwIfNoEntry: false });
        if (!file?.isFile() || file.size > 1024 * 1024 || patchBytes > 16 * 1024 * 1024) {
          retained.push(path);
          continue;
        }
        const diff = runCommand({ command: 'git', args: [] }, ['diff', '--no-index', ...diffFlags, '--', '/dev/null', path], {
          cwd: result.worktree, env: gitEnvironment(), timeout: 5000, encoding: 'buffer',
        });
        if (diff.status !== 1 || !diff.stdout?.length) {
          retained.push(path);
          continue;
        }
        patches.push(diff.stdout);
        patchBytes += diff.stdout.length;
      }
      if (patchBytes) {
        result.artifacts.diff = join(runDirectory, 'changes.diff');
        writeFileSync(result.artifacts.diff, Buffer.concat(patches), { mode: 0o600 });
      }
      if (retained.length) result.unverified = ['Some untracked paths require inspection in the retained worktree.'];
      result.unexportedPaths = retained;
      result.changedFiles = [...new Set([
        ...git(result.worktree, ['diff', '--name-only', '--no-renames', '-z', base, '--']).split('\0'),
        ...untracked,
      ].filter(Boolean))];
    }
  } catch (error) {
    if (result.process?.stopped) {
      result.error += ` Could not inspect the stopped worktree: ${error.message}`;
    } else {
      result.status = error.category === 'interrupted' ? 'interrupted' : 'failed';
      result.error = error.message;
      result.errorCategory = error.category ?? 'codex-failed';
    }
  }
  enforceJudgeResult(request, result);
  result.finishedAt = new Date().toISOString();
  if (kind === 'review' && !scope) {
    await withRunLock(runDirectory, () => {
      result.worktreeCleanup = request.keepWorktree ? { status: 'kept' } : { status: 'retained' };
      writeState(result.artifacts.result, result);
      if (request.keepWorktree) return;
      try {
        if (result.process?.stopError) throw new Error(result.process.stopError);
        removeRunWorktree(repo, result.worktree, sourceHead);
        result.worktreeCleanup = { status: 'removed' };
      } catch (error) {
        result.worktreeCleanup.reason = error.message;
      }
      writeState(result.artifacts.result, result);
    });
  } else {
    writeState(result.artifacts.result, result);
  }
  return result;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || args.includes('--help')) {
    console.log(usage);
    return 0;
  }
  if (command === 'agy-container') {
    assertOrchestrator();
    const [action, ...rest] = args;
    const { values, tokens } = parseArgs({ args: rest, tokens: true, options: optionsFor('profile', 'engine', 'image', 'egress', 'job') });
    if (tokens.filter(token => token.name === 'job').length > 1) throw new Error('Specify --job only once.');
    if (tokens.filter(token => token.name === 'egress').length > 1) throw new Error('Specify --egress only once.');
    const { manageContainer } = await import('./agy-container.mjs');
    const target = readGlobalConfig().providers?.agy?.container;
    if (target?.registration && target.profile === values.profile && target.engine === values.engine) {
      if (action === 'setup') throw new Error('Choose a new registration name for setup instead of the configured alias.');
      values.profile = target.registration;
    }
    const result = await manageContainer(action, values);
    if (action === 'setup' && result.egress === 'allowlist') result.egressNote = allowlistNote;
    if (target?.registration === result.profile && target.engine === result.engine) {
      result.registration = result.profile;
      result.profile = target.profile;
    }
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  if (command === 'role-models' || command === 'access') {
    const options = { ...optionsFor('cwd'), global: { type: 'boolean' } };
    if (command === 'role-models') options.signal = signal;
    const { values } = parseArgs({ args, options });
    if (values.global && values.cwd !== undefined) throw new Error('Choose --global or --cwd.');
    const repo = values.global ? null : projectRoot(resolve(values.cwd ?? '.'));
    const config = values.global ? readGlobalConfig() : readConfig(repo);
    if (command === 'access') {
      const providers = {};
      for (const id of ['claude', 'agy']) {
        const provider = config.providers?.[id];
        const enabled = config.external !== false && provider?.enabled === true;
        providers[id] = { enabled, sharing: enabled ? provider.sharing ?? 'ask' : 'deny' };
        if (provider?.container) providers[id].container = provider.container;
      }
      console.log(JSON.stringify({ repo, providers }, null, 2));
      return 0;
    }
    console.log(JSON.stringify(resolveRoleModels(config, values.signal), null, 2));
    return 0;
  }
  if (command === 'worktrees') {
    const { values } = parseArgs({ args, options: { cwd: { type: 'string' } } });
    console.log(JSON.stringify(listWorktrees(resolve(values.cwd || '.')), null, 2));
    return 0;
  }
  if (command === 'cleanup') {
    assertOrchestrator();
    const { values } = parseArgs({ args, options: { ...optionsFor('cwd', 'state-dir', 'older-than'),
      'dry-run': { type: 'boolean' } } });
    const result = await cleanupWorktrees(projectRoot(resolve(values.cwd ?? '.')), {
      stateDir: values['state-dir'], olderThan: values['older-than'], dryRun: values['dry-run'],
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  if (!['run', 'batch', 'resume'].includes(command)) {
    throw new Error(`Unknown command ${command}. See --help.`);
  }
  assertOrchestrator();
  const plugin = realpathSync(pluginDirectory);
  let result;
  if (command === 'run') {
    const request = requestOptions(parseArgs({ args, options: runOptions }).values);
    if (!['review', 'worker'].includes(request.kind) || !/^[a-z0-9][a-z0-9-]*$/.test(request.skill ?? '') || !request.taskFile) {
      throw new Error('run requires --kind review|worker, --skill <slug>, and --task-file <markdown>.');
    }
    if (request.kind === 'review' && request.allowNetwork) throw new Error('--allow-network is only available for worker runs.');
    result = await dispatchRun(request, { plugin, runCodex, assertSelection: assertJudgeSelection, inspectResult: enforceJudgeResult });
    if (request.handoff && result.status === 'complete' && typeof result.response === 'string') {
      // Keep the existing on-disk receipt and legacy stdout contract unchanged by default.
      result = { ...result, handoff: makeHandoff(result.response, { maxBytes: request.handoffMaxBytes }) };
      delete result.response;
      if (result.report) {
        result.report = { ...result.report };
        delete result.report.summary;
      }
    }
  } else if (command === 'batch') {
    const request = requestOptions(parseArgs({ args, options: { ...dispatchOptions, ...optionsFor('plan', 'resume-batch') } }).values);
    if (!request.plan) throw new Error('batch requires --plan <json>.');
    result = await runBatch(request, { plugin, runCodex, inspectResult: enforceJudgeResult });
  } else {
    const request = requestOptions(parseArgs({ args, options: { ...sharedOptions, ...optionsFor('run', 'task-file', 'timeout-seconds') } }).values);
    if (!request.runDirectory || !request.taskFile) throw new Error('resume requires --run <agent-directory> and --task-file <markdown>.');
    result = await resumeExternal(request, { plugin, assertSelection: assertJudgeSelection, inspectResult: enforceJudgeResult });
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.error) console.error(result.error);
  return exitStatus(result);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.message);
  if (error instanceof AgentError) {
    console.log(JSON.stringify({ status: 'blocked', errorCategory: error.category, error: error.message }));
    process.exitCode = 2;
  } else {
    process.exitCode = 1;
  }
}
