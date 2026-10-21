import { commandExists, spawn } from "internal/cmd";
import { link, mkdir } from "internal/fs";
import { downloadFile } from "internal/net";
import { installWithSystemPackageManager, InstallPriority } from "internal/package-manager";
import { BaseTask } from "internal/task";
import { getConfigHome, getHome } from "internal/user";
import { isLinux, isWindows, markAsErrorHandled } from "internal/utils";
import { join } from "node:path";
import { tmpdir } from "node:os";

/**
 * Resolves the version behind Zed's "latest" release URL by following the
 * first redirect (…/releases/download/v1.24.4/…). Returns null when it cannot
 * be determined, in which case the caller falls back to always downloading.
 */
export async function resolveLatestVersion(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { method: "HEAD", redirect: "manual" });
    const location = response.headers.get("location");
    const match = location?.match(/\/releases\/download\/(v[0-9][^/]*)\//);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads the version of an installed Zed by asking the Zed itself.
 */
export async function readInstalledVersion(binaryPath: string): Promise<string | null> {
  try {

    // Output looks like: "Zed 1.24.4 aed37547…  – /path/to/libexec/zed-editor"
    const result = await spawn([binaryPath, "--version"], { throwOnError: false, timeout: 3_000 });
    if (result.exitCode !== 0) return null;
    const match = result.stdout.match(/(\d+\.\d+\.\d+)/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Compares two dotted versions numerically. Returns a positive number when
 * `a` is newer than `b`, 0 when equal, negative when older.
 */
function compareVersions(a: string, b: string): number {
  const partsA = a.split(".").map((n) => parseInt(n, 10) || 0);
  const partsB = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

class ZedTask extends BaseTask {
  override id = "zed";

  override async _execute(): Promise<void> {
    // Start installation if Zed is not already available
    let installPromise: Promise<void> | undefined;
    if (!commandExists("zed") && !commandExists("zeditor")) {
      if (isWindows) {
        installPromise = this.installWindows();
      } else if (isLinux) {
        installPromise = this.installLinux();
      }
      if (installPromise) {
        markAsErrorHandled(installPromise);
      }
    }

    this.setMessage("Link configuration files");
    const configDir = isWindows ? join(getConfigHome(), "Zed") : join(getConfigHome(), "zed");
    await mkdir(configDir);

    await Promise.all([
      link(join(import.meta.dir, "settings.json"), join(configDir, "settings.json")),
      link(join(import.meta.dir, "keymap.json"), join(configDir, "keymap.json")),
    ]);

    if (installPromise) {
      this.setMessage("Install Zed");
      await installPromise;
    }
  }

  private installWindows(): Promise<void> {
    return installWithSystemPackageManager(["Zed.Zed"], InstallPriority.BACKGROUND);
  }

  private async installLinux(): Promise<void> {
    const home = getHome();
    const installDir = join(home, ".local", "zed.app");
    const binDir = join(home, ".local", "bin");

    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    const url = `https://zed.dev/api/releases/stable/latest/zed-linux-${arch}.tar.gz`;

    // The release URL redirects to the versioned asset, which tells us which
    // version "latest" is. Comparing it with the installed one lets us skip the download
    const latest = await resolveLatestVersion(url);

    const installedBinary = join(installDir, "bin", "zed");
    const installed = await readInstalledVersion(installedBinary);

    let upToDate = false;
    if (latest && installed) {
      upToDate = compareVersions(installed, latest.replace(/^v/, "")) >= 0;
    }

    if (upToDate) {
      this.setMessage(`Zed ${installed} already installed`);
    } else {
      const tarPath = join(tmpdir(), `zed-linux-${arch}-${latest ?? "latest"}.tar.gz`);

      try {
        this.setMessage("Download Zed");
        await downloadFile(url, tarPath, { force: true });

        // Extract to install directory (strip the top-level zed.app directory)
        this.setMessage("Extract Zed");
        await mkdir(installDir);
        await spawn(["tar", "-xf", tarPath, "-C", installDir, "--strip-components=1"]);
      } finally {
        // clean up is best effort
        markAsErrorHandled(Bun.file(tarPath).delete());
      }
    }

    this.setMessage("Link Zed binary");
    await link(join(installDir, "bin", "zed"), join(binDir, "zed"));

    // Install XDG desktop entry
    this.setMessage("Install desktop entry");
    const applicationsDir = join(home, ".local", "share", "applications");
    await mkdir(applicationsDir);

    const desktopSource = join(installDir, "share", "applications", "dev.zed.Zed.desktop");
    const desktopDest = join(applicationsDir, "dev.zed.Zed.desktop");

    const desktopContent = await Bun.file(desktopSource).text();
    const modifiedContent = desktopContent
      .replace(/Icon=zed/g, `Icon=${join(installDir, "share", "icons", "hicolor", "512x512", "apps", "zed.png")}`)
      .replace(/Exec=zed/g, `Exec=${join(installDir, "libexec", "zed-editor")}`);
    await Bun.file(desktopDest).write(modifiedContent);
  }
}

export default new ZedTask();
