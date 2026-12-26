#!/usr/bin/env node

import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { renderAntigravity } from "../adapters/antigravity/generate.mjs";
import { file, relativePath, releaseVersion, textFile, walk } from "./lib/pstack-harness-files.mjs";
import { syncHarnessTree } from "./lib/pstack-harness-output.mjs";
import { cursorTerms } from "./lib/pstack-harness-terms.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PSTACK = join(ROOT, "pstack");
const SKILLS = join(PSTACK, "skills");
const CLI_ADAPTER = join(ROOT, "adapters", "cli");
// Outside pstack/ so Cursor, which copies the whole plugin folder, does not install this tree too.
const OUT = join(ROOT, "harness", "pstack");
const CLAUDE_TREE = "claude-code";
const ADAPTER = "docs/harness/claude-code.md";
const GUIDE = "docs/guide";
const MANIFESTS = ["plugin.json", ".claude-plugin/plugin.json"];
const COMMAND = "node scripts/generate-pstack-harness-trees.mjs";
const GITHUB = "https://github.com/cursor/plugins";
const LINK = /\]\(([^)\s]+)\)/g;
const README = `# pstack harness tree

This folder is generated from \`pstack/\` and the adapter sources in \`adapters/\`. Do not edit it by hand.

Cursor uses \`pstack/\` directly. Claude Code installs \`${CLAUDE_TREE}/\` and Codex installs \`codex/\`. Each tree contains the skills and runtime files for its host. See the [Codex package README](codex/README.md) for install and compatibility details. The [CLI delegation guide](claude-code/docs/harness/cli-delegation.md) covers Claude Code and Antigravity CLI.

Antigravity installs [antigravity/](antigravity/docs/harness/antigravity.md) for the full skill set and session routing.

From the repository root, run \`${COMMAND}\` for Claude Code and Antigravity together. Run \`node scripts/generate-pstack-codex.mjs\` for Codex. Add \`--check\` to detect drift without writing files. Commit the generated changes.
`;
const ROUTE_KEY = "Run another pstack skill";
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const skills = readdirSync(SKILLS).filter((name) => existsSync(join(SKILLS, name, "SKILL.md")));

function classify(skill) {
  const dir = join(SKILLS, skill);
  const others = skills.filter((name) => name !== skill).join("|");
  const route = new RegExp(`the \\*\\*(?<bold>${others})\\*\\* skill|\`/(?<command>${others})\``, "g");
  const linksToSkill = (line, name) => line.includes(`(../${name}/`);
  const namesBareSkill = (line) =>
    [...line.matchAll(route)].some(({ groups }) => !linksToSkill(line, groups.bold ?? groups.command));
  const usesCursorNames = new Set();
  for (const path of walk(dir).filter((path) => path.endsWith(".md"))) {
    const text = textFile(path);
    for (const { key } of cursorTerms(text)) usesCursorNames.add(key);
    if (text.split("\n").some(namesBareSkill)) usesCursorNames.add(ROUTE_KEY);
  }
  const text = textFile(join(dir, "SKILL.md"));
  const wrap = usesCursorNames.size > 0 && /^# /m.test(text);
  return { usesCursorNames, wrap };
}

const classes = new Map(skills.map((skill) => [skill, classify(skill)]));
const problems = [];
const users = new Map();
for (const [skill, { usesCursorNames, wrap }] of classes) {
  if (usesCursorNames.size > 0 && !wrap) problems.push(`skills/${skill}/SKILL.md uses Cursor names but has no H1`);
  for (const key of usesCursorNames) users.set(key, [...(users.get(key) ?? []), skill]);
  // Cursor runs a skill by its folder name and Claude Code lists it by its frontmatter `name`, so the two must match. The Agent Skills spec limits both to SKILL_NAME.
  const frontmatter = textFile(join(SKILLS, skill, "SKILL.md")).match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  const name = frontmatter.match(/^name:(.*)$/m)?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
  if (name !== skill) problems.push(`skills/${skill}/SKILL.md has name ${JSON.stringify(name ?? "")}, not its folder name ${skill}`);
  if (!SKILL_NAME.test(skill) || skill.length > 64) problems.push(`skills/${skill} is not lowercase words joined by hyphens, at most 64 characters`);
}
const guide = textFile(join(PSTACK, ADAPTER));
for (const [key, using] of users) {
  if (!guide.includes(key)) problems.push(`Claude Code adapter has no row for ${key}, used by ${using.join(", ")}`);
}
for (const problem of problems) console.log(`FAIL ${problem}`);
if (problems.length > 0) process.exit(1);

function relativeTarget(from, href) {
  const target = href.replace(/[#?].*/, "");
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return undefined;
  return posix.join(posix.dirname(from), target).replace(/\/$/, "");
}

function upstreamTarget(from, href) {
  const path = relativeTarget(from, href);
  return path && existsSync(join(PSTACK, path)) ? path : undefined;
}

function has(files, path) {
  return files.has(path) || [...files.keys()].some((key) => key.startsWith(`${path}/`));
}

function renderClaudeCode() {
  // Skills read the adapter, the guide, and the README at runtime, so Claude Code never fetches them.
  const copies = [
    ...walk(SKILLS),
    ...walk(join(PSTACK, "agents")),
    ...walk(join(PSTACK, GUIDE)),
    join(PSTACK, ADAPTER),
    join(PSTACK, "README.md"),
  ];
  const files = new Map(copies.map((path) => [relativePath(PSTACK, path), file(path)]));
  const line =
    `In Claude Code, read [the Claude Code adapter](../../${ADAPTER}) once per session before you follow this skill. ` +
    "It maps the Cursor names in pstack skills to Claude Code.";
  for (const [skill, { wrap }] of classes) {
    const path = `skills/${skill}/SKILL.md`;
    const text = files.get(path).bytes.toString("utf8");
    if (wrap) files.get(path).bytes = Buffer.from(text.replace(/^(# .*)\n+/m, `$1\n\n${line}\n\n`));
  }
  files.set("skills/delegate/SKILL.md", file(join(CLI_ADAPTER, "skills", "delegate", "SKILL.md")));
  files.set("LICENSE", file(join(PSTACK, "LICENSE")));
  const descriptor = file(join(PSTACK, "plugin.json"));
  const plugin = JSON.parse(descriptor.bytes);
  const version = releaseVersion(ROOT, "claude-code", plugin.version);
  if (version !== plugin.version) descriptor.bytes = Buffer.from(JSON.stringify({ ...plugin, version }, null, 2) + "\n");
  for (const manifest of MANIFESTS) files.set(manifest, descriptor);
  for (const [path, entry] of files) {
    if (!path.endsWith(".md")) continue;
    const text = entry.bytes.toString("utf8").replace(LINK, (link, href) => {
      const target = upstreamTarget(path, href);
      if (!target || target.split("/")[0] === ".." || has(files, target)) return link;
      const kind = statSync(join(PSTACK, target)).isDirectory() ? "tree" : "blob";
      return `](${GITHUB}/${kind}/main/pstack/${target}${href.slice(href.search(/[#?]|$/))})`;
    });
    entry.bytes = Buffer.from(text);
  }
  return files;
}

const files = renderClaudeCode();
const antigravity = renderAntigravity(ROOT);
const delegationGuide = "docs/harness/cli-delegation.md";
const guideEntry = file(join(CLI_ADAPTER, "README.md"));
for (const tree of [files, antigravity]) tree.set(delegationGuide, guideEntry);

// Claude Code installs only the tree, so a relative link that works from pstack/ has to work inside the tree too.
// Links to pstack files that the tree leaves out already point at GitHub, so a failure here is a link that leaves pstack/.
const dangling = [];
for (const [path, entry] of files) {
  if (!path.endsWith(".md")) continue;
  for (const [, href] of entry.bytes.toString("utf8").matchAll(LINK)) {
    // The shared guide lives outside pstack/ and is installed under a different directory.
    if (path === delegationGuide) {
      const target = relativeTarget(path, href);
      if (target && (!has(files, target) || !has(antigravity, target))) {
        dangling.push(`adapters/cli/README.md links to ${href}. Use an absolute URL or a path shipped in both harnesses.`);
      }
      continue;
    }
    const target = upstreamTarget(path, href);
    if (target && !has(files, target)) dangling.push(`harness/pstack/${CLAUDE_TREE}/${path} links to ${href}, which is not in the tree`);
  }
}
for (const link of dangling) console.log(`FAIL ${link}`);
if (dangling.length > 0) process.exit(1);

const [, , option, ...extra] = process.argv;
if ((option && option !== "--check") || extra.length) {
  console.error(`Usage: ${COMMAND} [--check]`);
  process.exit(1);
}

const options = { check: option === "--check", command: COMMAND };
const claudeOK = syncHarnessTree(OUT, CLAUDE_TREE, files, { ...options, readme: README });
const agyOK = syncHarnessTree(OUT, "antigravity", antigravity, { ...options, absentDirs: ["agents"] });
if (!claudeOK || !agyOK) process.exit(1);
if (!options.check) {
  const wrapped = [...classes.values()].filter(({ wrap }) => wrap).length;
  console.log(`${skills.length + 1} Claude Code skills (${wrapped} with the adapter line)`);
  console.log("Updated the Antigravity harness.");
}
