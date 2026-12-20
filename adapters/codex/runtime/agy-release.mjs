import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentError } from './agent-config.mjs';
import { loadAuth, saveAuth } from './agy-vault.mjs';

const manifests = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/';
const context = fileURLToPath(new URL('./agy-guest', import.meta.url));

export async function engineArch(cli) {
  const platform = await cli.run(cli.engine === 'docker'
    ? ['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}']
    : ['info', '--format', '{{.Host.OS}}/{{.Host.Arch}}']);
  if (platform !== 'linux/amd64' && platform !== 'linux/arm64') {
    throw new AgentError('permission-unsupported', 'The agy engine requires linux/amd64 or linux/arm64.');
  }
  return platform.split('/')[1];
}

export async function inspectImage(cli, id) {
  const [image] = JSON.parse(await cli.run(['image', 'inspect', id]));
  if (!/^(sha256:)?[a-f0-9]{64}$/.test(image.Id) ||
      JSON.stringify(image.Config.Entrypoint) !== '["/opt/pstack/guest","boot"]') throw Error('Invalid agy image');
  return image;
}

async function latestRelease(cli) {
  const arch = await engineArch(cli);
  const manifest = manifests + 'linux_' + arch + '.json';
  try {
    const response = await fetch(manifest, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error();
    const { version, sha512 } = await response.json();
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
        typeof sha512 !== 'string' || !/^[a-f0-9]{128}$/.test(sha512)) throw Error();
    return { arch, release: { version, sha512 } };
  } catch {
    throw new AgentError('transport-unavailable', 'Cannot verify the official agy release. Check connectivity and retry.');
  }
}

async function imageVersion(cli, image) {
  return cli.run(['run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--user=10001:10001', '--entrypoint=/usr/local/bin/agy', image, '--version']);
}

export async function build(cli, dir, target) {
  const tag = target ? ['--tag', 'localhost/pstack-agy:latest'] : [];
  const { arch, release } = target ?? await latestRelease(cli);
  const iid = join(dir, randomUUID() + '.iid');
  try {
    await cli.run(['build', '--platform', 'linux/' + arch, '--iidfile', iid, '--build-arg', 'TARGETARCH=' + arch, '--build-arg',
      'EXPECTED_SHA512=' + release.sha512, ...tag, context], undefined, 600000);
    const id = readFileSync(iid, 'utf8').trim();
    if (!/^(sha256:)?[a-f0-9]{64}$/.test(id)) throw Error();
    const image = await inspectImage(cli, id);
    if (image.Os !== 'linux' || image.Architecture !== arch ||
        await imageVersion(cli, image.Id) !== release.version) throw Error();
    return image.Id;
  } catch {
    throw new AgentError('transport-unavailable', 'Could not build or verify the latest agy image. Previous registration retained.');
  } finally {
    rmSync(iid, { force: true });
  }
}

export async function refreshImage(cli, dir, profile, current, force, check) {
  const target = await latestRelease(cli);
  const { arch, release } = target;
  check();
  if (!force && (!current.sha512 || current.sha512 === release.sha512)) {
    const image = await inspectImage(cli, current.image).catch(() => null);
    if (image?.Os === 'linux' && image.Architecture === arch &&
        await imageVersion(cli, current.image).catch(() => null) === release.version) {
      return { ...current, ...release };
    }
  }
  check();
  const image = await build(cli, dir, target);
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
  return { image, connection: current.connection, egress: current.egress, ...release, versioned: true };
}
