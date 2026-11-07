FROM registry.opensuse.org/opensuse/tumbleweed:latest

RUN zypper ref && \
    zypper install -y -n unzip sudo curl && \
    zypper clean --all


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
    useradd --uid 1000 --gid 1000 -m user && \
    groupadd wheel || true && \
    usermod -aG wheel user && \
    echo '%wheel ALL=(ALL) NOPASSWD:ALL' >> /etc/sudoers && \
    chown user:user /work

USER user

CMD ["/bin/bash"]
