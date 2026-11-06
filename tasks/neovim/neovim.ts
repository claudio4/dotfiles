import { commandExists } from "internal/cmd";
import { ensureGit } from "tasks/git/git";
import { mkdir } from "internal/fs";
import { gitClone } from "internal/git-clone";
import { install, InstallPriority } from "internal/package-manager";
import { BaseTask } from "internal/task";
import { getConfigHome } from "internal/user";
import { markAsErrorHandled } from "internal/utils";
import { join } from "node:path";

class NeovimTask extends BaseTask {
  override id = "neovim";
  override async _execute(): Promise<void> {
    let installPromise: Promise<void> | undefined;
    if (!commandExists("nvim")) {
      installPromise = install(
        // Termux's tree-sitter package includes the CLI.
        ["neovim", { pkg: "tree-sitter", default: "tree-sitter-cli" }],
        InstallPriority.BACKGROUND,
      );
      markAsErrorHandled(installPromise);
    }
    await mkdir(getConfigHome());
    this.setMessage("Install git");
    if (!commandExists("git")) {
      await ensureGit(InstallPriority.NORMAL);
    }
    this.setMessage("Clone nvim config");
    await gitClone({
      url: "https://github.com/claudio4/nvim-config.git",
      destination: join(getConfigHome(), "nvim"),
    });

    if (installPromise) {
      this.setMessage("Install neovim");
      await installPromise;
    }
  }
}

export default new NeovimTask();
