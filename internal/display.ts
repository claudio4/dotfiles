import type { Profile } from "./profile";
import { TaskDependencyError, type TaskStatus, type TaskStatusInfo } from "./task";

/**
 * ANSI escape codes for terminal control
 */
const ANSI = {
  // Cursor control
  HIDE_CURSOR: "\x1b[?25l",
  SHOW_CURSOR: "\x1b[?25h",
  CLEAR_SCREEN: "\x1b[2J",
  MOVE_TO_TOP: "\x1b[H",
  CLEAR_LINE: "\x1b[2K",
  MOVE_UP: (lines: number) => `\x1b[${lines}A`,

  // Colors
  RESET: "\x1b[0m",
  BOLD: "\x1b[1m",
  DIM: "\x1b[2m",

  // Foreground colors
  RED: "\x1b[31m",
  GREEN: "\x1b[32m",
  YELLOW: "\x1b[33m",
  CYAN: "\x1b[36m",
  WHITE: "\x1b[37m",
  GRAY: "\x1b[90m",

  // Background colors
  BG_RED: "\x1b[41m",
  BG_GREEN: "\x1b[42m",
} as const;

/**
 * Emoji and color mapping for each task status
 */
const STATUS_DISPLAY = {
  unregistered: { emoji: "⚫", color: ANSI.GRAY, label: "Unregistered" },
  disabled: { emoji: "🚫", color: ANSI.GRAY, label: "Disabled" },
  pending: { emoji: "⏸️", color: ANSI.WHITE, label: "Pending" },
  waiting: { emoji: "⏳", color: ANSI.YELLOW, label: "Waiting" },
  running: { emoji: "🚀", color: ANSI.CYAN, label: "Running" },
  completed: { emoji: "✅", color: ANSI.GREEN, label: "Completed" },
  skipped: { emoji: "⏭️", color: ANSI.DIM + ANSI.YELLOW, label: "Skipped" },
  failed: { emoji: "❌", color: ANSI.RED, label: "Failed" },
} as const;

/**
 * Priority order for sorting tasks (lower number = higher priority/more interesting)
 */
const STATUS_PRIORITY: Record<TaskStatus, number> = {
  failed: 0,
  running: 1,
  waiting: 2,
  pending: 3,
  completed: 4,
  skipped: 5,
  disabled: 6,
  unregistered: 7,
};

/**
 * Whether stdout can take the redrawing, coloured display. Logs, pipes, dumb
 * terminals and NO_COLOR (any non-empty value, see https://no-color.org) get
 * the plain one-line-per-change output instead.
 */
function supportsFancyOutput(): boolean {
  if (process.stdout.isTTY !== true) return false;
  if (process.env.TERM === "dumb") return false;
  if (process.env.NO_COLOR) return false;
  return true;
}

/** Width of the longest status label ("Unregistered"), for aligned plain output */
const STATUS_LABEL_WIDTH = Math.max(...Object.values(STATUS_DISPLAY).map((d) => d.label.length));

/**
 * Options for the display
 */
export interface DisplayOptions {
  /**
   * Whether to redraw the task list in place with colors and emojis. When
   * false, each status change is printed as its own line. Defaults to true
   * only on a capable terminal (see supportsFancyOutput).
   */
  fancy?: boolean;
  /** Maximum width for task IDs before truncation (default: 40) */
  maxTaskIdWidth?: number;
}

/**
 * Pretty terminal display for profile execution
 */
export class ProfileDisplay {
  private profile: Profile;
  private options: Required<DisplayOptions>;
  private taskInfoMap: Map<string, TaskStatusInfo> = new Map();
  private linesDrawn: number = 0;
  private isActive: boolean = false;
  private startTime: number = 0;
  private terminalWidth: number;
  private redrawTimer: Timer | null = null;
  private pendingRedraw: boolean = false;

  constructor(profile: Profile, options: DisplayOptions = {}) {
    this.profile = profile;
    this.options = {
      fancy: options.fancy ?? supportsFancyOutput(),
      maxTaskIdWidth: options.maxTaskIdWidth ?? 40,
    };
    // Get terminal width, fallback to the standard 80 characters if not available
    this.terminalWidth = process.stdout.columns || 80;
  }

  /**
   * Start displaying the profile execution
   */
  start(): void {
    if (this.isActive) return;

    this.isActive = true;
    this.startTime = Date.now();

    // Hide cursor for cleaner output
    if (this.options.fancy) {
      process.stdout.write(ANSI.HIDE_CURSOR);
      this.redrawTimer = setInterval(() => {
        if (this.isActive) {
          this.draw();
        }
      }, 1000);
    }

    process.stdout.on("resize", this.handleResize);
    this.terminalWidth = process.stdout.columns || this.terminalWidth;

    // Initialize task info
    for (const task of this.profile.tasks.values()) {
      this.taskInfoMap.set(task.id, task.getInfo());
    }

    // Draw initial screen. Plain output only gets the header here; tasks are
    // printed as they change status.
    if (this.options.fancy) {
      this.draw();
    } else {
      this.writeLines([...this.drawHeader(), ""]);
    }

    // Setup cleanup on exit (removed again in cleanup(), so repeated
    // start/finish cycles never stack duplicate listeners)
    process.on("exit", this.handleExit);
    process.on("SIGINT", this.handleSigint);
  }

  handleResize = () => {
    this.terminalWidth = process.stdout.columns || 80;
    if (this.isActive) this.scheduleDraw();
  };

  private handleExit = (): void => {
    this.cleanup();
  };

  private handleSigint = (): void => {
    this.cleanup();
    process.exit(130);
  };

  /**
   * Handle task status updates
   */
  handleStatusUpdate = (info: TaskStatusInfo): void => {
    const previous = this.taskInfoMap.get(info.id);
    this.taskInfoMap.set(info.id, info);
    if (!this.isActive) return;

    if (this.options.fancy) {
      this.scheduleDraw();
    } else if (previous?.status !== info.status) {
      // Message-only updates are left out to keep logs short
      this.writeLines([this.drawStatusChange(info)]);
    }
  };

  /**
   * Schedule a draw to happen after current microtask queue is finished
   * This debounces multiple rapid updates into a single redraw
   */
  private scheduleDraw(): void {
    if (!this.options.fancy || this.pendingRedraw) return;

    this.pendingRedraw = true;
    queueMicrotask(() => {
      this.pendingRedraw = false;
      if (this.isActive) {
        this.draw();
      }
    });
  }

  /**
   * Finish displaying and show final report
   */
  finish(): void {
    if (!this.isActive) return;

    this.isActive = false;
    if (this.options.fancy) {
      this.draw();
    } else {
      this.writeLines(["", ...this.drawTasks()]);
    }
    this.drawFinalReport();
    this.cleanup();
  }

  /**
   * Clean up terminal state
   */
  private cleanup(): void {
    if (this.options.fancy) {
      process.stdout.write(ANSI.SHOW_CURSOR);
    }
    if (this.redrawTimer) {
      clearInterval(this.redrawTimer);
      this.redrawTimer = null;
    }
    process.stdout.off("resize", this.handleResize);
    process.off("exit", this.handleExit);
    process.off("SIGINT", this.handleSigint);
  }

  /**
   * Wrap text in an ANSI code when fancy output is enabled, or plain text otherwise.
   */
  private paint(code: string, text: string): string {
    return this.options.fancy ? code + text + ANSI.RESET : text;
  }

  private writeLines(lines: string[]): void {
    process.stdout.write(lines.map((line) => line + "\n").join(""));
  }

  /**
   * Redraw the current state in place. Fancy mode only.
   */
  private draw(): void {
    // Clear previous output
    if (this.linesDrawn > 0) {
      process.stdout.write(ANSI.MOVE_UP(this.linesDrawn));
    }

    let output = "";
    let lines = 0;

    // Draw header
    const headerLines = this.drawHeader();
    for (const line of headerLines) {
      const result = this.clearAndWriteLine(line);
      output += result.output;
      lines += result.lines;
    }

    // Empty line
    output += ANSI.CLEAR_LINE + "\n";
    lines += 1;

    // Draw tasks
    const taskLines = this.drawTasks();
    for (const line of taskLines) {
      const result = this.clearAndWriteLine(line);
      output += result.output;
      lines += result.lines;
    }

    this.linesDrawn = lines;
    process.stdout.write(output);
  }

  /**
   * Draw the profile header
   */
  private drawHeader(): string[] {
    const lines: string[] = [];

    const separatorWidth = Math.min(60, this.terminalWidth);

    if (this.options.fancy) {
      lines.push(ANSI.CLEAR_LINE + ANSI.BOLD + ANSI.CYAN + "═".repeat(separatorWidth) + ANSI.RESET);
      lines.push(
        ANSI.CLEAR_LINE + ANSI.BOLD + ANSI.CYAN + "  📋 Profile: " + ANSI.WHITE + this.profile.name + ANSI.RESET,
      );
      if (this.profile.description) {
        lines.push(ANSI.CLEAR_LINE + ANSI.GRAY + "  " + this.profile.description + ANSI.RESET);
      }
      lines.push(ANSI.CLEAR_LINE + ANSI.BOLD + ANSI.CYAN + "═".repeat(separatorWidth) + ANSI.RESET);
    } else {
      lines.push(`Profile: ${this.profile.name}`);
      if (this.profile.description) {
        lines.push(`  ${this.profile.description}`);
      }
      lines.push("-".repeat(separatorWidth));
    }

    return lines;
  }

  /**
   * Draw all tasks sorted by status priority
   */
  private drawTasks(): string[] {
    const lines: string[] = [];

    // Get and sort tasks (reverse priority so most important are at the bottom)
    const sortedTasks = Array.from(this.taskInfoMap.values()).sort((a, b) => {
      const priorityDiff = STATUS_PRIORITY[b.status] - STATUS_PRIORITY[a.status];
      if (priorityDiff !== 0) return priorityDiff;
      // Secondary sort by ID for stability
      return a.id.localeCompare(b.id);
    });

    // Draw each task
    for (const info of sortedTasks) {
      lines.push(this.drawTask(info));
    }

    return lines;
  }

  /**
   * Draw a single task
   */
  private drawTask(info: TaskStatusInfo): string {
    const display = STATUS_DISPLAY[info.status];
    let line = this.options.fancy ? ANSI.CLEAR_LINE : "";

    if (this.options.fancy) {
      // Emoji and colored status
      line += `  ${display.emoji}  ${display.color}`;
    } else {
      line += `  ${display.label.padEnd(STATUS_LABEL_WIDTH)} `;
    }

    // Task ID (truncated if needed)
    let taskId = info.id;
    if (taskId.length > this.options.maxTaskIdWidth) {
      taskId = taskId.substring(0, this.options.maxTaskIdWidth - 3) + "...";
    }

    line += taskId.padEnd(this.options.maxTaskIdWidth);

    if (this.options.fancy) {
      line += ANSI.RESET;
    }

    // Duration (if applicable)
    if (info.startTime) {
      const endTime = info.endTime || Date.now();
      const duration = endTime - info.startTime;
      line += this.paint(ANSI.GRAY, ` (${this.formatDuration(duration)})`);
    } else {
      line += this.paint(ANSI.GRAY, " (0ms)");
    }

    return line + this.drawDetails(info);
  }

  /**
   * Plain-mode log line for a status change, e.g.
   * "[    03s] Completed  tasks/git (1s)"
   */
  private drawStatusChange(info: TaskStatusInfo): string {
    const elapsed = this.formatDuration(Date.now() - this.startTime).padStart(7);
    let line = `[${elapsed}] ${STATUS_DISPLAY[info.status].label.padEnd(STATUS_LABEL_WIDTH)} ${info.id}`;
    if (info.startTime && info.endTime) {
      line += ` (${this.formatDuration(info.endTime - info.startTime)})`;
    }
    return line + this.drawDetails(info);
  }

  /**
   * Message, skip reason and first error line, each as a " - ..." suffix
   */
  private drawDetails(info: TaskStatusInfo): string {
    let details = "";

    if (info.message) {
      details += this.paint(ANSI.DIM, ` - ${info.message}`);
    }

    if (info.skipReason) {
      details += this.paint(ANSI.YELLOW, ` - ${this.formatSkipReason(info.skipReason)}`);
    }

    if (info.error) {
      const errorMsg = info.error.message.split("\n")[0]; // First line only
      details += this.paint(ANSI.RED, ` - ${errorMsg}`);
    }

    return details;
  }

  /**
   * Draw the final report after execution
   */
  private drawFinalReport(): void {
    const totalDuration = Date.now() - this.startTime;

    // Count statuses
    const counts = {
      completed: 0,
      failed: 0,
      skipped: 0,
      disabled: 0,
      total: this.taskInfoMap.size,
    };

    const divisorWidth = Math.min(60, this.terminalWidth);

    const failedTasks: TaskStatusInfo[] = [];

    for (const info of this.taskInfoMap.values()) {
      if (info.status === "completed") counts.completed++;
      else if (info.status === "failed") {
        counts.failed++;
        failedTasks.push(info);
      } else if (info.status === "skipped") counts.skipped++;
      else if (info.status === "disabled") counts.disabled++;
    }

    const lines: string[] = [];
    lines.push("");

    if (this.options.fancy) {
      lines.push(ANSI.BOLD + ANSI.CYAN + "═".repeat(divisorWidth) + ANSI.RESET);
      lines.push(ANSI.BOLD + ANSI.CYAN + "  📊 Execution Report" + ANSI.RESET);
      lines.push(ANSI.BOLD + ANSI.CYAN + "═".repeat(divisorWidth) + ANSI.RESET);
      lines.push("");

      // Summary stats
      lines.push(ANSI.BOLD + "  Summary:" + ANSI.RESET);
      lines.push(`    ${ANSI.GREEN}✅ Completed:${ANSI.RESET} ${counts.completed}/${counts.total}`);
      if (counts.failed > 0) {
        lines.push(`    ${ANSI.RED}❌ Failed:${ANSI.RESET}    ${counts.failed}/${counts.total}`);
      }
      if (counts.skipped > 0) {
        lines.push(`    ${ANSI.YELLOW}⊘  Skipped:${ANSI.RESET}   ${counts.skipped}/${counts.total}`);
      }
      if (counts.disabled > 0) {
        lines.push(`    ${ANSI.GRAY}⊘  Disabled:${ANSI.RESET}   ${counts.disabled}/${counts.total}`);
      }
      lines.push("");
      lines.push(`    ${ANSI.CYAN}⏱️  Total time:${ANSI.RESET} ${this.formatDuration(totalDuration)}`);
      lines.push("");

      // Overall result
      if (counts.failed > 0) {
        lines.push(ANSI.BOLD + ANSI.BG_RED + ANSI.WHITE + "  ❌ PROFILE FAILED  " + ANSI.RESET);
      } else {
        lines.push(ANSI.BOLD + ANSI.BG_GREEN + ANSI.WHITE + "  ✅ PROFILE COMPLETED SUCCESSFULLY  " + ANSI.RESET);
      }

      lines.push(ANSI.BOLD + ANSI.CYAN + "═".repeat(divisorWidth) + ANSI.RESET);
    } else {
      lines.push("-".repeat(divisorWidth));
      lines.push("Execution Report");
      lines.push("-".repeat(divisorWidth));
      lines.push("");
      lines.push("Summary:");
      lines.push(`  Completed: ${counts.completed}/${counts.total}`);
      if (counts.failed > 0) {
        lines.push(`  Failed:    ${counts.failed}/${counts.total}`);
      }
      if (counts.skipped > 0) {
        lines.push(`  Skipped:   ${counts.skipped}/${counts.total}`);
      }
      if (counts.disabled > 0) {
        lines.push(`  Disabled:  ${counts.disabled}/${counts.total}`);
      }
      lines.push("");
      lines.push(`  Total time: ${this.formatDuration(totalDuration)}`);
      lines.push("");

      if (counts.failed > 0) {
        lines.push("PROFILE FAILED");
      } else {
        lines.push("PROFILE COMPLETED SUCCESSFULLY");
      }

      lines.push("-".repeat(divisorWidth));
    }

    process.stdout.write(lines.join("\n") + "\n");

    if (failedTasks.length > 0) {
      process.stdout.write("\n");

      if (this.options.fancy) {
        process.stdout.write(ANSI.BOLD + ANSI.RED + "═".repeat(divisorWidth) + ANSI.RESET + "\n");
        process.stdout.write(ANSI.BOLD + ANSI.RED + "  ❌ Error Details" + ANSI.RESET + "\n");
        process.stdout.write(ANSI.BOLD + ANSI.RED + "═".repeat(divisorWidth) + ANSI.RESET + "\n\n");
      } else {
        process.stdout.write("-".repeat(divisorWidth) + "\n");
        process.stdout.write("Error Details\n");
        process.stdout.write("-".repeat(divisorWidth) + "\n\n");
      }

      for (const task of failedTasks) {
        if (!task.error) continue;
        // If we already have the task registered we don't want to see its error twice
        if (task.error instanceof TaskDependencyError) {
          const originalSin = task.error.getOriginalError();
          if (failedTasks.some((t) => t.id === originalSin.taskId)) continue;
        }

        if (this.options.fancy) {
          process.stdout.write(ANSI.BOLD + ANSI.RED + `Task: ${task.id}` + ANSI.RESET + "\n");
        } else {
          process.stdout.write(`Task: ${task.id}\n`);
        }

        console.error(task.error);

        process.stdout.write("\n");
      }
    }
  }

  /**
   * Clear all lines that text will occupy and prepare output string
   * @returns Object with the output string and number of actual lines
   */
  private clearAndWriteLine(line: string): { output: string; lines: number } {
    const actualLines = this.countActualLines(line);
    let output = "";

    // Clear all lines this text will occupy
    for (let i = 0; i < actualLines; i++) {
      output += ANSI.CLEAR_LINE + (i < actualLines - 1 ? "\n" : "");
    }

    // Move back up to write the actual content
    if (actualLines > 1) {
      output += ANSI.MOVE_UP(actualLines - 1);
    }

    output += "\r" + line + "\n";

    return { output, lines: actualLines };
  }

  /**
   * Count how many actual terminal lines a string will take up,
   * accounting for text wrapping and ANSI codes
   */
  private countActualLines(text: string): number {
    // Strip ANSI escape codes to get the actual visible text length
    const visibleText = this.stripAnsi(text);

    if (visibleText.length === 0) return 1;

    // Calculate how many lines this text will wrap to
    return Math.ceil(visibleText.length / this.terminalWidth);
  }

  /**
   * Strip ANSI escape codes from a string to get visible length
   */
  private stripAnsi(text: string): string {
    // Regex to match ANSI escape codes
    return text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
  }

  /**
   * Format duration in a human-readable way
   */
  private formatDuration(ms: number): string {
    if (ms < 1000) {
      return `${ms}ms`;
    } else if (ms < 60000) {
      const seconds = Math.floor(ms / 1000);
      return `${seconds.toString().padStart(2, "0")}s`;
    } else {
      const minutes = Math.floor(ms / 60000);
      const seconds = Math.floor((ms % 60000) / 1000);
      return `${minutes}m ${seconds.toString().padStart(2, "0")}s`;
    }
  }

  /**
   * Format skip reason in a human-readable way
   */
  private formatSkipReason(reason: TaskStatusInfo["skipReason"]): string {
    if (!reason) return "Unknown reason";

    switch (reason.type) {
      case "dependency-not-registered":
        return `Dependency not registered: ${reason.dependency}`;
      case "dependency-failed":
        return `Dependency failed: ${reason.dependency}`;
      case "dependency-disabled":
        return `Dependency disabled: ${reason.dependency}`;
      case "dependency-skipped":
        return `Dependency skipped: ${reason.dependency}`;
      case "explicit":
        return reason.reason;
      case "condition-not-met":
        return `Condition not met: ${reason.reason}`;
      default:
        return "Unknown reason";
    }
  }
}

/**
 * Helper function to create and start a display for a profile
 */
export function createProfileDisplay(profile: Profile, options?: DisplayOptions): ProfileDisplay {
  const display = new ProfileDisplay(profile, options);

  // Add listener to all tasks
  profile.addTaskStatusListener(display.handleStatusUpdate);

  return display;
}

/**
 * Helper function to run a profile with display
 */
export async function runProfileWithDisplay(profile: Profile, options?: DisplayOptions): Promise<void> {
  const display = createProfileDisplay(profile, options);

  display.start();

  try {
    // Run all tasks concurrently
    await Promise.allSettled(profile.tasks.values().map((task) => task.run()));
  } finally {
    display.finish();
  }
}
