import { commandExists } from "internal/cmd";
import { copy } from "internal/fs";
import { InstallPriority, installWithSystemPackageManager } from "internal/package-manager";
import { BaseTask } from "internal/task";
import { getConfigHome } from "internal/user";
import { markAsErrorHandled } from "internal/utils";
import { join } from "path";

/**
 * Ensures git is installed, via the system package manager. Git is never
 * brewed: Homebrew itself needs git first, so the system manager is always
 */
export async function ensureGit(priority: number = InstallPriority.BLOCKING): Promise<void> {
  if (commandExists("git")) return;
  await installWithSystemPackageManager(["git"], priority);
}

class GitTask extends BaseTask {
  override id = "git";
  override async _execute(): Promise<void> {
    let installPromise;
    if (!commandExists("git")) {
      // we double check but this way we are consistent with other tasks
      installPromise = ensureGit();
      markAsErrorHandled(installPromise);
    }

    this.setMessage("Copy config");
    await copy(join(import.meta.dir, "gitconfig"), join(getConfigHome(), "git", "config"));

    if (installPromise) {
      this.setMessage("Install git");
      await installPromise;
    }
  }
}

export default new GitTask();
