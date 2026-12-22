import { run } from "node:test";
import { fileURLToPath } from "node:url";

const hosts = {
  claude: ["Claude Code loads pstack and delegates a read", "test/claude-integration.mjs"],
  agy: ["poteto-mode collects independent self and research results", "../adapters/antigravity/tests/agy-integration.mjs"],
};
const [host, ...extra] = process.argv.slice(2);
if (extra.length || (host !== undefined && !Object.hasOwn(hosts, host))) {
  throw new Error("Usage: node scripts/pstack-live.mjs [claude|agy]");
}
const cases = new Map(host ? [hosts[host]] : Object.values(hosts));
process.env.PSTACK_AGY_LIVE = process.env.PSTACK_CLAUDE_LIVE = "1";
const tests = run({
  files: [...cases.values()].map(path => fileURLToPath(new URL(path, import.meta.url))),
  testNamePatterns: [...cases.keys()].map(name => new RegExp("^" + name + "$")),
  concurrency: 1,
});
for await (const { type, data } of tests) {
  if (type === "test:fail") {
    console.error(data.name, data.details.error);
    process.exitCode = 1;
  }
  if (type === "test:pass" && !data.skip && !data.todo && cases.delete(data.name)) console.log("PASS", data.name);
}
for (const name of cases.keys()) {
  console.error("NOT VERIFIED", name);
  process.exitCode = 1;
}
