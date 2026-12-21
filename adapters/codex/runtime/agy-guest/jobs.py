"""Job-local supervision outside the CLI's Landlock tree."""
import ctypes
import errno
import fcntl
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import time

jobs = Path("/home/tester/jobs")
leases = Path("/home/tester/leases")
job_id = re.compile("[0-9a-f]{32}")
identity = re.compile("[1-9][0-9]{0,9}\\.[0-9a-f]{64}")
guest = "/opt/pstack/guest"
registry = str(leases / ".listeners")
seccomp, execveat, arch = {
    "x86_64": (317, 322, 0xC000003E),
    "aarch64": (277, 281, 0xC00000B7),
}[os.uname().machine]


def watch_tree(control, epoch):
    # One listener per operation, shared by the startup gate and tree drain.
    # A reserved invalid dirfd lets the trusted launcher detect this filter.
    rules = [
        (0x20, 0, 0, 0),
        (0x15, 0, 4, execveat),
        (0x20, 0, 0, 16),
        (0x15, 0, 1, 0xffffe19f),  # -7777
        (0x06, 0, 0, 0x50000 | 1234),
        (0x06, 0, 0, 0x7fc00000),
        (0x06, 0, 0, 0x7fff0000),
    ]
    insn = ctypes.create_string_buffer(b"".join(struct.pack("HBBI", *r) for r in rules))
    program = ctypes.create_string_buffer(struct.pack("HP", len(rules), ctypes.addressof(insn)))
    listener = ctypes.CDLL(None).syscall(seccomp, 1, 8, ctypes.byref(program))
    if listener < 0:
        return  # Normal subreaper drain still works. No fallback proof.
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as client:
            client.settimeout(1)
            client.connect(registry)
            socket.send_fds(client, [(control.name + epoch).encode()], [listener])
    finally:
        os.close(listener)


def startup(fd, started):
    request = bytearray(80)
    try:
        fcntl.ioctl(fd, 0xC0502100, request)
        key, tid, flags, nr, abi = struct.unpack_from("QIIiI", request)
        # Only the immutable bootstrap runs before this first continue.
        # Consume the grant even if the caller dies before the reply.
        permit = fd not in started and (flags, nr, abi) == (0, execveat, arch)
        started.add(fd)
        reply = struct.pack("QqiI", key, 0, 0 if permit else -errno.EPERM, int(permit))
        fcntl.ioctl(fd, 0xC0182101, reply)
    except OSError as exc:
        if exc.errno != errno.ENOENT:
            raise


def init():
    # No job selection, signalling or deletion here.
    server = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    server.bind(registry)
    poll = select.poll()
    poll.register(server, select.POLLIN)
    pending = {}
    started = set()
    Path("/home/tester/seed/boot").touch()
    while True:
        try:
            while os.waitpid(-1, os.WNOHANG)[0]:
                pass
        except ChildProcessError:
            pass
        for fd, event in poll.poll(50):
            if fd == server.fileno():
                data, handles, flags, _ = socket.recv_fds(server, 65, 1)
                try:
                    if flags or len(handles) != 1 or not re.fullmatch(b"[0-9a-f]{64}", data):
                        continue
                    control = leases / data[:32].decode()
                    epoch = data[32:].decode()
                    if (control / "busy").read_bytes() != data[32:]:
                        continue
                    (control / ("watch-" + epoch)).touch(exist_ok=False)
                    poll.register(handles[0], select.POLLHUP | select.POLLIN)
                    pending[handles.pop()] = (control, epoch)
                except OSError:
                    pass  # Already retired or registration failed.
                finally:
                    for handle in handles:
                        os.close(handle)
            else:
                if event == select.POLLIN:
                    try:
                        startup(fd, started)
                        continue
                    except OSError:
                        pass  # Drop the listener and its proof on failure.
                started.discard(fd)
                control, epoch = pending.pop(fd)
                poll.unregister(fd)
                os.close(fd)
                try:
                    watch = control / ("watch-" + epoch)
                    if event == select.POLLHUP and (control / "busy").read_bytes() == epoch.encode():
                        watch.rename(control / ("ended-" + epoch))
                    else:
                        watch.unlink()
                except OSError:
                    pass


def stop_members(marker):
    # Only consider adoptees of init. Pin before checking parentage and
    # membership. Their own children can be adopted on a subsequent pass.
    for pid in Path("/proc/1/task/1/children").read_text().split():
        if int(pid) == os.getpid():
            continue
        entry = Path("/proc") / pid
        try:
            pidfd = os.pidfd_open(int(pid))
            try:
                if (entry / "stat").read_bytes().rsplit(b")", 1)[1].split()[1] != b"1":
                    continue
                for handle in (entry / "fd").iterdir():
                    if os.path.samestat(marker, handle.stat()):
                        signal.pidfd_send_signal(pidfd, signal.SIGKILL)
                        break
            finally:
                os.close(pidfd)
        except OSError:
            continue


def confirm_exit(control, fd, owner, deadline):
    epoch = (control / "busy").read_text()
    if not job_id.fullmatch(epoch):
        raise RuntimeError("invalid operation")
    while time.monotonic() < deadline:
        check_binding(control, fd, owner)
        if (control / "busy").read_text() != epoch:
            raise RuntimeError("operation changed")
        # Missing descriptors, an empty children list or a failed scan
        # never prove completion. Only the matching listener can do that.
        if (control / ("ended-" + epoch)).is_file():
            return
        if (control / ("watch-" + epoch)).is_file():
            marker = (control / "member").lstat()
            if not stat.S_ISREG(marker.st_mode) or (control / "member-id").read_text() != (
                    f"{epoch}:{marker.st_dev}:{marker.st_ino}"):
                raise ValueError("member changed")
            stop_members(marker)
        time.sleep(0.05)
    raise RuntimeError("ownership or child exit unconfirmed")


def workspace_key(work, owner):
    info = work.lstat()
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError("invalid job directory")
    return f"{owner}:{info.st_dev}:{info.st_ino}"


def check_binding(control, fd, owner):
    if not os.path.samestat(os.fstat(fd), control.lstat()) or (control / "owner").read_text() != owner:
        raise ValueError("owner changed")
    if (control / "binding").read_text() != workspace_key(jobs / control.name, owner):
        raise ValueError("workspace changed")


def inventory():
    rows = []
    for name in sorted(set(os.listdir(leases)) | set(os.listdir(jobs))):
        if not job_id.fullmatch(name):
            continue
        control = leases / name
        try:
            owner = (control / "owner").read_text()
            if (control / "binding").read_text() != workspace_key(jobs / name, owner):
                owner = None
        except (OSError, ValueError):
            owner = None
        rows.append(dict(job=name, owner=owner, busy=(control / "busy").exists(),
                         recovered=(control / "recovered").exists(),
                         workspace=(jobs / name).is_dir()))
    print(json.dumps(rows))


def drain():
    # Reap only this supervisor's children. After a parent exits its detached
    # descendants are adopted here too. No process group or PID scan.
    deadline = time.monotonic() + 5
    while True:
        try:
            if os.waitpid(-1, os.WNOHANG)[0]:
                continue
        except ChildProcessError:
            return
        if time.monotonic() >= deadline:
            raise TimeoutError("children still running")
        for pid in Path("/proc/thread-self/children").read_text().split():
            # Validate parentage without reaping. Even if the child exits now,
            # its PID cannot be reused until we wait for it.
            try:
                if os.waitid(os.P_PID, int(pid), os.WEXITED | os.WNOHANG | os.WNOWAIT) is None:
                    os.kill(int(pid), signal.SIGKILL)
            except (ChildProcessError, ProcessLookupError):
                pass
        time.sleep(0.02)


def become_subreaper():
    if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
        raise RuntimeError("cannot supervise descendants")
    Path("/proc/thread-self/children").read_text()
    signal.signal(signal.SIGCHLD, signal.SIG_DFL)


def run_child(control, args, guardian):
    # Linux does not inherit PR_SET_CHILD_SUBREAPER across fork.
    become_subreaper()
    try:
        with (control / "member").open("rb") as marker:
            child = subprocess.Popen([guest, *args], pass_fds=(marker.fileno(),))
        while child.poll() is None:
            if os.getppid() != guardian:
                (control / "cancel").touch()
            if (control / "cancel").exists():
                child.kill()
                child.wait()
                break
            time.sleep(0.05)
        return child.returncode if child.returncode >= 0 else 128 - child.returncode
    finally:
        drain()


def supervise(control, args):
    become_subreaper()
    guardian = os.getpid()
    supervisor = os.fork()
    if supervisor == 0:
        os._exit(run_child(control, args, guardian))

    _, status = os.waitpid(supervisor, 0)
    code = os.waitstatus_to_exitcode(status)
    if code < 0:
        (control / "cancel").touch()
        drain()
        return 128 - code
    return code


def launch(control, fd, owner, args):
    # The exec entry point is the last common ancestor of this operation
    # alone. Establish adoption and kernel tracking before either fork.
    become_subreaper()
    busy = control / "busy"
    epoch = os.urandom(16).hex()
    with busy.open("x") as record:
        record.write(epoch)
    member = control / "member"
    member.touch(mode=0o400, exist_ok=False)
    info = member.lstat()
    (control / "member-id").write_text(f"{epoch}:{info.st_dev}:{info.st_ino}")
    watch_tree(control, epoch)
    guardian = os.fork()
    if guardian == 0:
        os._exit(supervise(control, args))

    _, status = os.waitpid(guardian, 0)
    code = os.waitstatus_to_exitcode(status)
    check_binding(control, fd, owner)
    if code < 0:
        (control / "cancel").touch()
    drain()
    check_binding(control, fd, owner)
    if code < 0:
        (control / "recovered").touch()
    member.unlink()
    busy.unlink()
    return 128 - code if code < 0 else code


def main(action, name, owner, *args):
    if not job_id.fullmatch(name) or not identity.fullmatch(owner):
        raise ValueError("bad ownership record")
    control = leases / name
    work = jobs / name
    if action == "open":
        if args[:1] != ("run",) or os.path.lexists(work):
            raise ValueError("invalid job initialization")
        control.mkdir(mode=0o700)
        work.mkdir(mode=0o700)
        (control / "binding").write_text(workspace_key(work, owner))
        (control / "owner").write_text(owner)
    fd = os.open(control, os.O_DIRECTORY | os.O_NOFOLLOW)
    check_binding(control, fd, owner)
    if action == "retire":
        (control / "cancel").touch()
        deadline = time.monotonic() + 7
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)
        if os.path.lexists(control / "busy"):
            confirm_exit(control, fd, owner, min(deadline, time.monotonic() + 2))
        check_binding(control, fd, owner)
        if os.path.lexists(work):
            shutil.rmtree(work)
        shutil.rmtree(control)
        return 0
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    check_binding(control, fd, owner)
    if (control / "cancel").exists():
        raise RuntimeError("closed job")
    if action not in ("open", "execute") or args[0] not in (
            "run", "seed-work", "collect-work", "seed-work-medium-v1", "collect-work-medium-v1"):
        raise ValueError("unsupported operation")
    operation = "initialize" if action == "open" else args[0]
    return launch(control, fd, owner, [operation, name, *args[1:]])


if sys.argv[1:] == ["init"]:
    init()
elif sys.argv[1:] == ["jobs"]:
    inventory()
else:
    sys.exit(main(*sys.argv[1:]))
