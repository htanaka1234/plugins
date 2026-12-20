import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { file, relativePath, walk } from "./pstack-harness-files.mjs";

export function syncHarnessTree(out, tree, entries, { check, command, readme, absentDirs = [] }) {
  const allowed = new Set(["README.md", "antigravity", "claude-code", "codex"]);
  const unexpected = existsSync(out) ? readdirSync(out).filter((name) => !allowed.has(name)) : [];
  if (unexpected.length > 0) {
    for (const name of unexpected.slice(0, 20)) console.log(`Unexpected file or directory: harness/pstack/${name}`);
    console.log("Move unexpected entries outside harness/pstack before checking or regenerating it.");
    return false;
  }

  const rendered = new Map([...entries].map(([path, entry]) => [`${tree}/${path}`, entry]));
  const onDisk = new Map();
  const directory = join(out, tree);
  const current = lstatSync(directory, { throwIfNoEntry: false });
  if (current) {
    if (!current.isDirectory()) throw new Error(`Expected a generated directory: ${directory}`);
    for (const path of walk(directory)) onDisk.set(relativePath(out, path), file(path));
  }
  if (readme !== undefined) {
    rendered.set("README.md", { bytes: Buffer.from(readme), executable: false });
    const path = join(out, "README.md");
    const currentReadme = lstatSync(path, { throwIfNoEntry: false });
    if (currentReadme) {
      if (!currentReadme.isFile()) throw new Error(`Expected a generated file: ${path}`);
      onDisk.set("README.md", file(path));
    }
  }

  const drifted = [...new Set([...rendered.keys(), ...onDisk.keys()])].sort().filter((path) => {
    const [want, have] = [rendered.get(path), onDisk.get(path)];
    return !want || !have || !want.bytes.equals(have.bytes)
      || (process.platform !== "win32" && want.executable !== have.executable);
  });
  const staleDirs = absentDirs.filter((name) => lstatSync(join(directory, name), { throwIfNoEntry: false })?.isDirectory());
  if (check) {
    for (const name of staleDirs) drifted.push(`${tree}/${name}/`);
    if (drifted.length === 0) {
      console.log(`harness/pstack/${tree} is up to date.`);
      return true;
    }
    for (const path of drifted.slice(0, 20)) console.log(`harness/pstack/${path}`);
    console.log(`harness/pstack/${tree} is out of date. Run \`${command}\` and commit the result.`);
    return false;
  }

  for (const path of drifted) {
    const destination = join(out, path);
    const entry = rendered.get(path);
    if (!entry) {
      rmSync(destination, { force: true });
      continue;
    }
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, entry.bytes);
    if (process.platform !== "win32") chmodSync(destination, entry.executable ? 0o755 : 0o644);
  }
  for (const name of staleDirs) rmdirSync(join(directory, name));
  return true;
}
