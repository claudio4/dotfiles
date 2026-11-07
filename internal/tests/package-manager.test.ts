import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BrewManager,
  CachedPackageManager,
  InstallPriority,
  parseSignedBy,
  resolvePackageName,
  type AddRepositoryResult,
  type PackageManager,
} from "../package-manager/manager";

describe("resolvePackageName", () => {
  test("a plain string is the name everywhere", () => {
    expect(resolvePackageName("git", "apt")).toBe("git");
  });

  test("a manager-specific name wins over the default", () => {
    expect(resolvePackageName({ default: "fd", apt: "fd-find" }, "apt")).toBe("fd-find");
    expect(resolvePackageName({ default: "fd", apt: "fd-find" }, "pacman")).toBe("fd");
  });

  test("Termux's pkg uses its own name, then the apt one", () => {
    expect(resolvePackageName({ default: "a", apt: "b", pkg: "c" }, "pkg")).toBe("c");
    expect(resolvePackageName({ default: "a", apt: "b" }, "pkg")).toBe("b");
  });
});

describe("parseSignedBy", () => {
  test("returns the keyring path", () => {
    const sources = "Types: deb\nURIs: https://example.org\nSigned-By: /usr/share/keyrings/x.gpg\n";
    expect(parseSignedBy(sources)).toBe("/usr/share/keyrings/x.gpg");
  });

  test("returns undefined without a path, such as for an inline key", () => {
    expect(parseSignedBy("Types: deb\n")).toBeUndefined();
    expect(parseSignedBy("Signed-By:\n -----BEGIN PGP PUBLIC KEY BLOCK-----\n")).toBeUndefined();
  });
});

/** A package manager that records calls and finishes each one when told to. */
class FakeManager implements PackageManager {
  readonly type = "apt" as const;
  calls: string[] = [];
  private pending: { resolve: () => void; reject: (e: Error) => void }[] = [];
  /** When false, every call finishes immediately. */
  constructor(private manual = false) {}

  private record(call: string): Promise<void> {
    this.calls.push(call);
    if (!this.manual) return Promise.resolve();
    return new Promise((resolve, reject) => this.pending.push({ resolve, reject }));
  }

  install(packages: string[]) {
    return this.record(`install ${packages.join(" ")}`);
  }
  refresh() {
    return this.record("refresh");
  }
  async addRepository(definition: { name: string }): Promise<AddRepositoryResult> {
    await this.record(`repo ${definition.name}`);
    return { supported: true, changed: true };
  }

  /** Waits until the manager has received `count` calls. */
  async started(count: number) {
    while (this.calls.length < count) await new Promise((r) => setImmediate(r));
  }

  /** Finishes the oldest unfinished call. */
  async finishNext(error?: Error) {
    // Let queued work reach the manager first.
    while (this.pending.length === 0) await new Promise((r) => setImmediate(r));
    const next = this.pending.shift()!;
    if (error) next.reject(error);
    else next.resolve();
  }
}

describe("CachedPackageManager", () => {
  test("installs a package once, even when requested again", async () => {
    const fake = new FakeManager();
    const pm = new CachedPackageManager(fake);
    await Promise.all([pm.install(["git"]), pm.install(["git"])]);
    await pm.install(["git"]);
    expect(fake.calls).toEqual(["install git"]);
  });

  test("runs queued work highest priority first", async () => {
    const fake = new FakeManager(true);
    const pm = new CachedPackageManager(fake);
    const running = pm.install(["first"]);
    await fake.started(1); // "first" keeps running while the rest queue up
    const low = pm.install(["low"], InstallPriority.BACKGROUND);
    const high = pm.install(["high"], InstallPriority.BLOCKING);
    const normal = pm.install(["normal"]);
    for (let i = 0; i < 4; i++) await fake.finishNext();
    await Promise.all([running, low, high, normal]);
    expect(fake.calls).toEqual(["install first", "install high", "install normal", "install low"]);
  });

  test("requesting a queued package with a higher priority moves it up", async () => {
    const fake = new FakeManager(true);
    const pm = new CachedPackageManager(fake);
    const running = pm.install(["first"]);
    await fake.started(1);
    const a = pm.install(["a"], InstallPriority.NORMAL);
    const b = pm.install(["b"], InstallPriority.BACKGROUND);
    const bAgain = pm.install(["b"], InstallPriority.REQUIRED);
    for (let i = 0; i < 3; i++) await fake.finishNext();
    await Promise.all([running, a, b, bAgain]);
    expect(fake.calls).toEqual(["install first", "install b", "install a"]);
  });

  test("a failed install rejects its callers and can be retried", async () => {
    const fake = new FakeManager(true);
    const pm = new CachedPackageManager(fake);
    const outcomes = Promise.allSettled([pm.install(["x"]), pm.install(["x"])]);
    await fake.finishNext(new Error("no network"));
    for (const outcome of await outcomes) {
      expect(outcome.status).toBe("rejected");
      expect((outcome as PromiseRejectedResult).reason.message).toBe("no network");
    }

    const retry = pm.install(["x"]);
    await fake.finishNext();
    await retry;
    expect(fake.calls).toEqual(["install x", "install x"]);
  });

  test("concurrent refreshes share one run", async () => {
    const fake = new FakeManager();
    const pm = new CachedPackageManager(fake);
    await Promise.all([pm.refresh(), pm.refresh(), pm.refresh()]);
    expect(fake.calls).toEqual(["refresh"]);
  });

  test("repositories are added in queue order with installs", async () => {
    const fake = new FakeManager();
    const pm = new CachedPackageManager(fake);
    const [result] = await Promise.all([pm.addRepository({ name: "repo" }), pm.install(["pkg"])]);
    expect(result).toEqual({ supported: true, changed: true });
    expect(fake.calls).toEqual(["repo repo", "install pkg"]);
  });
});

describe("BrewManager.addRepository", () => {
  let dir: string | undefined;
  const originalPath = process.env.PATH;
  afterEach(async () => {
    process.env.PATH = originalPath;
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  /** Puts a fake `brew` on PATH that lists `taps` and logs every call. */
  async function fakeBrew(taps: string[]) {
    dir = await mkdtemp(join(tmpdir(), "dotfiles-test-brew-"));
    const log = join(dir, "calls");
    await Bun.write(
      join(dir, "brew"),
      `#!/bin/sh\necho "$*" >> "${log}"\n[ "$*" = tap ] && printf '%s\\n' ${taps.map((t) => `'${t}'`).join(" ")}\nexit 0\n`,
    );
    await chmod(join(dir, "brew"), 0o755);
    process.env.PATH = `${dir}:${originalPath}`;
    return async () => (await Bun.file(log).text()).trim().split("\n");
  }

  test("an existing tap is unchanged, however it's written", async () => {
    const calls = await fakeBrew(["homebrew/core", "some/tools"]);
    const brew = new BrewManager();
    expect(await brew.addRepository({ name: "t", brew: { tap: "some/tools" } })).toEqual({ supported: true, changed: false });
    expect(await brew.addRepository({ name: "t", brew: { tap: "Some/homebrew-tools" } })).toEqual({
      supported: true,
      changed: false,
    });
    expect(await calls()).toEqual(["tap", "tap"]);
  });

  test("a new tap is tapped", async () => {
    const calls = await fakeBrew(["homebrew/core"]);
    expect(await new BrewManager().addRepository({ name: "t", brew: { tap: "other/thing" } })).toEqual({
      supported: true,
      changed: true,
    });
    expect(await calls()).toEqual(["tap", "tap other/thing"]);
  });
});
