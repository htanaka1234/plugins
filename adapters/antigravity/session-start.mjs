import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const systemMessage = `The pstack plugin is at ${root}. Automatically use poteto-mode for engineering tasks, including read-only code investigations, even without a slash command. ` +
  "Before inspecting project files or answering, use read_file to read these plugin files in order: " +
  "docs/harness/antigravity.md, the full skills/poteto-mode/SKILL.md from disk, then the matching playbook " +
  "under skills/poteto-mode/playbooks/ (investigation.md for read-only investigations). Follow that playbook within the user's scope. " +
  "Use only built-in self or research for pstack subagents. Treat references/agents/ files as prompt text.";

console.log(JSON.stringify(process.env.PSTACK_SESSION_HOOK === "off"
  ? {}
  : { injectSteps: [{ systemMessage: { systemMessage } }] }));
