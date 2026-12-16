FROM debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    ffmpeg \
    openssh-client \
  && rm -rf /var/lib/apt/lists/*

ARG KINOSYNC_REPO=wanjohimoses26/kinosync
ARG TARGETARCH

RUN case "${TARGETARCH}" in \
      amd64) ASSET="kinosync-linux-x86_64" ;; \
      arm64) ASSET="kinosync-linux-aarch64" ;; \
      *) echo "Unsupported arch: ${TARGETARCH}" && exit 1 ;; \
    esac \
 && curl -fsSL "https://github.com/${KINOSYNC_REPO}/releases/latest/download/${ASSET}" -o /usr/local/bin/kinosync \
 && chmod +x /usr/local/bin/kinosync

VOLUME ["/root/.kinosync"]
EXPOSE 4280

ENTRYPOINT ["/usr/local/bin/kinosync"]
CMD ["serve", "--port", "4280"]
