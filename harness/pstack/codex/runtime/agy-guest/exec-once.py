"""Trusted Landlock entry point. No further program launches after startup."""
import ctypes as c
import errno
import fcntl
import os
import runpy
import struct
import sys
import threading


# Linux UAPI for the two guest architectures. Reject other syscall ABIs
# (including x32) rather than interpreting their syscall numbers as native.
arch, seccomp, execve, execveat = {
    "x86_64": (0xC000003E, 317, 59, 322),
    "aarch64": (0xC00000B7, 277, 221, 281),
}[os.uname().machine]
libc = c.CDLL(None, use_errno=True)
ALLOW = 0x7FFF0000
NOTIFY = 0x7FC00000
DENY = 0x00050000 | errno.EPERM


def restrict(launch):
    # A supervised launch already has the jobs.py notification filter.
    supervised = (launch and libc.syscall(execveat, -7777, b"", 0, 0, 0) == -1
                  and c.get_errno() == 1234)
    rules = [
        (0x20, 0, 0, 4),             # load arch
        (0x15, 1, 0, arch),
        (0x06, 0, 0, DENY),
        (0x20, 0, 0, 0),             # load syscall number
        (0x35, 1, 0, 0x40000000),    # x32
        (0x15, 0, 1, execve),
        (0x06, 0, 0, DENY),
        (0x15, 0, 1, execveat),
        (0x06, 0, 0, ALLOW if supervised else NOTIFY if launch else DENY),
        (0x06, 0, 0, ALLOW),
    ]
    code = c.create_string_buffer(b"".join(struct.pack("HBBI", *rule) for rule in rules))
    program = struct.pack("HP", len(rules), c.addressof(code))
    # SECCOMP_SET_MODE_FILTER, optionally SECCOMP_FILTER_FLAG_NEW_LISTENER.
    fd = libc.syscall(seccomp, 1, 8 if launch and not supervised else 0, program)
    if fd < 0:
        raise OSError(c.get_errno(), "cannot restrict guest exec")
    return None if supervised else fd


def permit_start(fd):
    # Only trusted code is running, with a fixed target and no mutable
    # request from another process. Never service a second notification.
    try:
        request = bytearray(80)
        fcntl.ioctl(fd, 0xC0502100, request)  # SECCOMP_IOCTL_NOTIF_RECV
        key, tid, flags, nr, abi = struct.unpack_from("QIIiI", request)
        if (tid, flags, nr, abi) != (os.getpid(), 0, execveat, arch):
            os._exit(125)
        # SECCOMP_USER_NOTIF_FLAG_CONTINUE. With the listener closed, all
        # subsequent execveat calls (including in descendants) fail with ENOSYS.
        fcntl.ioctl(fd, 0xC0182101, struct.pack("QqiI", key, 0, 0, 1))
    except BaseException:
        os._exit(125)
    finally:
        os.close(fd)


if sys.argv[1] == "copy":
    restrict(False)
    sys.argv = ["/opt/pstack/work-copy.py", sys.argv[2]]
    runpy.run_path(sys.argv[0], run_name="__main__")
elif sys.argv[1] == "agy":
    args = [b"/usr/local/bin/agy", b"--no-server", *map(os.fsencode, sys.argv[2:])]
    argv = (c.c_char_p * (len(args) + 1))(*args)
    listener = restrict(True)
    if listener is not None:
        os.set_inheritable(listener, False)
        threading.Thread(target=permit_start, args=(listener,), daemon=True).start()
    # CDLL releases the GIL while the kernel waits for the one-shot reply.
    libc.syscall(execveat, -100, args[0], argv, c.POINTER(c.c_char_p).in_dll(libc, "environ"), 0)
    os._exit(125)
else:
    sys.exit(125)
