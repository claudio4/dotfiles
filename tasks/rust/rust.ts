import { commandExists, spawn } from "internal/cmd";
import { ensureLine } from "internal/fs";
import { install, InstallPriority } from "internal/package-manager";
import { BaseTask } from "internal/task";
import { getDataHome, getHome } from "internal/user";
import { isUnixLike, markAsErrorHandled } from "internal/utils";
import { join } from "node:path";

class RustTask extends BaseTask {
  override id = "rust";
  options = {
    addToDotProfile: true,
    toolchain: "stable",
    cargoHome: join(getDataHome(), "cargo"),
    rustupHome: join(getDataHome(), "rustup"),
  };
  override async _execute(): Promise<void> {
    let installPromise;
    if (!commandExists("rustup")) {
      installPromise = install(["rustup"], InstallPriority.BACKGROUND);
      markAsErrorHandled(installPromise);
    }

    if (this.options.addToDotProfile && isUnixLike) {
      this.setMessage("Add Cargo to .profile");
      await ensureLine(
        join(getHome(), ".profile"),
        `export CARGO_HOME="${this.options.cargoHome}"\nexport RUSTUP_HOME="${this.options.rustupHome}"\nexport PATH="$CARGO_HOME/bin:$PATH"`,
      );
    }

    if (installPromise) {
      this.setMessage("Install rustup");
      await installPromise;
    }

    // A bare rustup install ships no compiler: ensure the toolchain itself,
    // installed into the XDG homes above (rustup honors both env vars).
    // Idempotent (already-installed toolchains exit 0).
    this.setMessage(`Install Rust toolchain (${this.options.toolchain})`);
    const toolchain = await spawn(
      ["rustup", "toolchain", "install", this.options.toolchain, "--profile", "minimal"],
      {
        throwOnError: false,
        env: {
          CARGO_HOME: this.options.cargoHome,
          RUSTUP_HOME: this.options.rustupHome,
        },
      },
    );
    if (toolchain.exitCode !== 0) {
      throw new Error(`Failed to install Rust toolchain: ${toolchain.stderr || toolchain.stdout}`);
    }
  }
}

export default new RustTask();
