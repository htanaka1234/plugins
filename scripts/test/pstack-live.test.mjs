import test from "node:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

test("the release check requires both live tests to run and pass", t => {
  const cwd = mkdtempSync(join(tmpdir(), "pstack-live-check-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "scripts/test"), { recursive: true });
  mkdirSync(join(cwd, "adapters/antigravity/tests"), { recursive: true });
  copyFileSync(new URL("../pstack-live.mjs", import.meta.url), join(cwd, "scripts/pstack-live.mjs"));
  writeFileSync(join(cwd, "scripts/test/claude-integration.mjs"), `
    import test from "node:test";
    test("Claude Code loads pstack and delegates a read", { skip: process.env.PSTACK_CLAUDE_LIVE !== "1" }, () => {});
  `);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const scenario of ["pass", "skip", "fail", "missing"]) {
    writeFileSync(join(cwd, "adapters/antigravity/tests/agy-integration.mjs"), `
      import test from "node:test";
      const scenario = "${scenario}";
      test("unrelated live check", () => { throw Error("unexpected cost"); });
      if (scenario !== "missing") test("poteto-mode collects independent self and research results", {
        skip: scenario === "skip" || process.env.PSTACK_AGY_LIVE !== "1"
      }, () => { if (scenario === "fail") throw Error("failed"); });
    `);
    const check = (...args) => spawnSync(process.execPath, ["scripts/pstack-live.mjs", ...args], { cwd, env, encoding: "utf8" });
    const result = check();
    assert.equal(result.status, scenario === "pass" ? 0 : 1, scenario + " " + result.stderr);
    assert.match(result.stdout, /PASS Claude Code/);
    if (scenario === "fail") {
      assert.equal(check("claude").status, 0);
      assert.equal(check("agy").status, 1);
      assert.equal(check("unknown").status, 1);
    }
    if (scenario !== "pass") assert.match(result.stderr, /NOT VERIFIED poteto-mode/);
  }
});
