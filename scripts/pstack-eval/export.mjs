import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hosts } from "./session.mjs";
import { score } from "./score.mjs";
import { inventory } from "./variants.mjs";

const [dir, output] = process.argv.slice(2);
if (!dir || !output) throw new Error("Usage: export.mjs PRIVATE_DIRECTORY NEW_OUTPUT_DIRECTORY");
const results = [...hosts.keys()].map(host => score(dir, host));
mkdirSync(output, { recursive: true });
for (const result of results) {
  const { tree, proposal, edits, ...summary } = result;
  const write = (name, data) => writeFileSync(join(output, tree + "." + name + ".json"),
    JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  write("proposal", { ...proposal, edits, decision: summary.decision });
  write("results", summary);
  console.log(tree, result.decision, result.hold, inventory(proposal.host).length, "instruction files");
  for (const [task, group] of Object.entries(result.tasks)) {
    for (const [arm, data] of Object.entries(group)) {
      console.log(task, arm, data.passed, data.input?.median, data.output?.median, data.score?.median);
    }
  }
}
