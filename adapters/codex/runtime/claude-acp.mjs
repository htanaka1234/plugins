import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { isAbsolute, relative } from 'node:path';
import { createInterface } from 'node:readline';

const { command, kind, companion, selection } = JSON.parse(process.argv[2]);

async function runClaude(prompt, sessionId, resume) {
  const readOnly = kind === 'review' || companion;
  const args = ['--print', '--output-format', 'json', '--restricted', '--safe-mode', '--strict-mcp-config',
    '--disable-slash-commands', '--no-chrome', '--permission-prompts', 'none', '--agent', 'general-purpose',
    '--permission-mode', readOnly ? 'plan' : 'acceptEdits', '--disallowed-tools', 'mcp__*',
    '--settings', JSON.stringify({ disableAllHooks: true }),
    '--tools', readOnly ? '' : 'Read,Glob,Grep,Edit,Write'];
  if (companion) args.push('--no-session-persistence');
  args.push(resume ? '--resume' : '--session-id', sessionId);
  if (selection.model) args.push(`--model=${selection.model}`);
  if (selection.effort) args.push(`--effort=${selection.effort}`);

  const child = spawn(command.command, [...command.args, ...args], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const chunks = [];
  let bytes = 0;
  let inputError;
  child.stdout.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > 8 * 1024 * 1024) child.kill();
    else chunks.push(chunk);
  });
  child.stdin.on('error', error => { inputError = error; });
  child.stdin.end(prompt);
  const [code] = await once(child, 'close');
  process.exitCode = code ?? 1;
  if (bytes > 8 * 1024 * 1024 || (inputError && !code)) throw new Error('Claude Code I/O failed.');
  const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('Invalid Claude result.');
  return envelope;
}

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const requests = lines[Symbol.asyncIterator]();
let id;
let error;
async function request() {
  id = null;
  error = { code: -32700, message: 'Invalid JSON.' };
  const rpc = JSON.parse((await requests.next()).value);
  error = { code: -32600, message: 'Invalid ACP request.' };
  if (rpc?.jsonrpc !== '2.0' || !(typeof rpc.id === 'string' || Number.isSafeInteger(rpc.id))) throw error;
  id = rpc.id;
  error = { code: -32602, message: 'Invalid ACP turn parameters.' };
  return rpc;
}

try {
  const init = await request();
  if (init.method !== 'initialize' || init.params?.protocolVersion !== 1
    || !['review', 'worker'].includes(kind)) throw error;
  send({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } });

  const { method, params } = await request();
  const resume = method === 'session/resume';
  if ((!resume && method !== 'session/new') || !isAbsolute(params.cwd) || relative(process.cwd(), params.cwd)
    || !Array.isArray(params.mcpServers) || params.mcpServers.length
    || (resume && (companion || typeof params.sessionId !== 'string'
      || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(params.sessionId)))) throw error;
  const sessionId = resume ? params.sessionId : randomUUID();
  send({ id, result: resume ? {} : { sessionId } });

  const turn = await request();
  const prompt = turn.params?.prompt;
  if (turn.method !== 'session/prompt' || turn.params?.sessionId !== sessionId
    || !Array.isArray(prompt) || prompt.length !== 1 || prompt[0]?.type !== 'text'
    || typeof prompt[0].text !== 'string') throw error;

  error = { code: -32603, message: 'Claude Code did not return a valid result.' };
  const { result, ...claude } = await runClaude(prompt[0].text, sessionId, resume);
  if (typeof result === 'string') {
    const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: result } };
    send({ method: 'session/update', params: { sessionId, update } });
  }
  send({ id, result: { stopReason: 'end_turn', _meta: { claude } } });
} catch {
  send({ id, error });
  process.exitCode ||= 1;
} finally {
  lines.close();
}
