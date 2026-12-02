import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderCodex } from "../generate.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));

test("generated poteto-help preserves the activation key and single front matter and heading", () => {
  const help = renderCodex(root).get("skills/poteto-help/SKILL.md").bytes.toString("utf8");
  assert.ok(help.includes("In the CLI, type `$` and select the skill from pstack"), "The activation key should render literally");
  assert.match(help, /^---\nname: poteto-help\n[\s\S]*?\n---\n\n# Poteto help\n/);
  assert.equal([...help.matchAll(/^name: poteto-help$/gm)].length, 1);
  assert.equal([...help.matchAll(/^# Poteto help$/gm)].length, 1);
});
