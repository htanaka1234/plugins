import assert from 'node:assert/strict';
import { test } from 'node:test';
import { repairLoop, selectAdvice } from '../runtime/repair.mjs';

test('select complete requested sections, retaining free text and ambiguous advice', () => {
  const long = '変更\n'.repeat(60000);
  const body = '## Diagnosis\nwhy\n## Changes\n' + long + '## Tests\ncheck';
  assert.equal(selectAdvice(body).advice, long.trim());
  assert.equal(selectAdvice(body, ['tests','diagnosis']).advice, 'check\n\nwhy');
  assert.equal(selectAdvice('```json\n{"changes":["a","b"]}\n```').advice, '["a","b"]');
  for (const raw of ['unknown', '{"changes":[]}', '{"changes":9007199254740993}', body + '\n## Changes\nextra']) {
    assert.deepEqual(selectAdvice(raw), { advice: raw, included: ['full'] });
  }
  assert.throws(() => selectAdvice(body, ['__proto__']), TypeError);
});

test('conditional policy preserves short replies and selects after a failed revision or a long reply', async () => {
  const raw = '## Diagnosis\nwhy\n## Changes\nfix\n## Tests\nprobe';
  const selected = [];
  const options = {
    initial: 'a', policy: 'conditional', maxRounds: 2, adviceBytes: Buffer.byteLength(raw),
    verify: source => ({ pass: source === 'c', feedback: [{ pass: false }] }),
    investigate: () => raw,
    revise({ advice, round }) { selected.push(advice); return round === 1 ? 'b' : 'c'; },
  };
  const result = await repairLoop(options);
  assert.equal(result.reason, 'passed');
  assert.deepEqual(result.rounds.map(r => r.trigger), ['off','retest']);
  assert.deepEqual(selected, [raw,'fix']);
  const long = await repairLoop({ ...options, adviceBytes: 1, sections: () => ['tests'] });
  assert.equal(long.rounds[0].trigger, 'long');
  assert.deepEqual(selected.slice(2), ['probe','probe']);
  const always = await repairLoop({ ...options, policy: 'always' });
  assert.deepEqual(always.rounds.map(r => r.trigger), ['always','always']);
  assert.deepEqual(selected.slice(4), ['fix','fix']);
});

test('only public feedback reaches delegates; each new source is verified before another dispatch', async () => {
  const calls = [];
  const repair = await repairLoop({
    initial: 'a', maxRounds: 3, policy: 'off',
    verify(source) {
      calls.push('test ' + source);
      return { pass: source === 'c', feedback: [{ pass: source === 'c', source }], hidden: 'private' };
    },
    async investigate(request) {
      const { round, source } = request;
      assert.deepEqual(request, { round, source, feedback: [{ pass: false, source }] });
      calls.push('ask ' + round);
      request.feedback.length = 0;
      return 'fix ' + source;
    },
    revise({ round, source, feedback, advice }) {
      assert.equal(feedback[0].source, source);
      assert.equal(advice, 'fix ' + source);
      calls.push('edit ' + round);
      return round === 1 ? 'b' : 'c';
    },
  });
  assert.deepEqual(calls, ['test a', 'ask 1', 'edit 1', 'test b', 'ask 2', 'edit 2', 'test c']);
  assert.equal(repair.source, 'c');
  assert.equal(repair.result.pass, true);
  assert.equal(repair.rounds[0].afterHash, repair.rounds[1].beforeHash);
  assert.doesNotMatch(JSON.stringify(repair.rounds), /private|fix /);
});

test('a pass or a hidden-only failure never initiates external work', async () => {
  for (const pass of [false, true]) {
    const result = await repairLoop({
      initial: 'original', verify: () => ({ pass, feedback: [{ pass: true }] }),
      investigate: assert.fail, revise: assert.fail,
    });
    assert.equal(result.reason, pass ? 'passed' : 'no-public-failure');
    assert.deepEqual(result.rounds, []);
  }
});

test('default policy retains verifier requirements through selection and later regressions', async () => {
  const revisions = [];
  const result = await repairLoop({
    initial: 'a', maxRounds: 3, adviceBytes: 200,
    verify(source) {
      return { pass: source === 'd', feedback: [{ pass: false, source }], secret: 'hidden',
        publicRequirements: source === 'a' ? ['clamp'] : source === 'b' ? ['clamp', 'bias'] : [] };
    },
    investigate: () => '## Diagnosis\nwhy\n## Changes\nfix\n## Tests\nprobe',
    revise({ advice, round }) { revisions.push(advice); return 'abcd'[round]; },
  });
  assert.deepEqual(result.rounds.map(r => r.trigger), ['off','retest','retest']);
  assert.match(revisions[0], /clamp[\s\S]*why/);
  for (const advice of revisions.slice(1)) {
    assert.match(advice, /clamp\n- bias[\s\S]*fix/);
    assert.equal(advice.match(/clamp/g).length, 1);
    assert.doesNotMatch(advice, /why|probe|hidden/);
  }
  assert.doesNotMatch(JSON.stringify(result.rounds), /clamp|bias/);
  await assert.rejects(repairLoop({ initial: 'a', verify: () => ({
    pass: false, feedback: [{}], publicRequirements: [null],
  }), investigate: assert.fail }), /requirement/);
});

test('stop bounded retries on repeated code, unchanged failures or uncertain responses', async () => {
  const options = {
    initial: 'a', maxRounds: 3, policy: 'off', verify: source => ({ pass: false, feedback: [source] }),
    investigate: () => 'investigate', revise: ({ source }) => source === 'a' ? 'b' : 'a',
  };
  const cycle = await repairLoop(options);
  assert.equal(cycle.reason, 'repeated-source');
  assert.equal(cycle.source, 'b');
  assert.deepEqual(cycle.result.feedback, ['b']);
  assert.equal((await repairLoop({ ...options, verify: () => ({ pass: false, feedback: ['same'] }) })).reason, 'no-progress');
  assert.equal((await repairLoop({ ...options, investigate: () => ({ mayHaveRun: true }), revise: assert.fail })).reason, 'no-advice');
  assert.equal((await repairLoop({ ...options, maxRounds: 0, investigate: assert.fail })).reason, 'limit');
  await assert.rejects(repairLoop({ ...options, maxRounds: 4 }), RangeError);
  let calls = 0;
  await assert.rejects(repairLoop({ ...options, investigate() { calls++; throw Error('uncertain'); } }), /uncertain/);
  assert.equal(calls, 1);
});
