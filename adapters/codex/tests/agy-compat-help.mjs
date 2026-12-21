import assert from 'node:assert/strict';

export function checkGuestHelp(help) {
  const lines = help.split(/\r?\n/).map(line => line.trimStart());
  for (const flag of ['no-server', 'print', 'agent', 'disable-slash-commands', 'settings', 'model',
    'input-format', 'output-format', 'mode']) {
    const rows = lines.filter(line => line.split(/\s+/, 1)[0] === '--' + flag);
    assert.equal(rows.length, 1, 'Missing or ambiguous agy option --' + flag);
    const required = flag === 'mode' ? ['accept-edits', 'plan'] : flag.endsWith('-format') ? ['stream-json'] : [];
    // In 1.6.1 the first parenthesized list gives the choices. Later prose
    // can mention a different option, especially on the input-format line.
    const choices = rows[0].match(/\(([^()]*)\)/)?.[1].split(',').map(value => value.trim());
    for (const value of required) {
      assert.ok(choices?.includes(value), 'Cannot confirm --' + flag + ' choice ' + value);
    }
  }
}
