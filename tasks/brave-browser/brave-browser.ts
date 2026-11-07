import { commandExists, spawn } from "internal/cmd";
import { mkdir } from "internal/fs";
import {
  addRepositoryToSystemPackageManager,
  installWithSystemPackageManager,
  InstallPriority,
  type PackageDefinition,
  getSystemPackageManagerType,
} from "internal/package-manager";
import { BaseTask } from "internal/task";
import { isDistro, isWindows, markAsErrorHandled } from "internal/utils";
import { join } from "node:path";

const ORIGIN_PACKAGE = "brave-origin";
const ARCH_PACKAGE = "brave-origin-bin";
const WINDOWS_PACKAGE = "Brave.Brave";

class BraveBrowserTask extends BaseTask {
  override id = "brave-browser";

  override async _execute(): Promise<void> {
    let installPromise;
    if (!(await this.isInstalled())) {
      installPromise = this.install();
      markAsErrorHandled(installPromise);
    }

    if (isWindows) {
      this.setMessage("Apply policies");
      const checkReg = await spawn(
        ["reg", "query", "HKEY_LOCAL_MACHINE\\Software\\Policies\\BraveSoftware\\Brave", "/v", "BraveWalletDisabled"],
        { throwOnError: false },
      );

      // if reg query exits with non-zero it means that the key is not in place so whe should place it.
      if (checkReg.exitCode !== 0) {
        // To apply this policies we need admin rights, which is complicated, so we use regedit
        // but we need to the cmd dance so the elevation prompt appears, otherwise it just fails.
        // The path is a separate argument so it gets quoted when it contains spaces.
        await spawn(["cmd", "/c", "regedit", join(import.meta.dir, "brave-debloat-policies.reg")]);
      }
    }

    this.setMessage("Install Brave");
    await installPromise;
  }

  private async isInstalled(): Promise<boolean> {
    if (!isWindows) return commandExists(ORIGIN_PACKAGE);
    // Brave puts no command on PATH on Windows, so ask winget instead.
    try {
      const result = await spawn(
        ["winget", "list", "--exact", "--id", WINDOWS_PACKAGE, "--accept-source-agreements"],
        { throwOnError: false },
      );
      return result.exitCode === 0;
    } catch {
      // No winget: installing will report that.
      return false;
    }
  }

  private install() {
    const pmType = getSystemPackageManagerType();

    if (pmType === "pacman") {
      return this.installOnArch();
    }
    if (isWindows) {
      return this.installOnWindows();
    }

    return this.installOnGeneralLinux();
  }

  private async installOnGeneralLinux() {
    this.setMessage("Add Brave repository");
    await addRepositoryToSystemPackageManager({
      name: "brave-browser-release",
      apt: {
        keyUrl: "https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg",
        sourcesUrl: "https://brave-browser-apt-release.s3.brave.com/brave-browser.sources",
      },
      dnf: {
        repoUrl: "https://brave-browser-rpm-release.s3.brave.com/brave-browser-release.repo",
      },
      zypper: {
        repoUrl: "https://brave-browser-rpm-release.s3.brave.com/brave-browser-release.repo",
      },
    });

    this.setMessage("Install Brave");
    const pkg: PackageDefinition = {
      default: ORIGIN_PACKAGE,
    };
    return installWithSystemPackageManager([pkg], InstallPriority.BACKGROUND);
  }

  private installOnWindows() {
    this.setMessage("Install Brave");
    return installWithSystemPackageManager([WINDOWS_PACKAGE], InstallPriority.BACKGROUND);
  }

  private async installOnArch(): Promise<void> {
    // Some distros like CachyOS ship Brave in their repositories
    if (await this.existsInArchSystemRepos(ARCH_PACKAGE)) {
        this.setMessage(`Install ${ARCH_PACKAGE} from the system repositories`);
        return installWithSystemPackageManager([ARCH_PACKAGE], InstallPriority.BACKGROUND);
    }

    // Brave for arch is officially distributed on AUR rather than in a custom repo.
    const aurHelpers = ["shelly", "paru", "pikaur", "yay", "trizen"] as const;
    const helper = aurHelpers.find((h) => commandExists(h));

    if (!helper) {
      throw new Error(
        "Brave Browser is not in the standard repos and no AUR helper (shelly/paru/pikaur/yay/trizen) was found. " +
          "Please install an AUR helper to proceed.",
      );
    }

    this.setMessage(`Install via ${helper}`);
    // AUR helpers handle privilege escalation internally.
    await spawn([helper, "-S", "--needed", "--noconfirm", ARCH_PACKAGE]);
  }

  /**
   * Checks whether a package is available in the arch's system repositories
   */
  private async existsInArchSystemRepos(packageName: string): Promise<boolean> {
    const result = await spawn(["pacman", "-Si", packageName], { throwOnError: false });
    return result.exitCode === 0;
  }
}

export default new BraveBrowserTask();
