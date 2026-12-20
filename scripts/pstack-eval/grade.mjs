import { posix, win32 } from "node:path";

function tokens(host, usage) {
  const input = usage?.input_tokens;
  const output = usage?.output_tokens;
  const cached = { codex: usage?.cached_input_tokens, claude: usage?.cache_read_input_tokens,
    agy: usage?.cache_read_tokens }[host];
  const written = host === "claude" ? usage?.cache_creation_input_tokens : 0;
  if (![input, output, cached, written].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  // Claude excludes both cache fields from input. Other hosts report a separate cache counter.
  return { input: input + (host === "claude" ? cached + written : 0), cached, output };
}

function correct(task, code, text) {
  if (typeof text !== "string") return false;
  if (task === "label") return text.trim() === "Dispatch " + code;
  let answer;
  try {
    answer = JSON.parse(text.trim().replace(/^```json\s*|\s*```$/g, ""));
  } catch { return false; }
  if (task === "manifest") return answer?.entry === "bundle/" + code + ".json" && Object.keys(answer).length === 1;
  return task === "routing" && answer?.field === "active" && answer.current === "legacy" &&
    answer.intended === "release" && answer.destination === "remote-" + code && Boolean(answer.goal?.trim?.());
}

export function grade(meta, lines) {
  const { host, task, model, files, cwd, code, turnModel, ...record } = meta;
  const paths = /^[a-z]:\\/i.test(cwd) ? win32 : posix;
  const reads = new Set();
  const repeated = [];
  const models = new Set();
  const flags = new Set();
  const required = task === "label" ? ["project.json"] : [...files, "project.json"];
  const pending = new Map();
  let artifact, usage, complete = false, session;
  function read(path) {
    if (typeof path !== "string") return flags.add("unknown-read");
    const relative = paths.relative(cwd, paths.resolve(cwd, path)).replaceAll("\\", "/");
    if (!required.includes(relative)) flags.add("outside-scope");
    else if (reads.has(relative)) repeated.push(relative);
    else reads.add(relative);
  }
  function observe(id) {
    if (typeof id === "string" && id) models.add(id);
  }
  if (host === "codex") observe(turnModel);
  for (const line of lines.split(/\r?\n/).filter(s => s.trim())) {
    let e;
    try { e = JSON.parse(line); } catch { flags.add("invalid-json"); continue; }
    if (!e || typeof e !== "object") { flags.add("invalid-event"); continue; }
    if (complete) flags.add("after-result");
    if (meta.study && (e.subtype === "init" || e.event === "init")) {
      const info = e.init ?? e;
      if (/pstack/i.test(JSON.stringify([info.plugins, info.skills, info.expanded_commands, info.slash_commands]))) {
        flags.add("ambient-plugin");
      }
    }
    if (host === "codex") {
      if (e.type === "thread.started") {
        if (session) flags.add("mixed-session");
        session = e.thread_id;
        observe(e.model);
      }
      if (e.type === "item.completed") {
        const item = e.item;
        if (item?.type === "error" && item.severity === "warning" &&
            item.message?.startsWith("Under-development features enabled: skip_host_skill_discovery.")) continue;
        if (item?.type === "agent_message") artifact = item.text;
        else if (item?.type === "command_execution") {
          if (item.status !== "completed" || item.exit_code !== 0) flags.add("command-failed");
          else {
            // PowerShell can return exit 0 when an earlier Get-Content failed.
            const shell = /^"(?:[^"]*[\\/])?pwsh(?:\.exe)?" (?:-NoProfile )?-Command (["'])(.*)\1$/i.exec(item.command);
            const commands = shell ? shell[2].split(";") : [String(item.command)];
            const output = item.aggregated_output ?? "";
            if (!output.trim() || /Get-Content\s*:/i.test(output)) flags.add("read-failed");
            for (const command of commands) {
              const match = /^(?:cat|Get-Content(?: -Raw)?(?: -LiteralPath)?) (['"]?)([a-z0-9_./\\:-]+)\1(?: -Raw)?$/i.exec(command.trim());
              if (match) read(match[2]);
              else flags.add("unknown-command");
            }
          }
        } else if (item?.type !== "reasoning" && !(item?.type === "tool_call" && item.tool === "exec")) {
          flags.add("other-tool");
        }
      }
      if (e.type === "turn.completed") {
        observe(e.model);
        usage = e.usage;
        complete = true;
      }
      if (e.type === "turn.failed" || e.type === "error") flags.add("cli-error");
    } else if (host === "claude") {
      if (e.session_id && session && e.session_id !== session) flags.add("mixed-session");
      session ??= e.session_id;
      if (e.type === "assistant") observe(e.message?.model);
      if (e.parent_tool_use_id) flags.add("delegated");
      for (const part of Array.isArray(e.message?.content) ? e.message.content : []) {
        if (part.type === "tool_use") {
          if (part.name !== "Read") flags.add("other-tool");
          else pending.set(part.id, part.input?.file_path);
        }
        if (part.type === "tool_result") {
          if (part.is_error) flags.add("read-failed");
          else read(pending.get(part.tool_use_id));
          pending.delete(part.tool_use_id);
        }
      }
      if (e.type === "result") {
        for (const id of Object.keys(e.modelUsage ?? {})) observe(id);
        if (e.is_error !== false || e.subtype !== "success") flags.add("cli-error");
        artifact = e.result;
        usage = e.usage;
        complete = true;
      }
    } else if (host === "agy") {
      if (e.event === "init") {
        if (session) flags.add("mixed-session");
        session = e.conversation_id;
        observe(e.init?.model);
      }
      const step = e.step_update;
      if (step?.conversation_id && step.conversation_id !== session) flags.add("mixed-session");
      if (step?.tool_name && !["read_file", "update_steps"].includes(step.tool_name)) flags.add("other-tool");
      if (step?.state === "DONE" && step.tool_name === "read_file") read(step.tool_info?.parameters?.Path);
      if (["ERROR", "CANCELED"].includes(step?.state)) flags.add("read-failed");
      if (e.event === "result") {
        if (e.result?.conversation_id !== session) flags.add("mixed-session");
        if (e.result?.status !== "SUCCESS" || e.result?.denied_actions?.length) flags.add("cli-error");
        if (e.result?.finished_reason === "print_timeout") flags.add("print-timeout");
        observe(e.result?.model);
        artifact = e.result?.response;
        usage = e.result?.usage;
        complete = true;
      }
    } else throw new Error("Unknown host");
  }
  if (!complete || !session || meta.exit !== 0 || meta.error || typeof artifact !== "string") flags.add("incomplete");
  const optional = meta.study && meta.selection ? files.filter(file => /^skills\/principle-[a-z-]+\/SKILL\.md$/.test(file)) : [];
  if (optional.filter(file => reads.has(file)).length > 1) flags.add("excess-selection");
  if (pending.size || required.some(file => !optional.includes(file) && !reads.has(file))) flags.add("missing-read");
  if (models.size !== 1 || !models.has(model)) flags.add("model-unverified");
  const counts = tokens(host, usage);
  if (!counts) flags.add("usage-unverified");
  const passed = correct(task, code, artifact);
  return { ...record, task, host, model, observed: [...models], reads: [...reads], repeated, flags: [...flags],
    tokens: counts, passed, success: passed && flags.size === 0, artifact };
}
