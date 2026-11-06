import os from "node:os";

/**
 * Returns the current distro id and  all their up-stream distros.
 * Prefer {@link isDistro} when testing for a specific family.
 *
 * @returns - A list of all disto ids, including current distro and up-streaks (e.j. ["pop", "ubuntu", "debian"])
 */
export async function getDistroFamily(): Promise<string[]> {
  if (isWindows) return ["windows"];

  try {
    const osRelease = await Bun.file("/etc/os-release").text();
    const info = parseOsRelease(osRelease);

    const ids: string[] = [];
    if (info.ID) {
      ids.push(info.ID.trim().toLowerCase());
    }
    for (const token of (info.ID_LIKE ?? "").split(" ")) {
      const id = token.trim().toLowerCase();
      if (id) {
        ids.push(id);
      }
    }
    if (ids.length > 0) return ids;
  } catch (err) {}

  //  Try lsb_release command (common on Debian/Ubuntu systems)
  try {
    const proc = Bun.spawn(["lsb_release", "-si"], {
      env: process.env,
      stdout: "pipe",
      stderr: "ignore",
    });
    await proc.exited;
    const output = (await proc.stdout.text()).trim().toLowerCase();
    if (output) return [output];
  } catch (e) {}

  // Check for legacy specific files
  if (await Bun.file("/etc/debian_version").exists()) return ["debian"];
  if (await Bun.file("/etc/redhat-release").exists()) return ["rhel"];
  if (await Bun.file("/etc/arch-release").exists()) return ["arch"];
  if (await Bun.file("/etc/alpine-release").exists()) return ["alpine"];

  return ["unknown"];
}

/**
 * Checks whether `target` appears anywhere in the distro identity chain
 * (case-insensitive). E.g. `isDistro("debian")` is true on Debian, Ubuntu,
 * Mint, and Pop!_OS; `isDistro("arch")` on Arch and Manjaro.
 */
export async function isDistro(target: string): Promise<boolean> {
  return (await getDistroFamily()).includes(target.trim().toLowerCase());
}

/**
 * Helper to parse the KEY="VALUE" format of os-release
 */
function parseOsRelease(content: string): Record<string, string> {
  const info: Record<string, string> = {};

  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const [key, ...values] = trimmed.split("=");
    if (!key || values.length === 0) continue;

    // Remove quotes if present (e.g. "ubuntu")
    let value = values.join("="); // Rejoin in case value had =
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }

    info[key] = value;
  }

  return info;
}

export const isMac = process.platform === "darwin";

// Bun's Android builds (Termux) report "android".
export const isLinux = process.platform === "linux" || process.platform === "android";

/** Running inside the Termux app on Android. */
export const isTermux =
  process.env.TERMUX_VERSION !== undefined || (process.env.PREFIX ?? "").includes("/com.termux/");

/**
 * Check if we're on a Unix-like system that supports ownership
 */
export const isWindows = process.platform === "win32";

/**
 * Check if we're on a Unix-like system that supports ownership
 */
export const isUnixLike = !isWindows;

export function isWSL(): boolean {
  if (!isLinux) return false;

  const release = os.release().toLowerCase();
  return release.includes("microsoft");
}

/**
 * Mark a promise as handled, so that it won't throw an unhandled error.
 * Useful for when you want to await it later, but don't forget to do it.
 * @param p the promise
 */
export function markAsErrorHandled(p: Promise<unknown>) {
  p.catch(() => {});
}
