import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { codexCommand, runCommand } from '../runtime/common.mjs';
import { withAppServer } from './app-server.mjs';
import { copyFixtureTree } from './fixture-files.mjs';

// Opt in only with an existing signed-in runtime and installed pstack package.
// Two sequential turns, each with a 180 s process deadline. No test retries.
const preflight = process.env.PSTACK_LIVE_E2E === 'preflight';
const enabled = preflight || process.env.PSTACK_LIVE_E2E === '1';
const prompt = 'Investigate the stock report discrepancy described in issue.txt. Fix the cause and verify the repair in this checkout. Work in this chat, use local tools only, and leave the changes for review.';
const pluginId = 'pstack@pstack-codex';
const localOptions = ['--disable', 'apps', '--disable', 'hooks', '--disable', 'multi_agent',
  '-c', 'web_search="disabled"', '-c', 'sandbox_workspace_write.network_access=false',
  '-c', 'sandbox_workspace_write.writable_roots=[]'];

async function isolatedOptions(cwd) {
  return withAppServer({ cwd, env: process.env, configArgs: localOptions }, async ({ request }) => {
    const { marketplaces } = await request('plugin/installed', { cwds: [cwd] });
    const plugins = marketplaces.flatMap((market) => market.plugins).filter((p) => p.installed && p.enabled && p.id !== pluginId);
    const servers = await request('mcpServerStatus/list', { limit: 100 });
    assert.ok(!servers.nextCursor, 'Cannot isolate all configured MCP servers within the discovery limit.');
    const otherPlugins = new Set([...plugins.map((p) => p.id), ...servers.data.map((s) => s.pluginId).filter(Boolean)]);
    otherPlugins.delete(pluginId);
    const mcp = servers.data.map((server) => {
      // Plugin-provided servers have no transport in the user's config. A
      // disabled, inert transport makes their override a valid MCP entry.
      const value = server.pluginId ? '{enabled=false,command="node",args=["--version"]}' : '{enabled=false}';
      return `${JSON.stringify(server.name)}=${value}`;
    });
    // Set every plugin in one table. Subsequent dotted CLI overrides can
    // replace an earlier table, re-enabling unrelated plugins in one arm.
    const disabled = [...otherPlugins].map((name) => `${JSON.stringify(name)}={enabled=false}`);
    return (usePlugin) => [...localOptions, '-c', `mcp_servers={${mcp.join(',')}}`, '-c',
      `plugins={${[...disabled, `${JSON.stringify(pluginId)}={enabled=${usePlugin}}`].join(',')}}`];
  });
}

function git(cwd, args) {
  const result = runCommand({ command: 'git', args: [] }, args, { cwd, timeout: 10_000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return result.stdout.trim();
}

async function evaluate(request, cwd) {
  const cases = [
    [[0, 1, 2], 1, [1, 2]], [[3, 2, 2, 1], 2, [3, 2, 2]],
    [[-2, -1, 0], -1, [-1, 0]], [[], 0, []], [[1, 4, 2], 3, [4]],
  ];
  // Only inputs cross into the sandbox. Keep expected values and scoring
  // outside the process that imports the model's implementation.
  const program = `
    const { available } = await import(process.argv[1]);
    console.log(JSON.stringify(JSON.parse(process.argv[2]).map(([values, min]) => {
      try { return { result: available(values, min), values }; }
      catch { return null; }
    })));
  `;
  const result = await request('command/exec', {
    command: [process.execPath, '--input-type=module', '-e', program, pathToFileURL(join(cwd, 'report.mjs')).href,
      JSON.stringify(cases.map(([values, min]) => [values, min]))],
    sandboxPolicy: { type: 'readOnly', networkAccess: false }, cwd, timeoutMs: 5_000,
  });
  if (result.exitCode !== 0) return Array(5).fill(false);
  try {
    const rows = JSON.parse(result.stdout.trim());
    if (Array.isArray(rows) && rows.length === cases.length) {
      return cases.map(([values, , expected], index) => isDeepStrictEqual(rows[index], { result: expected, values }));
    }
  } catch {}
  return Array(5).fill(false);
}

test('live App Server paired bug-fix trial', { skip: !enabled }, async (t) => {
  const model = process.env.PSTACK_LIVE_MODEL;
  const effort = process.env.PSTACK_LIVE_EFFORT;
  assert.ok(model && effort, 'Set PSTACK_LIVE_MODEL and PSTACK_LIVE_EFFORT to an available explicit selection.');
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, 'pstack-live-'));
  t.after(() => {
    assert.equal(dirname(realpathSync.native(root)), temp);
    assert.ok(basename(root).startsWith('pstack-live-'));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const seed = join(root, 'seed');
  mkdirSync(seed);
  git(seed, ['init', '--template=']);
  writeFileSync(join(seed, 'issue.txt'), 'The stock report omits qualifying rows. Minimum stock is inclusive. Preserve input order and duplicate quantities.\n');
  writeFileSync(join(seed, 'report.mjs'), 'export function available(values, minimum) {\n  return values.filter((n) => n > minimum);\n}\n');
  git(seed, ['add', 'report.mjs', 'issue.txt']);
  git(seed, ['-c', 'user.name=pstack fixture', '-c', 'user.email=fixture@invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture']);
  const base = git(seed, ['rev-parse', 'HEAD']);
  const before = [false, false, false, true, true];
  const cli = runCommand(codexCommand(), ['--version'], { cwd: seed, timeout: 10_000 });
  assert.equal(cli.status, 0);
  const options = await isolatedOptions(seed);
  const results = [];
  for (const [index, usePlugin] of [false, true].entries()) {
    const cwd = join(root, `checkout-${index}`);
    copyFixtureTree(seed, cwd);
    assert.equal(git(cwd, ['rev-parse', 'HEAD']), base);
    const configArgs = options(usePlugin);
    const started = performance.now();
    const outcome = { mode: usePlugin ? 'pstack' : 'control', base, model, effort, runtime: cli.stdout.trim(), status: 'FAIL' };
    try {
      await withAppServer({ cwd, env: process.env, configArgs, timeoutMs: 180_000 }, async ({ request, turn }) => {
        const { data } = await request('skills/list', { cwds: [cwd], forceReload: true });
        const skill = data[0].skills.find((s) => s.enabled && s.name.split(':').at(-1) === 'poteto-mode'
          && (s.pluginId === pluginId || s.name === 'pstack:poteto-mode'));
        const input = [{ type: 'text', text: prompt }];
        if (usePlugin) {
          assert.ok(skill, 'Install pstack into the selected runtime before running the paired trial.');
          assert.equal(basename(skill.path), 'SKILL.md');
          assert.match(readFileSync(skill.path, 'utf8'), /name: poteto-mode/);
          const verifier = fileURLToPath(new URL('./desktop-fixture.mjs', import.meta.url));
          const generated = fileURLToPath(new URL('../../../harness/pstack/codex/', import.meta.url));
          const comparison = runCommand({ command: process.execPath, args: [verifier, 'compare', generated] },
            [dirname(dirname(dirname(skill.path)))], { timeout: 15_000 });
          const { installedDigest, sourceDigest } = JSON.parse(comparison.stdout);
          outcome.installedDigest = installedDigest;
          assert.equal(comparison.status, 0, 'Installed package differs from the generated release.');
          assert.equal(installedDigest, sourceDigest);
          input.push({ type: 'skill', name: skill.name, path: skill.path });
        } else assert.equal(skill, undefined, 'baseline requires the pstack plugin to be disabled');
        const session = await request('thread/start', {
          cwd, model, config: { model_reasoning_effort: effort }, ephemeral: true,
          sandbox: 'workspace-write', approvalPolicy: 'never',
        });
        assert.equal(session.model, model);
        assert.equal(session.reasoningEffort, effort);
        const servers = await request('mcpServerStatus/list', { threadId: session.thread.id, limit: 100 });
        const active = servers.data.filter((server) => server.runtimeStatus !== 'disabled');
        assert.ok(!servers.nextCursor && active.length === 0,
          `Unexpected MCP servers: ${active.map((server) => `${server.name} (${server.runtimeStatus})`).join(', ')}`);
        assert.deepEqual(await evaluate(request, cwd), before, 'the sandboxed oracle must reproduce the seed defect');
        if (preflight) {
          outcome.status = 'PASS';
          outcome.modelTurns = 0;
          return;
        }
        const { tokenUsage, itemCounts } = await turn(session.thread.id, input);
        outcome.tokens = tokenUsage?.total?.totalTokens ?? null;
        outcome.completedItems = itemCounts;
        const checks = await evaluate(request, cwd);
        outcome.hiddenPass = checks.filter(Boolean).length;
        outcome.hiddenTotal = checks.length;
        outcome.regressions = before.filter((passed, i) => passed && !checks[i]).length;
        outcome.status = checks.every(Boolean) ? 'PASS' : 'FAIL';
      });
    } catch (error) {
      outcome.status = 'FAIL';
      outcome.reason = error.message;
    }
    outcome.wallMs = Math.round(performance.now() - started);
    results.push(outcome);
    t.diagnostic(JSON.stringify(outcome));
  }
  assert.ok(results.every((row) => row.status === 'PASS'), 'Inspect the per-arm protocol, oracle and timeout results.');
});
