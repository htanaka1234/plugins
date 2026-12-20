import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { makeHandoff, readHandoff } from '../runtime/handoff.mjs';

test('unbounded paths keep even long responses together and bounded paths split only on overflow', () => {
  const text = 'あ"\n'.repeat(30000);
  const envelope = makeHandoff(text);
  assert.equal(envelope.version, 2);
  assert.equal(envelope.chunks.length, 1);
  assert.equal(readHandoff(envelope), text);
  const maxBytes = Buffer.byteLength(JSON.stringify(envelope.chunks[0]));
  assert.equal(makeHandoff(text, { maxBytes }).chunks.length, 1);
  assert.equal(makeHandoff(text, { maxBytes: maxBytes - 1 }).chunks.length, 2);
  for (const bad of [127, -1, NaN, 128.5, '128', null, Infinity]) {
    assert.throws(() => makeHandoff(text, { maxBytes: bad }), RangeError);
  }
});

test('v1 receipts still use their original canonical boundaries', () => {
  const pieces = ['x'.repeat(3872), '🍙'];
  const receipt = makeHandoff(pieces.join(''));
  receipt.version = 1;
  receipt.chunks = pieces.map((s, index) => ({ ...makeHandoff(s).chunks[0], index }));
  assert.equal(readHandoff(receipt), pieces.join(''));
});

test('invalid transport options are rejected before a task or provider is needed', () => {
  const cli = fileURLToPath(new URL('../runtime/pstack.mjs', import.meta.url));
  for (const [flags, message] of [
    [['--handoff-max-bytes', '4000'], /requires --handoff/],
    [['--handoff', '--handoff-max-bytes', '127'], /at least 128/],
  ]) {
    const result = spawnSync(process.execPath, [cli, 'run', ...flags], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
});

test('long anonymous responses survive bounded JSON transport without changing code points or whitespace', () => {
  const text = 'a'.repeat(3871) + '📦\r\n' + '日本語\u0000"\\\n🧑‍💻'.repeat(1500) + '  ';
  const envelope = makeHandoff(text, { maxBytes: 4000 });
  assert.equal(envelope.format, 'text');
  assert.ok(envelope.chunks.length > 2);
  for (const chunk of envelope.chunks) {
    assert.ok(Buffer.byteLength(JSON.stringify(chunk)) <= 4000);
    assert.ok(chunk.text.isWellFormed());
  }
  assert.equal(readHandoff(JSON.parse(JSON.stringify(envelope))), text);
  assert.equal(readHandoff(makeHandoff('')), '');
  assert.throws(() => makeHandoff('\ud800'), TypeError);
});

test('structured findings remain exact JSON, even for unsafe numeric literals', () => {
  const text = ' { "findings": [{"id":9007199254740993,"detail":"' + 'x'.repeat(5000) + '"}]}\n';
  const envelope = makeHandoff(text);
  assert.equal(envelope.format, 'json');
  assert.equal(readHandoff(envelope), text);
});

test('reject missing, duplicated, reordered, altered and foreign chunks or metadata', () => {
  const original = makeHandoff('a'.repeat(9000), { maxBytes: 4000 });
  for (const corrupt of [
    e => e.chunks.pop(),
    e => e.chunks.push(e.chunks[0]),
    e => e.chunks.reverse(),
    e => { e.chunks[0].text += 'x'; },
    e => { e.chunks[0] = makeHandoff('b'.repeat(9000)).chunks[0]; },
    e => { e.chunks[1].sha256 = ''; },
    e => { e.sha256 = ''; },
    e => { e.version++; },
    e => { e.sender = 'unexpected'; },
  ]) {
    const copy = structuredClone(original);
    corrupt(copy);
    assert.throws(() => readHandoff(copy), TypeError);
  }
});
