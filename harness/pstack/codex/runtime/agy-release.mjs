import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentError } from './agent-config.mjs';
import { loadAuth, saveAuth } from './agy-vault.mjs';

const manifest = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json';
const context = fileURLToPath(new URL('./agy-guest', import.meta.url));

async function latestRelease() {
  try {
    const response = await fetch(manifest, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error();
    const { version, sha512 } = await response.json();
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
        typeof sha512 !== 'string' || !/^[a-f0-9]{128}$/.test(sha512)) throw Error();
    return { version, sha512 };
  } catch {
    throw new AgentError('transport-unavailable', 'Cannot verify the official agy release. Check connectivity and retry.');
  }
}

async function imageVersion(cli, image) {
  return cli.run(['run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--user=10001:10001', '--entrypoint=/usr/local/bin/agy', image, '--version']);
}

export async function build(cli, dir, release) {
  const tag = release ? ['--tag', 'localhost/pstack-agy:latest'] : [];
  release ??= await latestRelease();
  const iid = join(dir, randomUUID() + '.iid');
  try {
    await cli.run(['build', '--platform', 'linux/amd64', '--iidfile', iid, '--build-arg',
      'EXPECTED_SHA512=' + release.sha512, ...tag, context], undefined, 600000);
    const id = readFileSync(iid, 'utf8').trim();
    if (!/^(sha256:)?[a-f0-9]{64}$/.test(id)) throw Error();
    const [image] = JSON.parse(await cli.run(['image', 'inspect', id]));
    if (image.Os !== 'linux' || image.Architecture !== 'amd64' || !/^(sha256:)?[a-f0-9]{64}$/.test(image.Id) ||
        JSON.stringify(image.Config.Entrypoint) !== '["/opt/pstack/guest","boot"]' ||
        await imageVersion(cli, image.Id) !== release.version) throw Error();
    return image.Id;
  } catch {
    throw new AgentError('transport-unavailable', 'Could not build or verify the latest agy image. Previous registration retained.');
  } finally {
    rmSync(iid, { force: true });
  }
}

export async function refreshImage(cli, dir, profile, current, force, check) {
  const release = await latestRelease();
  check();
  if (!force) {
    const installed = await imageVersion(cli, current.image).catch(() => null);
    if (installed === release.version && (!current.sha512 || current.sha512 === release.sha512)) {
      return { ...current, ...release };
    }
  }
  check();
  const image = await build(cli, dir, release);
  check();
  if (image === current.image) return { ...current, ...release };
  const binding = id => JSON.stringify([profile, cli.engine, id]);
  let token;
  let verified;
  try {
    token = await loadAuth(dir, binding(current.image), current.versioned);
    if (token) {
      await saveAuth(dir, binding(image), token, true);
      verified = await loadAuth(dir, binding(image), true);
      if (!verified?.equals(token)) throw Error();
    }
  } catch {
    throw new AgentError('authentication', 'Could not migrate the saved agy login. Previous registration retained.');
  } finally {
    token?.fill(0);
    verified?.fill(0);
  }
  return { image, connection: current.connection, ...release, versioned: true };
}
