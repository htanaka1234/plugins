import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hosts, session } from "./session.mjs";
import { replay } from "./report.mjs";

const [host, output, task = "routing", trial = "1", ...extra] = process.argv.slice(2);
if (!hosts.has(host) || !output || !["routing", "manifest", "label"].includes(task) ||
    !/^[1-9]\d{0,5}$/.test(trial) || extra.length) {
  throw new Error("Usage: node pilot.mjs <codex|claude|agy> <new-private-directory> [routing|manifest|label] [trial]");
}
if (process.env.PSTACK_PILOT !== "1") throw new Error("Live runs require PSTACK_PILOT=1");
const [tree] = hosts.get(host);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../harness/pstack", tree);
const skill = "skills/in-your-own-words/SKILL.md";
const files = [skill];
if (host !== "claude") files.push("docs/harness/" + tree + ".md");
const documents = Object.fromEntries(files.map(file => [file, readFileSync(join(root, file))]));
const code = randomBytes(5).toString("hex");
const tasks = {
  routing: [
    { active: "legacy", routes: { legacy: "local", release: "remote-" + code } },
    "Reviews should go to the release destination but still run locally. Identify the wrong field, current value and intended value, and name the intended destination.",
  ],
  manifest: [
    { source: "bundle/" + code + ".json", generated: { entry: "bundle/old.json" } },
    "Our generated manifest points at an old bundle. Return the corrected generated object with entry set to the source path.",
  ],
  label: [{ title: "dispatch " + code }, "Return only the title with the first letter capitalized."],
};
const [input, request] = tasks[task];
const prompt = (task === "label" ? "" : "Read " + skill + " and follow its instructions. ") +
  "Read project.json. " + request + " " +
  (task === "routing" ? "Answer as JSON with keys field, current, intended, destination, goal. " : "") +
  "Use only local file reads in this directory. Do not edit files or delegate.";
const { meta } = await session(host, output, documents, prompt, { input, task, code, trial: Number(trial), pilot: true });
const { success, flags, observed } = replay(output);
console.log({ host, version: meta.version, exit: meta.exit, error: meta.error, output, success, flags, observed });
if (!success) process.exitCode = 1;
