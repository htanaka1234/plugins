import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const plugin = fileURLToPath(new URL("../../harness/pstack/claude-code/", import.meta.url));

test("Claude Code loads pstack and delegates a read", { skip: process.env.PSTACK_CLAUDE_LIVE !== "1" }, t => {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), "pstack-claude-live-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const token = randomUUID();
  writeFileSync(join(cwd, "report.txt"), token);
  const cli = spawnSync("claude", [
    "--plugin-dir", plugin, "--setting-sources", "project", "--no-session-persistence", "--strict-mcp-config",
    "--output-format", "stream-json", "--verbose", "--tools", "Agent,Read", "--allowedTools", "Agent,Read",
    "--permission-mode", "dontAsk", "-p",
    "Call Agent once with subagent_type general-purpose to read report.txt in this directory using Read. " +
    "The child must return the file contents. Do not read it yourself. Return only the code the child reports.",
  ], { cwd, encoding: "utf8", timeout: 270_000, maxBuffer: 16 * 1024 * 1024 });
  if (cli.error) throw cli.error;
  assert.equal(cli.status, 0, "Claude Code exited unsuccessfully");
  const events = cli.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const init = events.find(e => e.type === "system" && e.subtype === "init");
  assert.ok(init?.plugins?.some(p => p.name === "pstack" && realpathSync(p.path) === realpathSync(plugin)),
    "The candidate pstack plugin did not load");
  assert.ok(init.agents?.includes("pstack:poteto-agent"), "Missing pstack agent");
  const calls = events.filter(e => e.type === "assistant" && !e.parent_tool_use_id)
    .flatMap(e => e.message.content.filter(c => c.type === "tool_use"));
  assert.deepEqual(calls.map(c => c.name), ["Agent"]);
  assert.ok(events.some(e => e.type === "user" && e.message.content.some(c =>
    c.type === "tool_result" && c.tool_use_id === calls[0].id && !c.is_error && JSON.stringify(c.content).includes(token))),
    "The child did not return the code");
  const result = events.at(-1);
  assert.equal(result.type, "result");
  assert.equal(result.is_error, false);
  assert.equal(result.result.trim(), token);
});
