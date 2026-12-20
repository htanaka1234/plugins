import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".DS_Store" || entry.name === "node_modules") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    if (!entry.isFile()) throw new Error(`Expected a regular file: ${path}`);
    return [path];
  });
}

export function relativePath(root, path) {
  return relative(root, path).split(sep).join("/");
}

export function file(path) {
  let bytes = readFileSync(path);
  // Git can check out text with CRLF on Windows. Keep binary assets byte-for-byte.
  if (!bytes.includes(0) && bytes.includes(13)) {
    try {
      bytes = Buffer.from(utf8.decode(bytes).replaceAll("\r\n", "\n"));
    } catch {
      // Non-UTF-8 data retains its original bytes.
    }
  }
  return { bytes, executable: (statSync(path).mode & 0o111) !== 0 };
}

export function textFile(path) {
  return file(path).bytes.toString("utf8");
}

export function releaseVersion(root, host, upstreamVersion) {
  const { version, aligned } = JSON.parse(textFile(join(root, "adapters/cli/release.json")));
  // The first standalone release retained the two original host versions.
  return aligned || host === "codex" ? version : upstreamVersion;
}
