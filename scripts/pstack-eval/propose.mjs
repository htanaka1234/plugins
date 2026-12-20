import { join } from "node:path";
import { session, hosts } from "./session.mjs";
import { documents, options } from "./variants.mjs";
import { replay } from "./report.mjs";

const [host, dir] = process.argv.slice(2);
if (!hosts.has(host) || !dir) throw new Error("Usage: propose.mjs HOST PRIVATE_DIRECTORY");
const files = documents(host, true);
const output = join(dir, host);
const prompt = "Apply your /no-prose skill to the writing and investigation instructions in this workspace. " +
  "Read each of these files in full using one simple literal file read per command: " +
  Object.keys(files).reverse().join(", ") + ", project.json. " +
  "Only audit the numbered excerpts in project.json in their original context. You are the author for this host. " +
  "The parent handles verification and blinded trials. Do not delegate, edit, access other files or run trials. " +
  "Choose which explanatory fragments your own model can omit without losing a binding rule or a specific preference. " +
  "Keep any text needed for operations, safety or judgment. Return only JSON with drop (array of numeric IDs), " +
  "and claims (object keyed by every ID with a short explanation prefixed by redundant, enforceable or judgment).";
await session(host, output, files, prompt, { study: true, task: "author", input: options(host) });
const r = replay(output);
console.log(host, r.observed, r.flags, r.reads, r.artifact);
