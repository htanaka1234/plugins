import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { codexTurnModel } from "../../adapters/codex/runtime/codex-session.mjs";

export const hosts = new Map([
  ["codex", ["codex", "gpt-6.3-astra"]],
  ["claude", ["claude-code", "claude-opus-5-5"]],
  ["agy", ["antigravity", "gemini-4-neon-high"]],
]);

export async function session(host, output, documents, prompt, details) {
  if (process.env.PSTACK_PILOT !== "1") throw new Error("Live runs require PSTACK_PILOT=1");
  const [, model] = hosts.get(host);
  const cli = process.platform === "win32" ? host + ".exe" : host;
  const cwd = mkdtempSync(join(tmpdir(), "dispatch-"));
  const env = { ...process.env, PSTACK_SESSION_HOOK: "off" };
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY",
    "GEMINI_API_KEY", "GOOGLE_API_KEY", "PSTACK_RUNTIME"]) delete env[key];
  const version = spawnSync(cli, ["--version"], { cwd, env, encoding: "utf8", timeout: 15000 });
  if (version.status !== 0) throw new Error("Cannot identify " + host);
  mkdirSync(output, { mode: 0o700 });
  const save = (file, data) => writeFileSync(join(output, file), data, { mode: 0o600 });
  const files = Object.keys(documents);
  const digest = createHash("sha256");
  for (const file of files) {
    const data = Buffer.from(documents[file]);
    if (!/^[a-zA-Z0-9_./-]+$/.test(file) || file.split("/").some(p => !p || p.endsWith("."))) throw new Error("Invalid document path");
    digest.update(file).update(createHash("sha256").update(data).digest());
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), data);
  }
  writeFileSync(join(cwd, "project.json"), JSON.stringify(details.input));
  const args = {
    codex: ["exec", "--ignore-user-config", "--skip-git-repo-check", "--sandbox", "read-only",
      // Ignoring user config also drops the Windows sandbox backend. Without it even reads can prompt.
      ...(process.platform === "win32" ? ["-c", "windows.sandbox=elevated"] : []),
      "--json", "--model", model, "-c", 'model_reasoning_effort="high"', prompt],
    claude: ["-p", "--restricted", "--tools", "Read", "--strict-mcp-config", "--no-session-persistence",
      "--model", model, "--effort", "high", "--output-format", "stream-json", "--verbose", prompt],
    agy: ["--no-server", "--mode", "plan", "--sandbox", "--model", model, "--print-timeout", "180s",
      "--settings", JSON.stringify({ useG1Credits: false, allowNonWorkspaceAccess: false,
        permissions: { deny: ["command(*)", "write_file(*)", "mcp(*)", "read_url(*)", "unsandboxed(*)"] } }),
      "--output-format", "stream-json", "-p", prompt],
  };
  if (details.study) {
    if (details.autonomy && host === "agy") args[host][args[host].indexOf("--print-timeout") + 1] = "285s";
    const isolation = host === "codex"
      ? ["--disable", "plugins", "--enable", "skip_host_skill_discovery", "-c", "project_doc_max_bytes=0"]
      : ["--disable-slash-commands"];
    args[host].splice(1, 0, ...isolation);
  }
  const hash = digest.digest("hex");
  const { input, ...metadata } = details;
  const meta = { host, model, effort: "high", version: version.stdout.trim(), cwd, digest: hash, files,
    condition: hash.slice(0, 16), ...metadata };
  const persist = () => save("run.json", JSON.stringify(meta, null, 2));
  persist();
  const start = Date.now();
  const run = spawnSync(cli, args[host], { cwd, env, encoding: "utf8", timeout: details.autonomy ? 300000 : 210000, maxBuffer: 16 * 1024 ** 2 });
  meta.ms = Date.now() - start;
  meta.exit = run.status;
  meta.error = run.error?.code;
  save("events.jsonl", run.stdout ?? "");
  save("stderr.log", run.stderr ?? "");
  persist();
  if (host === "codex" && run.status === 0) {
    const thread = run.stdout.trim().split("\n").find(line => line.includes("thread.started"));
    const event = thread && JSON.parse(thread);
    if (event?.type === "thread.started") meta.turnModel = await codexTurnModel(event.thread_id, cwd);
    persist();
  }
  return { meta, events: run.stdout ?? "" };
}
