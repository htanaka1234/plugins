"""Disposable real agy guest. Only the explicit live test sends synthetic input."""
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import threading
import time
import uuid

guest = "/opt/pstack/guest"
home = Path("/home/tester")
permission_case = sys.argv[2] if len(sys.argv) == 3 and sys.argv[1] == "--live-permission" else None
command_cases = ("cmd-stock", "cmd-allow", "cmd-plan", "cmd-action", "cmd-tool", "cmd-both", "cmd-pty")
trace_attempts = permission_case == "cmd-pty"
command_probe = permission_case in command_cases
if permission_case is not None and not command_probe and permission_case not in ("allow", "deny-write", "command"):
    raise ValueError("unknown permission case")
live = permission_case is not None or sys.argv[1:2] in (["--live-tool"], ["--live-inference"])
options = set(sys.argv[2:]) if live and not permission_case else set()
if permission_case and not command_probe:
    options.add("--no-trace")
if options - {"--helium-low", "--no-trace", "--no-fault", "--legacy-append"}:
    raise ValueError("unknown live test option")
init_only = sys.argv[1:] == ["--init-only"]
tracing = not init_only and "--no-trace" not in options
authenticated = init_only or live or sys.argv[1:] == ["--authenticated"]
model = "gemini-helium-low" if "--helium-low" in options else "gemini-4-neon-low"
if authenticated:
    assert os.environ["PSTACK_AGY_EGRESS"] == "allowlist"
    assert subprocess.check_output([guest, "ready"]).strip() == b"ready"
else:
    assert not sys.argv[1:]
    subprocess.run([guest, "restore"], input=b"offline-fixture", check=True)


# Event-only tracing in the test driver. Never attach to a pre-existing job.
libc = ctypes.CDLL(None, use_errno=True)
SEIZE, GETEVENTMSG, CONT, DETACH = 0x4206, 0x4201, 7, 17
FORK, VFORK, CLONE, EXEC, STOP = 1, 2, 3, 4, 128
OPTIONS = sum(1 << event for event in (FORK, VFORK, CLONE, EXEC))
if trace_attempts:
    OPTIONS |= 1  # PTRACE_O_TRACESYSGOOD


def ptrace(request, pid, arg=0):
    if libc.ptrace(request, pid, 0, arg) == -1:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


def carries(pid, marker):
    for fd in Path(f"/proc/{pid}/fd").iterdir():
        try:
            if os.path.samestat(marker, fd.stat()):
                return True
        except FileNotFoundError:
            continue
    return False


class Events:
    def __init__(self, command, marker, executable="/usr/local/bin/agy", **kwargs):
        self.marker = marker
        self.executable = executable
        self.main = None
        self.stage = "startup"
        self.births = []
        self.execs = []
        self.command_execs = []
        self.failures = []
        self.threads = 0
        self.error = None
        reader, writer = os.pipe()
        # Same PID across the gate and exec. No input is written to the CLI.
        gate = ("import os,sys; fd=int(sys.argv[1]); assert os.read(fd,1)==b'1'; "
                "os.close(fd); os.execv(sys.argv[2],sys.argv[2:])")
        self.root = subprocess.Popen([sys.executable, "-I", "-c", gate, str(reader), *command],
                                     pass_fds=(reader, *kwargs.pop("pass_fds", ())), **kwargs)
        os.close(reader)
        self.thread = threading.Thread(target=self.run, args=(writer,), daemon=True)
        self.thread.start()

    def run(self, writer):
        try:
            try:
                ptrace(SEIZE, self.root.pid, OPTIONS)
                os.write(writer, b"1")
            finally:
                os.close(writer)
            self.follow()
        except BaseException as exc:
            self.error = exc

    def syscall_stop(self, pid, pending):
        # PTRACE_GET_SYSCALL_INFO. Only inspect numbers, never argument buffers.
        info = ctypes.create_string_buffer(88)
        size = libc.ptrace(0x420e, pid, len(info), ctypes.byref(info))
        assert size >= 33
        op = info.raw[0]
        if op == 1:
            arch = int.from_bytes(info.raw[4:8], "little")
            names = {0xc000003e: {59: "execve", 322: "execveat"},
                     0xc00000b7: {221: "execve", 281: "execveat"}}
            name = names[arch].get(int.from_bytes(info.raw[24:32], "little"))
            if name:
                tty = any(os.readlink(fd).startswith("/dev/pts/") for fd in
                          Path(f"/proc/{pid}/fd").iterdir() if fd.name in ("0", "1", "2"))
                pending[pid] = (self.stage, name, tty)
        elif op == 2 and pid in pending:
            entry = pending.pop(pid)
            if info.raw[32]:
                self.failures.append((*entry, -int.from_bytes(info.raw[24:32], "little", signed=True)))

    def follow(self):
        # One thread per tree. __WALL | __WNOTHREAD includes clone tasks
        # without consuming events from the peer or ordinary subprocesses.
        tracked = {self.root.pid: False}
        watch = set()
        pending = {}

        def resume(pid, sig=0):
            ptrace(24 if pid in watch else CONT, pid, sig)  # PTRACE_SYSCALL

        early = set()
        while tracked:
            pid, status = os.waitpid(-1, 0x60000000)
            if not os.WIFSTOPPED(status):
                watch.discard(pid)
                pending.pop(pid, None)
                del tracked[pid]
                continue
            if os.WSTOPSIG(status) == (signal.SIGTRAP | 0x80):
                self.syscall_stop(pid, pending)
                resume(pid)
                continue
            event = status >> 16
            if event == STOP and pid not in tracked:
                # The new task may stop before its parent's event is read.
                early.add(pid)
                continue
            if event in (FORK, VFORK, CLONE, EXEC):
                msg = ctypes.c_ulong()
                ptrace(GETEVENTMSG, pid, ctypes.byref(msg))
                child = msg.value
                if event == EXEC:
                    if child != pid:  # non-leader exec changes its TID
                        tracked[pid] = tracked.pop(child)
                    if tracked[pid]:
                        self.execs.append(carries(pid, self.marker.stat()))
                        if command_probe:
                            exe = Path(os.readlink(f"/proc/{pid}/exe")).name
                            args = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
                            fixed = exe == "touch" and args[1:] == [b"east/command.txt", b""]
                            self.command_execs.append("fixed-touch" if fixed else
                                                      exe if exe in ("bash", "dash", "sh") else "other")
                    elif os.path.samefile(f"/proc/{pid}/exe", self.executable):
                        assert self.main is None
                        self.main = pid
                        assert carries(pid, self.marker.stat())
                        tracked[pid] = True
                else:
                    tracked[child] = tracked[pid]
                    if tracked[pid]:
                        tgid = int(Path(f"/proc/{child}/status").read_text().split("Tgid:")[1].split()[0])
                        if tgid == child:
                            if trace_attempts:
                                watch.add(child)
                            self.births.append(carries(child, self.marker.stat()))
                            if self.executable == "/usr/local/bin/agy":
                                print("birth", self.marker.parent.name[0], self.stage,
                                      {FORK: "fork", VFORK: "vfork", CLONE: "clone"}[event],
                                      "marker", self.births[-1], flush=True)
                        else:
                            self.threads += 1
                    if child in early:
                        early.remove(child)
                        resume(child)
                    # Leave the original supervision and its signal handling alone.
                    if not tracked[pid] and b"/opt/pstack/jobs.py" in (
                            Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")):
                        ptrace(DETACH, pid)
                        del tracked[pid]
                        continue
            try:
                resume(pid, 0 if event else os.WSTOPSIG(status))
            except ProcessLookupError:
                pass  # SIGKILL raced with restart. Still require the exit event.
        assert not early

    def check(self, cli):
        if self.error:
            raise self.error
        assert self.main == cli

    def finish(self, cli):
        self.thread.join(timeout=5)
        self.check(cli)
        assert not self.thread.is_alive(), "incomplete trace"
        label = self.marker.parent.name[0] if self.marker.name == "member" else "control"
        print("trace", label, "threads", self.threads,
              "child marker at birth", self.births, "after exec", self.execs, flush=True)
        if self.executable == "/usr/local/bin/agy":
            assert all(self.births), "a child was born without the marker"
            assert all(self.execs), "a descendant lost its marker on exec"


def trace_control():
    marker = home / "leases" / "control"
    marker.touch(exist_ok=False)
    # Zero sleeps. Nested forks, both CLOEXEC cases, then spawn from a thread.
    with marker.open("rb") as handle:
        code = """
import os, sys, threading
fd = int(sys.argv[1])
for keep in (True, False):
    if not os.fork():
        if not os.fork():
            os._exit(0)
        os.wait()
        os.set_inheritable(fd, keep)
        if sys.argv[2] == "probe":
            try:
                os.execl('/nonexistent-pstack-test', 'missing')
            except FileNotFoundError:
                pass
        os.execl('/usr/bin/true', 'true')
    assert os.wait()[1] == 0
def spawn():
    pid = os.posix_spawn('/usr/bin/true', ['true'], {})
    assert os.waitpid(pid, 0)[1] == 0
t = threading.Thread(target=spawn)
t.start()
t.join()
"""
        trace = Events([sys.executable, "-I", "-c", code, str(handle.fileno()),
                        "probe" if trace_attempts else "normal"],
                       marker, sys.executable, pass_fds=(handle.fileno(),))
        trace.finish(trace.root.pid)
        assert trace.threads == 1
        assert trace.births == [True] * 5 and trace.execs == [True, False, True]
        if trace_attempts:
            assert trace.failures == [("startup", "execve", False, 2)] * 2
    marker.unlink()


if tracing:
    trace_control()


def children(pid):
    return [int(p) for thread in Path(f"/proc/{pid}/task").iterdir()
            for p in (thread / "children").read_text().split()]


def inspect_tree(root, job):
    chain = [root.pid]
    for _ in range(4):
        child, = children(chain[-1])
        chain.append(child)
    for pid in chain[:3]:
        args = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
        assert args[2:5] == [b"/opt/pstack/jobs.py", b"execute", job.encode()]
    assert os.readlink(f"/proc/{chain[3]}/exe") == "/usr/bin/timeout"
    assert os.readlink(f"/proc/{chain[4]}/exe") == "/usr/local/bin/agy"
    if tracing:
        root.events.check(chain[4])
    else:
        for pid in chain:
            assert int(Path(f"/proc/{pid}/status").read_text().split("TracerPid:")[1].split()[0]) == 0
    marker = (home / "leases" / job / "member").stat()
    for pid in chain[3:]:
        matches = []
        for handle in Path(f"/proc/{pid}/fd").iterdir():
            try:
                if os.path.samestat(marker, handle.stat()):
                    matches.append(handle.name)
            except FileNotFoundError:
                pass
        assert matches, f"marker missing in {pid}"
    return chain, matches


# Match the pinned tool policy in agent-providers.mjs. Fail on CLI drift.
tools = """
ask_custom_permission ask_permission ask_question browser_click_element
browser_drag_pixel_to_pixel browser_get_dom browser_get_network_request browser_input
browser_list_network_requests browser_mouse_down browser_mouse_up browser_move_mouse
browser_press_key browser_refresh_page browser_resize_window browser_scroll
browser_scroll_dom browser_select_option browser_subagent call_mcp_tool
capture_browser_console_logs capture_browser_screenshot click_browser_pixel command_status
define_subagent delete_knowledge execute_browser_javascript find_by_name finish
generate_image grep_search invoke_subagent list_browser_pages list_dir list_permissions
list_plugin_accounts list_resources manage_inbox manage_subagents manage_task
multi_replace_file_content notebook_edit notebook_execution open_browser_url
read_browser_page read_resource read_url_content replace_file_content run_command
run_workflow schedule search_marketplace search_web sed_file send_command_input send_message
view_file wait wait_5_seconds write_to_file
""".split()


def worker_settings(work):
    deny = ["command", "unsandboxed", "mcp", "read_url", "execute_url", "download_url"]
    files = {"view_file", "list_dir", "find_by_name", "grep_search",
             "write_to_file", "replace_file_content", "multi_replace_file_content"}
    deny.extend(tool for tool in tools if tool not in files)
    rules = dict(allow=[f"read_file({work})", f"write_file({work})"], ask=[],
                 deny=[f"{name}(*)" for name in deny] + [f"write_file({work}/.agents)"])
    if permission_case == "deny-write":
        rules["allow"].remove(f"write_file({work})")
        rules["deny"].append("write_file(*)")
    if command_probe and permission_case != "cmd-stock":
        # Keep the same narrowly scoped request across all five probe cases.
        rules["allow"].append("command(touch east/command.txt)")
        if permission_case not in ("cmd-action", "cmd-both"):
            rules["deny"].remove("command(*)")
        if permission_case not in ("cmd-tool", "cmd-both"):
            rules["deny"].remove("run_command(*)")
    return json.dumps(dict(permissions=rules, toolPermission="request-review",
                           allowNonWorkspaceAccess=False, useG1Credits=False, modelProvider=""))


def check_init(reader, work):
    assert select.select([reader], [], [], 25)[0], "init timeout"
    with os.fdopen(os.dup(reader), "rb") as output:
        line = output.readline(1 << 20)
    assert line.endswith(b"\n"), "no complete init"
    record = json.loads(line)
    assert record["event"] == "init", "expected init"
    uuid.UUID(record["conversation_id"])
    info = record["init"]
    assert info["agent"] == "pstack-terminal" and info["cwd"] == str(work)
    if permission_case == "cmd-plan":
        assert info["permission_mode"] in ("request-review", "plan")
    else:
        assert info["permission_mode"] == "request-review"
    if command_probe:
        print("init-mode", info["permission_mode"], flush=True)
    assert info["model"] == model and sorted(info["tools"]) == tools
    if init_only:
        inventory = json.dumps(sorted(info["tools"]), separators=(",", ":")).encode()
        print(json.dumps(dict(event=record["event"], agent=info["agent"], model=info["model"],
                              mode=info["permission_mode"], count=len(info["tools"]),
                              sorted=info["tools"] == tools, sha256=hashlib.sha256(inventory).hexdigest(),
                              extra_event_fields=len(record) - 3, extra_init_fields=len(info) - 5)), flush=True)
    print("worker init confirmed", model, flush=True)


def waiting_on_stdin(root, pid):
    # A pipe read alone might be an unrelated internal CLI pipe.
    read = {"x86_64": "0", "aarch64": "63"}[os.uname().machine]
    for thread in Path(f"/proc/{pid}/task").iterdir():
        fields = (thread / "syscall").read_text().split()
        if len(fields) >= 2 and fields[0] == read:
            fd = int(fields[1], 0)
            if os.path.samestat(os.fstat(root.stdin.fileno()), Path(f"/proc/{pid}/fd/{fd}").stat()):
                return True
    return False


def start(key, stream, seed=b'[["fixture.txt","YQ==",false]]'):
    job = key * 32
    owner = f"{os.getpid()}." + job * 2
    version = subprocess.check_output([guest, "open", job, owner, "run", "15", "--version"])
    args = ["acp"]
    reader, writer = os.pipe()
    if stream and not authenticated:
        # Hold the actual print path at its first JSON write even on auth failure.
        size = fcntl.fcntl(writer, fcntl.F_GETPIPE_SZ)
        assert os.write(writer, b"x" * size) == size
    if stream:
        args = ["--print=", "--output-format=stream-json", "--input-format=stream-json",
                "--disable-slash-commands", "--agent=pstack-terminal",
                "--mode=plan" if permission_case == "cmd-plan" else "--mode=accept-edits",
                "--model=" + model]
    if authenticated:
        work = home / "jobs" / job / "work"
        subprocess.run([guest, "execute", job, owner, "run", "15", "login", "--status"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        print("login status confirmed", flush=True)
        subprocess.run([guest, "execute", job, owner, "seed-work-medium-v1", "15"],
                       input=seed, check=True)
        args.append("--settings=" + worker_settings(work))
    seconds = "180" if live else "75" if authenticated else "30"
    command = [guest, "execute", job, owner, "run", seconds, *args]
    pipes = dict(stdin=subprocess.PIPE, stdout=writer, stderr=subprocess.DEVNULL)
    if tracing:
        events = Events(command, home / "leases" / job / "member", **pipes)
        root = events.root
        root.events = events
    else:
        root = subprocess.Popen(command, **pipes)
    os.close(writer)
    if authenticated:
        check_init(reader, work)
    boundary = "pipe_write" if stream and not authenticated else "pipe_read"
    deadline = time.monotonic() + 6
    while True:
        if tracing and events.error:
            raise events.error
        try:
            chain, matches = inspect_tree(root, job)
            if any((t / "wchan").read_text() in (boundary, "anon_" + boundary)
                   for t in Path(f"/proc/{chain[-1]}/task").iterdir()):
                break
        except (FileNotFoundError, ValueError, AssertionError):
            pass
        if time.monotonic() > deadline:
            inspect_tree(root, job)
            raise RuntimeError("CLI did not reach " + boundary)
        time.sleep(0.05)
    time.sleep(1)
    assert inspect_tree(root, job) == (chain, matches)
    if authenticated:
        assert waiting_on_stdin(root, chain[-1]), "not reading the worker input pipe"
        print("stdin read confirmed", flush=True)
    print(version.decode().strip(), boundary, "agy FD", matches, flush=True)
    return root, job, owner, chain, matches, reader


def recover(state):
    root, job, owner, chain, matches, reader = state
    if tracing:
        root.events.stage = "recovery"
    handles = [os.pidfd_open(pid) for pid in chain[:3]]
    for handle in handles:
        signal.pidfd_send_signal(handle, signal.SIGSTOP)
    for pid in chain[:3]:
        for _ in range(100):
            if Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] == "T":
                break
            time.sleep(0.01)
        else:
            raise RuntimeError("supervisor still running")
    for handle in reversed(handles):
        signal.pidfd_send_signal(handle, signal.SIGKILL)
        os.close(handle)
    assert root.wait(timeout=3) == -signal.SIGKILL
    assert chain[-1] in children(chain[-2])
    for _ in range(100):
        if chain[-2] in children(1):
            break
        time.sleep(0.01)
    else:
        raise RuntimeError("timeout process was not adopted by init")
    assert os.path.samefile(f"/proc/{chain[-1]}/fd/{matches[0]}", home / "leases" / job / "member")
    subprocess.run([guest, "retire", job, owner], check=True, timeout=10)
    for directory in ("jobs", "leases"):
        assert not (home / directory / job).exists()
    for _ in range(100):
        if not any(Path(f"/proc/{pid}").exists() for pid in chain):
            break
        time.sleep(0.01)
    else:
        raise RuntimeError("process remained")
    os.close(reader)
    if tracing:
        root.events.finish(chain[-1])
    print("recovered", job[0], flush=True)


if init_only:
    # No user record, even on failure. Only close the empty input pipe.
    root, job, owner, _, _, reader = start("a", True)
    root.stdin.close()
    os.close(reader)
    subprocess.run([guest, "retire", job, owner], check=True, timeout=15)
    root.wait(timeout=10)
    assert json.loads(subprocess.check_output([guest, "jobs"])) == []
    print("init-only retired", flush=True)
elif not live:
    peer = start("b", authenticated)
    recover(start("a", True))
    assert inspect_tree(*peer[:2]) == peer[3:5]
    if authenticated:
        assert waiting_on_stdin(peer[0], peer[3][-1])
        print("peer still waiting", flush=True)
    recover(peer)
