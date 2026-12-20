import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const menu = {
  "boundary-discipline": "validate external inputs",
  "make-operations-idempotent": "retries and duplicate effects",
  "model-the-domain": "states and transitions",
  "sequence-verifiable-units": "order migration steps",
  "separate-before-serializing-shared-state": "overlapping writers",
  "prove-it-works": "check the integrated result",
};

export function selection(host, root = "") {
  if (!["codex", "claude-code", "antigravity"].includes(host)) throw Error("Unknown host");
  const path = p => root ? join(root, p).replaceAll("\\", "/") : p;
  const adapter = path("docs/harness/" + host + ".md");
  const options = Object.keys(menu).map(key => path("skills/principle-" + key + "/SKILL.md"));
  const prompt = "Read the host adapter " + JSON.stringify(adapter) +
    ". Choose the single most relevant principle for this task, or skip if none fits. Read only that SKILL.md before solving. " +
    "Use " + JSON.stringify(path("skills/principle-KEY/SKILL.md")) + " with KEY from " + JSON.stringify(menu) + ".";
  return { adapter, options, prompt };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const launch = process.argv[2] === "--run";
  const [host, task, bundle = join(homedir(), ".pstack-cli", "current"), extra] = process.argv.slice(launch ? 3 : 2);
  if (!task?.trim() || extra !== undefined) throw Error("Usage: node select.mjs [--run] HOST TASK [trusted bundle root]");
  const route = selection(host, resolve(bundle, "harness/pstack", host));
  for (const file of [route.adapter, ...route.options]) if (!existsSync(file)) throw Error("Missing " + file);
  const prompt = route.prompt + "\n" + task;
  if (!launch) console.log(prompt);
  else {
    const args = host === "antigravity" ? ["--prompt-interactive", prompt] : [prompt];
    const result = spawnSync(process.execPath, [resolve(bundle, "install.mjs"), "--run", host, "--", ...args],
      { stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
}
