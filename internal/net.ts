import { rename, unlink } from "fs/promises";
import { dirname } from "path";
import { mkdir } from "internal/fs"; // reuse the existing idempotent mkdir
import { markAsErrorHandled } from "./utils";

export interface DownloadOptions {
  /**
   * Expected SHA-256 hex digest of the file.
   * When provided, an existing file with a matching hash is considered up-to-date
   * and the download is skipped. A freshly downloaded file is also verified against
   * this hash and an error is thrown on mismatch.
   *
   * When omitted the function falls back to a simple existence check
   * (the file is re-downloaded only when it does not exist or `force` is true).
   */
  hash?: string;

  /**
   * If true, always download even if the destination already exists.
   * Default: false
   */
  force?: boolean;

  /**
   * Optional headers to send with the HTTP request.
   */
  headers?: Record<string, string>;
}

export interface DownloadResult {
  /**
   * True if the file was (re-)downloaded.
   */
  changed: boolean;

  /**
   * True if the file was newly created.
   */
  created: boolean;
}

/**
 * Idempotently downloads a file from `url` to `destination`.
 *
 * - Creates parent directories as needed.
 * - Streams into a temp file next to the destination and publishes with an
 *   atomic rename, so an interrupted/failed download never leaves a truncated
 *   file behind (without a hash, such a file would look up-to-date forever).
 * - When a SHA-256 `hash` is provided in options, skips the download if the
 *   existing file already matches, and verifies the downloaded content.
 * - Without a hash the download is skipped when the destination already exists
 *   (unless `force` is set).
 */
export async function downloadFile(
  url: string,
  destination: string,
  options: DownloadOptions = {},
): Promise<DownloadResult> {
  const { hash, force = false, headers } = options;

  const result: DownloadResult = {
    changed: false,
    created: false,
  };

  const destFile = Bun.file(destination);
  const destExists = await destFile.exists();

  if (!force && destExists) {
    if (hash) {
      const existingHash = await hashFile(destination);
      if (existingHash === normalizeHash(hash)) {
        return result;
      }
    } else {
      // No hash provided and file exists, assume up-to-date
      return result;
    }
  }

  const parentDir = dirname(destination);
  await mkdir(parentDir);

  const response = await fetch(url, {
    headers,
  });

  if (!response.ok) {
    throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`);
  }

  if (!response.body) {
    throw new Error(`Failed to download ${url}: empty response body`);
  }

  // Same-directory temp file guarantees the same filesystem so the final
  // rename is atomic. Overwritten fresh on every run, so a stale
  // temp file from a killed process can never poison a later download.
  const tmpPath = `${destination}.tmp`;
  const writer = Bun.file(tmpPath).writer();
  let downloadedHash: string | null = null;
  try {
    if (hash) {
      const hasher = new Bun.CryptoHasher("sha256");

      for await (const chunk of response.body) {
        hasher.update(chunk);
        writer.write(chunk);
      }

      downloadedHash = hasher.digest("hex");
    } else {
      // for some reason this is way faster than destfile.Write(response)
      for await (const chunk of response.body) {
        writer.write(chunk);
      }
    }

    await writer.end();
  } catch (error) {
    // Download failed mid-stream: drop the temp file, destination untouched.
    markAsErrorHandled(unlink(tmpPath));
    throw error;
  }

  if (hash) {
    const expected = normalizeHash(hash);

    if (downloadedHash !== expected) {
      markAsErrorHandled(unlink(tmpPath));
      throw new Error(`Hash mismatch for ${url}: expected ${expected}, got ${downloadedHash}`);
    }
  }

  try {
    await rename(tmpPath, destination);
  } catch {
    // Windows: rename won't overwrite an existing file, remove it first.
    await unlink(destination).catch(() => {});
    await rename(tmpPath, destination);
  }

  result.changed = true;
  result.created = !destExists;

  return result;
}

// ── Helpers ────────────────────────────────────────────────────────────

function normalizeHash(hash: string): string {
  return hash.toLowerCase().trim();
}

async function hashFile(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) {
    hasher.update(chunk);
  }
  return hasher.digest("hex");
}
