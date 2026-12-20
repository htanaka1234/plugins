import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

release = json.loads(Path("/opt/pstack-release.json").read_text())
url = release["url"]
digest = release["sha512"]
archive_path = {
    "amd64": "linux-x64/cli_linux_x64.tar.gz",
    "arm64": "linux-arm/cli_linux_arm64.tar.gz",
}.get(os.getenv("TARGETARCH"))
if not archive_path or not re.fullmatch(
    r"https://storage\.googleapis\.com/antigravity-public/antigravity-cli/[\w.-]+/" + re.escape(archive_path), url
):
    raise SystemExit("Unexpected agy release URL")
if os.getenv("EXPECTED_SHA512") and os.environ["EXPECTED_SHA512"] != digest:
    raise SystemExit("Release changed during the build")

binary = Path("/usr/local/bin/agy")
with tempfile.TemporaryDirectory() as directory:
    archive = Path(directory) / "cli.tar.gz"
    subprocess.run(["curl", "-fsS", "--retry", "2", "--max-time", "180", "-o", archive, url], check=True)
    with archive.open("rb") as source:
        if hashlib.file_digest(source, "sha512").hexdigest() != digest:
            raise SystemExit("Invalid agy release checksum")
    with tarfile.open(archive, "r:gz") as package:
        entry, = [item for item in package if item.isfile() and item.name in ("antigravity", "./antigravity")]
        with package.extractfile(entry) as source, binary.open("xb") as output:
            shutil.copyfileobj(source, output)
binary.chmod(0o755)
if subprocess.check_output([binary, "--version"], text=True).strip() != release["version"]:
    raise SystemExit("Unexpected agy release version")
