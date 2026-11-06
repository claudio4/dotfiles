FROM docker.io/termux/termux-docker:x86_64

# Termux won't run pkg as root. The image's entrypoint drops to its app user
# (system, uid 1000) when the container starts, but RUN skips it.
USER 1000:1000
RUN pkg install -y bun && apt-get clean

WORKDIR /work

# Back to root so the entrypoint can start what the image needs before
# dropping to the app user itself.
USER root

CMD ["bash"]
