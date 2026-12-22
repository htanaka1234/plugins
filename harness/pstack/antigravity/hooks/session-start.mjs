import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const systemMessage = `The pstack plugin is at ${root}. Automatically use poteto-mode for engineering tasks, including read-only code investigations, even without a slash command. ` +
  "Before inspecting project files or answering, use read_file to read these plugin files in order: " +
  "docs/harness/antigravity.md, the full skills/poteto-mode/SKILL.md from disk, then the matching playbook " +
  "under skills/poteto-mode/playbooks/ (investigation.md for read-only investigations). Follow that playbook within the user's scope. " +
  "Use only built-in self or research for pstack subagents. Treat references/agents/ files as prompt text.";

const preference = new URL("../../.pstack-session-hook.json", import.meta.url);
const override = process.env.PSTACK_SESSION_HOOK;
const disabled = override === "off" || (override !== "on" && existsSync(preference) &&
  JSON.parse(readFileSync(preference, "utf8")) !== "auto");
console.log(JSON.stringify(disabled
  ? {}
  : { injectSteps: [{ systemMessage: { systemMessage } }] }));
