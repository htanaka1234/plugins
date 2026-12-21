FROM docker.io/library/debian:bookworm-slim AS guest
ARG TARGETARCH
RUN test "$(dpkg --print-architecture)" = "$TARGETARCH" \
 && (test "$TARGETARCH" = amd64 || test "$TARGETARCH" = arm64) \
 && apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      perl-base python3 ca-certificates dbus gnome-keyring libsecret-tools curl \
 && dbus-uuidgen --ensure && useradd -m -u 10001 tester
COPY guest guard.pl exec-once.py pstack-terminal.md pstack-worker.md work-copy.py jobs.py egress.py /opt/pstack/
RUN sed -i 's/\r$//' /opt/pstack/* && chmod 0555 /opt/pstack/guest \
 && install -d -m 0700 -o 10001 -g 10001 /opt/pstack/socket
ENV HOME=/home/tester XDG_RUNTIME_DIR=/home/tester/run DBUS_SESSION_BUS_ADDRESS=unix:path=/home/tester/run/bus
USER 10001:10001
WORKDIR /tmp
ENTRYPOINT ["/opt/pstack/guest","boot"]

FROM guest
USER root
ARG TARGETARCH
ADD https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_${TARGETARCH}.json /opt/pstack-release.json
ARG EXPECTED_SHA512
COPY install-agy.py /opt/install-agy.py
RUN python3 -I /opt/install-agy.py && chmod 0444 /opt/pstack-release.json
USER 10001:10001
RUN --network=none python3 -I -c 'import json, subprocess, sys; sys.exit(subprocess.check_output(["/usr/local/bin/agy", "--version"], text=True).strip() != json.load(open("/opt/pstack-release.json"))["version"])'
