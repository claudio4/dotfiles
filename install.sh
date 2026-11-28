#!/bin/bash
set -eu

DOTFILES_REPO="${DOTFILES_REPO:-https://github.com/claudio4/dotfiles.git}"
DOTFILES_BRANCH="${DOTFILES_BRANCH:-v3}"

# Use provided dir if any, otherwise use ~/dev/claudio4/dotfiles on desktops
# and .local/share/dotfiles on servers.
if [ -z "${DOTFILES_DIR:-}" ]; then
    if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
        DOTFILES_DIR="$HOME/Documents/dev/claudio4/dotfiles"
    else
        DOTFILES_DIR="$HOME/.local/share/dotfiles"
    fi
fi

# --- Resolve SCRIPT_DIR -------------------------------------------------------
# Detect if we're running from the repo on disk, or piped/sourced
# (e.g. `curl ... | bash`, `bash <(wget ...)`, `eval <(curl ...)`)

SCRIPT_DIR=""

# $0 points to a real file — check if it lives alongside install.ts
if [ -f "$0" ]; then
    CANDIDATE="$(cd "$(dirname "$0")" && pwd)"
    if [ -f "$CANDIDATE/install.ts" ]; then
        SCRIPT_DIR="$CANDIDATE"
    fi
fi

# If we couldn't resolve it, we're being piped/sourced — clone the repo
if [ -z "$SCRIPT_DIR" ]; then
    echo "Bootstrap mode: no local checkout detected."

    if ! command -v git >/dev/null 2>&1; then
        echo "Error: git is required in bootstrap mode." >&2
        exit 1
    fi

    if [ -d "$DOTFILES_DIR/.git" ]; then
        CURRENT_BRANCH="$(git -C "$DOTFILES_DIR" symbolic-ref --short -q HEAD || true)"
        if [ "$CURRENT_BRANCH" != "$DOTFILES_BRANCH" ]; then
            echo "Warning: $DOTFILES_DIR is on '${CURRENT_BRANCH:-a detached HEAD}', not '$DOTFILES_BRANCH'. Not updating it." >&2
        else
            echo "Updating existing dotfiles clone in $DOTFILES_DIR ..."
            # Files edited through their symlinks (Zed's settings, say) can block
            # the update. Run with the checkout as it is rather than not at all.
            if ! git -C "$DOTFILES_DIR" pull --quiet --ff-only origin "$DOTFILES_BRANCH"; then
                echo "Warning: could not update $DOTFILES_DIR. Using it as it is." >&2
            fi
        fi
    else
        echo "Cloning dotfiles into $DOTFILES_DIR ..."
        mkdir -p "$(dirname "$DOTFILES_DIR")"
        git clone -b "$DOTFILES_BRANCH" "$DOTFILES_REPO" "$DOTFILES_DIR"
    fi

    SCRIPT_DIR="$DOTFILES_DIR"

    if [ ! -f "$SCRIPT_DIR/install.ts" ]; then
        echo "Error: install.ts not found in $SCRIPT_DIR after clone." >&2
        exit 1
    fi
fi

# --- Locate or download Bun ---------------------------------------------------

BUN=""

# 1) Check if bun is already in PATH
if command -v bun >/dev/null 2>&1; then
    BUN="bun"
# 2) Check if a local bun binary exists in the script directory
elif [ -x "$SCRIPT_DIR/bun" ]; then
    BUN="$SCRIPT_DIR/bun"
fi

# 3) If still not found, download it
if [ -z "$BUN" ]; then
    echo "Bun not found. Downloading..."

    # Check for required tools before starting the download
    if ! command -v unzip >/dev/null 2>&1; then
        echo "Error: unzip is required to extract the Bun binary but was not found." >&2
        exit 1
    fi

    if command -v curl >/dev/null 2>&1; then
        DOWNLOADER="curl"
    elif command -v wget >/dev/null 2>&1; then
        DOWNLOADER="wget"
    else
        echo "Error: Neither curl nor wget is available." >&2
        exit 1
    fi

    # Detect OS
    OS="$(uname -s)"
    case "$OS" in
        Linux)  OS_TAG="linux" ;;
        Darwin) OS_TAG="darwin" ;;
        *)
            echo "Error: Unsupported operating system: $OS" >&2
            exit 1
            ;;
    esac

    # Detect architecture
    ARCH="$(uname -m)"
    case "$ARCH" in
        x86_64|amd64)   ARCH_TAG="x64" ;;
        aarch64|arm64)   ARCH_TAG="aarch64" ;;
        *)
            echo "Error: Unsupported architecture: $ARCH" >&2
            exit 1
            ;;
    esac

    TARGET="bun-${OS_TAG}-${ARCH_TAG}"

    # Termux runs on Android's libc, not glibc, so it needs Bun's Android build.
    if [ "$OS_TAG" = "linux" ] && [ "$(uname -o 2>/dev/null)" = "Android" ]; then
        TARGET="${TARGET}-android"
    fi

    # The regular x64 build needs AVX2; older CPUs need the baseline build.
    if [ "$ARCH_TAG" = "x64" ]; then
        HAS_AVX2=1
        if [ "$OS_TAG" = "linux" ]; then
            grep -qw avx2 /proc/cpuinfo 2>/dev/null || HAS_AVX2=0
        else
            sysctl -n machdep.cpu.leaf7_features 2>/dev/null | grep -qw AVX2 || HAS_AVX2=0
        fi
        [ "$HAS_AVX2" = 1 ] || TARGET="${TARGET}-baseline"
    fi

    RELEASE_URL="https://github.com/oven-sh/bun/releases/latest/download"
    URL="$RELEASE_URL/${TARGET}.zip"
    ZIP_PATH="$SCRIPT_DIR/${TARGET}.zip"
    SUMS_PATH="$SCRIPT_DIR/bun-SHASUMS256.txt"

    download() {
        if [ "$DOWNLOADER" = "curl" ]; then
            curl -fsSL -o "$2" "$1"
        else
            wget -qO "$2" "$1"
        fi
    }

    echo "Downloading Bun from $URL ..."
    download "$URL" "$ZIP_PATH"
    download "$RELEASE_URL/SHASUMS256.txt" "$SUMS_PATH"

    # Verify the download against the checksums Bun publishes with each release.
    EXPECTED="$(awk -v f="${TARGET}.zip" '$2 == f { print $1 }' "$SUMS_PATH")"
    if command -v sha256sum >/dev/null 2>&1; then
        ACTUAL="$(sha256sum "$ZIP_PATH" | awk '{ print $1 }')"
    elif command -v shasum >/dev/null 2>&1; then
        ACTUAL="$(shasum -a 256 "$ZIP_PATH" | awk '{ print $1 }')"
    else
        rm -f "$ZIP_PATH" "$SUMS_PATH"
        echo "Error: sha256sum or shasum is needed to verify the Bun download." >&2
        exit 1
    fi
    rm -f "$SUMS_PATH"
    if [ -z "$EXPECTED" ] || [ "$ACTUAL" != "$EXPECTED" ]; then
        rm -f "$ZIP_PATH"
        echo "Error: the Bun download does not match its published checksum." >&2
        exit 1
    fi

    # Extract the binary
    unzip -oqj "$ZIP_PATH" "${TARGET}/bun" -d "$SCRIPT_DIR"
    chmod +x "$SCRIPT_DIR/bun"

    # Clean up the zip
    rm -f "$ZIP_PATH"

    echo "Bun downloaded successfully to $SCRIPT_DIR/bun"
    BUN="$SCRIPT_DIR/bun"
fi

# --- Run install.ts -----------------------------------------------------------

# shellcheck disable=SC2086
exec "$BUN" run "$SCRIPT_DIR/install.ts" ${DOTFILES_ARGS:-} "$@"
