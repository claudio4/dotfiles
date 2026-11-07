import { addToCurrentPATH, commandExists, spawn } from "internal/cmd";
import { ensureGit } from "tasks/git/git";
import { currentUserOwnerString, mkdir, touch } from "internal/fs";
import { getStateHome } from "internal/user";
import { exists, rm } from "node:fs/promises";
import { join } from "node:path";
import { gitClone } from "internal/git-clone";
import { arePackageManagersLocked, overrideDefaultPackageManager } from "internal/package-manager";
import {
  BrewManager,
  CachedPackageManager,
  type AddRepositoryResult,
  type PackageDefinition,
  type PackageManager,
  type RepositoryDefinition,
} from "internal/package-manager/manager";
import { BaseTask, TaskError, TaskStatus } from "internal/task";
import { isMac, markAsErrorHandled } from "internal/utils";

/**
 * Homebrew's default prefix: /opt/homebrew on Apple Silicon Macs and
 * /usr/local on Intel ones. Using it keeps bottles (prebuilt packages) usable.
 */
function defaultHomebrewPath(): string {
  if (!isMac) return "/home/linuxbrew/.linuxbrew";
  return process.arch === "arm64" ? "/opt/homebrew" : "/usr/local";
}

class HomebrewTask extends BaseTask {
  override id = "homebrew";
  public options = {
    homebrewPath: defaultHomebrewPath(),
    homebrewUrl: "https://github.com/Homebrew/brew.git",
    // if true, this task will override the default package manager with homebrew
    shouldOverride: true,
  };

  pm?: CachedPackageManager;
  private unlockPM?: (err?: Error) => void;

  /*
   * Registers the tasks and also sets homebrew as the default package manager.
   * Install operations to it will wait until this task finishes.
   */
  override register(): void {
    if (this.status !== TaskStatus.Unregistered) return;
    this.updateStatus(TaskStatus.Pending);

    // Create our PackageManager. We'll use it for direct install petitions and to override the
    // default one if requested.
    const pm = new CachedPackageManager(new BrewManager());
    this.pm = pm;

    // With package managers disabled, brew must not take over installs either.
    if (!this.options.shouldOverride || arePackageManagersLocked()) return;

    // we need to block installations until we are done, otherwise homebrew will
    // not be available, this promise does just that and by resolving it we allow
    // installations to go through
    const lockingPromise = new Promise((resolve) => {
      this.unlockPM = resolve as (err?: Error) => {};
    }).then((err?) => {
      if (err) throw err;
    });
    // Only installs through brew need to see a failed setup; with none waiting,
    // an unhandled rejection would end the whole run.
    markAsErrorHandled(lockingPromise);

    const wrapperPm: PackageManager = {
      type: "brew",
      install(packages: PackageDefinition[], priority?: number) {
        return lockingPromise.then(() => pm.install(packages, priority));
      },
      refresh(priority?: number) {
        return lockingPromise.then(() => pm.refresh(priority));
      },
      addRepository(definition, priority?: number) {
        return lockingPromise.then(() => pm.addRepository(definition, priority));
      },
    };

    overrideDefaultPackageManager(wrapperPm);
  }

  async _executeInternal(): Promise<void> {
    if (process.platform === "win32") throw new Error("Homebrew is not supported on Windows");
    if (arePackageManagersLocked()) {
      // Installing Homebrew is itself an install, and needs sudo.
      this.skip("Package managers are disabled (--disable-package-manager)");
    }

    // Present from the clone until the first `brew update` succeeds, so a
    // failed setup is finished on the next run instead of looking installed.
    const setupPending = join(getStateHome(), "dotfiles", "homebrew-setup-pending");
    const resumingSetup = await exists(setupPending);

    if (commandExists("brew") && !resumingSetup) {
      this.setMessage("Homebrew already installed");
      return;
    }

    if (this.options.homebrewPath === "/usr/local") {
      // There Homebrew lives in /usr/local/Homebrew with links into
      // /usr/local/bin, a layout only its official installer sets up.
      throw new Error(
        "On Intel Macs install Homebrew with its official installer (https://brew.sh), then run this again",
      );
    }

    this.setMessage("Create directory");
    // The prefix sits outside the home directory, where a directory made with
    // sudo stays root-owned, but brew runs as (and refuses to run as anything
    // other than) the user.
    await mkdir(this.options.homebrewPath, { sudo: true, owner: currentUserOwnerString() });

    if (!commandExists("git")) {
      this.setMessage("Install git");
      await ensureGit();
    }

    await touch(setupPending);

    this.setMessage("Clone repository");
    const cloneResult = await gitClone({
      url: this.options.homebrewUrl,
      destination: this.options.homebrewPath,
      update: false,
    });

    addToCurrentPATH(`${this.options.homebrewPath}/bin`);
    if (cloneResult.changed || resumingSetup) {
      this.setMessage("Install homebrew");
      await spawn([`${this.options.homebrewPath}/bin/brew`, "update", "--force", "--quiet"]);
    }

    await rm(setupPending, { force: true });
  }

  override _execute(): Promise<void> {
    const p = this._executeInternal();

    p.then(() => {
      this.unlockPM?.();
      if (this.pm && this.options.shouldOverride) {
        // we no longer need our wrapper holding installs
        // so we let the real pm to handle the installs from now on.
        overrideDefaultPackageManager(this.pm);
      }
    }).catch((err) => {
      const tErr = new TaskError(this.id, err);
      this.unlockPM?.(tErr);
    });

    return p;
  }

  // Install packages using homebrew
  // Using this method makes you a dependant of the Homebrew task
  async install(packages: PackageDefinition[], priority?: number): Promise<void> {
    await this.run();
    if (!this.pm) throw new TaskError(this.id, new Error("Package manager not initialized"));
    return this.pm.install(packages, priority);
  }

  // Add a tap using homebrew
  // Using this method makes you a dependant of the Homebrew task
  async addRepository(definition: RepositoryDefinition, priority?: number): Promise<AddRepositoryResult> {
    await this.run();
    if (!this.pm) throw new TaskError(this.id, new Error("Package manager not initialized"));
    return this.pm.addRepository(definition, priority);
  }
}

export default new HomebrewTask();
