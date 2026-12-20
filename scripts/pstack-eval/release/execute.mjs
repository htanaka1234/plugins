import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assignments, extract } from "./evidence.mjs";

// Only a disposable, networkless container evaluates the returned module.
const [dir, digest, host, image] = process.argv.slice(2);
if (!/^(?:sha256:)?[a-f0-9]{12,64}$/.test(image)) throw Error("Expected a trusted local Node image ID");
const probes = readFileSync(new URL("probes.mjs", import.meta.url), "utf8");
for (const row of assignments(dir, host, digest)) {
  const path = join(dir, row.id, "checks.json");
  if (existsSync(path) || !existsSync(join(dir, row.id, "events.jsonl"))) continue;
  const { code, flags, sourceHash } = extract(dir, row);
  const record = { sourceHash, flags, image, checks: {} };
  if (code && !flags.includes("disallowed-api")) {
    const script = probes + "\nconst api = await import('data:text/javascript;base64," +
      Buffer.from(code).toString("base64") + "');\nconsole.log(JSON.stringify(await check(" +
      JSON.stringify(row.task) + ",api)));";
    const child = spawnSync("docker", ["run", "--pull=never", "--rm", "--network=none", "--read-only",
      "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=48", "--memory=192m", "--cpus=1",
      "--user=10001:10001", "-i", "--entrypoint=/usr/bin/timeout", image,
      "9", "node", "--input-type=module", "--unhandled-rejections=strict", "-"],
      { input: script, encoding: "utf8", timeout: 30000, maxBuffer: 256000 });
    if (child.error || [125, 126, 127].includes(child.status)) throw Error(child.error?.message ?? child.stderr.slice(-300));
    record.exit = child.status;
    if (child.status === 0) {
      try { record.checks = JSON.parse(child.stdout); } catch { record.invalidOutput = true; }
    }
  }
  writeFileSync(path, JSON.stringify(record), { flag: "wx", mode: 0o600 });
  console.log(row.id, flags, record.exit, Object.entries(record.checks).filter(([, passed]) => !passed).map(([name]) => name));
}
