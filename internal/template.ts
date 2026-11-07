import { dirname } from "node:path";
import { mkdir } from "./fs";

/**
 * Compiles a template string into an executable function.
 *
 * Template syntax:
 * - `{%! code %}`: Logic block - executes arbitrary code (e.g., loops, conditionals)
 * - `{% expression %}`: Output block - evaluates expression and appends to output
 *   (null/undefined render as empty, never the literal "undefined")
 * - `{%%`: a literal `{%` in the text
 * - Plain text: Appended to output as-is, including any `%}` outside a tag
 *
 * A logic block that is alone on its line (only whitespace and other logic
 * blocks around it) also consumes the line break that follows it.
 *
 * Security posture: templates compile to functions with full process
 * privileges — treat template files as code and review them like code. Only
 * ever render template paths selected by your own task code, never paths
 * derived from user input. Context data passed as `$` is inert.
 *
 * @param template - Template string to compile
 * @returns Function that accepts context object `$` and returns rendered string
 * @throws If a tag is never closed
 *
 * @example
 * const fn = compileTemplate("Hello {% $.name %}!");
 * fn({ name: "World" }); // "Hello World!"
 *
 * @example
 * const fn = compileTemplate("{%! for (const item of $.items) { %}{% item %}{%! } %}");
 * fn({ items: [1, 2, 3] }); // "123"
 */
export function compileTemplate(template: string): (context: any) => string {
  let body = 'let out = "";\n';
  let text = "";
  // Whether the current line has produced text or output so far. A logic
  // block on such a line is not standalone and keeps the line break after it.
  let lineHasContent = false;

  const addText = (part: string) => {
    text += part;
    const lastNewline = part.lastIndexOf("\n");
    if (lastNewline !== -1) lineHasContent = part.slice(lastNewline + 1).trim() !== "";
    else if (part.trim() !== "") lineHasContent = true;
  };
  const flushText = () => {
    if (text) body += `out += ${JSON.stringify(text)};\n`;
    text = "";
  };

  let pos = 0;
  while (pos < template.length) {
    const open = template.indexOf("{%", pos);
    if (open === -1) {
      addText(template.slice(pos));
      break;
    }
    addText(template.slice(pos, open));

    if (template[open + 2] === "%") {
      // `{%%` escapes a literal `{%`
      addText("{%");
      pos = open + 3;
      continue;
    }

    const isLogic = template[open + 2] === "!";
    const codeStart = open + (isLogic ? 3 : 2);
    const close = template.indexOf("%}", codeStart);
    if (close === -1) {
      const line = template.slice(0, open).split("\n").length;
      throw new Error(`Unclosed template tag on line ${line} (write {%% for a literal {%)`);
    }
    const code = template.slice(codeStart, close);
    pos = close + 2;
    flushText();

    if (isLogic) {
      body += `${code}\n`;
      if (!lineHasContent) {
        // Standalone: drop the rest of the line if it is only whitespace
        const rest = template.slice(pos).match(/^[ \t]*\r?\n/);
        if (rest) pos += rest[0].length;
      }
    } else {
      body += `out += (${code} ?? "");\n`;
      lineHasContent = true;
    }
  }
  flushText();

  body += "return out;";
  return new Function("$", body) as (context: any) => string;
}

/**
 * Loads and compiles a template from a file.
 *
 * @param path - File system path to template file
 * @returns Promise resolving to compiled template function
 */
export function compileTemplateFromFile(path: string): Promise<(context: any) => string> {
  return Bun.file(path)
    .text()
    .then((t) => compileTemplate(t));
}

export interface RenderTemplateResult {
  /**
   * True if the destination file was modified or created
   */
  changed: boolean;

  /**
   * True if the destination file was created (did not exist before)
   */
  created: boolean;
}

/**
 * Renders a template file to a destination file.
 * Creates parent directories as needed.
 * Only writes the file if the content has changed (idempotent).
 *
 * @param templatePath - Path to the template file
 * @param destinationPath - Path where the rendered output should be saved
 * @param context - Context object (available as `$` in the template)
 * @returns Promise resolving to result indicating if anything changed
 *
 */
export async function renderTemplateToFile(
  templatePath: string,
  destinationPath: string,
  context: any = {},
): Promise<RenderTemplateResult> {
  const result: RenderTemplateResult = {
    changed: false,
    created: false,
  };

  const compiledTemplate = await compileTemplateFromFile(templatePath);
  const renderedContent = compiledTemplate(context);

  const destFile = Bun.file(destinationPath);

  if (await destFile.exists()) {
    const existingContent = await destFile.text();
    if (existingContent === renderedContent) {
      // Content is the same, no changes needed
      return result;
    }
  } else {
    result.created = true;
  }

  const parentDir = dirname(destinationPath);
  await mkdir(parentDir);

  await destFile.write(renderedContent);
  result.changed = true;

  return result;
}
