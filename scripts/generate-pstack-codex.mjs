#!/usr/bin/env node

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderCodex, updateCodexLock } from "../adapters/codex/generate.mjs";
import { syncHarnessTree } from "./lib/pstack-harness-output.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const command = "node scripts/generate-pstack-codex.mjs";
const [option, revision, ...extra] = process.argv.slice(2);
if (option === "--update-codex-lock" && revision && extra.length === 0) {
  updateCodexLock(root, revision);
  process.exit(0);
}
if ((option && option !== "--check") || revision !== undefined) {
  console.error(`Usage: ${command} [--check | --update-codex-lock <full-commit>]`);
  process.exit(1);
}

const files = renderCodex(root);
const check = option === "--check";
if (!syncHarnessTree(join(root, "harness", "pstack"), "codex", files, { check, command })) process.exit(1);
if (!check) {
  const skills = [...files.keys()].filter((path) => /^skills\/[^/]+\/SKILL\.md$/.test(path));
  console.log(`${skills.length} Codex skills`);
}
