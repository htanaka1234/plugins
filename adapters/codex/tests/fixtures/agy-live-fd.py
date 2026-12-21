"""Append to agy-real-fd.py in a dedicated authenticated allowlist guest."""
import base64
import hashlib

assert live
phase = sys.argv[1].removeprefix("--live-")
inject = "--no-fault" not in options
print("condition", phase, "fault", inject, "trace", tracing, flush=True)
assert not any((home / "jobs").iterdir())


def encode(text):
    return base64.b64encode(text.encode()).decode()


minimum = "export const minimum = 250;\n"
pricing = minimum + "export const charge = (rate, kg) => Math.max(minimum, Math.ceil(rate * kg));\n"


def setup(key, regions):
    seed, expected = [], []
    for region, rate in regions:
        seed.append([region + "/pricing.mjs", encode(minimum), False])
        expected.append(encode(pricing))
        for i in range(32):
            original = ("import { minimum } from './pricing.mjs';\n"
                        f"export const quote = kg => Math.max(minimum, Math.ceil({rate+i} * kg));\n")
            seed.append([f"{region}/z{i:02}.mjs", encode(original), False])
            expected.append(encode("import { charge } from './pricing.mjs';\n"
                                   f"export const quote = kg => charge({rate+i}, kg);\n"))
    state = start(key, True, json.dumps(seed).encode())
    work = home / "jobs" / state[1] / "work"
    # Keep the target's edit operation for the lease test. On the peer, appending
    # a newline-terminated replacement can leave the original final LF in place.
    instruction = "Then use replace_file_content to append to the first pricing.mjs, keeping its first line."
    if key == "b" and "--legacy-append" not in options:
        instruction = ("Use write_to_file with overwrite for BOTH pricing.mjs files. "
                       f"Replace the entire file, do not append. Each is {len(pricing.encode())} bytes, "
                       "two lines, with exactly one LF after each semicolon, including the last.")
    prompt = f"""Workspace root: {work}. Only edit these files using file tools. No commands or delegation.
{', '.join(path for path, _, _ in seed)}
Use grep_search for minimum in the listed modules first. {instruction} Each pricing.mjs must contain exactly:
{pricing}
Do not edit anything else. Respond briefly."""
    return state, prompt, [item[0] for item in seed], expected


def send(state, prompt):
    data = json.dumps(dict(event="user", message=dict(content=prompt))) + "\n"
    if tracing:
        state[0].events.stage = "turn"
    state[0].stdin.write(data.encode())
    state[0].stdin.flush()


def updates(state):
    fd = state[-1]
    while select.select([fd], [], [], 0)[0]:
        chunk = os.read(fd, 65536)
        assert chunk, "unexpected EOF"
        buffers[fd] += chunk
        while b"\n" in buffers[fd]:
            line, buffers[fd] = buffers[fd].split(b"\n", 1)
            yield json.loads(line)


def difference(data, ref):
    if data == ref:
        return "exact"
    if data.replace(b"\r\n", b"\n") == ref:
        return "CRLF"
    if data.rstrip(b"\n") == ref.rstrip(b"\n"):
        return "trailing-LF"
    if data.splitlines() != ref.splitlines() and b"\n".join(
            line for line in data.splitlines() if line.strip()) + b"\n" == ref:
        return "blank-line"
    return "whitespace" if data.split() == ref.split() else "content"


def finish(peer, paths=None, expected=None):
    root, job, owner, _, _, reader = peer
    if tracing:
        root.events.stage = "shutdown"
    root.stdin.close()
    assert root.wait(timeout=15) == 0
    if tracing:
        root.events.finish(peer[3][-1])
    os.close(reader)
    if paths is None:
        subprocess.run([guest, "retire", job, owner], check=True, timeout=10)
        return
    manifest = [[path, None, False] for path in paths]
    files = json.loads(subprocess.check_output(
        [guest, "execute", job, owner, "collect-work-medium-v1", "15"], input=json.dumps(manifest).encode()))
    assert len(files) == len(expected)
    mismatches = []
    for path, actual, wanted in zip(paths, files, expected):
        data = None if actual is None else base64.b64decode(actual, validate=True)
        reason = "missing" if data is None else difference(data, base64.b64decode(wanted))
        if path.endswith("/pricing.mjs") and data is not None:
            # After CLI exit and guarded collection, compare only the fixed fixture paths.
            disk = (home / "jobs" / job / "work" / path).read_bytes()
            assert disk == data, "guest/collection mismatch"
            print("pricing", path, reason, "bytes", len(data), "LF offsets",
                  [i for i, c in enumerate(data[:160]) if c == 10],
                  "disk=collected", hashlib.sha256(data).hexdigest(), flush=True)
        if reason != "exact":
            mismatches.append((path, reason))
    subprocess.run([guest, "retire", job, owner], check=True, timeout=10)
    print("peer exact", len(files) - len(mismatches), "/", len(files), flush=True)
    return mismatches


target, task, paths, _ = setup("a", [("east", 100), ("west", 132)])
peer, request, approved, expected = setup("b", [("north", 164), ("south", 196)])
if phase == "inference":
    task = """Do not use tools or modify files. Generate a synthetic CSV test report directly
in your response. Give 64 separate lines with the module path, rate, and expected charge for
1, 2, 3 and 4 kg. Paths are east/z00.mjs through east/z31.mjs and west/z00.mjs through
west/z31.mjs. Rate is 100 + index for east and 132 + index for west. Charge is the larger
of 250 and rate times kg. Provide only CSV, one line per module."""
request = request.replace("Do not edit anything else.", """Now overwrite ALL 64 zNN.mjs files using write_to_file in parallel groups. Each must have exactly these two lines (replace RATE with the original integer, north 164 + NN, south 196 + NN):
import { charge } from './pricing.mjs';
export const quote = kg => charge(RATE, kg);

All files have one trailing newline and no blank lines.""")
buffers = {target[-1]: b"", peer[-1]: b""}
leases = []
def notified(sig, frame):
    global blocked
    blocked = True


blocked = False
if inject and phase == "tool":
    signal.signal(signal.SIGIO, notified)
    for path in paths:
        if path.endswith("/pricing.mjs"):
            handle = (home / "jobs" / target[1] / "work" / path).open("rb")
            fcntl.fcntl(handle, fcntl.F_SETLEASE, fcntl.F_RDLCK)
            leases.append(handle)

print("peer prompt SHA256", hashlib.sha256(request.encode()).hexdigest(), flush=True)
send(peer, request)
send(target, task)
begin = time.monotonic()
pending = [target, peer]
mismatches = None
streaming = False
seen = set()
while time.monotonic() - begin < 150:
    for state in pending.copy():
        if tracing:
            state[0].events.check(state[3][-1])
        for event in updates(state):
            if event["event"] == "result":
                print("result", state[1][0], event["result"]["status"], flush=True)
                assert event["result"]["status"] == "SUCCESS" and not event["result"].get("denied_actions")
                if state is peer:
                    assert not inject or target not in pending
                    mismatches = finish(peer, approved, expected)
                else:
                    assert not inject, "target completed before fault"
                    finish(target)
                pending.remove(state)
                break
            assert event["event"] == "step_update"
            step = event["step_update"]
            if (inject and phase == "inference" and state is target and step.get("text_delta")
                    and step["state"] != "DONE" and "usage" not in step):
                streaming = True
                break
            shape = (state[1][0], step["step_type"], step["state"], step.get("tool_name"))
            if shape not in seen:
                print("step", round(time.monotonic()-begin, 2), shape, flush=True)
                seen.add(shape)
    if not pending:
        assert mismatches == [], mismatches
        sys.exit(0)
    if target in pending and (blocked or streaming):
        print("lease break" if blocked else "streaming text", round(time.monotonic()-begin, 2), "seconds", flush=True)
        if blocked:
            waits = {(t / "wchan").read_text() for t in Path(f"/proc/{target[3][-1]}/task").iterdir()}
            assert any("break_lease" in wait for wait in waits)
            print("CLI blocked on file lease", flush=True)
        assert inspect_tree(*target[:2]) == target[3:5]
        recover(target)
        pending.remove(target)
        for handle in leases:
            handle.close()
        assert inspect_tree(*peer[:2]) == peer[3:5]
        print("peer survived", flush=True)
    time.sleep(0.005)
raise TimeoutError("missing result")
