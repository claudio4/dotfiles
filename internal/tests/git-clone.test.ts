import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitClone } from "../git-clone";

let dir: string;
let url: string;

/** Runs git ignoring the user's and system's config (signing, hooks, …). */
function git(args: string[], cwd?: string) {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr}`);
  return proc.stdout.toString().trim();
}

const subject = (repo: string) => git(["log", "-1", "--format=%s"], repo);

/** A bare "remote" with commits c1..c3, tag v1 on c1 and branch main. */
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "dotfiles-test-git-"));
  const work = join(dir, "work");
  git(["init", "-q", "-b", "main", work]);
  for (const n of [1, 2, 3]) {
    await writeFile(join(work, "f"), `${n}`);
    git(["add", "f"], work);
    git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", `c${n}`], work);
  }
  git(["tag", "v1", "main~2"], work);
  git(["clone", "-q", "--bare", work, join(dir, "remote.git")]);
  url = `file://${join(dir, "remote.git")}`;
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("gitClone", () => {
  test("clones, then reports no change on the next run", async () => {
    const dest = join(dir, "plain");
    expect(await gitClone({ url, destination: dest })).toMatchObject({ changed: true, created: true });
    expect(subject(dest)).toBe("c3");
    expect(await gitClone({ url, destination: dest })).toMatchObject({ changed: false });
  });

  for (const shallow of [true, false]) {
    test(`a ${shallow ? "shallow" : "full"} clone follows a bumped tag or commit pin`, async () => {
      const dest = join(dir, `pinned-${shallow}`);
      await gitClone({ url, destination: dest, version: "v1", shallow });
      expect(subject(dest)).toBe("c1");

      // A tag added to the remote after the clone
      const tag = `v3-${shallow}`;
      git(["tag", tag, "main"], join(dir, "remote.git"));
      expect(await gitClone({ url, destination: dest, version: tag, shallow })).toMatchObject({ changed: true });
      expect(subject(dest)).toBe("c3");
      expect(await gitClone({ url, destination: dest, version: tag, shallow })).toMatchObject({ changed: false });

      const c2 = git(["rev-parse", "main~1"], join(dir, "remote.git"));
      await gitClone({ url, destination: dest, version: c2, shallow });
      expect(subject(dest)).toBe("c2");
    });
  }

  test("a missing tag fails with a clear error", async () => {
    const dest = join(dir, "missing-tag");
    await gitClone({ url, destination: dest, version: "v1" });
    await expect(gitClone({ url, destination: dest, version: "v9" })).rejects.toThrow("Failed to fetch version 'v9'");
  });

  test("a folder inside another repository is cloned into, not mistaken for a clone", async () => {
    const outer = join(dir, "outer");
    await gitClone({ url, destination: outer });
    const nested = join(outer, "nested", "repo");
    expect(await gitClone({ url, destination: nested })).toMatchObject({ created: true });
    expect(git(["rev-parse", "--show-toplevel"], nested)).toBe(nested);
  });

  test("refuses to overwrite a non-empty folder that isn't a repository", async () => {
    const dest = join(dir, "occupied");
    await mkdir(dest);
    await writeFile(join(dest, "file"), "mine");
    await expect(gitClone({ url, destination: dest })).rejects.toThrow("is not a git repository");
  });
});
