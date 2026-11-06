import { closeSync, openSync, readFileSync, readSync, writeSync } from "node:fs";

/**
 * Keeps secrets out of /proc/<pid>/environ and /proc/<pid>/cmdline.
 *
 * Both files show the environment and arguments the process started with,
 * read from memory the kernel set up at exec, whatever happens to
 * `process.env` or `process.argv` afterwards. Linux lets a process write its
 * own memory through /proc/self/mem, so the secret is overwritten there.
 * Elsewhere (macOS, Windows) there is no /proc and nothing to do.
 */

const hasProc = process.platform === "linux" || process.platform === "android";

/** A part of a memory block to blank, as offsets into it. */
type Range = [start: number, end: number];

/**
 * Removes an environment variable from this process, including from
 * /proc/self/environ.
 *
 * Children see the removal only when spawned with `env: process.env` (or
 * through Bun's `$` or node:child_process): Bun.spawn without an `env` option
 * passes a copy of the environment taken at startup, which can't be changed.
 *
 * @returns false if the variable was set but couldn't be removed from
 *          /proc/self/environ (for example when the kernel doesn't allow
 *          writing to /proc/self/mem)
 */
export function removeFromEnvironment(name: string): boolean {
  const wasSet = name in process.env;
  delete process.env[name];
  if (!wasSet || !hasProc) return true;

  const key = `${name}=`;
  return scrub("env", "environ", (entries) =>
    entries.flatMap(({ text, start }) => (text.startsWith(key) ? [[start + key.length, start + text.length]] : [])),
  );
}

/**
 * Blanks the value of an option in /proc/self/cmdline, as `ps` shows it, for
 * the forms util.parseArgs accepts: `--name value`, `--name=value`,
 * `-X value` and `-Xvalue`, also after boolean short flags (`-sX value`).
 * `process.argv` keeps the value.
 *
 * @param booleanShorts short flags that take no value, which may come before
 *                      `short` in a group
 * @returns false if an argument was found but couldn't be blanked
 */
export function removeOptionFromCommandLine(long: string, short: string, booleanShorts: string): boolean {
  if (!hasProc) return true;

  const group = `^-[${booleanShorts}]*${short}`;
  const joinedShort = new RegExp(`${group}(.+)$`);
  const separateShort = new RegExp(`${group}$`);
  const joinedLong = `--${long}=`;

  return scrub("arg", "cmdline", (args) => {
    const ranges: Range[] = [];
    for (let i = 0; i < args.length; i++) {
      const { text, start } = args[i]!;
      if (text === "--") break;

      const takesNext = text === `--${long}` || separateShort.test(text);
      if (takesNext && i + 1 < args.length) {
        const next = args[++i]!;
        ranges.push([next.start, next.start + next.text.length]);
      } else if (text.startsWith(joinedLong)) {
        ranges.push([start + joinedLong.length, start + text.length]);
      } else {
        const m = joinedShort.exec(text);
        if (m) ranges.push([start + text.length - m[1]!.length, start + text.length]);
      }
    }
    return ranges;
  });
}

/**
 * Overwrites with NULs the ranges `select` picks from the NUL-separated
 * strings of the process's initial argument (`arg`) or environment (`env`)
 * block, then checks that /proc/self/<file> no longer shows them.
 * @returns false if the block couldn't be read or written
 */
function scrub(
  block: "arg" | "env",
  file: "cmdline" | "environ",
  select: (entries: { text: string; start: number }[]) => Range[],
): boolean {
  try {
    const stat = readFileSync("/proc/self/stat", "latin1");
    // Fields are space separated, but the second one (the command name, in
    // parentheses) can contain spaces. fields[0] is field 3. Fields 48 and 49
    // are arg_start and arg_end, 50 and 51 env_start and env_end.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const first = block === "arg" ? 48 : 50;
    const blockStart = Number(fields[first - 3]);
    const blockEnd = Number(fields[first + 1 - 3]);
    if (!(blockStart > 0 && blockEnd > blockStart)) return false;

    const fd = openSync("/proc/self/mem", "r+");
    let ranges: Range[];
    try {
      const memory = Buffer.alloc(blockEnd - blockStart);
      readSync(fd, memory, 0, memory.length, blockStart);

      const entries: { text: string; start: number }[] = [];
      for (let start = 0; start < memory.length; ) {
        let end = memory.indexOf(0, start);
        if (end === -1) end = memory.length;
        entries.push({ text: memory.toString("latin1", start, end), start });
        start = end + 1;
      }

      ranges = select(entries).filter(([s, e]) => e > s);
      for (const [s, e] of ranges) {
        writeSync(fd, Buffer.alloc(e - s), 0, e - s, blockStart + s);
      }
    } finally {
      closeSync(fd);
    }

    // The kernel reads the same memory, so the blanked bytes must be gone.
    if (ranges.length === 0) return true;
    const after = readFileSync(`/proc/self/${file}`);
    return ranges.every(([s, e]) => after.subarray(s, e).every((b) => b === 0));
  } catch {
    return false;
  }
}
