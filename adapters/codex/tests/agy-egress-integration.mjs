// Run with a freshly built guest image. No login, token or repository content is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDir, withEngine } from '../runtime/agy-engine.mjs';

const [engine, image] = process.argv.slice(2);
assert.ok(['docker', 'podman'].includes(engine) && image, 'Pass docker|podman and a local agy image');
const cli = fileURLToPath(new URL('../runtime/pstack.mjs', import.meta.url));
const host = 'oauth2.googleapis.com';
for (const mode of ['bridge', 'allowlist', 'none']) {
  const profile = 'egress-' + randomUUID().slice(0, 12);
  const dir = stateDir(profile, engine);
  assert.ok(!existsSync(dirname(dir)));
  const manage = (action, ...options) => JSON.parse(execFileSync(process.execPath,
    [cli, 'agy-container', action, '--profile', profile, '--engine', engine, ...options], { encoding: 'utf8' }));
  let client;
  try {
    const setup = (...options) => manage('setup', '--image', image, ...options);
    const registered = mode === 'allowlist' ? setup() : setup('--egress', mode);
    assert.equal(registered.egress, mode);
    assert.equal(setup().egress, mode);
    if (mode === 'bridge') {
      const path = join(dir, 'engine.json');
      const legacy = JSON.parse(readFileSync(path));
      delete legacy.egress;
      writeFileSync(path, JSON.stringify(legacy));
      assert.equal(setup().egress, 'bridge');
      assert.deepEqual(JSON.parse(readFileSync(path)), legacy);
    }
    if (mode === 'none') assert.equal(manage('start').seed, 'empty');
    const target = client = await withEngine(profile, engine, target => target);
    assert.equal(manage('status').egress, mode);
    const exec = async (...args) => execFileSync(target.command, [...target.args, 'exec', target.id, ...args],
      { encoding: 'utf8', env: target.env, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const https = (destination = host) => exec('curl', '-sS', '--max-time', '10', '-o', '/dev/null',
      '-w', '%{http_code}', 'https://' + destination);
    if (mode !== 'none') {
      const code = await https();
      assert.match(code, /^[1-5]\d\d$/);
      console.log(mode, host, code);
    }
    if (mode === 'bridge') continue;
    assert.equal(await exec('python3', '-c', 'import socket; print(socket.if_nameindex())'), "[(1, 'lo')]");
    await exec('python3', '-c', `import socket, errno
assert socket.socket().connect_ex(('1.1.1.1', 443)) == errno.ENETUNREACH`);
    console.log(mode, 'loopback only, direct TCP unreachable');
    if (mode === 'none') {
      await assert.rejects(https());
      continue;
    }
    const inference = 'daily-cloudcode-pa.googleapis.com';
    const code = await https(inference);
    assert.match(code, /^[1-5]\d\d$/);
    console.log(mode, inference, code);
    await exec('python3', '-c', `import socket, ssl
for name in ['example.org:443', 'oauth2.googleapis.com.example.org:443', '1.1.1.1:443', '${host}:80', '${host}:443']:
    with socket.create_connection(('127.0.0.1', 3128), timeout=5) as s:
        s.sendall(f'CONNECT {name} HTTP/1.1\\r\\n\\r\\n'.encode())
        code = s.makefile('rb').readline().split()[1]
        if name != '${host}:443':
            assert code == b'403'
            continue
        assert code == b'200'
        try:
            ssl.create_default_context().wrap_socket(s, server_hostname='example.org')
        except (ssl.SSLEOFError, ssl.SSLZeroReturnError):
            pass
        else:
            raise AssertionError('mismatched SNI')`);
    console.log(mode, 'denied host, suffix, IP, wrong port and mismatched SNI');
    const gen = JSON.parse(readFileSync(join(dir, 'engine.json'))).gen;
    await target.run(['stop', 'pstack-agy-' + gen + '-proxy']);
    await assert.rejects(https());
    console.log(mode, 'proxy stopped, HTTPS failed');
    manage('stop');
    await withEngine(profile, engine, () => {});
    assert.match(await https(), /^[1-5]\d\d$/);
    console.log(mode, 'restart restored filtered HTTPS');
  } finally {
    if (existsSync(join(dir, 'engine.json'))) {
      client ??= await withEngine(profile, engine, target => target, { action: 'status' });
      const { gen, id } = JSON.parse(readFileSync(join(dir, 'engine.json')));
      manage('stop');
      const cid = gen && join(dir, gen + '.cid');
      const created = id || (cid && existsSync(cid) && readFileSync(cid, 'utf8').trim());
      if (created) {
        assert.match(created, /^[a-f0-9]{64}$/);
        const [guest] = JSON.parse(await client.run(['container', 'inspect', created]));
        assert.equal(guest.Config.Labels['pstack.agy'], gen);
        await client.run(['rm', created]);
        if (mode === 'allowlist') await client.run(['volume', 'rm', 'pstack-agy-' + gen + '-socket']);
      }
      rmSync(dirname(dir), { recursive: true });
    }
  }
}
