"""Append to agy-real-fd.py in a fresh authenticated allowlist guest.
One real turn per invocation. No conversation IDs, account names or text logged.
"""
import base64
from datetime import datetime, timezone
import re

if sys.argv[1] not in ("--live-inference", "--live-tool") or sys.argv[2:] not in (
        ["--helium-low", "--no-trace"], ["--helium-low", "--no-trace", "--no-fault"]):
    raise ValueError("unexpected usage test arguments")
assert not any((home / "jobs").iterdir())
interrupt = "--no-fault" not in options
tool = sys.argv[1] == "--live-tool"
stage = os.environ.get("PSTACK_USAGE_STAGE", "write" if tool else "early" if interrupt else "normal")
if tool and stage not in (("read", "write", "after-write") if interrupt else ("write",)):
    raise ValueError("invalid tool stage")
wait_ms = int(os.environ.get("PSTACK_USAGE_WAIT_MS", "0"))
trigger = os.environ.get("PSTACK_USAGE_TRIGGER", "timer")
rapid = os.environ.get("PSTACK_USAGE_RAPID", "0")
if rapid not in ("0", "1"):
    raise ValueError("invalid quota sampling mode")
if trigger not in ("timer", "first-text"):
    raise ValueError("invalid trigger")
first_text = trigger == "first-text"
if not 0 <= wait_ms <= 10000 or ((wait_ms or first_text) and stage != "after-write"):
    raise ValueError("invalid post-edit wait")
if first_text and wait_ms:
    raise ValueError("choose either a timer or the first response fragment")
edit_time = stop_at = None
timer = object()
thresholds = {"early": 0, "middle": 32, "late": 56}
if not tool and ((interrupt and stage not in thresholds) or (not interrupt and stage != "normal")):
    raise ValueError("invalid interruption stage")
module = re.compile(r"\b(?:east|west)/z(?:[0-2][0-9]|3[01])\.mjs\b")


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def quota(label):
    job = "c" * 32
    owner = f"{os.getpid()}." + job * 2
    before = stamp()
    raw = subprocess.check_output([guest, "open", job, owner, "run", "20", "usage", "--json"],
                                  stderr=subprocess.DEVNULL, timeout=25)
    after = stamp()
    subprocess.run([guest, "retire", job, owner], check=True, timeout=10)
    result = json.loads(raw)
    assert result["status"] == "SUCCESS"
    groups = result["command"]["data"]["groups"]
    group, = [g for g in groups if g["name"] == "Gemini Models"]
    buckets = {b["window"]: [b["remaining_fraction"], b.get("reset_time")] for b in group["buckets"]}
    print("quota", label, before, after, json.dumps(buckets), flush=True)
    return buckets


lease_break = False


def notify_break(signum, frame):
    global lease_break
    lease_break = True


def records(fd, deadline):
    pending = b""
    while True:
        remaining = deadline - time.monotonic()
        assert remaining > 0, "stream timeout"
        if stop_at is not None:
            until_stop = stop_at - time.monotonic()
            if until_stop <= 0:
                yield timer
                continue
            remaining = min(remaining, until_stop)
        if b"\n" in pending:
            line, pending = pending.split(b"\n", 1)
            yield json.loads(line)
            continue
        if tool and stage != "after-write" and not lease.closed:
            # The CLI can block before it emits another step update.
            if lease_break:
                yield None
                continue
            remaining = min(remaining, 0.02)
        if not select.select([fd], [], [], remaining)[0]:
            continue
        data = os.read(fd, 65536)
        if not data:
            break  # SIGKILL may truncate the last JSON line.
        pending += data


prompt = """Do not use tools or modify files. Generate a synthetic CSV test report directly
in your response. Give 64 separate lines with the module path, rate, and expected charge for
1, 2, 3 and 4 kg. Paths are east/z00.mjs through east/z31.mjs and west/z00.mjs through
west/z31.mjs. Rate is 100 + index for east and 132 + index for west. Charge is the larger
of 250 and rate times kg. Provide only CSV, one line per module."""
print("stage", stage, "interrupt", interrupt, flush=True)
if tool:
    initial = base64.b64encode(b"export const minimum = 250;\n").decode()
    state = start("a", True, json.dumps([["pricing.mjs", initial, False]]).encode())
    work = home / "jobs" / state[1] / "work"
    prompt = f"""Workspace root: {work}. Only edit {work}/pricing.mjs using file tools.
Use view_file on this absolute path first. Then use replace_file_content on the same
absolute path to change only the number 250 to 300, preserving the newline.
Do not use commands or delegation. Reply briefly once the edit is done."""
else:
    state = start("a", True)
root, job, owner, chain, matches, reader = state
baseline = quota("before")
assert all(baseline[w][0] > 0 for w in ("weekly", "5h"))
if tool and stage != "after-write":
    signal.signal(signal.SIGIO, notify_break)
    lease = (work / "pricing.mjs").open("rb+" if stage == "read" else "rb")
    fcntl.fcntl(lease, fcntl.F_SETLEASE, fcntl.F_WRLCK if stage == "read" else fcntl.F_RDLCK)
drain_fd = os.dup(reader)
started = time.monotonic()
print("send", stamp(), flush=True)
root.stdin.write((json.dumps(dict(event="user", message=dict(content=prompt))) + "\n").encode())
root.stdin.flush()
active = 0
rows = set()
tail = ""
result_seen = False
killed = False
for event in records(drain_fd, started + 120):
    if event is timer:
        stop_at = None
        assert inspect_tree(root, job) == (chain, matches)
        print("trigger", stamp(), "elapsed_ms", round((time.monotonic() - edit_time) * 1000, 2),
              "chunks", active, flush=True)
        recover(state)
        killed = True
        print("retired", stamp(), flush=True)
        continue
    if event is None:
        assert inspect_tree(root, job) == (chain, matches)
        waits = [(t / "wchan").read_text() for t in Path(f"/proc/{chain[-1]}/task").iterdir()]
        assert any("break_lease" in w for w in waits), "file access not confirmed"
        # A reader requests a downgrade, a writer requires full unlock.
        expected = fcntl.F_RDLCK if stage == "read" else fcntl.F_UNLCK
        assert fcntl.fcntl(lease, fcntl.F_GETLEASE) == expected
        print("trigger", stamp(), stage, "blocked", flush=True)
        if interrupt:
            recover(state)
            killed = True
            print("retired", stamp(), flush=True)
        lease.close()
        continue
    if event["event"] == "result":
        result_seen = True
        r = event["result"]
        print("terminal", stamp(), r["status"], {k: v for k, v in r.get("usage", {}).items()
              if k.endswith("_tokens") and type(v) is int}, flush=True)
        assert r["status"] == "SUCCESS" and not r.get("denied_actions")
        root.stdin.close()
        break
    step = event["step_update"]
    if tool:
        if edit_time is not None and step["step_type"] == "agent_response":
            if step["state"] == "ACTIVE" and step.get("text_delta"):
                active += 1
                if active == 1:
                    print("first", stamp(), "drained", killed, flush=True)
                    if first_text and not killed:
                        stop_at = time.monotonic()
            if step["state"] == "DONE":
                print("response done", stamp(), "drained", killed, flush=True)
        if step["step_type"] == "tool":
            received = time.monotonic()
            print("tool", stamp(), step.get("tool_name"), step["state"], flush=True)
            if (stage == "after-write" and edit_time is None and step.get("tool_name") == "edit_file"
                    and step["state"] == "DONE"):
                edit_time = received
                fd = os.open(work / "pricing.mjs", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                with os.fdopen(fd, "rb") as edited:
                    assert edited.read(64) == b"export const minimum = 300;\n"
                if not first_text:
                    stop_at = edit_time + wait_ms / 1000
                print("edit verified", stamp(), "first-text" if first_text else f"wait_ms {wait_ms}", flush=True)
        if step.get("usage"):
            print("step tokens", stamp(), step["step_type"],
                  step["usage"].get("total_tokens"), flush=True)
            if stage == "after-write":
                print("step breakdown", json.dumps({k: v for k, v in step["usage"].items()
                      if k.endswith("_tokens") and type(v) is int}), flush=True)
        continue
    assert step["step_type"] != "tool"
    if step["step_type"] == "agent_response" and step["state"] == "ACTIVE" and step.get("text_delta"):
        active += 1
        # Count complete, distinct module lines across chunk boundaries. Ignore
        # headers, code fences and any partial line still in the pipe.
        *lines, tail = (tail + step["text_delta"]).split("\n")
        for line in lines:
            match = module.search(line)
            if match and line.count(",") >= 5:
                rows.add(match.group())
        if active == 1:
            print("first", stamp(), len(step["text_delta"]), flush=True)
        if interrupt and not killed and len(rows) >= thresholds[stage]:
            assert inspect_tree(root, job) == (chain, matches)
            print("trigger", stamp(), "rows", len(rows), "chunks", active, flush=True)
            recover(state)
            killed = True
            print("retired", stamp(), flush=True)

os.close(drain_fd)
if not killed:
    assert result_seen and root.wait(timeout=10) == 0
    os.close(reader)
    if tool:
        data = subprocess.check_output(
            [guest, "execute", job, owner, "collect-work-medium-v1", "15"],
            input=b'[["pricing.mjs",null,false]]', timeout=20)
        edit_verified = json.loads(data) == [base64.b64encode(b"export const minimum = 300;\n").decode()]
        print("edit verified", edit_verified, flush=True)
    subprocess.run([guest, "retire", job, owner], check=True, timeout=10)
end = time.monotonic()
print("end", stamp(), "elapsed", round(end - started, 3), "rows", len(rows), "active", active,
      "killed", killed, "result", result_seen, flush=True)
delays = (3, 20, 60, 120, 180)
if rapid == "1":
    # Keep requests serial, with a hard cap even if the CLI returns instantly.
    for index in range(8):
        if time.monotonic() >= end + 20:
            break
        quota(f"rapid-{index + 1}")
    delays = (20, 60, 120, 180)
for delay in delays:
    time.sleep(max(0, end + delay - time.monotonic()))
    quota(delay)
if stage == "after-write":
    assert edit_time is not None
    # A short reply may finish before the timer, or be buffered during recovery.
    assert killed or (wait_ms and result_seen and edit_verified)
else:
    assert interrupt == killed and result_seen != killed
if tool and stage != "after-write":
    assert lease_break and lease.closed
    assert killed or edit_verified
