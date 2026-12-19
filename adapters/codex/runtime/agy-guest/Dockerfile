FROM docker.io/library/debian:bookworm-slim
RUN test "$(dpkg --print-architecture)" = amd64 \
 && apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      perl-base python3 ca-certificates dbus gnome-keyring libsecret-tools curl \
 && dbus-uuidgen --ensure && useradd -m -u 10001 tester
RUN curl -fsSL --retry 2 --max-time 180 \
      https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/linux-x64/cli_linux_x64.tar.gz -o /tmp/cli.tar.gz \
 && echo "30b9f46b8d3574f6b264ea4599d98ef026e32b46e0bcb1605221d8e2796968adf7ab5e5fafefde73719bca5fc3cc481fdc2716061d0463c76961533e3ebcf2c0  /tmp/cli.tar.gz" | sha512sum -c - \
 && tar -xzf /tmp/cli.tar.gz -C /tmp \
 && install /tmp/antigravity /usr/local/bin/agy && rm /tmp/cli.tar.gz /tmp/antigravity
COPY guest guard.pl pstack-terminal.md pstack-worker.md work-copy.py /opt/pstack/
RUN sed -i 's/\r$//' /opt/pstack/* && chmod 0555 /opt/pstack/guest && test "$(agy --version)" = 1.6.1
ENV HOME=/home/tester XDG_RUNTIME_DIR=/home/tester/run DBUS_SESSION_BUS_ADDRESS=unix:path=/home/tester/run/bus
USER 10001:10001
WORKDIR /tmp
ENTRYPOINT ["/opt/pstack/guest","boot"]
