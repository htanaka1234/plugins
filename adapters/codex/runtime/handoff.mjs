import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

// Allow space for framing and at least one escaped Unicode scalar.
export function validateMaxBytes(value) {
  if (!Number.isSafeInteger(value) || value < 128) {
    throw new RangeError('Expected a transport limit of at least 128 bytes per JSON chunk.');
  }
  return value;
}

function metadata(text) {
  return { bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
}

function format(text) {
  try {
    JSON.parse(text);
    return 'json';
  } catch {
    return 'text';
  }
}

// Input must already be cleared for sharing. Digests detect damage, not sender identity.
export function makeHandoff(text, { maxBytes } = {}) {
  if (maxBytes !== undefined) validateMaxBytes(maxBytes);
  return encode(text, 2, maxBytes);
}

// Index and byte count are decimal integers, whose widths vary with the content.
const framing = JSON.stringify({ index: 0, ...metadata(''), text: '' }).length - 2;

function encode(text, version, maxBytes) {
  if (typeof text !== 'string' || !text.isWellFormed()) throw new TypeError('Expected valid Unicode text.');
  const header = { version, format: format(text), ...metadata(text) };
  if (version === 2 && maxBytes === undefined) {
    return { ...header, chunks: [{ index: 0, bytes: header.bytes, sha256: header.sha256, text }] };
  }
  if (version === 2) header.maxBytes = maxBytes;
  const chunks = [];
  const append = (part) => chunks.push({ index: chunks.length, ...metadata(part), text: part });
  let start = 0;
  let offset = 0;
  let size = 0;
  let bytes = 0;
  for (const char of text) {
    // Count escaped controls, quotes and backslashes as they appear on the wire.
    const raw = Buffer.byteLength(char);
    const width = char < ' ' || char === '"' || char === '\\'
      ? JSON.stringify(char).length - 2 : raw;
    // Only v1 used a fixed reserve. Reproduce its boundaries when reading old receipts.
    const limit = version === 1 ? 3872
      : maxBytes - framing - String(chunks.length).length - String(bytes + raw).length;
    if (size + width > limit) {
      append(text.slice(start, offset));
      start = offset;
      size = 0;
      bytes = 0;
    }
    bytes += raw;
    size += width;
    offset += char.length;
  }
  append(text.slice(start));
  return { ...header, chunks };
}

export function readHandoff(envelope) {
  if (!Array.isArray(envelope?.chunks)) throw new TypeError('Missing handoff chunks.');
  const text = envelope.chunks.map((chunk, index) => {
    if (chunk?.index !== index || typeof chunk.text !== 'string') {
      throw new TypeError('Invalid handoff chunk.');
    }
    return chunk.text;
  }).join('');
  // Rebuild the canonical envelope to check boundaries, both levels of hashes and all metadata.
  const expected = envelope.version === 1 ? encode(text, 1) : makeHandoff(text, envelope);
  if (!isDeepStrictEqual(expected, envelope)) throw new TypeError('Invalid handoff envelope.');
  return text;
}
