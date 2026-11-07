import { describe, expect, test } from "bun:test";
import { which } from "bun";
import { compileTemplate } from "../template";

const render = (template: string, context: any = {}) => compileTemplate(template)(context);

describe("compileTemplate", () => {
  test("leaves plain text unchanged", () => {
    expect(render("plain\ntext\n")).toBe("plain\ntext\n");
  });

  test("output tags evaluate expressions", () => {
    expect(render("Hello {% $.name %}!", { name: "World" })).toBe("Hello World!");
  });

  test("null and undefined output render as empty", () => {
    expect(render("[{% $.a %}][{% $.b %}]", { a: null })).toBe("[][]");
  });

  test("logic tags run code", () => {
    expect(render("{%! for (const i of $.items) { %}{% i %}{%! } %}", { items: [1, 2, 3] })).toBe("123");
  });

  test("a standalone logic tag consumes its line break", () => {
    const template = "A\n{%! if ($.on) { %}\nB\n{%! } %}\nC";
    expect(render(template, { on: true })).toBe("A\nB\nC");
    expect(render(template, { on: false })).toBe("A\nC");
  });

  test("a standalone logic tag consumes a CRLF line break", () => {
    expect(render("A\r\n{%! if (true) { %}\r\nB\r\n{%! } %}\r\n")).toBe("A\r\nB\r\n");
  });

  test("several logic tags on one line still count as standalone", () => {
    expect(render("A\n{%! if (true) { %}{%! if (true) { %}\nB\n{%! } } %}\n")).toBe("A\nB\n");
  });

  test("a logic tag after text on the same line keeps the line break", () => {
    expect(render("A {%! if (true) { %}\nB{%! } %}")).toBe("A \nB");
  });

  test("a logic tag after an output tag on the same line keeps the line break", () => {
    expect(render("A{% $.v %}{%! if (true) { %}\nB\n{%! } %}\nC", { v: 1 })).toBe("A1\nB\nC");
  });

  test("%} outside a tag is literal text", () => {
    expect(render("a %} b")).toBe("a %} b");
  });

  test("{%% writes a literal {%", () => {
    expect(render("x {%% y {%%! z")).toBe("x {% y {%! z");
  });

  test("an unclosed tag reports its line", () => {
    expect(() => compileTemplate("ok\nbad {% x")).toThrow(/line 2/);
  });
});

/** The repository's templates, with the shell that should parse their output. */
const templates: [path: string, check: string[] | undefined][] = [
  ["tasks/bash/bashrc.tmpl", ["bash", "-n"]],
  ["tasks/wsl/wsl-profile.tmpl.sh", ["bash", "-n"]],
  ["tasks/zsh/zshrc", ["zsh", "-n"]],
  ["tasks/fish/templates/config.fish", ["fish", "--no-execute"]],
  ["tasks/fish/templates/conf.d/30_append_path.fish", ["fish", "--no-execute"]],
  ["tasks/fish/templates/functions/v.fish", ["fish", "--no-execute"]],
  ["tasks/fish/templates/functions/l.fish", ["fish", "--no-execute"]],
];

describe("repository templates", () => {
  for (const [path, check] of templates) {
    for (const variant of ["on", "off"] as const) {
      // The shell isn't always installed; the render itself is still checked.
      const shell = check && which(check[0]!) ? check : undefined;
      test(`${path} renders with every variable ${variant}${shell ? ` and ${check![0]} parses it` : ""}`, async () => {
        const template = await Bun.file(path).text();
        const names = new Set([...template.matchAll(/\$\.(\w+)/g)].map((m) => m[1]!));
        const context = Object.fromEntries([...names].map((n) => [n, variant === "on" ? `/value/${n}` : undefined]));

        const output = compileTemplate(template)(context);
        expect(output).not.toContain("{%");
        expect(output).not.toContain("undefined");

        if (shell) {
          const proc = Bun.spawnSync(shell, { stdin: new Blob([output]), stderr: "pipe" });
          expect(proc.stderr.toString()).toBe("");
          expect(proc.exitCode).toBe(0);
        }
      });
    }
  }
});
