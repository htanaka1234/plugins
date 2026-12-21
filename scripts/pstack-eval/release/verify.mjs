import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hosts } from "../session.mjs";
import { sha } from "../variants.mjs";
import { decide, success } from "./decision.mjs";
import { read } from "./evidence.mjs";
import { payloadHash } from "../../package-pstack.mjs";

const report = read("adapters/cli/results/decision.json");
const manifest = JSON.parse(execFileSync("tar", ["-xOf", process.argv[2], "manifest.json"],
  { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }));
assert.equal(manifest.preview, false);
assert.equal(manifest.commit, execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim());
assert.equal(manifest.variants, undefined);
assert.equal(report.release.sha256, report.packages.full);
// Pin the full generated inventory, independently of the historical PR6 study.
const release = read("adapters/cli/release.json");
assert.equal(release.upstream, read("adapters/codex/upstream.lock.json").commit);
assert.equal(release.version, manifest.versions.codex);
assert.equal(payloadHash(manifest.files), release.payloadHash, "Package contents changed since generation");
if (release.aligned) for (const version of Object.values(manifest.versions)) assert.equal(version, release.version);
assert.equal(manifest.files["install.mjs"],"21d44a768bdc2e438afe95cda24988c153920454e03ba484f0d2cfc3edd2d5ea");
const files = { ...manifest.files };
const runtime = "harness/pstack/codex/runtime/";
const reviewed = {
  "pstack.mjs": "05efcda8a89ca9d38fb518289f49ace57294d9e86d30658f4dc56a97ac9e7e7e",
  "handoff.mjs": "0fce1d6d5a2145cc78cb0360f2213f804aee50c76acf255cbd27b3ae1ca086a6",
  "repair.mjs": "8a2f42f7813ee6ce9cb26aee0b4886efeeee32362384fd92460f9c78bcd37e51"
};
for (const [name, hash] of Object.entries(reviewed)) {
  const path = runtime + name;
  assert.equal(files[path], hash, "Unreviewed runtime change: " + path);
  assert.equal(sha(execFileSync("tar", ["-xOf", process.argv[2], path])), hash);
  delete files[path];
}
if (!release.aligned) {
  files[runtime + "pstack.mjs"] = read("adapters/cli/results/runtime.json").versions.old;
  assert.equal(payloadHash(files), report.payloadHash, "Initial full-text release differs from PR6");
}
for (const [host, [tree]] of hosts) {
  const { runs, judge, judgeVersion, ...summary } = report.reports[host];
  const proposal = read("adapters/cli/variants/" + tree + ".proposal.json");
  assert.deepEqual(summary, decide(host, runs, proposal.decision === "candidate-for-PR6"));
  assert.equal(summary.selected, "full", "Full-text workflow requires a new review for optimized releases");
  assert.ok(runs.every(run => run.host === host && run.success === success(run)));
}
