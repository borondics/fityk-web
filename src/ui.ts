// Commands, messages and plot refreshing, with callbacks set by the user
// interface. Ported from ui.h / ui.cpp / ui_api.h
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, ExitRequested, SyntaxError_, get_directory, strip_string } from "./common.ts";
import type { Full } from "./logic.ts";
import type { CommandExecutor } from "./runner.ts";

/// set to stop a running fit or script (SIGINT in the C++ program)
export const user_interrupt = { v: false };

// message styles
export const kNormal = 0, kWarning = 1, kQuoted = 2, kInput = 3;
// repaint modes
export const kRepaint = 0, kRepaintImmediately = 1; // repaint can be delayed, or not
// command status
export const kStatusOk = 0, kStatusExecuteError = 1, kStatusSyntaxError = 2;

interface CmdRecord { cmd: string; status: number; }

export class UserInterface {
  private ctx: Full;
  private cmd_executor: CommandExecutor;
  private cmd_count = 0;
  cmds: CmdRecord[] = [];
  private dirty_plot = false;

  // callbacks, to be set by the page (or by tests)
  show_message_callback: ((style: number, s: string) => void) | null = null;
  draw_plot_callback: ((mode: number, filename: string | null) => void) | null = null;
  hint_ui_callback: ((key: string, value: string) => void) | null = null;
  user_input_callback: ((prompt: string) => string) | null = null;
  ui_state_callback: (() => string) | null = null;
  exec_command_callback: ((s: string) => number) | null = null;
  wait_callback: ((seconds: number) => void) | null = null;

  constructor(ctx: Full, ce: CommandExecutor) { this.ctx = ctx; this.cmd_executor = ce; }

  static cmd_str(c: CmdRecord): string {
    return c.cmd + (c.status === kStatusExecuteError ? " #>Runtime Error"
                  : c.status === kStatusSyntaxError ? " #>Syntax Error" : "");
  }

  get_history_summary(): string {
    let s = this.cmd_count + " commands since the start of the program,";
    s += this.cmd_count === this.cmds.length ? " of which:" : "\nin last " + this.cmds.length + " commands:";
    const count = (st: number) => this.cmds.filter(c => c.status === st).length;
    return s + "\n  " + count(kStatusOk) + " executed successfully"
      + "\n  " + count(kStatusExecuteError) + " finished with execute error"
      + "\n  " + count(kStatusSyntaxError) + " with syntax error";
  }

  // logs the command and calls execute_line_via_callback()
  exec_and_log(c: string): number {
    if (strip_string(c) === "") return kStatusOk;
    // we want to log the input before the output
    const logfile = this.ctx.get_settings().logfile;
    if (logfile !== "") this.ctx.append_file(logfile, c + "\n");
    const r = this.exec_command_callback ? this.exec_command_callback(c) : this.execute_line(c);
    this.cmds.push({ cmd: c, status: r });
    ++this.cmd_count;
    return r;
  }

  // Calls raw_execute_line(), catches exceptions and returns status code.
  execute_line(str: string): number {
    let status = kStatusOk;
    try {
      this.cmd_executor.raw_execute_line(str);
    } catch (e) {
      if (e instanceof SyntaxError_) {
        this.warn("Syntax error: " + e.message);
        status = kStatusSyntaxError;
      } else if (e instanceof ExitRequested) {
        throw e;
      } else if (e instanceof Error) {
        // ExecuteError, and anything unexpected (reported, not hidden)
        this.warn("Error: " + e.message + (e instanceof ExecuteError ? "" : "\n" + (e.stack ?? "")));
        status = kStatusExecuteError;
      } else throw e;
    }
    if (this.dirty_plot && this.ctx.get_settings().autoplot) this.draw_plot(kRepaint);
    return status;
  }

  /// Calls show_message(), logs the message to file if logging is on,
  /// handles option on_error=exit.
  output_message(style: number, s: string): void {
    this.show_message_callback?.(style, s);
    const st = this.ctx.get_settings();
    if (st.logfile !== "" && st.log_output)
      // insert "# " at the beginning of string and before every new line
      this.ctx.append_file(st.logfile, "# " + s.replace(/\n/g, "\n# ") + "\n");
    if (style === kWarning && st.on_error[0] === "e" /*exit*/) {
      this.show_message_callback?.(kNormal, "Warning -> exiting program.");
      throw new ExitRequested();
    }
  }
  /// Send warning
  warn(s: string): void { this.output_message(kWarning, s); }
  /// Send implicitely requested message
  mesg(s: string): void { this.output_message(kNormal, s); }

  /// Runs lines of a script; returns false if it was stopped
  private exec_lines(lines: string[], filename: string | null): void {
    let s = "";
    for (let i = 0; i < lines.length; ++i) {
      const line = lines[i];
      if (line === "") continue;
      if (this.ctx.get_verbosity() >= 0)
        this.show_message_callback?.(kQuoted, (filename !== null ? (i + 1) : "") + "> " + line);
      s += line;
      if (s.endsWith("\\")) { // continuation line
        s = s.slice(0, -1);
        continue;
      }
      if (filename !== null && s.includes("_SCRIPT_DIR_/")) {
        const dir = get_directory(filename);
        s = s.split("_EXECUTED_SCRIPT_DIR_/").join(dir); // old magic string
        s = s.split("_SCRIPT_DIR_/").join(dir);          // new magic string
      }
      const r = this.execute_line(s);
      if (r !== kStatusOk && (filename === null || this.ctx.get_settings().on_error[0] !== "n" /*nothing*/))
        return;
      if (user_interrupt.v) {
        this.mesg("Script stopped by signal INT.");
        return;
      }
      s = "";
    }
    if (s !== "") throw new SyntaxError_("unfinished line");
  }

  /// Excute commands from file, i.e. run a script (.fit).
  exec_fityk_script(filename: string): void {
    user_interrupt.v = false;
    let text: string;
    try { text = this.ctx.read_file(filename); }
    catch { this.warn("Can't open file: " + filename); return; }
    this.exec_lines(text.split(/\r\n|\n|\r/), filename);
  }

  /// the output of a program in the C++ (exec ! prog); here: text produced by Lua
  exec_stream(text: string): void { this.exec_lines(text.split(/\r\n|\n|\r/), null); }

  exec_string_as_script(s: string): void {
    for (const raw of s.split("\n")) {
      const line = raw.replace(/\s+$/, "");
      if (line === "") continue; // skip blank lines
      const logfile = this.ctx.get_settings().logfile;
      if (logfile !== "") this.ctx.append_file(logfile, "    " + line + "\n");
      if (this.ctx.get_verbosity() >= 0) this.show_message_callback?.(kQuoted, "> " + line);
      if (this.execute_line(line) !== kStatusOk) break;
    }
  }

  /// Redraw the plot.
  draw_plot(mode: number, filename: string | null = null): void {
    this.draw_plot_callback?.(mode, filename);
    if (filename === null) this.dirty_plot = false;
  }
  mark_plot_dirty(): void { this.dirty_plot = true; }

  hint_ui(key: string, value: string): void { this.hint_ui_callback?.(key, value); }
  get_input_from_user(prompt: string): string { return this.user_input_callback?.(prompt) ?? ""; }
  ui_state_as_script(): string { return this.ui_state_callback?.() ?? ""; }

  /// wait doing nothing for given number of seconds (can be fractional).
  // shortcut: a page cannot block without freezing, so the default does not wait;
  // the host sets wait_callback when it runs the engine where waiting is safe.
  wait(seconds: number): void { this.wait_callback?.(Math.abs(seconds)); }
}
