import base64
import json
import os
import re
import stat
import sys
from contextlib import contextmanager
from pathlib import Path


MEDIUM = "-medium-v1"
EXPANDED = sys.argv[1] in ("seed-work" + MEDIUM, "collect-work" + MEDIUM)
MAX_PATHS = 128 if EXPANDED else 64
MAX_FILE = (256 if EXPANDED else 128) * 1024
MAX_TOTAL = 4 * MAX_FILE
MAX_PACKET = 2 * MAX_TOTAL
CONTROL = (".agents", "agents", "pstack-terminal.md")
SCOPE = "worker-scope"
OPEN_DIR = os.O_DIRECTORY | os.O_NOFOLLOW
BLOCKED = re.compile(
    r"^(?:\.git|git~1|\.(?:agents|claude|codex|gemini|mcp\.json|gitattributes|gitignore|gitmodules)"
    r"|_agents?|(?:agents(?:\.override)?|claude(?:\.local)?|gemini)\.md)$",
    re.IGNORECASE,
)
DEVICE = re.compile(r"^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)", re.IGNORECASE)


def packet(raw, seed=False):
    if len(raw) > MAX_PACKET:
        raise ValueError
    rows = json.loads(raw)
    if type(rows) is not list or len(rows) > MAX_PATHS:
        raise ValueError
    entries = {}
    seen = set()
    total = 0
    for row in rows:
        if type(row) is not list or len(row) != 3:
            raise ValueError
        name, content, executable = row
        if type(name) is not str or type(executable) is not bool or len(name.encode("utf-16-le")) > 480:
            raise ValueError
        parts = tuple(name.split("/"))
        if any(not part or re.search(r'[\\<>:"|?*\x00-\x1f]|[ .]$', part) or BLOCKED.match(part)
               or DEVICE.match(part) or len(os.fsencode(part)) > 255 for part in parts):
            raise ValueError
        if name.lower() in seen:
            raise ValueError
        seen.add(name.lower())
        if content is not None:
            if not seed or type(content) is not str or len(content) > ((MAX_FILE + 2) // 3) * 4:
                raise ValueError
            data = base64.b64decode(content, validate=True)
            total += len(data)
            if len(data) > MAX_FILE or total > MAX_TOTAL or base64.b64encode(data).decode("ascii") != content:
                raise ValueError
            content = data
        entries[parts] = (content, executable)
    if any("/".join(parts[:i]).lower() in seen for parts in entries for i in range(1, len(parts))):
        raise ValueError
    return entries


@contextmanager
def directory(parent, parts=(), create=False):
    current = os.dup(parent)
    try:
        for part in parts:
            if create:
                try:
                    os.mkdir(part, mode=0o700, dir_fd=current)
                except FileExistsError:
                    pass
            child = os.open(part, OPEN_DIR, dir_fd=current)
            os.close(current)
            current = child
        yield current
    finally:
        os.close(current)


def read_file(parent, name, limit, executable=None):
    def validate(info):
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
            raise ValueError
        if executable is not None and bool(info.st_mode & stat.S_IXUSR) != executable:
            raise ValueError

    validate(os.stat(name, dir_fd=parent, follow_symlinks=False))
    fd = os.open(name, os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    with os.fdopen(fd, "rb") as stream:
        validate(os.fstat(fd))
        data = stream.read(limit + 1)
        validate(os.fstat(fd))
        if len(data) > limit:
            raise ValueError
        return data


def write_file(parent, name, data, executable=False):
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    fd = os.open(name, flags, 0o700 if executable else 0o600, dir_fd=parent)
    with os.fdopen(fd, "wb") as stream:
        stream.write(data)


def read_tree(work, entries, template):
    files = {}
    allowed_dirs = {parts[:i] for parts in (*entries, CONTROL) for i in range(1, len(parts))}
    total = 0

    def visit(parent, prefix):
        nonlocal total
        with os.scandir(parent) as listing:
            for item in listing:
                parts = (*prefix, item.name)
                if parts in allowed_dirs:
                    with directory(parent, (item.name,)) as child:
                        visit(child, parts)
                elif parts == CONTROL:
                    files[parts] = read_file(parent, item.name, len(template), False)
                elif parts in entries:
                    data = read_file(parent, item.name, min(MAX_FILE, MAX_TOTAL - total), entries[parts][1])
                    total += len(data)
                    files[parts] = data
                else:
                    raise ValueError

    visit(work, ())
    if files.pop(CONTROL, None) != template:
        raise ValueError
    return files


def copy_work(job, work, operation):
    worker = Path("/opt/pstack/pstack-worker.md").read_bytes()
    if operation == "check-work":
        with directory(work, CONTROL[:-1]) as parent:
            if read_file(parent, CONTROL[-1], len(worker), False) != worker:
                raise ValueError
        return

    seed = operation in ("seed-work", "seed-work" + MEDIUM)
    entries = packet(sys.stdin.buffer.read(MAX_PACKET + 1), seed=seed)
    manifest = [["/".join(parts), None, executable] for parts, (_, executable) in entries.items()]
    saved = json.dumps(["medium-v1", manifest] if EXPANDED else manifest).encode("ascii")
    if len(saved) > MAX_PACKET:
        raise ValueError
    if seed:
        read_tree(work, {}, Path("/opt/pstack/pstack-terminal.md").read_bytes())
        for parts, (data, executable) in entries.items():
            with directory(work, parts[:-1], create=True) as parent:
                if data is not None:
                    write_file(parent, parts[-1], data, executable)
        with directory(work, CONTROL[:-1]) as parent:
            os.unlink(CONTROL[-1], dir_fd=parent)
            write_file(parent, CONTROL[-1], worker)
        write_file(job, SCOPE, saved)
    else:
        if read_file(job, SCOPE, MAX_PACKET) != saved:
            raise ValueError
        files = read_tree(work, entries, worker)
        print(json.dumps([base64.b64encode(files[parts]).decode("ascii") if parts in files else None
                          for parts in entries]))


if __name__ == "__main__":
    try:
        job = os.open(".", OPEN_DIR)
        try:
            with directory(job, ("work",)) as work:
                copy_work(job, work, sys.argv[1])
        finally:
            os.close(job)
    except (OSError, ValueError, RecursionError):
        sys.exit("Invalid agy worker workspace or payload")
