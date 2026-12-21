// Never include candidate-controlled output in assertion messages or CI logs.
export function checkOfflineResult({ code, stdout, stderr }, invalidSettings) {
  if (code !== 1) throw Error('Expected agy to exit with code 1');
  if (invalidSettings) {
    if (stdout !== '' || !stderr.startsWith('Error: --settings must be a JSON object')) {
      throw Error('Malformed settings were not rejected before authentication');
    }
    return;
  }
  let event;
  try {
    if (!/^[^\r\n]+\n$/.test(stdout)) throw Error();
    event = JSON.parse(stdout);
  } catch {
    throw Error('Expected one stream-json result line');
  }
  const result = event?.result;
  if (event?.event !== 'result' || result?.status !== 'ERROR' || result.finished_reason !== 'error' ||
      result.error !== 'authentication failed or timed out' || result.conversation_id !== '' ||
      result.response !== '' || result.num_turns !== 0) {
    throw Error('Expected authentication failure without a conversation or turns');
  }
  const usage = result.usage;
  if (!['input_tokens', 'output_tokens', 'thinking_tokens', 'cache_read_tokens', 'total_tokens']
    .every(key => usage?.[key] === 0) || Object.values(usage).some(value => value !== 0)) {
    throw Error('Expected zero usage before authentication');
  }
}

export async function checkGuestBehavior(cli, id) {
  // Keep the CLI exit code separate from engine/exec failures. No prompt or login.
  const probe = `
import json, subprocess, sys
args = ['/usr/local/bin/agy', '--no-server', '--print=', '--output-format=stream-json',
        '--input-format=stream-json', '--disable-slash-commands', *sys.argv[1:]]
p = subprocess.run(args, input=b'', capture_output=True, timeout=12)
print(json.dumps(dict(code=p.returncode, stdout=p.stdout.decode(), stderr=p.stderr.decode())))
`;
  for (const args of [['--mode=plan'], ['--mode=accept-edits'], ['--mode=plan', '--settings={']]) {
    const output = await cli.run(['exec', '-i', id, 'python3', '-I', '-', ...args], probe, 16000, 65536);
    let record;
    try { record = JSON.parse(output); } catch { throw Error('Invalid agy probe output'); }
    checkOfflineResult(record, args.length === 2);
    console.log(cli.engine, 'offline behavior passed', ...args);
  }
}
