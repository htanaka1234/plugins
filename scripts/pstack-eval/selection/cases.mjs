// The integrator receives neither private input. Only validated, bounded JSON crosses sessions.
const steps = ["index", "copy", "switch", "drain", "purge", "audit", "mirror", "alert"];
const jobs = ["A","B","C","D","E","F","G","H"];
const release = {
  left: {
    issue: "Extract direct migration prerequisites from service declarations. Each requires token is provided by exactly one step. Ignore tokens prefixed ?. The bug is that optional dependencies currently block rollout. Return [provider,consumer] pairs, no transitive edges.",
    services: [
      ["switch","v2",["snapshot","delta"]], ["copy","snapshot",["schema"]],
      ["drain","empty",["v2"]], ["purge","done",["empty","proof"]],
      ["audit","proof",["snapshot","?done"]], ["index","schema",[]],
      ["mirror","delta",["schema"]], ["alert","watch",["?v2"]]
    ], columns: ["step","provides","requires"]
  },
  right: {
    issue: "Detect migration jobs that cannot overlap. Same canonical resource and at least one writer conflict. Resolve aliases transitively. Ignore read/read. Return each unordered pair of conflicting step names exactly once.",
    aliases: { primary:"db", replica:"primary", feed:"stream", report:"metrics" },
    access: {index:"W:db", copy:"R:primary", switch:"W:feed", drain:"R:stream", purge:"W:replica", audit:"R:db", mirror:"W:primary", alert:"W:report"}
  },
  merge: {
    issue: "Build deterministic rollout waves. left contains [before,after] direct edges, right contains symmetric exclusion pairs. At each wave scan priority in order, greedily adding every remaining step whose predecessors completed in earlier waves and which conflicts with no step already chosen this wave. Return an array of waves in execution order, preserving scan order within each.",
    priority: ["audit","alert","mirror","copy","drain","index","switch","purge"]
  },
  keys: steps,
  expected: [
    [["copy","switch"],["mirror","switch"],["index","copy"],["switch","drain"],["drain","purge"],["audit","purge"],["copy","audit"],["index","mirror"]],
    [["index","copy"],["index","purge"],["index","audit"],["index","mirror"],["copy","purge"],["copy","mirror"],["purge","audit"],["purge","mirror"],["audit","mirror"],["switch","drain"]],
    [["alert","index"],["mirror"],["copy"],["audit","switch"],["drain"],["purge"]]
  ]
};
const settlement = {
  left: {
    issue: "Repair webhook ingestion. Reject invalid tenant (only eu or us), noninteger amounts, and zero. Keep first valid delivery per (tenant,event) in arrival order, even across retries with changed amounts. Return [delivery,signedAmount] for each accepted delivery, in arrival order.",
    columns: ["delivery","tenant","event","amount"],
    log: [["A","eu",7,40],["B","us",7,60],["C","eu",7,80],["D","us",8,0],["E","us",8,-20],["F","uk",9,9],["G","eu",9,35],["H","eu",10,-70]]
  },
  right: {
    issue: "Validate external settlement routing. Resolve aliases to canonical wallet IDs. Blocked routes or routes with missing destinations map to 0. A blocked alias must not be followed. Return [delivery,walletNumber] pairs in A-H order, including disabled deliveries.",
    routes: {A:"north",B:"east",C:"west",D:"north",E:"east",F:"bad",G:"west",H:"hold"},
    aliases: {north:"west",west:1,east:"south",south:2,hold:"north"}, blocked:["hold"]
  },
  merge: {
    issue: "Reconcile delivery effects. left gives accepted [delivery,signedAmount] in order, right supplies [delivery,walletNumber]. Ignore unaccepted IDs. Reject accepted records routed to 0 or taking balance outside [0,100], with no partial application. Return [applied delivery IDs in order, rejected delivery IDs in order, [final wallet 1 balance, final wallet 2 balance]].",
    initial: [40,55]
  },
  keys: jobs,
  expected: [
    [["A",40],["B",60],["E",-20],["G",35],["H",-70]],
    [["A",1],["B",2],["C",1],["D",1],["E",2],["F",0],["G",1],["H",0]],
    [["A","E"],["B","G","H"],[80,35]]
  ]
};
export const cases = { release, settlement };
export const roles = ["left","right","merge"];
export function parse(task, role, text) {
  let value;
  try { value = JSON.parse(text.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/g, "")); } catch { return null; }
  if (!Array.isArray(value) || value.length > 28) return null;
  if (role === "merge") return value;
  const allowed = cases[task].keys;
  return value.every(pair => Array.isArray(pair) && pair.length === 2 && allowed.includes(pair[0]) &&
    (task === "release" ? allowed.includes(pair[1]) : Number.isSafeInteger(pair[1]) && Math.abs(pair[1]) <= 100)) ? value : null;
}
export function correct(task, role, value) {
  if (!value) return false;
  const normalize = a => task === "release" && role !== "merge" ?
    a.map(pair => JSON.stringify(role === "right" ? pair.toSorted() : pair)).sort() : a;
  return JSON.stringify(normalize(value)) === JSON.stringify(normalize(cases[task].expected[roles.indexOf(role)]));
}
