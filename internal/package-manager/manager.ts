import { which, spawn } from "bun";
import { mkdtemp, rm } from "fs/promises";
import { sudo, isEnabled as isSudoEnabled } from "internal/sudo";
import { isTermux, markAsErrorHandled } from "internal/utils";
import { tmpdir } from "os";
import { join } from "path";

export type ManagerType = "apt" | "dnf" | "zypper" | "pacman" | "brew" | "winget" | "pkg";

/**
 * Allows defining a package's name simply as a string (if common across all systems)
 * or a map if names differ (e.g. { apt: 'python3', winget: 'Python.Python.3' })
 */
export type PackageDefinition = string | (Partial<Record<ManagerType, string>> & { default: string });

/**
 * The name of `pkg` for a manager of the given type. Termux's pkg uses the
 * `apt` name unless the definition gives a `pkg` one.
 */
export function resolvePackageName(pkg: PackageDefinition, type: ManagerType): string {
  if (typeof pkg === "string") return pkg;
  if (type === "pkg") return pkg.pkg || pkg.apt || pkg.default;
  return pkg[type] || pkg.default;
}

export interface PackageManager {
  readonly type: ManagerType;

  install(packages: PackageDefinition[], priority?: number): Promise<void>;

  /**
   * Updates the package manager repositories (e.g. apt-get update)
   */
  refresh(priority?: number): Promise<void>;

  /**
   * Adds a third-party repository so that its packages become installable.
   * Returns `true` if the repository was newly added, `false` if it was
   * already present or if the definition contains no configuration for
   * this manager type.
   */
  addRepository(definition: RepositoryDefinition, priority?: number): Promise<AddRepositoryResult>;
}

/**
 * Priority levels for package installation.
 * Higher values are processed first.
 */
export enum InstallPriority {
  /** Low priority - install when convenient, nothing is waiting for it */
  BACKGROUND = -100,

  /** Normal priority - default for regular package installations */
  NORMAL = 0,

  /** High priority - installation needed to keep working, may be needed for some I/O operations*/
  REQUIRED = 100,

  /** Critical priority - blocking long-running async operations or many tasks, needs immediate installation */
  BLOCKING = 500,
}

/**
 * Describes how to add a third-party repository to various package managers.
 * Only the fields relevant to the detected package manager are used; the rest
 * are silently ignored.
 */
export interface RepositoryDefinition {
  /** Unique name for the repository (used for file naming and idempotency) */
  name: string;
  apt?: AptRepositoryConfig;
  dnf?: RpmRepositoryConfig;
  zypper?: RpmRepositoryConfig;
  brew?: BrewRepositoryConfig;
}

/** Configuration for adding an APT repository (Debian/Ubuntu) */
export interface AptRepositoryConfig {
  /** URL to the GPG keyring file (.gpg binary format) */
  keyUrl: string;
  /** URL to the sources file (DEB822 .sources format) */
  sourcesUrl: string;
}

/** Configuration for adding an RPM repository (Fedora, openSUSE, RHEL) */
export interface RpmRepositoryConfig {
  /** URL to the .repo file */
  repoUrl: string;
}

/** Configuration for adding a Homebrew tap */
export interface BrewRepositoryConfig {
  /** Tap name, e.g. "user/repo" */
  tap: string;
}

export interface AddRepositoryResult {
  // Whether the underlying package manager supports adding the repository
  supported: boolean;
  // Whether the repository was added. False when it was already there.
  // Always false when supported is false
  changed: boolean;
}

export class PackageManagerError extends Error {
  public readonly stdout: string;
  public readonly stderr: string;

  constructor(message: string, context: { stdout?: string; stderr?: string } = {}) {
    super(message);
    this.name = "PackageManagerError";
    this.stdout = context.stdout ?? "";
    this.stderr = context.stderr ?? "";
  }
}

interface executeOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function hasRootprivileges(): boolean {
  return (process as any).getuid() === 0;
}

abstract class BasePackageManager implements PackageManager {
  abstract readonly type: ManagerType;
  protected abstract readonly installCommand: string[];
  protected abstract readonly updateCommand: string[];
  protected abstract readonly needsSudo: boolean;
  protected abstract readonly needsRefresh: boolean;

  protected hasRefreshed: boolean = false;

  /**
   * Helper to resolve the specific package name from the definition
   */
  protected resolveName(pkg: PackageDefinition): string {
    return resolvePackageName(pkg, this.type);
  }

  protected async execute(cmd: string[]): Promise<executeOutput> {
    if (this.needsSudo && !hasRootprivileges()) {
      if (!isSudoEnabled()) {
        throw new PackageManagerError(
          `${this.type} needs root to run "${cmd.join(" ")}". Re-run with --sudo (-s), or with --disable-package-manager to get a list of packages to install yourself.`,
        );
      }
      // No time limit: killing a package manager mid-transaction can leave its
      // database half-configured or locked.
      return sudo(cmd, { timeout: 0 });
    }
    const proc = spawn(cmd, {
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    return {
      exitCode: await proc.exited,
      stdout: await proc.stdout.text(),
      stderr: await proc.stderr.text(),
    };
  }

  async install(packages: PackageDefinition[], _priority?: number): Promise<void> {
    if (packages.length === 0) return;

    if (this.needsRefresh && !this.hasRefreshed) {
      await this.refresh();
    }

    const resolvedNames = packages.map((p) => this.resolveName(p));
    const cmd = [...this.installCommand, ...resolvedNames];
    const result = await this.execute(cmd);

    if (result.exitCode !== 0) {
      throw new PackageManagerError(`${this.type} failed when installing packages ${resolvedNames.concat()}:`, {
        stdout: result.stdout,
        stderr: result.stderr,
      });
    }
  }

  async refresh(): Promise<void> {
    // Some managers (like winget) might not need an explicit update command or it's different
    if (this.updateCommand.length === 0) return;

    const result = await this.execute(this.updateCommand);
    if (result.exitCode !== 0) {
      throw new PackageManagerError(`${this.type} failed when refreshing`, {
        stdout: result.stdout,
        stderr: result.stderr,
      });
    }
    this.hasRefreshed = true;
  }

  /**
   * Default implementation: no repository support.
   * Managers that support adding repositories override this method.
   */
  async addRepository(_definition: RepositoryDefinition, _priority?: number): Promise<AddRepositoryResult> {
    return {
      supported: false,
      changed: false,
    };
  }
}

export class AptManager extends BasePackageManager {
  protected installCommand = ["apt-get", "install", "-y"];
  protected updateCommand = ["apt-get", "update", "-y"];
  protected needsSudo = true;
  protected needsRefresh = true;
  readonly type = "apt";

  override async addRepository(definition: RepositoryDefinition): Promise<AddRepositoryResult> {
    const result = { supported: false, changed: false };
    if (!definition.apt) return result;

    result.supported = true;

    const { keyUrl, sourcesUrl } = definition.apt;
    const name = definition.name;

    const sourcesPath = `/etc/apt/sources.list.d/${name}.sources`;

    // Already set up only if both the sources file and the keyring it points to
    // exist. A sources file whose keyring is missing makes `apt-get update` fail,
    // so treat it as not installed and repair it.
    const existingSources = Bun.file(sourcesPath);
    if (await existingSources.exists()) {
      const existingKeyring = parseSignedBy(await existingSources.text());
      if (existingKeyring && (await Bun.file(existingKeyring).exists())) return result;
    }

    const [keyringResp, sourcesResp] = await Promise.all([fetch(keyUrl), fetch(sourcesUrl)]);

    if (!keyringResp.ok) {
      throw new PackageManagerError(`Failed to download APT keyring from ${keyUrl}: ${keyringResp.status}`);
    }
    if (!sourcesResp.ok) {
      throw new PackageManagerError(`Failed to download APT sources from ${sourcesUrl}: ${sourcesResp.status}`);
    }

    const sourcesText = await sourcesResp.text();
    // Install the keyring where the sources file expects it, otherwise apt
    // cannot verify the repository.
    const keyringPath = parseSignedBy(sourcesText);
    if (!keyringPath) {
      throw new PackageManagerError(
        `APT sources from ${sourcesUrl} have no Signed-By keyring path, so the keyring from ${keyUrl} would not be used`,
      );
    }

    // Writing to the appropiate directories needs root, so the files are
    // written to a private temporary directory first and then installed from
    // there. mkdtemp's directory is unpredictable and only readable by us, so
    // no other user can plant or swap the files that root installs.
    const tmp = await mkdtemp(join(tmpdir(), "dotfiles-apt-"));
    const tmpKeyring = join(tmp, `${name}.gpg`);
    const tmpSources = join(tmp, `${name}.sources`);

    try {
      await Promise.all([Bun.write(tmpKeyring, keyringResp), Bun.write(tmpSources, sourcesText)]);

      // we copy the files to their appropriate directories. Use install because it also allows us to set the mode.
      // The keyring goes first, so a failure never leaves a sources file apt cannot verify.
      const keyResult = await this.execute(["install", "-Dm644", tmpKeyring, keyringPath]);
      if (keyResult.exitCode !== 0) {
        throw new PackageManagerError(`Failed to install APT keyring to ${keyringPath}`, {
          stdout: keyResult.stdout,
          stderr: keyResult.stderr,
        });
      }

      const sourcesResult = await this.execute(["install", "-Dm644", tmpSources, sourcesPath]);
      if (sourcesResult.exitCode !== 0) {
        throw new PackageManagerError(`Failed to install APT sources to ${sourcesPath}`, {
          stdout: sourcesResult.stdout,
          stderr: sourcesResult.stderr,
        });
      }
    } finally {
      // Best effort to clean up behind ourselves. If it fails we don't really care, it's in tmp.
      markAsErrorHandled(rm(tmp, { recursive: true, force: true }));
    }

    // Force a refresh on the next install so the new repo is picked up
    this.hasRefreshed = false;

    result.changed = true;
    return result;
  }
}

/**
 * Returns the keyring path from the first `Signed-By:` field of a DEB822
 * sources file, or undefined when there is none or it holds an inline key.
 */
export function parseSignedBy(sources: string): string | undefined {
  const match = sources.match(/^Signed-By:[ \t]*(\/\S+)[ \t]*$/im);
  return match?.[1];
}

export class DnfManager extends BasePackageManager {
  protected installCommand = ["dnf", "install", "-y"];
  // Not `check-update`: it exits with 100 whenever updates are available,
  // which would read as a failure. makecache only refreshes the metadata.
  protected updateCommand = ["dnf", "makecache"];
  protected needsSudo = true;
  protected needsRefresh = false;
  readonly type = "dnf";

  override async addRepository(definition: RepositoryDefinition): Promise<AddRepositoryResult> {
    const result = { supported: false, changed: false };
    if (!definition.dnf) return result;

    result.supported = true;

    const { repoUrl } = definition.dnf;
    const proc = await this.execute(["dnf", "config-manager", "addrepo", "--overwrite", `--from-repofile=${repoUrl}`]);

    if (proc.exitCode !== 0) {
      throw new PackageManagerError(`Failed to add DNF repository ${definition.name} from ${repoUrl}`, {
        stdout: proc.stdout,
        stderr: proc.stderr,
      });
    }

    // dnf does not tell us if it was changed or not, so we assume it did.
    result.changed = true;

    return result;
  }
}

export class ZypperManager extends BasePackageManager {
  protected installCommand = ["zypper", "install", "-y"];
  protected updateCommand = ["zypper", "--non-interactive", "refresh"];
  protected needsSudo = true;
  protected needsRefresh = false;
  private needsToAcceptGPGKeys = false;
  readonly type = "zypper";

  override async addRepository(definition: RepositoryDefinition): Promise<AddRepositoryResult> {
    const result = { supported: false, changed: false };
    if (!definition.zypper) return result;

    result.supported = true;
    const { repoUrl } = definition.zypper;

    // zypper exits with 4 both when the repo already exists and when the .repo
    // file can't be downloaded, so check for the repo's aliases beforehand
    // instead of trusting the exit code.
    const [wanted, existing] = await Promise.all([this.repoFileAliases(repoUrl), this.existingAliases()]);
    if (wanted.every((alias) => existing.has(alias))) return result;

    const proc = await this.execute(["zypper", "--non-interactive", "addrepo", "--gpgcheck", "--repo", repoUrl]);

    if (proc.exitCode !== 0) {
      throw new PackageManagerError(`Failed to add Zypper repository ${definition.name} from ${repoUrl}`, {
        stdout: proc.stdout,
        stderr: proc.stderr,
      });
    }

    // Before using the repository, we need to refresh the package list and accept the new keys
    // we delegate it to when the next install is done
    this.needsRefresh = true;
    this.hasRefreshed = false;
    this.needsToAcceptGPGKeys = true;

    result.changed = true;
    return result;
  }

  /** The aliases (section names) the .repo file at `repoUrl` defines. */
  private async repoFileAliases(repoUrl: string): Promise<string[]> {
    const resp = await fetch(repoUrl);
    if (!resp.ok) {
      throw new PackageManagerError(`Failed to download Zypper repository file ${repoUrl}: ${resp.status}`);
    }
    const aliases = [...(await resp.text()).matchAll(/^[ \t]*\[([^\]]+)\][ \t]*$/gm)].map((m) => m[1]!.trim());
    if (aliases.length === 0) {
      throw new PackageManagerError(`Zypper repository file ${repoUrl} defines no repository`);
    }
    return aliases;
  }

  /** The aliases of the repositories zypper already has configured. */
  private async existingAliases(): Promise<Set<string>> {
    const proc = await this.execute(["zypper", "--non-interactive", "--xmlout", "repos"]);
    // 6 means no repositories are defined at all.
    if (proc.exitCode !== 0 && proc.exitCode !== 6) {
      throw new PackageManagerError("Failed to list Zypper repositories", {
        stdout: proc.stdout,
        stderr: proc.stderr,
      });
    }
    return new Set([...proc.stdout.matchAll(/<repo\s[^>]*\balias="([^"]*)"/g)].map((m) => m[1]!));
  }

  // if a repository is added, we need to accept GPG keys on refresh. So the easiest thing is to
  // override the refresh method
  override async refresh(): Promise<void> {
    let updateCommand = this.updateCommand;
    if (this.needsToAcceptGPGKeys) {
      updateCommand = ["zypper", "--non-interactive", "--gpg-auto-import-keys", "refresh"];
    }

    const result = await this.execute(updateCommand);
    if (result.exitCode !== 0) {
      throw new PackageManagerError(`zypper failed when refreshing`, {
        stdout: result.stdout,
        stderr: result.stderr,
      });
    }

    this.hasRefreshed = true;
    this.needsToAcceptGPGKeys = false;
  }
}

export class PacmanManager extends BasePackageManager {
  // --needed skips packages that are already installed and up to date.
  protected installCommand = ["pacman", "-S", "--needed", "--noconfirm"];
  // Arch has no safe refresh: `pacman -Sy` followed by `pacman -S` is a partial
  // upgrade, and `-Syu` upgrades the whole system. Use the local database as is.
  protected updateCommand = [];
  protected needsSudo = true;
  protected needsRefresh = false;
  readonly type = "pacman";

  override async install(packages: PackageDefinition[], priority?: number): Promise<void> {
    try {
      await super.install(packages, priority);
    } catch (error) {
      if (error instanceof PackageManagerError && /target not found|failed retrieving file|database file for .* does not exist/.test(error.stderr)) {
        throw new PackageManagerError(
          `${error.message} The package database may be out of date. Run "sudo pacman -Syu", then re-run.`,
          { stdout: error.stdout, stderr: error.stderr },
        );
      }
      throw error;
    }
  }
}

export class BrewManager extends BasePackageManager {
  protected installCommand = ["brew", "install"];
  protected updateCommand = ["brew", "update"];
  protected needsSudo = false;
  protected needsRefresh = false;
  readonly type = "brew";

  override async addRepository(definition: RepositoryDefinition): Promise<AddRepositoryResult> {
    const result = { supported: false, changed: false };
    if (!definition.brew) return result;

    result.supported = true;
    const { tap } = definition.brew;

    // `brew tap` succeeds whether or not the tap was there, so compare against
    // the taps brew lists. It shows them lowercased and without the repo's
    // "homebrew-" prefix.
    const normalize = (t: string) => t.trim().toLowerCase().replace(/\/homebrew-/, "/");
    const listed = await this.execute(["brew", "tap"]);
    if (listed.exitCode === 0 && listed.stdout.split("\n").some((t) => normalize(t) === normalize(tap))) {
      return result;
    }

    const proc = await this.execute(["brew", "tap", tap]);
    if (proc.exitCode !== 0) {
      throw new PackageManagerError(`Failed to tap ${tap}`, {
        stdout: proc.stdout,
        stderr: proc.stderr,
      });
    }

    result.changed = true;
    return result;
  }
}

export class WingetManager extends BasePackageManager {
  protected installCommand = [
    "winget",
    "install",
    "--accept-package-agreements",
    "--accept-source-agreements",
    "--exact",
  ];
  protected updateCommand = [];
  protected needsSudo = false;
  protected needsRefresh = false;
  readonly type = "winget";
}

/**
 * Termux's `pkg`, a wrapper around its apt. Termux has no root, so it runs
 * without sudo, and it refreshes the package lists itself when they are old.
 * Package names come from the definitions' `pkg` key, then their `apt` key.
 */
export class TermuxPkgManager extends BasePackageManager {
  protected installCommand = ["pkg", "install", "-y"];
  protected updateCommand = [];
  protected needsSudo = false;
  protected needsRefresh = false;
  readonly type = "pkg";
}

export function getSystemPackageManager(): PackageManager {
  if (process.platform === "win32") {
    if (which("winget")) return new WingetManager();
    throw new Error("Winget not found on Windows system.");
  }

  if (process.platform === "darwin") {
    if (which("brew")) return new BrewManager();
    throw new Error("Homebrew not found on macOS system.");
  }

  // Before apt: Termux has apt-get too, but apt as root isn't an option there.
  if (isTermux && which("pkg")) return new TermuxPkgManager();
  if (which("zypper")) return new ZypperManager();
  if (which("pacman")) return new PacmanManager();
  if (which("dnf")) return new DnfManager();
  if (which("apt-get")) return new AptManager();
  if (which("brew")) return new BrewManager();

  throw new Error("No supported package manager found.");
}
/**
 * A task in the priority queue.
 * Install/refresh tasks carry `packages`/`refresh`; repository tasks carry
 * `repository` (with `packages` empty) and are processed in the same order.
 */
interface QueuedTask {
  packages: string[];
  refresh?: boolean;
  repository?: {
    definition: RepositoryDefinition;
    setResult: (result: AddRepositoryResult) => void;
  };
  priority: number;
  resolve: () => void;
  reject: (error: Error) => void;
}

/**
 * Tracks an inflight installation with its current maximum priority
 */
interface InflightInstall {
  promise: Promise<void>;
  task: QueuedTask;
}

/**
 * Wraps a PackageManager to add:
 *  Priority-based queuing (higher priority tasks are processed first,
 *  see {@link InstallPriority}: BACKGROUND (-100) < NORMAL (0) < REQUIRED (100) < BLOCKING (500))
 *  Deduplication (same package requested multiple times uses the same installation)
 *  Caching (already installed packages are not reinstalled)
 *  Priority updates (if a package is inflight and requested with higher priority, its priority is updated)
 *
 * Queueing rules:
 * - `install()` batches are processed sequentially, highest priority first.
 * - `refresh()` is deduplicated: concurrent callers share one refresh promise.
 * - `addRepository()` is enqueued as an ordered task in the same queue, so
 *   repository files are never half-written while an install/refresh runs.
 */
export class CachedPackageManager implements PackageManager {
  // Tracks packages successfully installed in this session
  private readonly _installed = new Set<string>();

  // Tracks packages currently being installed with their max priority
  private readonly _inflight = new Map<string, InflightInstall>();

  // Priority queue of pending tasks
  private readonly _queue: QueuedTask[] = [];

  // Worker processing state
  private _processing = false;
  private _refreshTask?: { promise: Promise<void>; task: QueuedTask };

  constructor(private readonly _delegate: PackageManager) {}

  async addRepository(
    definition: RepositoryDefinition,
    priority: number = InstallPriority.NORMAL,
  ): Promise<AddRepositoryResult> {
    let result!: AddRepositoryResult;
    const task: Partial<QueuedTask> = {
      packages: [],
      priority,
      repository: {
        definition,
        setResult: (r) => {
          result = r;
        },
      },
    };

    await new Promise<void>((resolve, reject) => {
      task.resolve = resolve;
      task.reject = reject;

      this._insertAtPriority(task as QueuedTask);

      setImmediate(() => {
        markAsErrorHandled(this._processQueue());
      });
    });

    return result;
  }

  get type(): ManagerType {
    return this._delegate.type;
  }

  /**
   * Replicates the resolution logic to identify packages before hitting the queue
   */
  private resolveName(pkg: PackageDefinition): string {
    return resolvePackageName(pkg, this._delegate.type);
  }

  async install(packages: PackageDefinition[], priority: number = 0): Promise<void> {
    if (packages.length === 0) return;

    const resolvedNames = packages.map((p) => this.resolveName(p));

    const brandNewPackages: string[] = [];
    const waitingPromises: Promise<void>[] = [];

    let needsResort = false;
    for (const name of resolvedNames) {
      if (this._installed.has(name)) {
        continue;
      }

      // Currently being installed
      if (this._inflight.has(name)) {
        const inflight = this._inflight.get(name)!;

        if (priority > inflight.task.priority) {
          inflight.task.priority = priority;
          needsResort = true;
        }

        waitingPromises.push(inflight.promise);
        continue;
      }

      brandNewPackages.push(name);
    }

    if (needsResort) this._resortQueue();

    // If we have new packages to install, add them to the queue
    if (brandNewPackages.length > 0) {
      const task: Partial<QueuedTask> = {
        packages: brandNewPackages,
        priority,
      };

      const installPromise = new Promise<void>((resolve, reject) => {
        // this is safe because the promise will not be resolved before we insert it in the queue
        task.resolve = resolve;
        task.reject = reject;

        this._insertAtPriority(task as QueuedTask);

        // Untie the queue processing to this task.
        setImmediate(() => {
          markAsErrorHandled(this._processQueue());
        });
      });

      const inflightEntry: InflightInstall = {
        promise: installPromise,
        // for a brief period of time this task misses some properties but
        // inflightEntry only needs Priority anyway
        task: task as QueuedTask,
      };

      brandNewPackages.forEach((name) => {
        this._inflight.set(name, inflightEntry);
      });

      waitingPromises.push(installPromise);
    }

    await Promise.all(waitingPromises);
  }

  /**
   * Inserts a task into the queue at the appropriate position given its priority
   */
  private _insertAtPriority(task: QueuedTask) {
    let insertIndex = this._queue.length;
    for (let i = 0; i < this._queue.length; i++) {
      if (task.priority > this._queue[i]!.priority) {
        insertIndex = i;
        break;
      }
    }

    this._queue.splice(insertIndex, 0, task);
  }

  /**
   * Resorts the queue when priorities are updated
   */
  private _resortQueue(): void {
    // Stable sort by priority (descending)
    this._queue.sort((a, b) => b.priority - a.priority);
  }

  /**
   * Processes tasks from the queue, highest priority first
   */
  private async _processQueue(): Promise<void> {
    if (this._processing) return;
    this._processing = true;

    while (this._queue.length > 0) {
      // Get highest priority task (first in queue)
      const task = this._queue.shift()!;

      try {
        if (task.repository) {
          const result = await this._delegate.addRepository(task.repository.definition);
          task.repository.setResult(result);
        }

        if (task.refresh) {
          await this._delegate.refresh();
          this._refreshTask = undefined;
        }

        // Refresh-only tasks carry no packages; skip the extra delegate call.
        if (task.packages.length > 0) {
          await this._delegate.install(task.packages);
        }

        // Mark as installed
        task.packages.forEach((name) => {
          this._installed.add(name);
          this._inflight.delete(name);
        });

        task.resolve();
      } catch (error) {
        if (task.refresh) {
          this._refreshTask = undefined;
        }

        // Remove from inflight so they can be retried
        task.packages.forEach((name) => this._inflight.delete(name));

        task.reject(error as Error);
      }
    }

    this._processing = false;
  }

  /**
   * Refreshes the package manager's cache.
   * This method ensures that only one refresh operation is in progress at any given time.
   */
  async refresh(priority: number = 0): Promise<void> {
    if (this._refreshTask) {
      if (priority > this._refreshTask.task.priority) {
        this._refreshTask.task.priority = priority;
        this._resortQueue();
      }

      return this._refreshTask.promise;
    }

    const task: Partial<QueuedTask> = {
      refresh: true,
      packages: [],
      priority,
    };

    this._refreshTask = {
      promise: new Promise((resolve, reject) => {
        task.reject = reject;
        task.resolve = resolve;
        this._insertAtPriority(task as QueuedTask);
        setImmediate(() => {
          markAsErrorHandled(this._processQueue());
        });
      }),
      task: task as QueuedTask,
    };

    return this._refreshTask.promise;
  }
}
