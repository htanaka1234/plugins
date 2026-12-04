import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { codexCommand, runCommand } from '../runtime/common.mjs';
import { withAppServer } from './app-server.mjs';
import { localProvider } from './local-provider.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const pluginId = 'pstack@pstack-codex';
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

test('App Server resolves installed skills, selects the full body and persists disable/re-enable', async (t) => {
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, 'pstack-app-日本語 '));
  t.after(() => {
    assert.equal(dirname(realpathSync.native(root)), temp);
    assert.ok(basename(root).startsWith('pstack-app-日本語 '));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const home = join(root, 'home');
  const cwd = join(root, 'consumer');
  mkdirSync(home);
  mkdirSync(cwd);
  const init = runCommand({ command: 'git', args: [] }, ['init', '--template='], { cwd });
  assert.equal(init.status, 0, init.stderr);
  const inputs = [];
  writeFileSync(join(home, 'config.toml'), await localProvider(t, (body) => {
    inputs.push(body.input.flatMap((item) => Array.isArray(item.content)
      ? item.content.map((part) => part.text ?? '') : [item.content ?? '']).join('\n').replaceAll('\r\n', '\n'));
    return 'OK';
  }));
  const env = { ...process.env, CODEX_HOME: home };
  const cli = (...args) => {
    const result = runCommand(codexCommand(), args, { cwd, env, timeout: 30_000 });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    return result.stdout;
  };
  t.diagnostic(cli('--version').trim());
  cli('plugin', 'marketplace', 'add', repo, '--json');
  const { installedPath } = JSON.parse(cli('plugin', 'add', pluginId, '--json'));
  const installedSkills = join(installedPath, 'skills');
  const sourceSkills = join(repo, 'harness', 'pstack', 'codex', 'skills');
  const expectedNames = readdirSync(sourceSkills, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const sourceFile = join(sourceSkills, 'poteto-mode', 'SKILL.md');
  const sourceBody = read(sourceFile).replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  const fixture = { cwd, env };
  const list = async (request) => {
    const { data } = await request('skills/list', { cwds: [cwd], forceReload: true });
    assert.equal(data.length, 1);
    return data[0].skills.filter((skill) => skill.pluginId === pluginId || skill.name.startsWith('pstack:'));
  };
  const setEnabled = (request, value) => request('config/value/write', {
    keyPath: `plugins."${pluginId}".enabled`, value, mergeStrategy: 'replace',
  });
  await withAppServer({ ...fixture, configArgs: ['-c', `plugins.${pluginId}.enabled=false`] }, async ({ request }) => {
    const { config } = await request('config/read', { cwd });
    assert.equal(config.plugins[pluginId].enabled, false);
    assert.equal((await list(request)).filter((skill) => skill.enabled).length, 0);
  });
  await withAppServer(fixture, async ({ request, turn }) => {
    const { marketplaces } = await request('plugin/list', { cwds: [cwd], marketplaceKinds: ['local'] });
    const installed = marketplaces.flatMap((market) => market.plugins).find((p) => p.id === pluginId);
    assert.ok(installed?.installed && installed.enabled);
    const skills = await list(request);
    assert.deepEqual(skills.map((s) => s.name.split(':').at(-1)).sort(), expectedNames);
    for (const { name, path, enabled } of skills) {
      assert.equal(enabled, true);
      assert.equal(realpathSync.native(path), realpathSync.native(join(installedSkills, name.split(':').at(-1), 'SKILL.md')));
    }
    const selected = skills.find((skill) => skill.name.split(':').at(-1) === 'poteto-mode');
    assert.equal(read(selected.path), read(sourceFile));
    const start = () => request('thread/start', { cwd, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' });
    const ordinary = await start();
    const prompt = { type: 'text', text: 'Summarize the project in one sentence.' };
    await turn(ordinary.thread.id, [prompt]);
    assert.equal(inputs.length, 1);
    assert.ok(!inputs[0].includes(sourceBody));
    const explicit = await start();
    await turn(explicit.thread.id, [prompt, { type: 'skill', name: selected.name, path: selected.path }]);
    assert.equal(inputs.length, 2);
    assert.ok(inputs[1].includes(sourceBody), 'selected skill body reached the provider intact');
    await setEnabled(request, false);
  });
  await withAppServer(fixture, async ({ request }) => {
    assert.equal((await list(request)).filter((skill) => skill.enabled).length, 0);
    await setEnabled(request, true);
  });
  await withAppServer(fixture, async ({ request }) => {
    assert.equal((await list(request)).filter((skill) => skill.enabled).length, expectedNames.length);
    await request('plugin/uninstall', { pluginId });
  });
  await withAppServer(fixture, async ({ request }) => assert.deepEqual(await list(request), []));
  t.diagnostic(`${expectedNames.length} cache paths checked; ordinary and selected turns captured at loopback provider.`);
});
