import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const repo = "htanaka1234/plugins";
const archive = "pstack.tar.gz";
const mac = "pstack-macos.tar.gz";
const checksum = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const api = path => JSON.parse(gh("api", "repos/" + repo + "/" + path));

export function prepareMacAssets(dir, release, tag, sha) {
  assert.equal(release.tag_name, tag);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  const file = join(dir, archive);
  const digest = checksum(file);
  assert.equal(readFileSync(file + ".sha256", "utf8"), digest + "  " + archive + "\n");
  const manifest = JSON.parse(execFileSync("tar", ["-xOf", file, "manifest.json"], {
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  }));
  assert.equal(manifest.commit, sha);
  assert.equal(manifest.preview, false);
  assert.equal(manifest.variants, undefined);
  assert.equal("pstack-v" + manifest.versions.codex, tag);
  copyFileSync(file, join(dir, mac));
  writeFileSync(join(dir, mac + ".sha256"), digest + "  " + mac + "\n");
  const missing = [];
  for (const name of [archive, archive + ".sha256", mac, mac + ".sha256"]) {
    const asset = release.assets.find(entry => entry.name === name);
    if (!asset && name.startsWith(mac)) missing.push(join(dir, name));
    else {
      assert.equal(asset?.state, "uploaded", name);
      assert.equal(asset.digest, "sha256:" + checksum(join(dir, name)), name);
    }
  }
  return missing;
}

export function availableNotes(body) {
  const line = "Windows, Linux and macOS are available. For macOS, download `pstack-macos.tar.gz` and `pstack-macos.tar.gz.sha256`. The archive matches the Windows and Linux package.";
  const section = /^## Platform availability\r?\n\r?\nWindows and Linux are available now\.[^\r\n]*/m;
  if (section.test(body)) return body.replace(section, "## Platform availability\n\n" + line);
  return body.includes(line) ? body : body.trimEnd() + "\n\n## Platform availability\n\n" + line;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, sha, mode] = process.argv.slice(2);
  assert.match(tag, /^pstack-v\d+\.\d+\.\d+$/);
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.ok(mode === undefined || mode === "--check");
  const dir = mkdtempSync(join(tmpdir(), "pstack-mac-"));
  const view = () => {
    assert.equal(api("git/ref/tags/" + tag).object.sha, sha);
    return api("releases/tags/" + tag);
  };
  gh("release", "download", tag, "-R", repo, "-D", dir, "-p", archive, "-p", archive + ".sha256");
  const missing = prepareMacAssets(dir, view(), tag, sha);
  console.log(tag, sha, "pending assets:", missing.length);
  if (!mode) {
    if (missing.length) gh("release", "upload", tag, "-R", repo, ...missing);
    const release = view();
    assert.deepEqual(prepareMacAssets(dir, release, tag, sha), []);
    const notes = availableNotes(release.body ?? "");
    if (notes !== release.body) {
      const path = join(dir, "notes.md");
      writeFileSync(path, notes);
      gh("release", "edit", tag, "-R", repo, "--notes-file", path);
      assert.equal(view().body.trim().replaceAll("\r\n", "\n"), notes.trim().replaceAll("\r\n", "\n"));
    }
  }
}
