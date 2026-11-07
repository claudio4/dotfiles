import { spawn as cmdSpawn } from "internal/cmd";
import { exists, readdir, realpath, rm, stat } from "fs/promises";

export interface GitCloneOptions {
  /**
   * The git repository URL to clone
   */
  url: string;

  /**
   * The destination path where the repository should be cloned
   */
  destination: string;

  /**
   * The version to checkout (commit hash, tag, or branch name)
   * If not specified, the default branch will be used
   */
  version?: string;

  /**
   * If true, discard any local changes before updating
   * This performs a hard reset to the specified version
   */
  force?: boolean;

  /**
   * If true and the repository already exists and version is a branch,
   * pull the latest changes from the remote
   */
  update?: boolean;

  /**
   * If true, perform a shallow clone with depth of 1
   * This reduces clone time and disk usage
   */
  shallow?: boolean;
}

export interface GitCloneResult {
  /**
   * True if any content changed (clone, update, checkout, or force)
   */
  changed: boolean;

  /**
   * True if the repository was newly cloned
   */
  created: boolean;

  /**
   * True if changes were pulled from remote
   */
  updated: boolean;

  /**
   * True if local changes were discarded via force
   */
  forced: boolean;

  /**
   * True if a different version was checked out
   */
  checkedOut: boolean;
}

/**
 * Run a git command silently (no output to console)
 */
async function runGit(args: string[], cwd?: string): Promise<{ success: boolean; stdout: string; stderr: string }> {
  try {
    const result = await cmdSpawn(["git", ...args], {
      cwd,
      stdin: "ignore",
      throwOnError: false,
      // Ignoring stdin isn't enough: git prompts for credentials on /dev/tty,
      // which would hang the run on a renamed or private repo.
      env: { GIT_TERMINAL_PROMPT: "0" },
    });

    return {
      success: result.exitCode === 0,
      stdout: result.stdout.trim(),
      stderr: result.stderr.trim(),
    };
  } catch (error) {
    // Spawn-level failure (missing binary, bad cwd, …): report instead of
    // letting a raw runtime error escape.
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, stdout: "", stderr: message };
  }
}

/**
 * Check if a directory is the top level of a git repository. A subdirectory
 * of another repository doesn't count: pulling there would update the parent.
 */
async function isGitRepo(path: string): Promise<boolean> {
  try {
    // Spawning git with a file (or missing) path as cwd fails at the OS
    // level, so only directories are even candidates.
    if (!(await stat(path)).isDirectory()) {
      return false;
    }
  } catch {
    return false;
  }

  const result = await runGit(["rev-parse", "--show-toplevel"], path);
  if (!result.success || result.stdout === "") return false;

  try {
    const [topLevel, self] = await Promise.all([realpath(result.stdout), realpath(path)]);
    return topLevel === self;
  } catch {
    return false;
  }
}

/**
 * Get the current commit hash (HEAD)
 */
async function getCurrentCommit(repoPath: string): Promise<string | null> {
  const result = await runGit(["rev-parse", "HEAD"], repoPath);
  return result.success ? result.stdout : null;
}

/**
 * Name of the remote to talk to: `origin` when present, otherwise the first
 * configured remote, or null when the repo has no remotes at all.
 */
async function getDefaultRemote(repoPath: string): Promise<string | null> {
  const result = await runGit(["remote"], repoPath);
  if (!result.success) return null;
  const remotes = result.stdout
    .split("\n")
    .map((r) => r.trim())
    .filter((r) => r !== "");
  if (remotes.length === 0) return null;
  return remotes.includes("origin") ? "origin" : remotes[0]!;
}

/**
 * Check if a version string refers to a branch in the remote repository.
 */
async function isRemoteBranch(repoPath: string, version: string): Promise<boolean> {
  const remote = await getDefaultRemote(repoPath);
  if (!remote) return false;

  const result = await runGit(["ls-remote", "--quiet", "--heads", remote, version], repoPath);
  return result.success && result.stdout !== "";
}

/**
 * Get the current branch name, or null if in detached HEAD state
 */
async function getCurrentBranch(repoPath: string): Promise<string | null> {
  const result = await runGit(["symbolic-ref", "--short", "HEAD"], repoPath);
  return result.success ? result.stdout : null;
}

/** Whether `revision` resolves to a commit the local clone already has. */
async function hasCommit(repoPath: string, revision: string): Promise<boolean> {
  return (await runGit(["rev-parse", "--verify", "--quiet", `${revision}^{commit}`], repoPath)).success;
}

/** Whether the clone is shallow, so fetches should stay shallow too. */
async function isShallowRepo(repoPath: string): Promise<boolean> {
  const result = await runGit(["rev-parse", "--is-shallow-repository"], repoPath);
  return result.success && result.stdout === "true";
}

/**
 * Best-effort check whether a version string is a commit SHA rather than a
 * branch/tag name. `git clone --branch` only resolves the latter, so SHAs
 * need a fetch + checkout after cloning instead. (A branch/tag composed
 * solely of 7-40 hex chars would misclassify, but fetch + checkout still
 * lands on the right content, just detached.)
 */
function isCommitSha(version: string): boolean {
  return /^[0-9a-f]{7,40}$/i.test(version);
}

/**
 * True when `path` is a directory containing no entries.
 * Files, symlinks, and unreadable paths report false.
 */
async function isEmptyDirectory(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length === 0;
  } catch {
    return false;
  }
}

/**
 * Idempotently clone a git repository
 */
export async function gitClone(options: GitCloneOptions): Promise<GitCloneResult> {
  const { url, destination, version, force = false, update = false, shallow = false } = options;

  const result: GitCloneResult = {
    changed: false,
    created: false,
    updated: false,
    forced: false,
    checkedOut: false,
  };

  const repoExists = await isGitRepo(destination);

  if (!repoExists) {
    // The destination is missing, an empty directory, or something else
    // entirely (user files, a stray file, …). Git only tolerates the first
    // two, so guard the rest with a clear error instead of its cryptic
    // "already exists and is not an empty directory".
    if ((await exists(destination)) && !(await isEmptyDirectory(destination))) {
      if (!force) {
        throw new Error(
          `Destination '${destination}' already exists and is not a git repository. ` +
          `Remove it, move it aside, or re-run with the force option to overwrite it.`,
        );
      }
      // Force means force: wipe whatever is there, user data included.
      await rm(destination, { recursive: true, force: true });
      result.forced = true;
    }

    // Repository doesn't exist, clone it
    const cloneArgs = ["clone", "--quiet"];

    if (shallow) {
      cloneArgs.push("--depth", "1");
    }

    // If a specific version is provided and we're doing a shallow clone,
    // we can use --branch to clone only that branch/tag. This does not work
    // for commit SHAs, which are fetched and checked out below instead.
    const versionIsSha = version !== undefined && isCommitSha(version);
    if (version && shallow && !versionIsSha) {
      cloneArgs.push("--branch", version);
    }

    cloneArgs.push(url, destination);

    const cloneResult = await runGit(cloneArgs);
    if (!cloneResult.success) {
      throw new Error(`Failed to clone repository: ${cloneResult.stderr || cloneResult.stdout}`);
    }

    result.created = true;
    result.changed = true;

    // Checkout the requested version unless --branch already placed us on it.
    if (version && (versionIsSha || !shallow)) {
      if (versionIsSha && shallow) {
        // A shallow default-branch clone cannot resolve an arbitrary SHA on
        // its own fetch just that commit, then detach at it.
        const fetchResult = await runGit(["fetch", "--quiet", "--depth", "1", "origin", version], destination);
        if (!fetchResult.success) {
          throw new Error(`Failed to fetch commit '${version}': ${fetchResult.stderr || fetchResult.stdout}`);
        }
      }
      const checkoutResult = await runGit(["checkout", "--quiet", version], destination);
      if (!checkoutResult.success) {
        throw new Error(`Failed to checkout version '${version}': ${checkoutResult.stderr || checkoutResult.stdout}`);
      }
      result.checkedOut = true;
    }

    return result;
  }

  // Repository exists, handle updates
  if (force) {
    // Only touch the working tree when it actually diverges: a clean repo
    // reports unchanged instead of forcing a no-op clean/reset. `clean -fd`
    // (no -x) discards untracked files but spares ignored ones, matching the
    // documented "discard any local changes" contract.
    const statusResult = await runGit(["status", "--porcelain"], destination);
    if (!statusResult.success) {
      throw new Error(`Failed to check repository status: ${statusResult.stderr || statusResult.stdout}`);
    }

    if (statusResult.stdout !== "") {
      const cleanResult = await runGit(["clean", "-fd", "--quiet"], destination);
      if (!cleanResult.success) {
        throw new Error(`Failed to clean repository: ${cleanResult.stderr || cleanResult.stdout}`);
      }

      const resetResult = await runGit(["reset", "--hard", "--quiet"], destination);
      if (!resetResult.success) {
        throw new Error(`Failed to reset repository: ${resetResult.stderr || resetResult.stdout}`);
      }

      result.forced = true;
      result.changed = true;
    }
  }

  // If version is specified, check if it's a branch and handle accordingly
  if (version) {
    const isBranch = await isRemoteBranch(destination, version);

    if (isBranch) {
      // It's a branch
      const currentBranch = await getCurrentBranch(destination);

      if (currentBranch === version) {
        // Already on the correct branch
        if (update) {
          // Get commit before pull
          const commitBefore = await getCurrentCommit(destination);

          // Fast-forward only: never create surprise merges on divergence,
          // and follow the branch's upstream instead of assuming `origin`.
          const pullResult = await runGit(["pull", "--quiet", "--ff-only"], destination);
          if (!pullResult.success) {
            throw new Error(`Failed to pull branch '${version}': ${pullResult.stderr || pullResult.stdout}`);
          }

          // Check if commit changed
          const commitAfter = await getCurrentCommit(destination);
          if (commitBefore !== commitAfter) {
            result.updated = true;
            result.changed = true;
          }
        }
      } else {
        // Switch to the branch
        const commitBefore = await getCurrentCommit(destination);

        const checkoutResult = await runGit(["checkout", "--quiet", version], destination);
        if (!checkoutResult.success) {
          throw new Error(`Failed to checkout branch '${version}': ${checkoutResult.stderr || checkoutResult.stdout}`);
        }

        const commitAfter = await getCurrentCommit(destination);
        if (commitBefore !== commitAfter) {
          result.checkedOut = true;
          result.changed = true;
        }

        if (update) {
          // Get commit before pull
          const commitBeforePull = commitAfter;

          // Pull latest changes after checkout
          const pullResult = await runGit(["pull", "--quiet", "--ff-only"], destination);
          if (!pullResult.success) {
            throw new Error(`Failed to pull branch '${version}': ${pullResult.stderr || pullResult.stdout}`);
          }

          // Check if commit changed
          const commitAfterPull = await getCurrentCommit(destination);
          if (commitBeforePull !== commitAfterPull) {
            result.updated = true;
            result.changed = true;
          }
        }
      }
    } else {
      // It's a commit or tag. One the clone doesn't have yet, such as a
      // bumped pin, has to be fetched before it can be checked out.
      if (!(await hasCommit(destination, version))) {
        const fetchArgs = ["fetch", "--quiet"];
        if (await isShallowRepo(destination)) fetchArgs.push("--depth", "1");
        // A tag is fetched into a local tag of the same name so later runs
        // find it without fetching again.
        fetchArgs.push("origin", isCommitSha(version) ? version : `refs/tags/${version}:refs/tags/${version}`);
        const fetchResult = await runGit(fetchArgs, destination);
        if (!fetchResult.success) {
          throw new Error(`Failed to fetch version '${version}': ${fetchResult.stderr || fetchResult.stdout}`);
        }
      }

      const commitBefore = await getCurrentCommit(destination);

      const checkoutResult = await runGit(["checkout", "--quiet", version], destination);
      if (!checkoutResult.success) {
        throw new Error(`Failed to checkout version '${version}': ${checkoutResult.stderr || checkoutResult.stdout}`);
      }

      const commitAfter = await getCurrentCommit(destination);
      if (commitBefore !== commitAfter) {
        result.checkedOut = true;
        result.changed = true;
      }
    }
  } else if (update) {
    // No version specified, but update is requested
    // Pull the current branch if we're on one
    const currentBranch = await getCurrentBranch(destination);
    if (currentBranch) {
      const commitBefore = await getCurrentCommit(destination);

      const pullResult = await runGit(["pull", "--quiet", "--ff-only"], destination);
      if (!pullResult.success) {
        throw new Error(`Failed to pull current branch: ${pullResult.stderr || pullResult.stdout}`);
      }

      const commitAfter = await getCurrentCommit(destination);
      if (commitBefore !== commitAfter) {
        result.updated = true;
        result.changed = true;
      }
    }
  }

  return result;
}
