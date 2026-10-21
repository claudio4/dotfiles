import { install, InstallPriority } from "internal/package-manager";
import { isEnabled as isSudoEnabled, sudo } from "internal/sudo";
import { BaseTask } from "internal/task";
import { isDistro } from "internal/utils";

class ModernUtilsTask extends BaseTask {
  override id = "modern-utils";
  override async _execute(): Promise<void> {
    this.setMessage("Install utils");
    await install(["bat", "fzf", "zoxide", "ripgrep", "eza"], InstallPriority.BACKGROUND);

    // On Debian system for compatibility reasons with an old package the binary name is batcat
    // I do not really care for this old package, so I do a symbolic link to have the command available as
    // bat as usual.
    if (isSudoEnabled() && (await isDistro("debian"))) {
      const batcatPath = "/usr/bin/batcat";
      const batPath = "/usr/bin/bat";

      // The package may ship batcat, bat, or both.
      if (!(await Bun.file(batcatPath).exists())) return;
      // Already linked
      if (await Bun.file(batPath).exists()) return;

      const result = await sudo(["ln", "-s", batcatPath, batPath]);
      if (!result.success) {
        throw new Error(`Failed to link ${batPath} -> ${batcatPath}: ${result.stderr || result.stdout}`);
      }
    }
  }
}

export default new ModernUtilsTask();
