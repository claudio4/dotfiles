import { commandExists } from "internal/cmd";
import { InstallPriority, installWithSystemPackageManager } from "internal/package-manager";
import type { PackageDefinition } from "internal/package-manager/manager";
import { BaseTask } from "internal/task";

/** Each package, with the commands that show it is already installed. */
const buildPackages: { pkg: PackageDefinition; commands: string[] }[] = [
  {
    pkg: {
      apt: "build-essential",
      dnf: "@development-tools",
      zypper: "pattern:devel_basis",
      pacman: "base-devel",
      default: "build-essential",
    },
    commands: ["cc", "make"],
  },
  {
    pkg: {
      default: "procps",
      dnf: "procps-ng",
      pacman: "procps-ng",
    },
    commands: ["ps"],
  },
  { pkg: "git", commands: ["git"] },
  { pkg: "curl", commands: ["curl"] },
  { pkg: "file", commands: ["file"] },
];

class BuildEssentialsTask extends BaseTask {
  override id = "build-essentials";
  override _execute(): Promise<void> {
    this.setMessage("Installing build essentials...");
    // Skip what is already there, so a run without --sudo works on a set-up machine.
    const missing = buildPackages.filter(({ commands }) => !commands.every(commandExists)).map(({ pkg }) => pkg);
    return installWithSystemPackageManager(missing, InstallPriority.BACKGROUND);
  }
}

export default new BuildEssentialsTask();
