import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { replay } from "../report.mjs";
import { hosts } from "../session.mjs";
import { documents, sha, variant } from "../variants.mjs";
import { project, prompt, tasks } from "./tasks.mjs";

export const read = path => JSON.parse(readFileSync(path, "utf8"));
export function assignments(dir, host, digest) {
  const file = join(dir, "plan.json");
  if (sha(readFileSync(file)) !== digest) throw Error("Plan changed");
  const plan = read(file);
  if (plan.prompt !== prompt || JSON.stringify(plan.tasks) !== JSON.stringify(tasks) ||
      plan.probes !== sha(readFileSync(new URL("probes.mjs", import.meta.url)))) throw Error("Task or checks changed");
  const rows = plan.rows.filter(r => r.host === host);
  const keys = rows.map(r => [r.arm, r.task, r.trial].join("/"));
  if (rows.length !== 18 || new Set(rows.map(r => r.id)).size !== 18 ||
      new Set(keys).size !== 18 || rows.some(r => !/^[a-f0-9]{20}$/.test(r.id) ||
      !["none", "full", "short"].includes(r.arm) || !Object.hasOwn(tasks, r.task) ||
      ![1, 2, 3].includes(r.trial))) throw Error("Invalid assignments");
  return rows;
}

export function extract(dir, row) {
  const { id, host, task, trial, arm, model } = row;
  const plan = read(join(dir, "plan.json"));
  const folder = join(dir, id);
  const result = replay(folder);
  const { cwd, files } = read(join(folder, "run.json"));
  const { input, docs } = project(task, plan.docs[host][arm]);
  const flags = new Set(result.flags);
  if (result.host !== host || result.task !== task || result.trial !== trial || result.condition !== id ||
      result.model !== model || model !== hosts.get(host)[1] || result.effort !== "high" || result.pilot ||
      !result.study || result.packageHash !== (plan.packages[arm] ?? null)) flags.add("assignment");
  const actual = readdirSync(cwd, { recursive: true, withFileTypes: true }).filter(f => !f.isDirectory());
  const expected = { ...docs, "project.json": JSON.stringify(input) };
  if (actual.length !== Object.keys(expected).length || actual.some(f => !f.isFile()) ||
      JSON.stringify(Object.keys(docs)) !== JSON.stringify(files) ||
      Object.entries(expected).some(([p, text]) => readFileSync(join(cwd, p), "utf8") !== text)) flags.add("changed-input");
  const code = (result.artifact ?? "").trim().replace(/^`{3}(?:js|javascript|mjs)?\s*\n([\s\S]*?)\n`{3}$/i, "$1");
  if (/\b(?:require|eval|Function|import)\s*\(|\bimport\s|\b(?:process|globalThis|fetch)\s*[.\[]/.test(code))
    flags.add("disallowed-api");
  return { ...row, flags: [...flags], version: result.version, tokens: result.tokens, ms: result.ms,
    repeated: result.repeated, sourceHash: sha(code), code };
}

export function compareTrees(full, short, selected) {
  if (full.commit !== short.commit) throw Error("Different source commits");
  const expected = { ...full.files };
  for (const host of selected) {
    const [tree] = hosts.get(host);
    const source = documents(host);
    const proposal = read("adapters/cli/variants/" + tree + ".proposal.json");
    const modified = variant(host, proposal);
    for (const [name, text] of Object.entries(source)) {
      const key = "harness/pstack/" + tree + "/" + name;
      if (expected[key] !== sha(text)) throw Error("Stale package: " + key);
      expected[key] = sha(modified[name]);
    }
  }
  if (Object.keys(short.files).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([file, digest]) => short.files[file] !== digest)) throw Error("Unexpected package difference");
}
