import { commandExists } from "internal/cmd";
import { ensureGit } from "tasks/git/git";
import { copy } from "internal/fs";
import { gitClone } from "internal/git-clone";
import { installWithSystemPackageManager, InstallPriority } from "internal/package-manager";
import { BaseTask } from "internal/task";
import { getConfigHome, getHome } from "internal/user";
import { markAsErrorHandled } from "internal/utils";
import { join } from "node:path";

class VimTask extends BaseTask {
  override id = "vim";
  options = {};
  override async _execute(): Promise<void> {
    let installPromise;
    if (!commandExists("vim")) {
      installPromise = installWithSystemPackageManager(["vim"], InstallPriority.BACKGROUND);
      markAsErrorHandled(installPromise);
    }

    this.setMessage("Copy config files");
    const vimFolder = join(getConfigHome(), "vim");
    // Vim only auto-loads plugin/**/*.vim and pack/*/start/*
    const pluginFolder = join(vimFolder, "plugin");
    const packStartFolder = join(vimFolder, "pack", "plugins", "start");

    await copy(join(import.meta.dir, "vimrc"), join(vimFolder, "vimrc"));
    await copy(join(import.meta.dir, "keybinds.vim"), join(pluginFolder, "keybinds.vim"));
    await copy(join(import.meta.dir, "osc52.vim"), join(pluginFolder, "osc52.vim"));

    if (!commandExists("git")) {
      this.setMessage("Install git");
      await ensureGit();
    }

    const vimPoliglotPromise = gitClone({
      url: "https://github.com/sheerun/vim-polyglot.git",
      destination: join(packStartFolder, "vim-polyglot"),
      shallow: true,
      update: true,
    });
    markAsErrorHandled(vimPoliglotPromise);

    this.setMessage("Install editorconfig-vim");
    await gitClone({
      url: "https://github.com/editorconfig/editorconfig-vim.git",
      destination: join(packStartFolder, "editorconfig-vim"),
      shallow: true,
      update: true,
    });

    this.setMessage("Install vim-polyglot");
    await vimPoliglotPromise;

    this.setMessage("Install vim");
    await installPromise;
  }
}

export default new VimTask();
