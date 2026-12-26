import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { file, relativePath, releaseVersion, textFile, walk } from "../../scripts/lib/pstack-harness-files.mjs";
import { cursorTerms } from "../../scripts/lib/pstack-harness-terms.mjs";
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
const MAX_SKILL_PROMPT_BYTES = 8_000;
const skillReferences = new Map([
  ["skills/poteto-help/SKILL.md", [
    ["Pick a skill", "Playbooks and principles", "skill-catalog.md", "Read the [skill catalog](references/skill-catalog.md) to route a request to the right skill."],
    ["Playbooks and principles", "Reply", "workflows.md", "Read [Playbooks, principles, and troubleshooting](references/workflows.md) for task routing, run problems, or customizing pstack."],
  ]],
  ["skills/poteto-mode/SKILL.md", [
    ["Principles", "Autonomy", "principles.md", "Read the [principles](references/principles.md) to select the leaf skills that apply to your task."],
  ]],
  ["skills/statechart/SKILL.md", [
    ["TLA+ workflow", "Lean 4 workflow", "tla-workflow.md", "Read the [TLA+ workflow](references/tla-workflow.md) before writing the spec, drawing the chart, or interpreting the TLC report."],
    ["Lean 4 workflow", "Show the chart", "lean-workflow.md", "Read the [Lean 4 workflow](references/lean-workflow.md) before auditing a theorem, choosing a view, or interpreting the result."],
  ]],
]);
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

function relativeLink(output, target, href) {
  const path = posix.relative(posix.dirname(output), target) || ".";
  const fragment = href.slice(href.search(/[#?]|$/));
  return `](${encodeURI(path)}${fragment})`;
}

function fixLinks(root, original, output, text, destinations, commit) {
  return text.replace(LINK, (link, href) => {
    const target = resolveLink(original, href);
    if (!target || !existsSync(join(root, target))) return link;
    const local = destinations.get(target);
    if (local) return relativeLink(output, local, href);
    const fragment = href.slice(href.search(/[#?]|$/));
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

function extractSkillReferences(path, text, files) {
  for (const [start, end, filename, summary] of skillReferences.get(path) ?? []) {
    const heading = `\n## ${start}\n`;
    const nextHeading = `\n## ${end}\n`;
    const startAt = text.indexOf(heading);
    const endAt = text.indexOf(nextHeading, startAt + heading.length);
    if (startAt < 0 || endAt < 0 || text.lastIndexOf(heading) !== startAt || text.lastIndexOf(nextHeading) !== endAt) {
      throw new Error(`Expected one Codex section from "${start}" to "${end}" in ${path}.`);
    }
    const reference = posix.join(posix.dirname(path), "references", filename);
    if (files.has(reference)) throw new Error(`Duplicate Codex output: ${reference}`);
    const section = text.slice(startAt + heading.length, endAt).trim();
    const rebased = section.replace(LINK, (link, href) => {
      const target = resolveLink(path, href);
      return target ? relativeLink(reference, target, href) : link;
    });
    files.set(reference, { bytes: Buffer.from(`# ${start}\n\n${rebased}\n`), executable: false });
    text = `${text.slice(0, startAt)}${heading}\n${summary}\n${text.slice(endAt)}`;
  }
  return text;
}

function runtimeCopies(root) {
  const matrix = `${ADAPTER}/docs/capability-matrix.json`;
  const { groups } = JSON.parse(textFile(join(root, matrix)));
  const remaining = new Set(walk(join(root, ADAPTER, "runtime")).map(path => relativePath(root, path)));
  const copies = {};
  for (const group of groups) {
    if (group.kind !== "runtime") continue;
    for (const source of group.paths) {
      if (!remaining.delete(source)) {
        throw new Error(`Remove the missing or duplicate runtime path ${source} from ${matrix}.`);
      }
      copies[source] = source.slice(ADAPTER.length + 1);
    }
  }
  if (remaining.size) {
    throw new Error(`Classify each new runtime file in a runtime group in ${matrix}:\n${[...remaining].join("\n")}`);
  }
  return copies;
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
    ...runtimeCopies(root),
    [`${ADAPTER}/skills`]: "skills",
    [`${ADAPTER}/dependencies.json`]: "dependencies.json",
    [LOCK]: "upstream.lock.json",
    "cursor-team-kit/LICENSE": "licenses/cursor-team-kit.txt",
  };
  for (const [name, source] of Object.entries(dependencies(root).bundledSkills)) copies[source] = `skills/${name}`;
  for (const [source, output] of Object.entries(copies)) addCopy(root, files, destinations, source, output);
  files.delete("skills/poteto-mode/scripts/worktree-audit.sh");
  checkCodexWorkflowSources(files);

  const manifest = JSON.parse(textFile(join(root, "pstack/plugin.json")));
  // Codex releases are versioned independently of the pinned upstream sources.
  manifest.version = releaseVersion(root, "codex", manifest.version);
  manifest.homepage = `${GITHUB}/tree/${lock.commit}/pstack`;
  manifest.description = "Pstack workflows for Codex with optional Claude Code, Antigravity, and Gemini Web delegation.";
  files.set("plugin.json", { bytes: Buffer.from(JSON_TEXT(manifest)), executable: false });

  const skillNames = [...files.keys()].map((path) => path.match(SKILL)?.[1]).filter(Boolean);
  const command = new RegExp(`(?<![\\w./-])(?:/|\\$)(${skillNames.join("|")})(?![\\w/-]|\\.[\\w./-])`, "g");
  const upstreamLink = /https:\/\/github\.com\/cursor\/plugins\/(blob|tree)\/main\//g;
  const guide = files.get(GUIDE).bytes.toString("utf8");
  for (const [path, entry] of files) {
    if (!path.endsWith(".md") || !entry.original) continue;
    const adapterSource = entry.original.startsWith(`${ADAPTER}/`);
    if (adapterSource && !entry.original.startsWith(`${ADAPTER}/skills/`)) continue;
    const raw = entry.bytes.toString("utf8");
    if (path.startsWith("skills/")) {
      for (const { key, pinnedModel } of cursorTerms(raw)) {
        if (adapterSource && pinnedModel) {
          throw new Error(`Use a configured model in ${entry.original}. Found a pinned ${key} model ID.`);
        }
        if (!guide.includes(key)) throw new Error(`Codex adapter has no row for ${key}, used by ${entry.original}`);
      }
    }
    const source = fixLinks(root, entry.original, path, raw, destinations, lock.commit);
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
    text = extractSkillReferences(path, text, files);
    entry.bytes = Buffer.from(text.replace(/\n{2,}$/, "\n"));
  }
  const oversized = [...files].flatMap(([path, { bytes }]) => SKILL.test(path) && bytes.length > MAX_SKILL_PROMPT_BYTES
    ? [`${path} (${bytes.length} bytes)`] : []);
  if (oversized.length) {
    throw new Error(`Codex SKILL.md files exceed the ${MAX_SKILL_PROMPT_BYTES}-byte limit:\n${oversized.join("\n")}`);
  }
  checkCodexLinks(files);
  return files;
}
