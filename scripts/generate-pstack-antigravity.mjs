#!/usr/bin/env node

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderAntigravity } from "../adapters/antigravity/generate.mjs";
import { syncHarnessTree } from "./lib/pstack-harness-output.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const command = "node scripts/generate-pstack-antigravity.mjs";
const [, , option, ...extra] = process.argv;
if ((option !== undefined && option !== "--check") || extra.length) {
  console.error(`Usage: ${command} [--check]`);
  process.exit(1);
}

const files = renderAntigravity(root);
const options = { check: option === "--check", command, absentDirs: ["agents"] };
if (!syncHarnessTree(join(root, "harness/pstack"), "antigravity", files, options)) process.exitCode = 1;
