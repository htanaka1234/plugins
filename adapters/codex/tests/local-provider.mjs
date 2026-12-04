import { once } from 'node:events';
import { createServer } from 'node:http';

// Codex connects only to this loopback Responses endpoint. The caller can
// inspect the exact model input, independently of the canned answer.
export async function localProvider(t, answer) {
  let count = 0;
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/responses') {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const output = answer(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const id = `resp_pstack_${++count}`;
    const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(event('response.created', { response: { id } })
      + event('response.output_item.done', { item: {
        type: 'message', role: 'assistant', id: `msg_pstack_${count}`,
        content: [{ type: 'output_text', text: output }],
      } })
      + event('response.completed', { response: {
        id, usage: { input_tokens: 0, input_tokens_details: null, output_tokens: 0, output_tokens_details: null, total_tokens: 0 },
      } }));
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return [
    'model = "gpt-5.4"', 'model_provider = "fixture"', 'check_for_update_on_startup = false',
    '[analytics]', 'enabled = false', '[model_providers.fixture]', 'name = "pstack local test fixture"',
    `base_url = "http://127.0.0.1:${server.address().port}/v1"`, 'wire_api = "responses"', 'supports_websockets = false',
  ].join('\n');
}
