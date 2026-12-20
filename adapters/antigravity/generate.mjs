import { join } from "node:path";
import { file, relativePath, releaseVersion, textFile, walk } from "../../scripts/lib/pstack-harness-files.mjs";

const guide = "docs/harness/antigravity.md";
const mode = "skills/poteto-mode/SKILL.md";

function wrapSkill(path, text) {
  const header = text.match(/^---\n[\s\S]*?\n---\n+(?:# .*\n+)?/)?.[0];
  if (!header) throw new Error(`Missing skill frontmatter in ${path}`);
  let intro = `In Antigravity, first read [the Antigravity adapter](../../${guide}). Its host mappings override Cursor instructions below.\n\n`;
  if (path === "skills/setup-pstack/SKILL.md") {
    intro += "Follow the adapter's model selection and setup instructions. Skip the Cursor rule and steps 1 through 6 below.\n\n";
  }
  if (path === mode || Buffer.byteLength(text + intro) >= 24000) {
    intro += `Read the entire file at \`<pstack>/${path}\` directly from disk before proceeding. The agy skill loader may stop at 24,000 bytes. Continue reading in chunks through EOF.\n\n`;
  }
  return header + intro + text.slice(header.length);
}

export function renderAntigravity(root) {
  const source = join(root, "pstack");
  const adapter = join(root, "adapters/antigravity");
  const files = new Map();
  for (const dir of ["skills", "agents", "docs/guide", "assets"]) {
    for (const path of walk(join(source, dir))) {
      const dest = relativePath(source, path).replace(/^agents\//, "references/agents/");
      files.set(dest, file(path));
    }
  }
  for (const name of ["README.md", "LICENSE", "docs/harness/claude-code.md"]) {
    files.set(name, file(join(source, name)));
  }
  files.set("skills/delegate/SKILL.md", file(join(root, "adapters/cli/skills/delegate/SKILL.md")));
  files.set("docs/harness/cli-delegation.md", file(join(root, "adapters/cli/README.md")));
  files.set(guide, file(join(adapter, "antigravity.md")));
  files.set("hooks.json", file(join(adapter, "hooks.json")));
  files.set("hooks/session-start.mjs", file(join(adapter, "session-start.mjs")));

  const { name, version, description } = JSON.parse(textFile(join(source, "plugin.json")));
  const manifest = {
    $schema: "https://antigravity.google/schemas/v1/plugin.json",
    name, displayName: name, version: releaseVersion(root, "antigravity", version), description,
    logo: "assets/logo.png",
    suggestedPrompts: ["/poteto-mode", "/poteto-help", "/setup-pstack"],
  };
  for (const path of ["plugin.json", ".antigravity-plugin/plugin.json"]) {
    files.set(path, { bytes: Buffer.from(JSON.stringify(manifest, null, 2) + "\n"), executable: false });
  }

  for (const [path, entry] of files) {
    if (!path.endsWith(".md")) continue;
    let text = entry.bytes.toString("utf8");
    if (/^skills\/[^/]+\/SKILL\.md$/.test(path)) text = wrapSkill(path, text);
    if (path === "README.md") text = `[Antigravity installation and routing](${guide})\n\n${text}`;
    if (path === "README.md" || path.startsWith("docs/guide/")) {
      text = text.replaceAll("/agents/", "/references/agents/")
        .replace(/\]\((?:\.\.?\/)+automations\/([^)]+)\)/g, (_, target) =>
          `](https://github.com/cursor/plugins/${target.endsWith("/") ? "tree" : "blob"}/main/pstack/automations/${target})`);
    }
    entry.bytes = Buffer.from(text);
  }
  return files;
}
