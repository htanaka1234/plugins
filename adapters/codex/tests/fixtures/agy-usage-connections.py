"""Record connection counts and optional aggregate traffic in a dedicated proxy."""
from datetime import datetime, timezone
from pathlib import Path
import sys
import time

traffic = "--traffic" in sys.argv[1:]
previous = None
last = None
deadline = time.monotonic() + 300
with open("/tmp/usage-connections", "x") as log:
    while time.monotonic() < deadline:
        if traffic:
            # Include all non-loopback traffic, without logging addresses or payloads.
            rx = tx = 0
            for row in Path("/proc/net/dev").read_text().splitlines()[2:]:
                interface, values = row.split(":", 1)
                if interface.strip() != "lo":
                    fields = values.split()
                    rx += int(fields[0])
                    tx += int(fields[8])
            if previous != (rx, tx):
                print("bytes", datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
                      rx, tx, file=log, flush=True)
                previous = (rx, tx)
        count = 0
        for name in ("tcp", "tcp6"):
            table = Path("/proc/net") / name
            if not table.exists():
                continue
            for row in table.read_text().splitlines()[1:]:
                fields = row.split()
                # Remote port 443, TCP_ESTABLISHED. No payload or address log.
                if fields[2].endswith(":01BB") and fields[3] == "01":
                    count += 1
        if last != count:
            print(datetime.now(timezone.utc).isoformat(timespec="milliseconds"), count, file=log, flush=True)
            last = count
        time.sleep(0.05)
