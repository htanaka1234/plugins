"""Run against the offline fault image only. Exercise the unmodified guest guard."""
import base64
import errno
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

assert os.getuid() == 10001 and not os.environ.get("PSTACK_AGY_EGRESS")
assert set(os.listdir("/sys/class/net")) == {"lo"}
guest = "/opt/pstack/guest"
assert subprocess.check_output([guest, "ready"]).strip() == b"empty"
job = uuid.uuid4().hex
owner = f"{os.getpid()}." + os.urandom(32).hex()
methods = {"direct", "sh", "bash", "python", "loader", "execveat"}

# Same mock CLI and image, outside the job policy, without credentials.
with tempfile.TemporaryDirectory(dir="/tmp") as cwd:
    target = Path(cwd) / "east/input"
    target.parent.mkdir()
    target.write_text("before")
    result = subprocess.check_output(["/usr/local/bin/agy", "--no-server", "--exec-control"], cwd=cwd)
    assert json.loads(result) == dict.fromkeys(methods, 0)
    assert target.read_text() == "after"

subprocess.run([guest, "restore"], input=b"fixture", check=True)
subprocess.check_call([guest, "open", job, owner, "run", "10", "--version"])


def execute(action, *args, data=None):
    return subprocess.check_output([guest, "execute", job, owner, action, "15", *args], input=data)


try:
    execute("seed-work", data=b'[["east/input","YmVmb3Jl",false]]')
    result = json.loads(execute("run", "--exec-control"))
    print(result)
    assert result == dict.fromkeys(methods, errno.EPERM)
    files = json.loads(execute("collect-work", data=b'[["east/input",null,false]]'))
    assert files == [base64.b64encode(b"after").decode()]
finally:
    subprocess.check_call([guest, "retire", job, owner])

# The direct guest entry point has no tree listener. Its one-shot listener
# disappears on exec. glibc can retry ENOSYS via execve, also denied.
job = uuid.uuid4().hex
try:
    subprocess.check_call([guest, "run", job, "10", "--version"])
    subprocess.run([guest, "seed-work", job, "10"], check=True,
                   input=b'[["east/input","YmVmb3Jl",false]]')
    result = json.loads(subprocess.check_output([guest, "run", job, "10", "--exec-control"]))
    print(result)
    assert result.pop("execveat") in (errno.ENOSYS, errno.EPERM)
    assert result == dict.fromkeys(methods - {"execveat"}, errno.EPERM)
finally:
    subprocess.check_call([guest, "clean", job])
