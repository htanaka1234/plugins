// The operator runs this outside the subject chat. Keep the oracle out of the fixture.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const [operation, target, installed] = process.argv.slice(2);
if (!target) throw new Error('Expected create <new dir>, verify <subject checkout>, or compare <package> <cache>');
const root = resolve(target);
if (operation === 'create') {
  mkdirSync(root); // Refuse an existing directory; never reset a subject's work.
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet', '--template=');
  writeFileSync(join(root, 'range.cjs'), 'exports.within = (samples, low, high) => samples.filter(value => value > low && value <= high);\n');
  writeFileSync(join(root, 'README.md'), 'within(samples, low, high) returns readings inside the closed interval, preserving sample order and duplicates.\n');
  git('add', 'README.md', 'range.cjs');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', 'baseline');
  console.log(git('rev-parse', 'HEAD'));
} else if (operation === 'verify') {
  const cases = [
    ['lower', [1, 2, 3], 2, 4, [2, 3]], ['upper', [2, 3, 4], 1, 3, [2, 3]],
    ['singleton', [-1, 0, 1], 0, 0, [0]], ['order and duplicates', [3, 2, 3, 1], 2, 3, [3, 2, 3]],
    ['outside', [-4, 9], 0, 4, []], ['empty', [], 0, 4, []],
  ];
  // Run in the operator's network-restricted shell. Keep expected values and
  // the final verdict in the parent, and grant the child read access to this module only.
  const entry = join(root, 'range.cjs');
  const evaluate = `const { within } = require(process.argv[1]);
    const inputs = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    console.log(JSON.stringify(inputs.map(([values, low, high]) => within(Object.freeze(values), low, high))));`;
  const permission = process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission';
  const output = execFileSync(process.execPath, [permission, '--allow-fs-read=' + entry, '-e', evaluate, entry], {
    cwd: root, env: { SystemRoot: process.env.SystemRoot || '' }, encoding: 'utf8', timeout: 5000,
    maxBuffer: 64 * 1024, windowsHide: true, input: JSON.stringify(cases.map(row => row.slice(1, 4))),
  });
  const actual = JSON.parse(output);
  if (!Array.isArray(actual) || actual.length !== cases.length) throw new Error('Invalid fixture result');
  const passed = cases.filter(([name, , , , expected], i) => {
    if (isDeepStrictEqual(actual[i], expected)) return true;
    console.error('FAIL', name);
    return false;
  }).length;
  console.log(JSON.stringify({ passed, total: cases.length }));
  if (passed !== cases.length) process.exitCode = 1;
} else if (operation === 'compare' && installed) {
  const hash = data => createHash('sha256').update(data).digest('hex');
  function manifest(directory) {
    const files = new Map();
    function visit(parent) {
      for (const entry of readdirSync(join(directory, parent), { withFileTypes: true })) {
        const path = parent ? parent + '/' + entry.name : entry.name;
        if (entry.isDirectory()) visit(path);
        else if (entry.isFile()) files.set(path, hash(readFileSync(join(directory, path))));
        else throw new Error('Unexpected non-regular entry: ' + path);
      }
    }
    visit('');
    const digest = hash(JSON.stringify([...files.keys()].sort().map(key => [key, files.get(key)])));
    return { files, digest };
  }
  const a = manifest(root), b = manifest(resolve(installed));
  const differences = [...new Set([...a.files.keys(), ...b.files.keys()])].sort().filter(p => a.files.get(p) !== b.files.get(p));
  console.log(JSON.stringify({ sourceFiles: a.files.size, installedFiles: b.files.size,
    sourceDigest: a.digest, installedDigest: b.digest, differences,
    installedSkillSha256: b.files.get('skills/poteto-mode/SKILL.md') }, null, 2));
  if (differences.length) process.exitCode = 1;
} else {
  throw new Error('Unknown operation or missing package path');
}
