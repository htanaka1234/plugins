import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const digest = source => createHash('sha256').update(source).digest('hex');
const hasText = value => typeof value === 'string' && value.trim().length > 0;

const fields = ['diagnosis', 'changes', 'tests'];
export const defaultRepairPolicy = 'conditional';
export const advicePrompt = 'Use three headings on separate lines: ## Diagnosis, ## Changes, ## Tests. Put all actionable rules, including edge cases, in Changes. Keep each section concise.';

// Only use a local runtime receipt. Never accept a digest supplied by the peer.
// Apply the normal disclosure checks to the returned text before sharing it.
export function redactSnapshotReference(text, receipt) {
  const id = receipt?.snapshot?.id;
  if (receipt?.status !== 'complete' || receipt.response !== text ||
      typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return text;
  return text.replace(/\bsnapshot[ \t]+([a-f0-9]{64})\b/gi,
    (match, value) => value === id ? 'snapshot [redacted]' : match);
}

// The original receipt stays local. Unknown formats fail open to the full advice,
// never to an arbitrary prefix. Selection is not a disclosure filter.
export function selectAdvice(text, requested = ['changes']) {
  if (!hasText(text) || !Array.isArray(requested) || !requested.length ||
      requested.some(key => !fields.includes(key))) throw new TypeError('Invalid advice or selection.');
  const body = text.trim().replace(/^`{3}json\s*\n([\s\S]*?)\n`{3}$/i, '$1');
  let data;
  if (body.startsWith('{')) {
    try {
      data = JSON.parse(body, (_, v) => {
        if (Number.isInteger(v) && !Number.isSafeInteger(v)) throw new RangeError();
        return v;
      });
    } catch { return { advice: text, included: ['full'] }; }
  } else {
    const matches = [...body.matchAll(/^##[ \t]+(diagnosis|changes|tests)[ \t]*\r?$/gim)];
    if (!matches.length || matches[0].index !== 0) return { advice: text, included: ['full'] };
    data = {};
    for (const [i, m] of matches.entries()) {
      const key = m[1].toLowerCase();
      if (Object.hasOwn(data, key)) return { advice: text, included: ['full'] };
      data[key] = body.slice(m.index + m[0].length, matches[i + 1]?.index).trim();
    }
  }
  if (requested.some(k => !Object.hasOwn(data, k) || !(hasText(data[k]) ||
      (data[k] && typeof data[k] === 'object' && Object.keys(data[k]).length)))) {
    return { advice: text, included: ['full'] };
  }
  const included = [...new Set(requested)];
  return { advice: included.map(k => typeof data[k] === 'string' ? data[k] : JSON.stringify(data[k])).join('\n\n'), included };
}

async function check(verify, source) {
  const result = await verify(source);
  if (typeof result?.pass !== 'boolean' || !Array.isArray(result.feedback)) {
    throw new TypeError('Verification requires a boolean pass and a public feedback array.');
  }
  if (result.publicRequirements !== undefined && (!Array.isArray(result.publicRequirements) ||
      !result.publicRequirements.every(hasText))) throw new TypeError('Expected public requirement strings.');
  return result;
}

// The caller owns authorization, dispatch budgets and isolated execution. Only
// public feedback may leave the verifier. Never retry a rejected/uncertain call.
export async function repairLoop({ initial, verify, investigate, revise, maxRounds = 1,
  policy = defaultRepairPolicy, sections = ['changes'], adviceBytes }) {
  if (!['off', 'always', 'conditional'].includes(policy)) throw new RangeError('Invalid repair policy.');
  if (adviceBytes !== undefined && (!Number.isSafeInteger(adviceBytes) || adviceBytes < 1)) {
    throw new RangeError('Expected a positive advice budget in bytes.');
  }
  if (!Number.isInteger(maxRounds) || maxRounds < 0 || maxRounds > 3) {
    throw new RangeError('maxRounds must be an integer from 0 to 3.');
  }
  if (typeof initial !== 'string') throw new TypeError('Expected source text.');
  let source = initial;
  let result = await check(verify, source);
  const rounds = [];
  const finish = reason => ({ source, result, rounds, reason });
  const seen = new Set([digest(source)]);
  const requirements = new Set();
  while (!result.pass) {
    if (rounds.length >= maxRounds) return finish('limit');
    const feedback = structuredClone(result.feedback);
    if (feedback.every(item => item?.pass === true)) return finish('no-public-failure');
    for (const rule of result.publicRequirements ?? []) requirements.add(rule.trim());
    const round = rounds.length + 1;
    const record = { round, beforeHash: digest(source) };
    rounds.push(record);
    const request = { source, feedback: structuredClone(feedback), round };
    const structured = policy === 'always' || (policy === 'conditional' && round > 1);
    if (structured) request.instructions = advicePrompt;
    else if (policy === 'conditional') request.instructions =
      'For lengthy advice only, put all actionable rules under ## Changes, between ## Diagnosis and ## Tests headings.';
    const raw = await investigate(request);
    if (!hasText(raw)) return finish('no-advice');
    // With no supplied context budget, compare to the current repair context.
    const bytes = Buffer.byteLength(raw);
    const budget = adviceBytes ?? Buffer.byteLength(JSON.stringify({ source, feedback }));
    const trigger = structured ? (policy === 'always' ? 'always' : 'retest')
      : policy === 'conditional' && bytes > budget ? 'long' : 'off';
    const { advice, included } = trigger === 'off' ? { advice: raw, included: ['full'] }
      : selectAdvice(raw, typeof sections === 'function' ? sections({ round, feedback: structuredClone(feedback) }) : sections);
    Object.assign(record, { trigger, included, bytes, selectedBytes: Buffer.byteLength(advice) });
    // Keep verifier-owned invariants outside the optional peer sections. Never
    // promote an untrusted diagnosis or private test output into a requirement.
    const reminder = requirements.size
      ? 'Preserve and check each public requirement before returning code:\n' +
        [...requirements].map(rule => '- ' + rule).join('\n') + '\n\nPeer advice:\n'
      : '';
    if (reminder) record.requirementBytes = Buffer.byteLength(reminder);
    const candidate = await revise({ source, feedback: structuredClone(feedback), round, advice: reminder + advice });
    if (!hasText(candidate)) return finish('no-revision');
    record.afterHash = digest(candidate);
    if (seen.has(record.afterHash)) return finish('repeated-source');
    seen.add(record.afterHash);
    source = candidate;
    result = await check(verify, source);
    record.pass = result.pass;
    if (!result.pass && isDeepStrictEqual(result.feedback, feedback) &&
        (policy === 'off' || round > 1)) return finish('no-progress');
  }
  return finish('passed');
}
