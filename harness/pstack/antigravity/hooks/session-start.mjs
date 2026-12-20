import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const systemMessage = `The pstack plugin is at ${root}. For pstack workflows, read docs/harness/antigravity.md there first. ` +
  "Read the full skills/poteto-mode/SKILL.md from disk before routing work, even if the skill loader supplied an excerpt. " +
  "Use only built-in self or research for pstack subagents. Treat references/agents/ files as prompt text.";

console.log(JSON.stringify(process.env.PSTACK_SESSION_HOOK === "off"
  ? {}
  : { injectSteps: [{ systemMessage: { systemMessage } }] }));
