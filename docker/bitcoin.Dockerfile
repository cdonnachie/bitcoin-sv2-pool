FROM debian:bookworm-slim

ARG BITCOIN_VERSION=30.2
# BuildKit fills TARGETARCH with the platform being built for (amd64, arm64, riscv64).
# Declare it with no default: a default silently shadows the value BuildKit supplies,
# which would put an x86_64 Core inside an image tagged arm64. Bitcoin Core names its
# release tarballs by GNU architecture instead, so map between the two -- a Raspberry
# Pi 5 or an Apple Silicon host needs the aarch64 build.
ARG TARGETARCH

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64)   arch=x86_64 ;; \
      arm64)   arch=aarch64 ;; \
      riscv64) arch=riscv64 ;; \
      *) echo "No Bitcoin Core release build for TARGETARCH=$TARGETARCH" >&2; exit 1 ;; \
    esac; \
    archive="bitcoin-${BITCOIN_VERSION}-${arch}-linux-gnu.tar.gz"; \
    url="https://bitcoincore.org/bin/bitcoin-core-${BITCOIN_VERSION}"; \
    curl --fail --location --retry 3 "$url/$archive" -o "/tmp/$archive"; \
    curl --fail --location --retry 3 "$url/SHA256SUMS" -o /tmp/SHA256SUMS; \
    cd /tmp; \
    grep " $archive\$" SHA256SUMS | sha256sum --check --strict -; \
    mkdir -p /opt/bitcoin; \
    tar -xzf "$archive" -C /opt/bitcoin --strip-components=1; \
    rm "$archive" SHA256SUMS; \
    groupadd --gid 1000 bitcoin; \
    useradd --uid 1000 --gid bitcoin --create-home bitcoin; \
    mkdir -p /data; \
    chown bitcoin:bitcoin /data

ENV PATH="/opt/bitcoin/bin:${PATH}"
USER bitcoin
VOLUME ["/data"]
ENTRYPOINT ["bitcoin", "-m", "node"]
CMD ["-datadir=/data", "-server=1", "-ipcbind=unix", "-disablewallet=1", "-printtoconsole=1"]
