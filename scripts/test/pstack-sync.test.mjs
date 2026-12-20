import assert from "node:assert/strict";
import test from "node:test";
import { nextVersion, validateTree } from "../pstack-eval/release/sync.mjs";
import { allowed } from "../pstack-eval/release/publish.mjs";

test("distribution versions advance even on a docs-only change or a repeated upstream version",()=>{
  assert.equal(nextVersion("0.15.52","0.15.51"),"0.15.53");
  assert.equal(nextVersion("0.15.52","0.15.52"),"0.15.53");
  assert.equal(nextVersion("0.15.52","0.16.0"),"0.16.0");
  for(const v of ["0.15","1.2.3-beta","v1.0.0","2.0.0\nextra","1.02.3"])assert.throws(()=>nextVersion("1.2.3",v));
});

test("sync rejects non-regular inputs, repository controls and ambiguous Windows names",()=>{
  const entry=(path,mode="100644")=>mode+" blob "+"a".repeat(40)+"\t"+path+"\0";
  const skill=entry("pstack/skills/test/SKILL.md");
  validateTree(skill+entry("pstack/bin/run.sh","100755"));
  for(const invalid of [entry("pstack/skills/test/skill.md"),entry("pstack/redirect","120000"),
    entry("pstack/.gitattributes"),entry("pstack/.git/config"),entry("pstack/../other"),entry("pstack/file\nline")]){
    assert.throws(()=>validateTree(skill+invalid));
  }
});

test("publish allows only upstream inputs, generated trees and release metadata",()=>{
  const dependencies=["cursor-team-kit/skills/deslop"];
  for(const file of ["pstack/README.md","harness/pstack/codex/plugin.json","cursor-team-kit/skills/deslop/SKILL.md",
    "adapters/codex/upstream.lock.json","adapters/cli/release.json"])assert.ok(allowed(file,dependencies));
  for(const file of [".github/workflows/pstack-sync.yml","README.md","cursor-team-kit/README.md",
    "pstack-old/a","adapters/codex/runtime/repair.mjs","scripts/package-pstack.mjs","adapters/cli/install.mjs"])
    assert.ok(!allowed(file,dependencies));
});
