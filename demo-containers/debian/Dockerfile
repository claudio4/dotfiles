FROM docker.io/library/debian:latest
RUN apt-get update && apt-get install -y sudo adduser unzip curl ca-certificates && rm -rf /var/lib/apt/lists/*

# Bun's build for the architecture the image is built for
RUN case "$(uname -m)" in \
        x86_64) arch=x64 ;; \
        aarch64) arch=aarch64 ;; \
        *) echo "No Bun build for $(uname -m)" >&2; exit 1 ;; \
    esac && \
    curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/latest/download/bun-linux-$arch.zip" && \
    unzip -j /tmp/bun.zip "bun-linux-$arch/bun" -d /usr/local/bin && \
    rm /tmp/bun.zip && \
    chmod +x /usr/local/bin/bun

WORKDIR /work

RUN groupadd --gid 1000 user && \
    adduser --disabled-password --gecos '' --uid 1000 --gid 1000 user && \
    usermod -aG sudo user && \
    echo '%sudo ALL=(ALL) NOPASSWD:ALL' >> /etc/sudoers && \
    chown user:user /work

USER user

CMD ["/bin/bash"]
