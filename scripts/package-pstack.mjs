import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { variant } from './pstack-eval/variants.mjs';
import { hosts as providers } from './pstack-eval/session.mjs';

const marketplace = '.agents/plugins/marketplace.json';
const installer = 'adapters/cli/install.mjs';
const hosts = ['codex', 'claude-code', 'antigravity'];
const roots = hosts.map(host => `harness/pstack/${host}/`);
const paths = [marketplace, ...roots];
const repairModules = ['handoff', 'repair'].map(name => 'harness/pstack/codex/runtime/' + name + '.mjs');
const sha256 = data => createHash('sha256').update(data).digest('hex');

function git(args, input) {
  return execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'tar.umask=0022', ...args],
    { input, maxBuffer: 128 * 1024 * 1024 });
}

export function packageEntry(line) {
  const match = /^100(?:644|755) blob ([a-f0-9]+)\t([a-zA-Z0-9._/-]+)$/.exec(line);
  if (!match) throw new Error(`Unsafe package entry: ${line}`);
  const [, id, path] = match;
  if ((path !== marketplace && !roots.some(root => path.startsWith(root))) ||
      path.split('/').some(part => !part || part.endsWith('.'))) {
    throw new Error(`Unexpected package path: ${path}`);
  }
  return { id, path };
}

// Read only committed blobs, including dotfiles, regardless of checkout settings.
export function readFiles(commit) {
  const lines = git(['ls-tree', '-rz', commit, '--', ...paths]).toString().split('\0');
  const entries = lines.filter(Boolean).map(packageEntry);
  const batch = git(['cat-file', '--batch'], entries.map(({ id }) => id + '\n').join(''));
  let offset = 0;
  const files = new Map();
  for (const { id, path } of entries) {
    const end = batch.indexOf(10, offset);
    const [hash, type, size] = batch.toString('ascii', offset, end).split(' ');
    if (id !== hash || type !== 'blob') throw new Error(`Missing blob for ${path}`);
    files.set(path, batch.subarray(end + 1, end + 1 + Number(size)));
    offset = end + 2 + Number(size);
  }
  return files;
}

export function payloadHash(hashes) {
  return sha256(JSON.stringify(Object.entries(hashes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
}

export function manifestFor(commit, files, preview = false) {
  function required(path) {
    if (!files.get(path)?.length) throw new Error(`Missing ${path}`);
    return files.get(path);
  }
  required('install.mjs');
  const { plugins } = JSON.parse(required(marketplace));
  const [plugin] = plugins;
  if (plugins.length !== 1 || plugin.name !== 'pstack' || plugin.source.source !== 'local' ||
      plugin.source.path !== './harness/pstack/codex') throw new Error('Invalid Codex marketplace');
  required('harness/pstack/codex/runtime/pstack.mjs');
  for (const file of repairModules) required(file);
  required('harness/pstack/antigravity/hooks.json');
  required('harness/pstack/antigravity/hooks/session-start.mjs');
  const versions = {};
  for (const host of hosts) {
    const root = `harness/pstack/${host}/`;
    required(root + 'LICENSE');
    required(root + 'skills/no-prose/SKILL.md');
    required(root + 'docs/harness/' + host + '.md');
    const { name, version } = JSON.parse(required(root + 'plugin.json'));
    if (name !== 'pstack' || !version) throw new Error(`Invalid ${host} plugin`);
    versions[host] = version;
    if (host === 'codex') continue;
    const metadata = host === 'claude-code' ? '.claude-plugin' : '.antigravity-plugin';
    const descriptor = JSON.parse(required(root + metadata + '/plugin.json'));
    if (descriptor.name !== name || descriptor.version !== version) throw new Error(`Inconsistent ${host} plugin`);
    if (descriptor.logo) required(root + descriptor.logo);
  }
  const hashes = Object.fromEntries(Array.from(files, ([path, bytes]) => [path, sha256(bytes)]));
  const previewHash = payloadHash(hashes);
  return {
    version: versions.codex + '+' + commit.slice(0, 12) + (preview ? '.preview.' + previewHash.slice(0, 12) : ''),
    commit, versions, preview,
    files: hashes,
  };
}

function build(output, preview, selected) {
  const commit = git(['rev-parse', '--verify', 'HEAD']).toString().trim();
  const files = readFiles(commit);
  const changed = [];
  if (preview) {
    // A local preview can precede the first commit of the new runtime modules.
    for (const file of repairModules) if (!files.has(file)) files.set(file, Buffer.alloc(0));
    for (const [path, original] of files) {
      if (!lstatSync(path).isFile()) throw new Error('Expected a regular file: ' + path);
      const local = readFileSync(path);
      if (original.equals(local)) continue;
      const normalized = Buffer.from(local.toString('utf8').replaceAll('\r\n', '\n'));
      if (original.equals(normalized)) continue;
      if (!/\.(md|mjs)$/.test(path)) throw new Error('Unsupported preview change: ' + path);
      changed.push(path);
      files.set(path, normalized);
    }
    if (!lstatSync(installer).isFile()) throw new Error('Expected a regular installer file');
    files.set('install.mjs', Buffer.from(readFileSync(installer, 'utf8').replaceAll('\r\n', '\n')));
  } else {
    if (!git(['ls-tree', commit, '--', installer]).toString().startsWith('100644 blob ')) {
      throw new Error('Missing committed installer. Use --preview for local development.');
    }
    files.set('install.mjs', git(['show', commit + ':' + installer]));
  }
  for (const host of selected) {
    const [tree] = providers.get(host);
    const path = 'adapters/cli/variants/' + tree + '.proposal.json';
    const proposal = JSON.parse(preview ? readFileSync(path) : git(['show', commit + ':' + path]));
    const prefix = 'harness/pstack/' + tree + '/';
    const original = Object.fromEntries(Object.keys(proposal.base).map(file =>
      [file, files.get(prefix + file).toString('utf8').replaceAll('\r\n', '\n')]));
    for (const [file, text] of Object.entries(variant(host, proposal, original))) {
      files.set(prefix + file, Buffer.from(text));
      if (!changed.includes(prefix + file)) changed.push(prefix + file);
    }
  }
  const manifest = manifestFor(commit, files, preview);
  if (selected.length) {
    manifest.variants = selected;
    manifest.version += '.study.' + selected.join('.');
  }
  const stage = mkdtempSync(join(tmpdir(), 'pstack-package-'));
  try {
    const file = join(stage, 'manifest.json');
    writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
    const entry = join(stage, 'install.mjs');
    writeFileSync(entry, files.get('install.mjs'));
    const overlays = [];
    for (const path of changed) {
      const local = join(stage, path);
      mkdirSync(dirname(local), { recursive: true });
      writeFileSync(local, files.get(path));
      overlays.push('--prefix=' + path.slice(0, path.lastIndexOf('/') + 1), '--add-file=' + local);
    }
    const tar = git(['archive', '--format=tar', '--add-file=' + file, '--add-file=' + entry,
      ...overlays, '--prefix=', commit, '--', ...paths, ...changed.map(path => ':!' + path)]);
    const archive = gzipSync(tar, { level: 9 });
    // RFC 1952's OS field otherwise differs between Windows and Unix zlib builds.
    archive[9] = 255;
    const hash = sha256(archive);
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, 'pstack.tar.gz'), archive);
    writeFileSync(join(output, 'pstack.tar.gz.sha256'), hash + '  pstack.tar.gz\n');
    console.log(JSON.stringify({ commit, version: manifest.version, versions: manifest.versions, bytes: archive.length, sha256: hash }));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [output, ...options] = process.argv.slice(2);
  const selected = options.find(s => s.startsWith('--study='))?.slice(8).split(',') ?? [];
  if (!output || options.some(s => s !== '--preview' && !s.startsWith('--study=')) ||
      selected.some(host => !providers.has(host)) || new Set(selected).size !== selected.length) {
    throw new Error('Usage: node scripts/package-pstack.mjs <output-directory> [--preview] [--study=codex,claude,agy]');
  }
  build(output, options.includes('--preview'), selected);
}
