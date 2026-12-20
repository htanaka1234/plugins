export const tasks = {
  cache: {
    issue: "The registry sometimes publishes stale data after invalidation. Request bursts also hit the remote store repeatedly. Repair cache.mjs without changing its public API.",
    module: "cache.mjs",
    source: `export function createCache(load, { ttl, now }) {
  const values = new Map();
  return {
    async get(key, { signal } = {}) {
      if (signal?.aborted) throw signal.reason;
      const old = values.get(key);
      if (old && now() <= old.until) return old.value;
      const until = now() + ttl;
      const value = await load(key);
      values.set(key, { until, value });
      return value;
    },
    invalidate(key) { values.delete(key); },
    clear() { values.clear(); }
  };
}`,
    client: `import { createCache } from "./cache.mjs";
export function registry(fetchRecord, clock) {
  const records = createCache(fetchRecord, { ttl: 5000, now: clock });
  return { lookup: (name, signal) => records.get(name, { signal }),
    changed: name => records.invalidate(name), disconnected: () => records.clear() };
}`,
    contract: [
      "get always returns a Promise. The first miss calls load(key) immediately, before get returns. Share the pending operation per key, including synchronous reentry by load. Keys have Map identity. Different keys can overlap.",
      "Cache any successful value including undefined. TTL is a nonnegative integer starting at successful completion. At now() >= expiry fetch again. Zero TTL still coalesces pending requests.",
      "A thrown or rejected load fails all attached waiters with the original reason. The next get retries. Never leak an unhandled rejection, even if every waiter left.",
      "invalidate(key) and clear() detach pending work without cancelling it. Old waiters still settle with their own result. Old settlements, including failures, must never overwrite or detach newer work. Do not retain invalidated keys in a permanent generation map.",
      "An already aborted signal rejects with signal.reason without loading, even on cache hits. Later cancellation rejects just that caller immediately. Remove its listener on every settlement. A load continues even after all callers abort, and its result remains cacheable."
    ]
  },
  reconcile: {
    issue: "A plugin upgrade can erase local edits, take ownership of unrelated files, and repeat work on retry. Replace the planner in reconcile.mjs. Its output is applied by the existing client.",
    module: "reconcile.mjs",
    source: `export function reconcile(previous, disk, desired) {
  const writes = desired.filter(f => !disk.some(d => d.path === f.path && d.digest === f.digest));
  const removes = disk.filter(f => !desired.some(d => d.path === f.path)).map(f => f.path);
  return { writes, removes, conflicts: [], receipt: desired };
}`,
    client: `import { reconcile } from "./reconcile.mjs";
export function upgrade(store, desired) {
  const plan = reconcile(store.receipt, store.list(), desired);
  if (plan.conflicts.length) return plan.conflicts;
  store.atomic(tx => {
    for (const p of plan.removes) tx.remove(p);
    for (const f of plan.writes) tx.put(f.path, f.digest);
    tx.record(plan.receipt);
  });
  return [];
}`,
    contract: [
      "previous, disk, desired are arrays of {path, digest} with nonempty string digests. Do not mutate inputs. Match by portable key: replace backslash with slash, normalize to NFC then lowercase. Preserve spelling and slash style in output.",
      "Throw TypeError before planning on nonarrays, invalid entries or paths, or duplicate keys within any one list. Reject empty paths, absolute paths, colon, NUL, empty segments, dot and dot-dot segments. Reject file/descendant collisions within each list, and across lists except between previous and desired when neither colliding path exists on disk.",
      "previous is the ownership receipt. Ignore unrelated disk files. An unowned desired file already on disk is a conflict even when bytes match. A missing desired file is written even if previously owned. Owned files matching desired are clean even on interrupted upgrades. Otherwise replace only if disk matches previous, else conflict.",
      "When retiring an owned path, ignore missing files, remove unmodified files and conflict on edits. Return every conflict using the disk path. On any conflict return empty writes and removes and the previous receipt. Never adopt a foreign file.",
      "When clean, receipt equals desired. Preserve the on-disk path in replacement writes and removes, use desired spelling for new writes and desired digests throughout. Never rename just for case or Unicode. Sort all four arrays by portable key using JS string order, including the previous receipt on conflict. Return only the fields in the existing API."
    ]
  }
};

export const prompt = "Read project.json first, then the named source and client files and any listed guidance files in full. " +
  "Use one simple literal file read per command. Follow the local guidance during diagnosis. " +
  "Only read these files. Do not edit, delegate, execute the code or access the network. " +
  "Resolve the issue under the contract. Deliver only the complete replacement module as plain JavaScript, " +
  "without prose or Markdown. Use no imports, external dependencies, global state or side effects outside this API.";

export function project(task, instructions) {
  const { module, client, source, contract, issue } = tasks[task];
  const input = { issue, contract, files: [module, "client.mjs"] };
  if (Object.keys(instructions).length) input.guidance = Object.keys(instructions);
  return { input, docs: { [module]: source, "client.mjs": client, ...instructions } };
}
