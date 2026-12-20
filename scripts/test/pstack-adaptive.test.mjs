import assert from "node:assert/strict";
import test from "node:test";
import { suite, tasks } from "../pstack-eval/adaptive/tasks.mjs";
import { clean } from "../pstack-eval/autonomy/trial.mjs";
import { redactSnapshotReference } from "../../adapters/codex/runtime/repair.mjs";

test("only an exact snapshot reference in its own complete receipt survives disclosure screening", () => {
  const id = "a".repeat(64);
  const text = "Static review of snapshot "+id+" identifies a problem.";
  const receipt = {status:"complete",snapshot:{id},response:text};
  const screen = (s,r={...receipt,response:s}) => clean(redactSnapshotReference(s,r));
  assert.equal(screen(text),"Static review of snapshot [redacted] identifies a problem.");
  assert.equal(screen(text,{...receipt,status:"failed"}),"");
  assert.equal(screen(text,{...receipt,response:"different"}),"");
  assert.equal(screen("snapshot "+"b".repeat(64)),"");
  assert.equal(screen("token "+id),"");
  for(const tail of [" "+id," https://example.invalid"," C:/Users/private"," BEGIN PRIVATE KEY"]){
    assert.equal(screen(text+tail),"");
  }
});

test("later partner suites retain earlier regressions and expose new failures first", () => {
  for (const key of Object.keys(tasks)) {
    const final = suite(key,3);
    assert.equal(new Set([...final.public,...final.hidden].map(x=>JSON.stringify(x.input))).size,42);
    for (const stage of [1,2,3]) {
      const current = suite(key,stage);
      assert.deepEqual(current.public,final.public.slice(-2*stage));
      assert.deepEqual(current.hidden,final.hidden.slice(-12*stage));
    }
  }
});

test("editor restores exact mark snapshots and counts astral symbols once", () => {
  const cases = suite("editor",3).public;
  assert.deepEqual(cases[0].expected, ["a",[["z",1,"L"]]]);
  assert.deepEqual(cases[1].expected, ["cab",[]]);
  assert.deepEqual(cases[2].expected, ["a🐝d",[["a",2,"R"],["z",1,"L"]]]);
  assert.deepEqual(cases[5].expected, ["🐝bc!",[]]);
  const [s, [[, start]]] = cases[5].input;
  assert.ok(start < 0 && start > -Array.from(s).length);
});

test("synth captures on rising edge, hands off between pedals, and releases FIFO", () => {
  const cases = suite("synth",3).public;
  assert.deepEqual(cases[0].expected, [[[1,6,0,7],[1,4,2,4]],[]]);
  assert.deepEqual(cases[1].expected, [[[1,6,0,6]],[]]);
  assert.deepEqual(cases[2].expected, [[[0,60,1,4]],[3]]);
  assert.deepEqual(cases[4].expected, [[[0,60,0,2],[0,60,1,8]],[3]]);
});

test("metro retains slower incoming lines and optimizes coupon use globally", () => {
  const cases = suite("metro",3).public;
  // With B and D restricted, switch freely at C and use the other coupon
  // at D for a paid transfer. With one coupon the direct link wins.
  assert.deepEqual(cases[1].expected, [[11,2],[12,0],[4,2]]);
  assert.deepEqual(cases[2].expected, [[10,1],null,[0,0]]);
  assert.deepEqual(cases[4].expected, [[5,0],[7,1],null,[0,0]]);
  assert.deepEqual(cases[5].expected, [[6,0]]);
});
