import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { executeCodexTurn, prepareCodexSession, readAgentReport, readCodexEvents } from '../runtime/codex-session.mjs';
import { runCommand } from '../runtime/common.mjs';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const temporaryRoot = fileURLToPath(new URL('../../../dist/', import.meta.url));
const startPrompt = 'pstack-initial-turn-marker';
const resumePrompt = 'pstack-resumed-turn-marker';

function responseEvent(type, fields) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

test('real Codex CLI writes a structured result and resumes the same session', { timeout: 60_000 }, async (t) => {
  mkdirSync(temporaryRoot, { recursive: true });
  const scratch = mkdtempSync(join(temporaryRoot, 'pstack-cli-'));
  t.after(() => {
    const directory = realpathSync(scratch);
    assert.equal(dirname(directory), realpathSync(temporaryRoot));
    assert.ok(basename(directory).startsWith('pstack-cli-'));
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  const home = join(scratch, 'codex-home');
  const project = join(scratch, 'checkout');
  mkdirSync(home);
  mkdirSync(project);
  const init = runCommand({ command: 'git', args: [] }, ['init', '--template='], { cwd: project });
  assert.equal(init.status, 0, init.stderr);

  const requests = [];
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/responses') {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const input = JSON.stringify(body.input);
    requests.push(input);
    const id = `resp_pstack_${requests.length}`;
    const report = {
      status: 'complete', summary: input.includes(resumePrompt) ? 'resumed' : 'initial', verification: [], findings: [],
    };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(responseEvent('response.created', { response: { id } })
      + responseEvent('response.output_item.done', { item: {
        type: 'message', role: 'assistant', id: `msg_pstack_${requests.length}`,
        content: [{ type: 'output_text', text: JSON.stringify(report) }],
      } })
      + responseEvent('response.completed', { response: {
        id, usage: { input_tokens: 0, input_tokens_details: null, output_tokens: 0, output_tokens_details: null, total_tokens: 0 },
      } }));
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  writeFileSync(join(home, 'config.toml'), [
    'model = "gpt-5.4"', 'model_provider = "fixture"', 'check_for_update_on_startup = false',
    '[analytics]', 'enabled = false', '[model_providers.fixture]', 'name = "pstack local test fixture"',
    `base_url = "http://127.0.0.1:${server.address().port}/v1"`, 'wire_api = "responses"', 'supports_websockets = false',
    '[mcp_servers."github.com"]', 'command = "pstack-smoke-missing-mcp"',
    '[mcp_servers.plain]', 'command = "pstack-smoke-missing-mcp"',
  ].join('\n'));
  const previousHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
  });

  const context = prepareCodexSession({
    repo: project, worktree: project, plugin: packageRoot, kind: 'worker', allowNetwork: true,
  });
  assert.ok(context.prefix.includes('sandbox_workspace_write.network_access=true'));
  const turn = async (name, prompt, sessionId) => {
    const artifacts = Object.fromEntries(['events', 'stderr', 'message'].map((artifact) =>
      [artifact, join(scratch, `${name}.${artifact}`)]));
    const result = await executeCodexTurn({ context, artifacts, prompt, sessionId, timeoutMs: 20_000 });
    assert.equal(result.code, 0, readFileSync(artifacts.stderr, 'utf8'));
    const events = await readCodexEvents(artifacts.events);
    assert.equal(events.turn.type, 'turn.completed');
    assert.equal(readAgentReport(artifacts.message).summary, name);
    return events.sessionId;
  };

  const sessionId = await turn('initial', startPrompt);
  assert.match(sessionId, /^[\da-f-]{36}$/i);
  assert.equal(await turn('resumed', resumePrompt, sessionId), sessionId);
  assert.equal(requests.length, 2);
  assert.ok(requests[0].includes(startPrompt));
  assert.ok(requests[1].includes(startPrompt) && requests[1].includes(resumePrompt), 'the resumed request contains both turns');
});
