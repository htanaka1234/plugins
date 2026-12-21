// Independent inventory: dropping a registration must also fail the upgrade check.
const expected = [
  'offline guest denies subsequent program launches but allows scoped edits',
  ...['init-event', 'init-mode', 'init-tools'].map(fault => 'offline guest handshake: ' + fault),
  'offline real CLI keeps its marker through triple supervisor loss',
  'offline guest starts agy under Landlock and round-trips scoped files',
  'offline guest preserves a workspace on ownership mismatch or lost supervision',
  'offline medium transfer pins the policy and rejects over-limit edits',
  ...['both', 'both-live', 'both-mismatch', 'both-no-launcher', 'both-no-launcher-unmarked',
    'both-no-launcher-mismatch', 'both-no-launcher-marker', 'supervisor', 'guardian',
    'supervisor-live', 'orphan', 'before', 'after', 'timeout', 'exit']
    .map(fault => 'offline parallel batch recovery: ' + fault),
];

export const offlineCount = expected.length;

export default async function* report(events) {
  const missing = new Set(expected);
  let passed = 0;
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (!data.name.startsWith('offline ') && type === 'test:pass') continue;
    const known = missing.delete(data.name);
    const status = !known ? 'unexpected or duplicate' : data.skip ? 'skipped' : data.todo ? 'todo'
      : type === 'test:fail' ? 'failed' : 'passed';
    if (status === 'passed') passed++;
    else process.exitCode = 1;
    yield status + ' ' + data.name + '\n';
    if (data.details?.error) yield String(data.details.error.stack ?? data.details.error) + '\n';
  }
  if (missing.size || passed !== expected.length) process.exitCode = 1;
  for (const name of missing) yield 'missing ' + name + '\n';
  yield passed + '/' + expected.length + ' offline checks passed\n';
}
