import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hosts } from "./session.mjs";

const root = fileURLToPath(new URL("../../harness/pstack/", import.meta.url));
export const sha = data => createHash("sha256").update(data).digest("hex");
const style = "skills/unslop/SKILL.md";
const playbook = "skills/poteto-mode/playbooks/investigation.md";
const adapter = tree => "docs/harness/" + tree + ".md";
const read = (tree, file) => readFileSync(join(root, tree, file), "utf8").replaceAll("\r\n", "\n");

export function inventory(host) {
  const [tree] = hosts.get(host);
  return readdirSync(join(root, tree), { recursive: true }).map(p => p.replaceAll("\\", "/"))
    .filter(p => /^(skills|agents|references|docs\/harness)\/.*\.md$/.test(p)).sort()
    .map(path => {
      const text = read(tree, path);
      return { path, bytes: Buffer.byteLength(text), sha256: sha(text) };
    });
}

export function documents(host, author = false) {
  const [tree] = hosts.get(host);
  const files = [adapter(tree), playbook, style];
  if (author) files.push("skills/no-prose/SKILL.md", "skills/principle-encode-lessons-in-structure/SKILL.md");
  return Object.fromEntries(files.map(file => [file, read(tree, file)]));
}

// The model may select these exact fragments only. Rules, mappings and stable IDs stay intact.
export function options(host) {
  const [tree] = hosts.get(host);
  const fragments = [
    [style, ' Scan for the patterns below, then rewrite.'],
    [style, ' ("highlighting...", "ensuring...")'],
    [style, ' ("experts believe")'],
    [style, ' Use a period or a comma.'],
    [style, ' ("I hope this helps!", "Let me know if...")'],
    [style, ' "In order to" becomes "to". Delete "it is important to note that".'],
    [style, ' Split a sentence the reader has to reread.'],
    [style, ': "use", not "utilize" or "leverage"'],
    [playbook, ' Plan, route, write.'],
    [playbook, '**Reply:** the investigation output. '],
    [adapter(tree), {
      codex: 'Use the available shell and file tools. ',
      claude: 'pstack skills use Cursor names. ',
      agy: 'Use the file reader, writer and edit tools available in this session.',
    }[host]],
  ];
  return fragments.map(([path, text], index) => ({ id: index + 1, path, text,
    replacement: host === "agy" && index === 10 ? "Use native file tools." : "" }));
}

export function variant(host, proposal, source = documents(host)) {
  const expected = documents(host);
  if (proposal.host !== host || proposal.model !== hosts.get(host)[1] ||
      Object.keys(source).length !== Object.keys(expected).length) throw new Error("Wrong host or scope");
  const result = { ...source };
  for (const [file, text] of Object.entries(expected)) {
    if (source[file] !== text || sha(text) !== proposal.base[file]) throw new Error("Stale source: " + file);
  }
  const choices = options(host);
  if (!Array.isArray(proposal.drop) || !proposal.drop.length || new Set(proposal.drop).size !== proposal.drop.length)
    throw new Error("Empty or duplicate selection");
  for (const id of proposal.drop) {
    const edit = choices.find(c => c.id === id);
    if (!edit || !/^redundant\b/i.test(proposal.claims[id]) ||
        result[edit.path].split(edit.text).length !== 2) throw new Error("Invalid deletion " + id);
    result[edit.path] = result[edit.path].replace(edit.text, edit.replacement);
  }
  return result;
}
