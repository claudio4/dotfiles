import { commandExists } from "internal/cmd";
import { InstallPriority, installWithSystemPackageManager } from "internal/package-manager";
import { BaseTask } from "internal/task";

const tools = ["curl", "tmux"];

class BasicToolsTask extends BaseTask {
  override id = "basic-tools";
  override _execute(): Promise<void> {
    this.setMessage("Install tools");
    // Skip what is already there, so a run without --sudo works on a set-up machine.
    const missing = tools.filter((tool) => !commandExists(tool));
    return installWithSystemPackageManager(missing, InstallPriority.BACKGROUND);
  }
}

export default new BasicToolsTask();
