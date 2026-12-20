"""Loopback relay for the offline guest and CONNECT filter for its sidecar."""

import asyncio
from io import BytesIO
import os
import sys


SOCKET = "/opt/pstack/socket/proxy.sock"
LOCAL = ("127.0.0.1", 3128)
HEALTH = b"GET /health HTTP/1.0\r\n\r\n"
READY = b"HTTP/1.0 204 No Content\r\n\r\n"
HOSTS = (
    "accounts.google.com",
    "oauth2.googleapis.com",
    "www.googleapis.com",
    "antigravity.google",
    "cloudcode-pa.googleapis.com",
    "daily-cloudcode-pa.googleapis.com",
    "aicode.googleapis.com",
    "businessaicode.googleapis.com",
)
CONNECT = {f"CONNECT {host}:443 HTTP/{version}".encode(): host
           for host in HOSTS for version in ("1.0", "1.1")}


def take(stream, count):
    data = stream.read(count)
    if len(data) != count:
        raise ValueError("short TLS field")
    return data


def vector(stream, width):
    return take(stream, int.from_bytes(take(stream, width), "big"))


def matches_sni(record, host):
    # Accept one complete ClientHello with a single visible server name.
    message = BytesIO(record)
    if take(message, 1) != b"\x01":
        return False
    hello = BytesIO(vector(message, 3))
    take(hello, 34)  # legacy_version and random
    vector(hello, 1)  # session ID
    vector(hello, 2)  # cipher suites
    vector(hello, 1)  # compression methods
    extensions = BytesIO(vector(hello, 2))
    if message.read() or hello.read():
        return False
    found = False
    while kind := extensions.read(2):
        payload = BytesIO(vector(extensions, 2))
        if kind == b"\xfe\x0d":  # encrypted ClientHello
            return False
        if kind == b"\x00\x00":
            names = BytesIO(vector(payload, 2))
            if found or payload.read() or take(names, 1) != b"\x00":
                return False
            if vector(names, 2) != host.encode() or names.read():
                return False
            found = True
    return found


async def connect(reader, writer):
    request = await reader.readuntil(b"\r\n\r\n")
    if request == HEALTH:
        writer.write(READY)
        return
    host = CONNECT.get(request.partition(b"\r\n")[0])
    if not host:
        writer.write(b"HTTP/1.1 403 Forbidden\r\n\r\n")
        return
    writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
    header = await reader.readexactly(5)
    size = int.from_bytes(header[3:], "big")
    if header[:3] not in (b"\x16\x03\x01", b"\x16\x03\x03") or size > 16384:
        return
    record = await reader.readexactly(size)
    if not matches_sni(record, host):
        return
    remote, upstream = await asyncio.open_connection(host, 443)
    upstream.write(header + record)
    return remote, upstream


async def copy(reader, writer):
    while data := await reader.read(65536):
        writer.write(data)
        await writer.drain()


async def handle(reader, writer):
    upstream = None
    tasks = []
    try:
        async with asyncio.timeout(15):
            if sys.argv[1] == "proxy":
                pair = await connect(reader, writer)
                if not pair:
                    return
                remote, upstream = pair
            else:
                remote, upstream = await asyncio.open_unix_connection(SOCKET)
        tasks = [asyncio.create_task(copy(reader, upstream)),
                 asyncio.create_task(copy(remote, writer))]
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        pass
    finally:
        writer.close()
        if upstream:
            upstream.close()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def check():
    for _ in range(30):
        try:
            async with asyncio.timeout(0.5):
                reader, writer = await asyncio.open_connection(*LOCAL)
                try:
                    writer.write(HEALTH)
                    if await reader.readexactly(len(READY)) == READY:
                        return
                finally:
                    writer.close()
        except (OSError, asyncio.IncompleteReadError):
            pass
        await asyncio.sleep(0.1)
    raise SystemExit("agy egress proxy unavailable")


async def main(mode):
    if mode == "check":
        return await check()
    if mode == "proxy":
        os.umask(0o077)
        server = await asyncio.start_unix_server(handle, SOCKET, limit=8192)
    elif mode == "relay":
        server = await asyncio.start_server(handle, *LOCAL)
    else:
        raise SystemExit("invalid egress mode")
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
