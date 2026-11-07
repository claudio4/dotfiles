import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstat, mkdtemp, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copy, ensureLine, link, mkdir, touch } from "../fs";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "dotfiles-test-fs-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const read = (path: string) => Bun.file(path).text();

describe("copy", () => {
  test("copies a file, creating parents, and reports no change the second time", async () => {
    await writeFile(join(dir, "src"), "hello");
    const dest = join(dir, "a", "b", "dest");
    expect(await copy(join(dir, "src"), dest)).toMatchObject({ changed: true, created: true });
    expect(await read(dest)).toBe("hello");
    expect(await copy(join(dir, "src"), dest)).toMatchObject({ changed: false, created: false });
  });

  test("overwrites a destination whose content differs", async () => {
    await writeFile(join(dir, "src"), "new");
    await writeFile(join(dir, "dest"), "old");
    expect(await copy(join(dir, "src"), join(dir, "dest"))).toMatchObject({ changed: true, created: false });
    expect(await read(join(dir, "dest"))).toBe("new");
  });

  test("copies a directory, skipping ignored entries", async () => {
    await mkdir(join(dir, "src", "sub"));
    await writeFile(join(dir, "src", "keep.txt"), "k");
    await writeFile(join(dir, "src", "sub", "skip.cond.fish"), "s");
    await copy(join(dir, "src"), join(dir, "dest"), { ignore: "*.cond.*" });
    expect(await read(join(dir, "dest", "keep.txt"))).toBe("k");
    expect(await Bun.file(join(dir, "dest", "sub", "skip.cond.fish")).exists()).toBe(false);
  });

  test("fails when the source is missing", async () => {
    await expect(copy(join(dir, "missing"), join(dir, "dest"))).rejects.toThrow("Source does not exist");
  });
});

describe("mkdir", () => {
  test("creates nested directories once", async () => {
    const path = join(dir, "a", "b");
    expect(await mkdir(path)).toMatchObject({ changed: true, created: true });
    expect((await lstat(path)).isDirectory()).toBe(true);
    expect(await mkdir(path)).toMatchObject({ changed: false, created: false });
  });
});

describe("touch", () => {
  test("creates an empty file once, without touching an existing one", async () => {
    const path = join(dir, "sub", "file");
    expect(await touch(path)).toBe(true);
    await writeFile(path, "content");
    expect(await touch(path)).toBe(false);
    expect(await read(path)).toBe("content");
  });
});

describe("link", () => {
  test("creates a symlink once and repairs one pointing elsewhere", async () => {
    await writeFile(join(dir, "target"), "t");
    await writeFile(join(dir, "other"), "o");
    const dest = join(dir, "sub", "link");
    expect(await link(join(dir, "target"), dest)).toEqual({ changed: true });
    expect(await readlink(dest)).toBe(join(dir, "target"));
    expect(await link(join(dir, "target"), dest)).toEqual({ changed: false });

    await rm(dest);
    await symlink(join(dir, "other"), dest);
    expect(await link(join(dir, "target"), dest)).toEqual({ changed: true });
    expect(await readlink(dest)).toBe(join(dir, "target"));
  });

  test('type "files" links each file inside real directories', async () => {
    await mkdir(join(dir, "src", "sub"));
    await writeFile(join(dir, "src", "sub", "f"), "f");
    await link(join(dir, "src"), join(dir, "dest"), { type: "files" });
    expect((await lstat(join(dir, "dest", "sub"))).isDirectory()).toBe(true);
    expect((await lstat(join(dir, "dest", "sub", "f"))).isSymbolicLink()).toBe(true);
  });
});

describe("ensureLine", () => {
  test("creates the file and appends the line once", async () => {
    const path = join(dir, "profile");
    expect(await ensureLine(path, "export A=1")).toMatchObject({ changed: true, created: true, added: true });
    expect(await ensureLine(path, "export A=1")).toMatchObject({ changed: false, added: false });
    expect(await read(path)).toBe("export A=1\n");
  });

  test("inserts at the start, or before or after a matching line", async () => {
    const path = join(dir, "file");
    await writeFile(path, "one\nthree\n");
    await ensureLine(path, "zero", { position: "start" });
    await ensureLine(path, "two", { position: "before", search: "three" });
    await ensureLine(path, "four", { position: "after", search: /^thr/ });
    expect(await read(path)).toBe("zero\none\ntwo\nthree\nfour\n");
  });

  test("concurrent edits of the same file keep every line", async () => {
    const path = join(dir, "profile");
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    await Promise.all(lines.map((l) => ensureLine(path, l)));
    const written = (await read(path)).trim().split("\n");
    expect(written.sort()).toEqual([...lines].sort());
  });
});
