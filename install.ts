#!/usr/bin/env bun
import { parseArgs } from "util";
import { hostname } from "os";
import { join } from "path";
import { existsSync } from "fs";
import { Profile } from "./internal/profile";
import { TaskStatus } from "./internal/task";
import { runProfileWithDisplay } from "./internal/display";
import * as sudo from "./internal/sudo";
import { removeFromEnvironment, removeOptionFromCommandLine } from "./internal/proc-scrub";
import * as packageManager from "./internal/package-manager";
import { commandExists } from "./internal/cmd";
import type { ManagerType, PackageManager } from "internal/package-manager/manager";
import { getSystemPackageManager, resolvePackageName } from "internal/package-manager/manager";

/**
 * CLI configuration parsed from arguments and environment variables
 */
interface CLIConfig {
  profileName: string | null;
  enableSudo: boolean;
  sudoPassword?: string;
  disablePackageManager: boolean;
  disableTasks: Set<string>;
  profileOptions: Record<string, any>;
  taskOptions: Map<string, Record<string, any>>;
  showHelp: boolean;
  showVersion: boolean;
}

const VERSION = "3.0.0";

/**
 * A mistake in how the installer was invoked: reported as one line plus a
 * pointer to --help, without a stack trace.
 */
class UsageError extends Error {}

/**
 * Parse CLI arguments and environment variables
 */
function parseCliConfig(): CLIConfig {
  const args = process.argv.slice(2);

  // Parse arguments
  const parse = () =>
    parseArgs({
      args,
      options: {
        profile: { type: "string", short: "p" },
        sudo: { type: "boolean", short: "s" },
        "sudo-password": { type: "string", short: "S" },
        "disable-package-manager": { type: "boolean" },
        disable: { type: "string", multiple: true, short: "d" },
        "profile-option": { type: "string", multiple: true, short: "P" },
        "task-option": { type: "string", multiple: true, short: "T" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
      allowPositionals: true,
    });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse();
  } catch (err: any) {
    // Unknown flags, missing values and the like (ERR_PARSE_ARGS_*)
    if (typeof err?.code === "string" && err.code.startsWith("ERR_PARSE_ARGS_")) {
      throw new UsageError(err.message);
    }
    throw err;
  }
  const { values, positionals } = parsed;

  // Parse environment variables
  const envProfile = process.env.DOTFILES_PROFILE;
  const envSudoPassword = process.env.DOTFILES_SUDO_PASSWORD;
  const envEnableSudo = process.env.DOTFILES_ENABLE_SUDO === "1" || process.env.DOTFILES_ENABLE_SUDO === "true";
  const envDisablePackageManager =
    process.env.DOTFILES_DISABLE_PACKAGE_MANAGER === "1" || process.env.DOTFILES_DISABLE_PACKAGE_MANAGER === "true";
  const envdisabledTasks =
    process.env.DOTFILES_DISABLE_TASKS?.split(",").map((t) => t.trim()).filter((t) => t.length > 0) || [];

  let profileName: string | null = null;
  if (values.profile) {
    profileName = values.profile;
  } else if (positionals.length > 0) {
    profileName = positionals[0]!;
  } else if (envProfile) {
    profileName = envProfile;
  }

  // Determine sudo settings
  const sudoPassword = values["sudo-password"] || envSudoPassword;
  const enableSudo = values.sudo || envEnableSudo || !!sudoPassword;

  // Parse disable list
  const disableTasks = new Set([...envdisabledTasks, ...(values.disable || [])]);

  // Parse profile options (format: key=value or key:value)
  const profileOptions: Record<string, any> = {};
  for (const opt of values["profile-option"] || []) {
    const parsed = parseOption(opt);
    if (parsed) {
      profileOptions[parsed.key] = parsed.value;
    }
  }

  // Parse task options (format: taskId.key=value or taskId:key=value)
  const taskOptions = new Map<string, Record<string, any>>();
  for (const opt of values["task-option"] || []) {
    const match = opt.match(/^([^.=:]+)[.:](.+)$/);
    if (match) {
      const [, taskId, rest] = match;
      const parsed = parseOption(rest!);
      if (parsed) {
        if (!taskOptions.has(taskId!)) {
          taskOptions.set(taskId!, {});
        }
        taskOptions.get(taskId!)![parsed.key] = parsed.value;
      }
    }
  }

  return {
    profileName,
    enableSudo,
    sudoPassword,
    disablePackageManager: values["disable-package-manager"] || envDisablePackageManager,
    disableTasks,
    profileOptions,
    taskOptions,
    showHelp: values.help || false,
    showVersion: values.version || false,
  };
}

/**
 * Parse a key=value or key:value option string
 */
function parseOption(opt: string): { key: string; value: any } | null {
  const match = opt.match(/^([^=:]+)[=:](.*)$/);
  if (!match) return null;

  const [, key, rawValue] = match;
  let value: any = rawValue;

  // Try to parse as JSON for complex values
  if (rawValue!.startsWith("{") || rawValue!.startsWith("[")) {
    try {
      value = JSON.parse(rawValue!);
    } catch {
      // Keep as string if JSON parse fails
    }
  } else if (rawValue === "true") {
    value = true;
  } else if (rawValue === "false") {
    value = false;
  } else if (rawValue!.trim() !== "" && !isNaN(Number(rawValue))) {
    value = Number(rawValue);
  }

  return { key: key!, value };
}

/**
 * Load a profile by name
 */
async function loadProfile(name: string): Promise<Profile<any> | null> {
  const profilesDir = join(import.meta.dir, "profiles");
  const profilePath = join(profilesDir, `${name}.ts`);

  if (!existsSync(profilePath)) {
    return null;
  }

  try {
    const module = await import(profilePath);
    const profile = module.default;

    if (!profile || !(profile instanceof Profile)) {
      console.error(`Error: Profile "${name}" does not export a Profile instance as default`);
      return null;
    }

    return profile;
  } catch (err) {
    console.error(`Error loading profile "${name}":`, err);
    return null;
  }
}

/**
 * Get the default profile name based on hostname
 */
function getDefaultProfileName(): string {
  return `machine-${hostname().toLocaleLowerCase()}`;
}

/**
 * Show help message
 */
function showHelp(): void {
  console.log(`
Dotfiles Manager v${VERSION}

USAGE:
  bun install.ts [OPTIONS] [PROFILE]

ARGUMENTS:
    PROFILE                  Name of the profile to run (without .ts extension)
                             If not specified, tries to use machine-{hostname}
                             (e.g. ${getDefaultProfileName()})

OPTIONS:
  -p, --profile <NAME>       Select profile by name
  -s, --sudo                 Enable sudo/privilege escalation
  -S, --sudo-password <PASS> Provide sudo password (also enables sudo)
  --disable-package-manager  Disable system package manager
  -d, --disable <TASK>        Disable specific task(s) - can be used multiple times
  -P, --profile-option <OPT> Pass option to profile (format: key=value)
  -T, --task-option <OPT>    Pass option to task (format: taskId.key=value)
  -h, --help                 Show this help message
  -v, --version              Show version

ENVIRONMENT VARIABLES:
  DOTFILES_PROFILE                Profile name to use
  DOTFILES_ENABLE_SUDO            Enable sudo (set to "1" or "true")
  DOTFILES_SUDO_PASSWORD          Sudo password (also enables sudo)
  DOTFILES_DISABLE_PACKAGE_MANAGER Disable package manager (set to "1" or "true")
  DOTFILES_DISABLE_TASKS           Comma-separated list of tasks to disable
`);
}

/**
 * Show version
 */
function showVersion(): void {
  console.log(`Dotfiles Manager v${VERSION}`);
}

/**
 * Apply CLI configuration to profile and tasks
 */
async function applyConfiguration(profile: Profile<any>, config: CLIConfig): Promise<void> {
  // Apply profile options, only the ones the profile declares
  const known = Object.keys(profile.options ?? {});
  const options: Record<string, any> = { ...profile.options };
  for (const [key, value] of Object.entries(config.profileOptions)) {
    if (!known.includes(key)) {
      const hint = known.length > 0 ? `Its options are: ${known.join(", ")}.` : "It has no options.";
      console.warn(`Warning: --profile-option "${key}" is not an option of profile "${profile.name}", ignoring. ${hint}`);
      continue;
    }
    options[key] = value;
  }
  profile.options = options;
  // Before -d and -T, so those still override what the profile sets.
  await profile.applyOptions();

  for (const t of config.disableTasks) {
    const task = profile.tasks.get(t);
    if (!task) {
      console.warn(`Warning: --disable target "${t}" is not a task in profile "${profile.name}", ignoring.`);
      continue;
    }
    task.disable();
  }

  for (const [id, options] of config.taskOptions) {
    const task = profile.tasks.get(id);
    if (!task) {
      console.warn(`Warning: --task-option target "${id}" is not a task in profile "${profile.name}", ignoring.`);
      continue;
    }

    task.options = { ...task.options, ...options };
  }
}

/**
 * Prompt for a password, masking each typed character with `*`.
 */
function promptPassword(message: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stderr = process.stderr;
    stderr.write(message);

    const chars: string[] = [];
    // Navigation keys arrive as escape sequences (arrows: ESC [ A, …).
    // Track introducer vs body so a lone ESC doesn't swallow the next key.
    let inEscapeSequence = false;
    let escapeIntroduced = false;
    const isSequenceFinal = (char: string): boolean =>
      char === "~" || (char >= "A" && char <= "Z") || (char >= "a" && char <= "z");

    const cleanup = (): void => {
      stdin.off("data", onData);
      if (stdin.isTTY && typeof stdin.setRawMode === "function") {
        stdin.setRawMode(false);
      }
      stdin.pause();
    };

    const eraseOne = (): void => {
      if (chars.length > 0) {
        chars.pop();
        stderr.write("\b \b");
      }
    };

    const onData = (chunk: Buffer): void => {
      for (const char of chunk.toString("utf8")) {
        // Inside an escape sequence: consume the introducer ([, O) and body,
        // drop the final byte too so navigation never lands in the password.
        // A lone ESC falls through so the following key still works.
        if (inEscapeSequence) {
          if (!escapeIntroduced && (char === "[" || char === "O")) {
            escapeIntroduced = true;
            continue;
          }
          if (escapeIntroduced) {
            if (isSequenceFinal(char)) {
              inEscapeSequence = false;
              escapeIntroduced = false;
            }
            continue;
          }
          inEscapeSequence = false;
        }
        if (char === "\x1b") {
          inEscapeSequence = true;
        } else if (char === "\n" || char === "\r") {
          cleanup();
          stderr.write("\n");
          resolve(chars.join(""));
          return;
        } else if (char === "\u0003") {
          // Ctrl+C, matching the previous exit code
          cleanup();
          stderr.write("\n");
          process.exit(130);
        } else if (char === "\u0004") {
          // Ctrl+D on an empty buffer submits (readline EOF parity)
          if (chars.length === 0) {
            cleanup();
            stderr.write("\n");
            resolve("");
            return;
          }
        } else if (char === "\u007f" || char === "\b") {
          eraseOne();
        } else if (char === "\u0015") {
          // Ctrl+U kills the whole line
          while (chars.length > 0) {
            eraseOne();
          }
        } else if (char >= " " || char === "\t") {
          chars.push(char);
          stderr.write("*");
        }
        // Other control characters are ignored.
      }
    };

    if (stdin.isTTY && typeof stdin.setRawMode === "function") {
      stdin.setRawMode(true);
    }
    stdin.resume();
    stdin.on("data", onData);
  });
}


/**
 * Main CLI entry point
 */
async function main(): Promise<void> {
  const config = parseCliConfig();

  // The password is now held in config only: drop it from the environment,
  // so neither children (all spawned with env: process.env) nor readers of
  // /proc/<pid>/environ see it, and from the arguments, which any user can
  // read in /proc/<pid>/cmdline (ps).
  if (!removeFromEnvironment("DOTFILES_SUDO_PASSWORD")) {
    console.warn("Warning: could not remove DOTFILES_SUDO_PASSWORD from /proc/self/environ.");
  }
  if (!removeOptionFromCommandLine("sudo-password", "S", "shv")) {
    console.warn("Warning: could not remove the --sudo-password value from /proc/self/cmdline.");
  }

  // Handle help and version
  if (config.showHelp) {
    showHelp();
    process.exit(0);
  }

  if (config.showVersion) {
    showVersion();
    process.exit(0);
  }

  // Determine which profile to use and load it exactly once
  let profileName = config.profileName;
  let isDefaultProfile = false;
  if (profileName === null) {
    profileName = getDefaultProfileName();
    isDefaultProfile = true;
  }

  // Load the profile
  const profile = await loadProfile(profileName);
  if (!profile) {
    if (isDefaultProfile) {
      console.error(`No profile specified and default profile not found: ${profileName}.ts`);
      console.error();
      console.error(`Hint: Create a profile at profiles/${profileName}.ts for automatic selection.`);
      console.error(`      Or specify a profile explicitly with: bun install.ts --profile <name>`);
      console.error();
      console.error(`Run 'bun install.ts --help' for more information.`);
    } else {
      console.error(`Profile not found: ${profileName}.ts`);
      console.error(`Profiles directory: profiles/`);
    }
    process.exit(1);
  }

  // Configure sudo
  if (config.enableSudo) {
    // Without this, a missing binary surfaces as a spawn ENOENT stack trace,
    // or, with a password, as "sudo rejected the password".
    if (!commandExists("sudo")) {
      console.error("Error: sudo was requested, but the sudo command is not installed or not on PATH.");
      console.error(
        "Hint: Run without -s, -S, DOTFILES_ENABLE_SUDO and DOTFILES_SUDO_PASSWORD to skip privileged steps.",
      );
      process.exit(1);
    }
    sudo.enable();
    if (config.sudoPassword) {
      sudo.setDefaultPassword(config.sudoPassword);
      // Test the password once now: each privileged step would otherwise retry
      // a wrong one, which can trigger pam_faillock's lockout.
      if (!(await sudo.check())) {
        console.error("Error: sudo rejected the password from --sudo-password or DOTFILES_SUDO_PASSWORD.");
        process.exit(1);
      }
    } else if (await sudo.needsPassword()) {
      // Sudo needs a password but none was provided
      if (process.stdin.isTTY) {
        for (let i = 0; i < 3; i++) {
          const password = await promptPassword("[sudo] password: ");
          if (!password) {
            console.error("Error: No password provided.");
            process.exit(1);
          }
          sudo.setDefaultPassword(password);
          if (await sudo.check()) {
            break;
          }
          console.error("Error: Invalid password");
          if (i === 2) {
            console.error("Error: Maximum number of attempts reached.");
            process.exit(1);
          }
        }
      } else {
        console.error(
          "Error: sudo requires a password but no password was provided and the session is not interactive.",
        );
        console.error("Hint: Provide a password with --sudo-password or DOTFILES_SUDO_PASSWORD environment variable.");
        process.exit(1);
      }
    }
    // A run can outlast sudo's ticket (a long build, say), and when the ticket
    // was cached at startup there is no password to fall back on.
    sudo.keepAlive();
  }

  const requestedPackages = new Set<string>();

  // Configure package manager
  if (config.disablePackageManager) {
    // Best-effort real manager type so per-manager package names resolve to
    // the current platform in the manual-install listing; apt when undetectable.
    let manualType: ManagerType = "apt";
    try {
      manualType = getSystemPackageManager().type;
    } catch {
      // No supported manager detected; keep the fallback.
    }
    const manualPkgMngr: PackageManager = {
      type: manualType,
      install: function (packages) {
        for (const p of packages) {
          requestedPackages.add(resolvePackageName(p, manualType));
        }
        return Promise.resolve();
      },
      refresh: function () {
        return Promise.resolve();
      },
      addRepository: function (_) {
        return Promise.resolve({ changed: false, supported: false });
      },
    };
    packageManager.lockPackageManagers(manualPkgMngr);
  }

  // Apply configuration
  await applyConfiguration(profile, config);

  // Register profile
  profile.register();

  await runProfileWithDisplay(profile);

  if (requestedPackages.size > 0) {
    console.log("\nRequested packages that manual install:");
    console.log(Array.from(requestedPackages).sort().join(" "));
  }

  // Check if any tasks failed
  const failedTask = profile.tasks.values().find((t) => t.status === TaskStatus.Failed);
  if (failedTask) {
    process.exit(1);
  }
}

// Run the CLI
main().catch((err) => {
  if (err instanceof UsageError) {
    console.error(`Error: ${err.message}`);
    console.error(`Run 'bun install.ts --help' for usage.`);
    process.exit(2);
  }
  // Anything else is a bug or a failure nothing anticipated: keep the stack.
  console.error("Error: the installer stopped unexpectedly:");
  console.error(err);
  process.exit(1);
});
