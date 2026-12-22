// The workflow disposes of the entire runner, including its Keychain and engine.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { manageContainer } from '../runtime/agy-container.mjs';
import { buildGuest, local, stateDir, withEngine } from '../runtime/agy-engine.mjs';
import { engineArch } from '../runtime/agy-release.mjs';
import { saveAuth } from '../runtime/agy-vault.mjs';

assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch');
assert.equal(process.env.GITHUB_REF, 'refs/heads/main');
const engine = process.argv[2];
const cli = await local(engine);
assert.equal(await engineArch(cli), 'arm64');
const profile = 'smoke-' + randomUUID().slice(0, 12);
const options = { profile, engine };
const image = await buildGuest(engine, tmpdir());
const pinned = await manageContainer('setup', { ...options, image });
assert.equal(pinned.egress, 'allowlist');
const seed = randomUUID();
await saveAuth(stateDir(profile, engine), JSON.stringify([profile, engine, pinned.image]), Buffer.from(seed));

async function checkRestore() {
  const status = await manageContainer('start', options);
  assert.equal(status.seed, 'ready');
  assert.equal(status.image, pinned.image);
  await withEngine(profile, engine, async target => {
    assert.equal(await target.run(['exec', target.id, '/opt/pstack/guest', 'export']), seed);
  }, { action: 'status' });
}

await checkRestore();
if (engine === 'docker') {
  await cli.invoke(['desktop', 'stop'], undefined, 120000);
  await cli.invoke(['desktop', 'start'], undefined, 120000);
} else {
  await cli.invoke(['machine', 'stop', 'podman-machine-default'], undefined, 120000);
  await cli.invoke(['machine', 'start', 'podman-machine-default'], undefined, 120000);
}
assert.equal((await manageContainer('status', options)).running, false);
await checkRestore();
await manageContainer('stop', options);
console.log(engine, 'restored the synthetic seed from Keychain after VM restart');
