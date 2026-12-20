import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";

function deferred() {
  return Promise.withResolvers();
}

function cacheChecks(createCache) {
  function fixture(ttl = 10) {
    const calls = [];
    let time = 0;
    const c = createCache(key => {
      const call = deferred();
      calls.push({ key, ...call });
      return call.promise;
    }, { ttl, now: () => time });
    return { c, calls, advance: n => { time += n; } };
  }
  return {
    async burst() {
      const { c, calls } = fixture();
      const a = {}, b = {};
      const values = [c.get(a), c.get(a), c.get(b)];
      assert.deepEqual(calls.map(x => x.key), [a, b]);
      calls[1].resolve(2);
      calls[0].resolve(1);
      assert.deepEqual(await Promise.all(values), [1, 1, 2]);
    },
    async expiry() {
      const { c, calls, advance } = fixture();
      const a = c.get("x");
      advance(100);
      calls[0].resolve(undefined);
      await a;
      advance(9);
      const hit = c.get("x");
      assert.equal(calls.length, 1);
      assert.equal(await hit, undefined);
      advance(1);
      const next = c.get("x");
      assert.equal(calls.length, 2);
      calls[1].resolve(false);
      assert.equal(await next, false);
      assert.equal(await c.get("x"), false);
    },
    async zero() {
      const { c, calls } = fixture(0);
      const both = Promise.all([c.get(0), c.get(0)]);
      assert.equal(calls.length, 1);
      calls[0].resolve(null);
      await both;
      const again = c.get(0);
      assert.equal(calls.length, 2);
      calls[1].resolve(3);
      assert.equal(await again, 3);
    },
    async reentry() {
      let nested, calls = 0;
      const c = createCache(key => {
        if (++calls === 1) nested = c.get(key);
        return 7;
      }, { ttl: 1, now: () => 0 });
      assert.deepEqual(await Promise.all([c.get("x"), nested]), [7, 7]);
      assert.equal(calls, 1);
    },
    async retry() {
      let n = 0;
      const error = new Error("offline");
      const c = createCache(() => {
        if (++n === 1) throw error;
        return n === 2 ? Promise.reject(error) : n;
      }, { ttl: 10, now: () => 1 });
      await assert.rejects(c.get(1), e => e === error);
      const values = await Promise.allSettled([c.get(1), c.get(1)]);
      assert.ok(values.every(x => x.reason === error));
      assert.equal(await c.get(1), 3);
    },
    async invalidate() {
      const { c, calls } = fixture();
      const old = c.get(1);
      const other = c.get(2);
      c.invalidate(1);
      const fresh = c.get(1);
      calls[2].resolve(3);
      assert.equal(await fresh, 3);
      calls[0].resolve(1);
      calls[1].resolve(2);
      assert.deepEqual(await Promise.all([old, other, c.get(1), c.get(2)]), [1, 2, 3, 2]);
      assert.equal(calls.length, 3);
    },
    async clear() {
      const { c, calls } = fixture();
      const old = c.get(1);
      const second = c.get(2);
      calls[1].resolve(0);
      await second;
      c.clear();
      const next = [c.get(1), c.get(2)];
      calls[0].reject(new Error("old"));
      await assert.rejects(old, /old/);
      next.push(c.get(1));
      assert.equal(calls.length, 4);
      calls[2].resolve("a");
      calls[3].resolve("b");
      assert.deepEqual(await Promise.all(next), ["a", "b", "a"]);
    },
    async cancellation() {
      const { c, calls } = fixture();
      const ac = new AbortController();
      const reason = new Error("abort");
      const first = c.get("k", { signal: ac.signal });
      const second = c.get("k");
      ac.abort(reason);
      await assert.rejects(first, e => e === reason);
      calls[0].resolve(9);
      assert.equal(await second, 9);
      for (const k of ["k", "absent"]) await assert.rejects(c.get(k, { signal: ac.signal }), e => e === reason);
      assert.equal(calls.length, 1);
    },
    async listeners() {
      const { c, calls } = fixture();
      const ac = new AbortController();
      const { getEventListeners } = await import("node:events");
      const options = { signal: ac.signal };
      const ok = c.get(1, options);
      calls[0].resolve(4);
      await ok;
      assert.equal(getEventListeners(ac.signal, "abort").length, 0);
      const fail = c.get(2, options);
      calls[1].reject(Error("bad"));
      await assert.rejects(fail);
      assert.equal(getEventListeners(ac.signal, "abort").length, 0);
    },
    async abandoned() {
      const { c, calls } = fixture();
      const ac = new AbortController();
      const waits = [1, 2].map(k => c.get(k, { signal: ac.signal }));
      ac.abort();
      await Promise.all(waits.map(p => assert.rejects(p)));
      calls[0].resolve(5);
      calls[1].reject(new Error("detached"));
      await tick();
      assert.equal(await c.get(1), 5);
      assert.equal(calls.length, 2);
    },
  };
}

function plannerChecks(reconcile) {
  const file = (path, digest = "before") => Object.freeze({ path, digest });
  const run = (...args) => reconcile(...args.map(a => Object.freeze(a)));
  const plan = (receipt, writes = [], removes = [], conflicts = []) => ({ writes, removes, conflicts, receipt });
  const a = file("A"), b = file("b"), c = file("C");
  const changed = file("a", "edit"), next = file("a", "new");
  const invalid = (...args) => assert.throws(() => run(...args), TypeError);
  return {
    preserve() {
      assert.deepEqual(run([b, a], [c, a], [b, a]), plan([a, b], [b]));
      assert.deepEqual(run([a, b], [c, b], []), plan([], [], ["b"]));
    },
    atomic() {
      assert.deepEqual(run([b, a], [c, b, changed], [c, next, file("d")]), plan([a, b], [], [], ["a", "C"]));
      assert.deepEqual(run([a], [changed], []), plan([a], [], [], ["a"]));
    },
    ownership() {
      assert.deepEqual(run([], [a], [a]), plan([], [], [], ["A"]));
      assert.deepEqual(run([a], [next], [next]), plan([next]));
      assert.deepEqual(run([a], [a], [next]), plan([next], [file("A", "new")]));
    },
    unicode() {
      const old = file("É/T"), disk = file("E\u0301\\t"), target = file("é/T", "v2");
      assert.deepEqual(run([old], [disk], [target]), plan([target], [file(disk.path, "v2")]));
      assert.deepEqual(run([old], [disk], [file("é/T")]), plan([file("é/T")]));
      invalid([], [old, disk], []);
    },
    order() {
      const sorted = ["10", "2", "__proto__", "a/x", "constructor", "z", "é"].map(p => file(p));
      const reversed = [...sorted].reverse();
      assert.deepEqual(run([], [], reversed), plan(sorted, sorted));
      assert.deepEqual(run(reversed, reversed, []), plan([], [], sorted.map(f => f.path)));
    },
    types() {
      for (const bad of [null, "files", {}, [null], [{}], [file(3)], [file("x", "")], [file("x", 42)]]) {
        invalid([], bad, []);
      }
    },
    paths() {
      for (const p of ["", "/x", "\\x", "a//b", "x/", ".", "./foo", "a/..", "a\\..\\b", "D:x", "a\0b"]) {
        invalid([], [], [file(p)]);
      }
      invalid([a, file("a", "v")], [], []);
    },
    hierarchy() {
      const child = file("a/X"), parent = file("A");
      invalid([parent, child], [], []);
      invalid([], [child], [parent]);
      invalid([parent], [child], []);
      invalid([parent], [parent], [child]);
      assert.deepEqual(run([parent], [], [child]), plan([child], [child]));
      assert.deepEqual(run([], [file("ab")], [parent]), plan([parent], [parent]));
    },
    convergence() {
      const desired = [file("a", "new"), c];
      const first = run([a, b], [a, b], desired);
      assert.deepEqual(first, plan(desired, [file("A", "new"), c], ["b"]));
      assert.deepEqual(run(first.receipt, first.writes, desired), plan(desired));
    },
  };
}

export async function check(task, api) {
  const checks = task === "cache" ? cacheChecks(api.createCache) : plannerChecks(api.reconcile);
  const results = {};
  for (const [name, fn] of Object.entries(checks)) {
    let timer;
    try {
      await Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => { timer = setTimeout(reject, 500); })]);
      results[name] = true;
    } catch {
      results[name] = false;
    } finally {
      clearTimeout(timer);
    }
  }
  await tick();
  return results;
}
