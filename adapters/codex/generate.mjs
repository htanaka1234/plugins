import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { file, relativePath, textFile, walk } from "../../scripts/lib/pstack-harness-files.mjs";
import { checkCodexWorkflowSources, codexWorkflow } from "./workflow-overrides.mjs";

const ADAPTER = "adapters/codex";
const LOCK = `${ADAPTER}/upstream.lock.json`;
const GUIDE = "docs/harness/codex.md";
export const CODEX_GUIDE_SOURCE = `${ADAPTER}/${GUIDE}`;
const GITHUB = "https://github.com/cursor/plugins";
const RAW_GITHUB = "https://raw.githubusercontent.com/cursor/plugins";
const REPOSITORY = `${GITHUB}.git`;
const FRONTMATTER = /^---\n([\s\S]+?)\n---\n/;
const LINK = /\]\(([^)\s]+)\)/g;
const SKILL = /^skills\/([a-z0-9-]+)\/SKILL\.md$/;
const JSON_TEXT = (data) => `${JSON.stringify(data, null, 2)}\n`;

function dependencies(root) {
  return JSON.parse(textFile(join(root, ADAPTER, "dependencies.json")));
}

function sourcePaths(root) {
  return {
    pstack: ["pstack/plugin.json", "pstack/LICENSE", "pstack/README.md", "pstack/assets/logo.png", "pstack/skills", "pstack/agents", "pstack/docs/guide"],
    "cursor-team-kit": ["cursor-team-kit/.cursor-plugin/plugin.json", "cursor-team-kit/LICENSE", ...Object.values(dependencies(root).bundledSkills)],
  };
}

function sourceDigest(root, source) {
  const absolute = join(root, source);
  const paths = statSync(absolute).isDirectory() ? walk(absolute) : [absolute];
  const entries = paths.map((path) => [relativePath(root, path), createHash("sha256").update(file(path).bytes).digest("hex")]);
  entries.sort(([left], [right]) => left < right ? -1 : Number(left > right));
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

function upstreamLock(root, commit) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Use a full 40-character upstream commit SHA.");
  const packages = {};
  for (const [name, paths] of Object.entries(sourcePaths(root))) {
    const manifest = JSON.parse(textFile(join(root, paths[0])));
    packages[name] = {
      version: manifest.version,
      license: manifest.license,
      licensePath: paths[1],
      inputs: Object.fromEntries(paths.map((path) => [path, sourceDigest(root, path)])),
    };
  }
  return { repository: REPOSITORY, commit, digest: "sha256-path-content-v1", packages };
}

export function updateCodexLock(root, commit) {
  const lock = upstreamLock(root, commit);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  if (git("cat-file", "-t", commit).trim() !== "commit") throw new Error(`${commit} is not a Git commit.`);
  const paths = Object.values(sourcePaths(root)).flat();
  if (git("diff", "--name-only", commit, "--", ...paths).trim() || git("ls-files", "--others", "--exclude-standard", "--", ...paths).trim()) {
    throw new Error("Locked inputs must match the requested upstream commit. Commit or remove unrelated work separately.");
  }
  writeFileSync(join(root, LOCK), JSON_TEXT(lock));
  console.log(`Updated ${LOCK} to ${commit}.`);
}

function resolveLink(path, href) {
  const target = href.replace(/[#?].*/, "");
  if (!target || /^(?:\/|[a-z][a-z0-9+.-]*:)/i.test(target)) return undefined;
  return posix.join(posix.dirname(path), decodeURI(target)).replace(/\/$/, "");
}

function fixLinks(root, original, output, text, destinations, commit) {
  return text.replace(LINK, (link, href) => {
    const target = resolveLink(original, href);
    if (!target || !existsSync(join(root, target))) return link;
    const local = destinations.get(target);
    const fragment = href.slice(href.search(/[#?]|$/));
    if (local) {
      const path = posix.relative(posix.dirname(output), local) || ".";
      return `](${encodeURI(path)}${fragment})`;
    }
    const kind = statSync(join(root, target)).isDirectory() ? "tree" : "blob";
    return `](${GITHUB}/${kind}/${commit}/${encodeURI(target)}${fragment})`;
  });
}

function addCopy(root, files, destinations, source, output) {
  const absolute = join(root, source);
  const inputs = statSync(absolute).isDirectory() ? walk(absolute) : [absolute];
  for (const input of inputs) {
    const original = relativePath(root, input);
    const destination = `${output}${original.slice(source.length)}`;
    if (files.has(destination)) throw new Error(`Duplicate Codex output: ${destination}`);
    files.set(destination, { ...file(input), original });
    let [from, to] = [original, destination];
    while (from !== "." && to !== "." && !destinations.has(from)) {
      destinations.set(from, to);
      [from, to] = [posix.dirname(from), posix.dirname(to)];
    }
  }
}

function replaceMetadata(path, text, files) {
  if (!SKILL.test(path) && !path.startsWith("agents/")) return text;
  if (!FRONTMATTER.test(text)) throw new Error(`Missing frontmatter in ${path}`);
  return text.replace(FRONTMATTER, (_, yaml) => {
    const skill = path.match(SKILL)?.[1];
    if (skill && yaml.match(/^name:\s*(.+)$/m)?.[1].trim().replace(/^(["'])(.*)\1$/, "$2") !== skill) {
      throw new Error(`Frontmatter name does not match the directory in ${path}`);
    }
    if (skill && /^disable-model-invocation:\s*true\s*$/m.test(yaml)) {
      const policy = `skills/${skill}/agents/openai.yaml`;
      if (files.has(policy)) throw new Error(`Merge the Codex invocation policy into ${policy}`);
      files.set(policy, { bytes: Buffer.from("policy:\n  allow_implicit_invocation: false\n"), executable: false });
    }
    const keys = /^(?:disable-model-invocation|icon|color|paths|model|is_background):/;
    return `---\n${yaml.split("\n").filter((line) => !keys.test(line)).join("\n")}\n---\n`;
  });
}

function checkCodexLinks(files) {
  const known = new Set();
  for (const path of files.keys()) {
    for (let part = path; part !== "."; part = posix.dirname(part)) known.add(part);
  }
  const broken = [];
  for (const [path, entry] of files) {
    if (!path.endsWith(".md")) continue;
    for (const [, href] of entry.bytes.toString("utf8").matchAll(LINK)) {
      const target = resolveLink(path, href);
      if (target && !known.has(target)) broken.push(`${path} → ${href}`);
    }
  }
  if (broken.length) throw new Error(`Unresolved Codex package links:\n${broken.join("\n")}`);
}

export function renderCodex(root) {
  const lockText = textFile(join(root, LOCK));
  const lock = JSON.parse(lockText);
  if (JSON_TEXT(upstreamLock(root, lock.commit)) !== lockText) {
    throw new Error(`Codex upstream inputs differ from ${LOCK}. Review upstream changes before updating the lock.`);
  }

  const files = new Map();
  const destinations = new Map();
  const copies = {
    "pstack/skills": "skills",
    "pstack/agents": "agents",
    "pstack/docs/guide": "docs/guide",
    [CODEX_GUIDE_SOURCE]: GUIDE,
    "pstack/LICENSE": "LICENSE",
    "pstack/assets/logo.png": "assets/logo.png",
    "pstack/README.md": "upstream-readme.md",
    [`${ADAPTER}/README.md`]: "README.md",
    [`${ADAPTER}/examples`]: "examples",
    [`${ADAPTER}/runtime`]: "runtime",
    [`${ADAPTER}/dependencies.json`]: "dependencies.json",
    [LOCK]: "upstream.lock.json",
    "cursor-team-kit/LICENSE": "licenses/cursor-team-kit.txt",
  };
  for (const [name, source] of Object.entries(dependencies(root).bundledSkills)) copies[source] = `skills/${name}`;
  for (const [source, output] of Object.entries(copies)) addCopy(root, files, destinations, source, output);
  checkCodexWorkflowSources(files);

  const manifest = JSON.parse(textFile(join(root, "pstack/plugin.json")));
  manifest.homepage = `${GITHUB}/tree/${lock.commit}/pstack`;
  files.set("plugin.json", { bytes: Buffer.from(JSON_TEXT(manifest)), executable: false });

  const skillNames = [...files.keys()].map((path) => path.match(SKILL)?.[1]).filter(Boolean);
  const command = new RegExp(`(?<![\\w./-])(?:/|\\$)(${skillNames.join("|")})(?![\\w./-])`, "g");
  const upstreamLink = /https:\/\/github\.com\/cursor\/plugins\/(blob|tree)\/main\//g;
  for (const [path, entry] of files) {
    if (!path.endsWith(".md") || !entry.original || entry.original.startsWith(`${ADAPTER}/`)) continue;
    const source = fixLinks(root, entry.original, path, entry.bytes.toString("utf8"), destinations, lock.commit);
    let text = codexWorkflow(path, replaceMetadata(path, source, files))
      .replace(command, (_, name) => `$${manifest.name}:${name}`)
      .replaceAll(".cursor/skills/", ".agents/skills/")
      .replace(upstreamLink, (_, kind) => `${GITHUB}/${kind}/${lock.commit}/`)
      .replaceAll(`${RAW_GITHUB}/main/`, `${RAW_GITHUB}/${lock.commit}/`);
    if (path.startsWith("skills/") || path.startsWith("agents/")) {
      for (const [, name] of text.matchAll(/the \*\*([a-z0-9-]+)\*\* skill/g)) {
        if (!skillNames.includes(name) && name !== "create-skill") throw new Error(`Unknown skill ${name} in ${path}`);
      }
    }
    if (path === "upstream-readme.md") text = text.replace(/(?<=\S) (?=\n)/g, "");
    entry.bytes = Buffer.from(text.replace(/\n{2,}$/, "\n"));
  }
  checkCodexLinks(files);
  return files;
}
