import childProcess from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const limit = 64 * 1024;
const service = 'pstack.agy.v1';

function invoke(file, args, input) {
  const result = childProcess.spawnSync(file, args, {
    input, cwd: dirname(file), windowsHide: true, timeout: 15000, maxBuffer: limit * 2,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // Child diagnostics can include credentials. Do not propagate them or their error cause.
  if (result.error || result.status !== 0) throw new Error('OS credential store unavailable.');
  return result.stdout;
}

function dpapi(data, context, operation) {
  const file = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $stream = New-Object IO.MemoryStream
    [Console]::OpenStandardInput().CopyTo($stream)
    $entropy = [Convert]::FromBase64String('${context.toString('base64')}')
    $bytes = [Security.Cryptography.ProtectedData]::${operation}($stream.ToArray(), $entropy, 'CurrentUser')
    [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
  `;
  return invoke(file, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], data);
}

function keyFor(id, create) {
  const key = create ? randomBytes(32).toString('hex') : null;
  let output;
  if (process.platform === 'darwin') {
    const file = '/usr/bin/security';
    // The interactive command uses only hex values and fixed literals. Keep the key out of argv.
    if (create) invoke(file, ['-i'], `add-generic-password -a ${id} -s ${service} -w ${key}\n`);
    output = invoke(file, ['find-generic-password', '-a', id, '-s', service, '-w']);
  } else if (process.platform === 'linux') {
    const file = '/usr/bin/secret-tool';
    const attrs = ['application', service, 'id', id];
    if (create) invoke(file, ['store', '--label=pstack Antigravity', ...attrs], key);
    output = invoke(file, ['lookup', ...attrs]);
  } else {
    throw new Error('Unsupported credential store.');
  }
  const hex = output.toString().trim();
  output.fill(0);
  if (!/^[0-9a-f]{64}$/.test(hex) || (create && hex !== key)) throw new Error('Invalid vault key.');
  return Buffer.from(hex, 'hex');
}

export function probeCredentialStore() {
  if (process.platform === 'win32') {
    const data = randomBytes(32);
    const context = randomBytes(16);
    const sealed = dpapi(data, context, 'Protect');
    if (!dpapi(sealed, context, 'Unprotect').equals(data)) throw Error('DPAPI round trip failed.');
    return 'DPAPI CurrentUser round trip succeeded.';
  }
  const id = randomBytes(16).toString('hex');
  const mac = process.platform === 'darwin';
  const store = mac ? 'Keychain' : 'Secret Service (secret-tool)';
  if (!mac && process.platform !== 'linux') throw Error('Unsupported credential store.');
  const failures = [];
  try {
    keyFor(id, true).fill(0);
  } catch {
    failures.push(`Check that ${store} is installed and unlocked.`);
  }
  try {
    if (mac) invoke('/usr/bin/security', ['delete-generic-password', '-a', id, '-s', service]);
    else invoke('/usr/bin/secret-tool', ['clear', 'application', service, 'id', id]);
  } catch {
    failures.push(`Could not confirm removal of the ${store} test item ${id}.`);
  }
  if (failures.length) throw Error(failures.join(' '));
  return `${store} stored, retrieved and removed a test key.`;
}

// Unix envelope: key identifier (16), nonce (12), authentication tag (16), ciphertext.
function transform(data, context, encrypt, previous) {
  if (process.platform === 'win32') return dpapi(data, context, encrypt ? 'Protect' : 'Unprotect');
  if (previous && previous.length <= 44) throw new Error('Invalid vault record.');
  const id = previous ? previous.subarray(0, 16) : randomBytes(16);
  const key = keyFor(id.toString('hex'), !previous);
  try {
    if (encrypt) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(context);
      const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
      return Buffer.concat([id, nonce, cipher.getAuthTag(), ciphertext]);
    }
    const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(16, 28));
    cipher.setAAD(context);
    cipher.setAuthTag(data.subarray(28, 44));
    return Buffer.concat([cipher.update(data.subarray(44)), cipher.final()]);
  } finally {
    key.fill(0);
  }
}

async function record(dir, binding, versioned) {
  if (typeof binding !== 'string' || !binding) throw new Error('Missing vault binding.');
  const context = createHash('sha256').update(service).update('\0').update(binding).digest();
  const path = join(dir, versioned ? 'auth-' + context.toString('hex') + '.enc' : 'auth.enc');
  const stat = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > limit * 2)) {
    throw new Error('Invalid vault record.');
  }
  return { path, context, previous: stat ? await readFile(path) : null };
}

// The caller owns a private directory and holds the profile lock throughout the operation.
export async function saveAuth(dir, binding, token, versioned = false) {
  if (!Buffer.isBuffer(token) || !token.length || token.length > limit) throw new Error('Invalid agy credential.');
  const { path, context, previous } = await record(dir, binding, versioned);
  const sealed = transform(token, context, true, previous);
  if (!sealed.length) throw new Error('Empty vault record.');
  const temp = path + '.' + randomBytes(12).toString('hex');
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(sealed);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

export async function loadAuth(dir, binding, versioned = false) {
  const { context, previous } = await record(dir, binding, versioned);
  if (!previous) return null;
  const token = transform(previous, context, false, previous);
  if (!token.length || token.length > limit) throw new Error('Invalid agy credential.');
  return token;
}
