import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { relativePath, walk } from "../../../scripts/lib/pstack-harness-files.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const matrix = JSON.parse(readFileSync(join(root, "adapters/codex/docs/capability-matrix.json"), "utf8"));
const dependencies = JSON.parse(readFileSync(join(root, "adapters/codex/dependencies.json"), "utf8"));
const classifications = new Set(["Native", "Adapted", "Conditional", "Degraded", "Unsupported"]);

function inventoryFile(path) {
  if (path.includes("/scripts/")) {
    return /\.(?:mjs|[cm]?js|[cm]?ts|py|ps1|cmd|bat|sh|lean|java|tla)$/.test(path) || !path.split("/").at(-1).includes(".");
  }
  return path.endsWith("/SKILL.md") || path.includes("/playbooks/") || path.startsWith("pstack/agents/")
    || path.startsWith("adapters/codex/runtime/") || path === "pstack/automations/benny/README.md";
}

test("capability inventory covers upstream features, bundled dependencies and actual package paths", () => {
  const roots = ["pstack", "adapters/codex/runtime", "adapters/codex/skills", ...Object.values(dependencies.bundledSkills)];
  const expected = roots.flatMap(dir => walk(join(root, dir))).map(path => relativePath(root, path)).filter(inventoryFile);
  const listed = matrix.groups.flatMap(group => group.paths);
  assert.deepEqual(listed.sort(), expected.sort());
  for (const [path, observations] of Object.entries(matrix.observationsBySource)) {
    assert.ok(listed.includes(path), path);
    for (const id of observations) assert.ok(matrix.observations[id], id);
  }
  for (const observation of Object.values(matrix.observations)) {
    assert.ok(existsSync(join(root, "adapters/codex/docs", observation.evidence)), observation.evidence);
  }
  const lock = JSON.parse(readFileSync(join(root, "adapters/codex/upstream.lock.json"), "utf8"));
  assert.equal(matrix.upstreamCommit, lock.commit);
  for (const { classification, reason, acceptance, paths } of matrix.groups) {
    assert.ok(classifications.has(classification) && reason && acceptance && paths.length);
    for (const source of paths) {
      const output = source.replace(/^(?:pstack|cursor-team-kit|adapters\/codex)\//, "");
      assert.equal(existsSync(join(root, matrix.packageRoot, output)), !source.startsWith("pstack/automations/"), source);
    }
  }
});
