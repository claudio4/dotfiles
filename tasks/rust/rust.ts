import { commandExists, spawn, which } from "internal/cmd";
import { ensureLine, mkdir } from "internal/fs";
import { downloadFile } from "internal/net";
import { BaseTask } from "internal/task";
import { getCacheHome, getDataHome, getHome } from "internal/user";
import { isUnixLike } from "internal/utils";
import { chmod } from "node:fs/promises";
import { join } from "node:path";

const RUSTUP_DIST_URL = "https://static.rust-lang.org/rustup/dist";

/**
 * The rustup release target for this platform, e.g.
 * "x86_64-unknown-linux-gnu". Returns null for unsupported platforms.
 */
function rustupTarget(): { triple: string; binary: string } | null {
  let arch: string;
  switch (process.arch) {
    case "x64":
      arch = "x86_64";
      break;
    case "arm64":
      arch = "aarch64";
      break;
    case "ia32":
      arch = "i686";
      break;
    default:
      return null;
  }

  switch (process.platform) {
    case "linux":
      return { triple: `${arch}-unknown-linux-gnu`, binary: "rustup-init" };
    case "darwin":
      return { triple: `${arch}-apple-darwin`, binary: "rustup-init" };
    case "win32":
      return { triple: `${arch}-pc-windows-msvc`, binary: "rustup-init.exe" };
    default:
      return null;
  }
}

/**
 * Downloads the rustup installer for this platform, verifying it against the
 * checksum published next to it. Distro packages of "rustup" vary wildly in
 * version and content, so the upstream installer is used instead.
 */
async function downloadRustupInit(cacheDir: string): Promise<string> {
  const target = rustupTarget();
  if (!target) {
    throw new Error(`Unsupported platform for rustup: ${process.platform}/${process.arch}`);
  }

  const baseUrl = `${RUSTUP_DIST_URL}/${target.triple}/${target.binary}`;
  const checksumResponse = await fetch(`${baseUrl}.sha256`);
  if (!checksumResponse.ok) {
    throw new Error(`Failed to fetch rustup checksum: ${checksumResponse.status} ${checksumResponse.statusText}`);
  }

  // The checksum file is in sha256sum format: "<hash> *./rustup-init"
  const hash = (await checksumResponse.text()).trim().split(/\s+/)[0] ?? "";
  if (!/^[0-9a-f]{64}$/i.test(hash)) {
    throw new Error(`Unexpected rustup checksum format from ${baseUrl}.sha256`);
  }

  const destination = join(cacheDir, target.binary);
  await downloadFile(baseUrl, destination, { hash });
  return destination;
}

class RustTask extends BaseTask {
  override id = "rust";
  options = {
    /** Set CARGO_HOME, RUSTUP_HOME and PATH in ~/.profile and in the bash, zsh and fish configs */
    addToDotProfile: true,
    toolchain: "stable",
    cargoHome: join(getDataHome(), "cargo"),
    rustupHome: join(getDataHome(), "rustup"),
  };
  override async _execute(): Promise<void> {
    const env = {
      CARGO_HOME: this.options.cargoHome,
      RUSTUP_HOME: this.options.rustupHome,
    };

    if (this.options.addToDotProfile && isUnixLike) {
      this.setMessage("Add Cargo to .profile");
      await ensureLine(
        join(getHome(), ".profile"),
        `export CARGO_HOME="${this.options.cargoHome}"\nexport RUSTUP_HOME="${this.options.rustupHome}"\nexport PATH="$CARGO_HOME/bin:$PATH"`,
      );
    }

    if (!commandExists("rustup")) {
      const cacheDir = join(getCacheHome(), "rustup");
      await mkdir(cacheDir);

      this.setMessage("Download rustup");
      const installer = await downloadRustupInit(cacheDir);
      if (process.platform !== "win32") {
        await chmod(installer, 0o755);
      }

      // Install rustup without a toolchain: the toolchain is installed below
      // so both paths (fresh install and pre-existing rustup) behave the same.
      // --no-modify-path: the profile is managed above.
      this.setMessage("Install rustup");
      const init = await spawn(
        [installer, "-y", "--no-modify-path", "--profile", "minimal", "--default-toolchain", "none"],
        { env, throwOnError: false },
      );
      if (init.exitCode !== 0) {
        throw new Error(`Failed to install rustup: ${init.stderr || init.stdout}`);
      }
    }

    // A rustup without a toolchain has no compiler: ensure the toolchain
    // itself (idempotent, and sets the default when none is configured).
    this.setMessage(`Install Rust toolchain (${this.options.toolchain})`);
    // A pre-existing rustup may live outside CARGO_HOME (e.g. a distro package).
    const rustup =
      which("rustup") ?? join(this.options.cargoHome, "bin", process.platform === "win32" ? "rustup.exe" : "rustup");
    const toolchain = await spawn(
      [rustup, "toolchain", "install", this.options.toolchain, "--profile", "minimal"],
      { env, throwOnError: false },
    );
    if (toolchain.exitCode !== 0) {
      throw new Error(`Failed to install Rust toolchain: ${toolchain.stderr || toolchain.stdout}`);
    }
  }
}

export default new RustTask();
