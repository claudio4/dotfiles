import { commandExists, which } from "internal/cmd";
import { getShellEnv, type ShellEnv } from "internal/shell-env";
import { BaseTask, getTask, isTaskRegistered, taskWillRun } from "internal/task";
import { compileTemplateFromFile, renderTemplateToFile } from "internal/template";
import { getConfigHome, getHome } from "internal/user";
import { isWSL } from "internal/utils";
import { join } from "node:path";

class BashTask extends BaseTask {
  override id = "bash";
  options = {
    /** Whether to redirect interactive sessions to FISH shell if present */
    interactiveToFish: true,
  };
  override async _execute(): Promise<void> {
    const modernUtils = await isTaskRegistered("modern-utils");

    const vars: ShellEnv & {
      bat: boolean;
      configHome: string;
      eza: boolean;
      fish?: string;
      fzf: boolean;
      wsl: boolean;
      zoxide: boolean;
    } = {
      ...(await getShellEnv()),
      configHome: getConfigHome(),
      wsl: isWSL(),
      bat: commandExists("bat") || modernUtils,
      eza: commandExists("eza") || modernUtils,
      fzf: commandExists("fzf") || modernUtils,
      zoxide: commandExists("zoxide") || modernUtils,
    };
    if (this.options.interactiveToFish) {
      let fishPath = which("fish");
      if (fishPath) {
        vars.fish = fishPath;
      } else {
        // if the fish task runs, we wait for it and we check again for the fish binary.
        const fishTask = await getTask("fish");
        if (fishTask && taskWillRun(fishTask)) {
          // A failed fish task must not leave the user without a .bashrc:
          // write it without the hand-off to fish instead.
          const fishFinishedSuccessfully = await this.runDependency(fishTask, true).catch(() => false);
          if (fishFinishedSuccessfully) {
            fishPath = which("fish");
            if (fishPath) {
              vars.fish = fishPath;
            }
          }
        }
      }
    }

    this.setMessage("Create .bashrc");
    await renderTemplateToFile(join(import.meta.dir, "bashrc.tmpl"), join(getHome(), ".bashrc"), vars);
  }
}

export default new BashTask();
