import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { availableNotes, prepareMacAssets } from "../pstack-eval/release/macos.mjs";

test("macOS delivery resumes a partial upload and rejects a different commit or asset", t => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-macos-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tag = "pstack-v1.2.3";
  const sha = "a".repeat(40);
  const asset = name => ({ name, state: "uploaded", digest: "sha256:" +
    createHash("sha256").update(readFileSync(join(dir, name))).digest("hex") });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ commit: sha, preview: false, versions: { codex: "1.2.3" } }));
  execFileSync("tar", ["-czf", "pstack.tar.gz", "manifest.json"], { cwd: dir });
  const source = asset("pstack.tar.gz");
  writeFileSync(join(dir, "pstack.tar.gz.sha256"), source.digest.slice(7) + "  pstack.tar.gz\n");
  const release = { tag_name: tag, draft: false, prerelease: false, assets: [source, asset("pstack.tar.gz.sha256")] };
  assert.throws(() => prepareMacAssets(dir, release, tag, "b".repeat(40)));
  const pending = () => prepareMacAssets(dir, release, tag, sha);
  const [archive, checksum] = pending();
  assert.deepEqual(readFileSync(archive), readFileSync(join(dir, source.name)));
  assert.equal(readFileSync(checksum, "utf8"), source.digest.slice(7) + "  pstack-macos.tar.gz\n");
  release.assets.push(asset("pstack-macos.tar.gz"));
  assert.deepEqual(pending(), [checksum]);
  release.assets.push(asset("pstack-macos.tar.gz.sha256"));
  assert.deepEqual(pending(), []);
  release.assets[2].digest = "wrong";
  assert.throws(pending, /pstack-macos/);
});

test("macOS publication preserves the other release notes on retries", () => {
  const notes = availableNotes("Overview\r\n\r\n## Platform availability\r\n\r\nWindows and Linux are available now. Wait for macOS.\r\n\r\n## Install");
  assert.match(notes, /^Overview[\s\S]*pstack-macos.tar.gz.sha256[\s\S]*## Install$/);
  assert.doesNotMatch(notes, /Wait for macOS/);
  assert.equal(availableNotes(notes), notes);
});
