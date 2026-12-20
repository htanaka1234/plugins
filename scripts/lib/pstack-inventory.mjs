export function inventoryFile(path) {
  if (path.includes("/scripts/")) {
    return /\.(?:mjs|[cm]?js|[cm]?ts|py|ps1|cmd|bat|sh|lean|java|tla)$/.test(path) || !path.split("/").at(-1).includes(".");
  }
  return path.endsWith("/SKILL.md") || path.includes("/playbooks/") || path.startsWith("pstack/agents/")
    || path.startsWith("adapters/codex/runtime/") || path === "pstack/automations/benny/README.md";
}
