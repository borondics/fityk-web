// Dataset: points, active range, loading. Ported from data.h / data.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
// The C++ program reads files with the xylib library (many formats). Here only
// delimited text files are read, by a small reader modelled on xylib's text format.
import { ExecuteError, Point, RealRange, S, assert, strtod } from "./common.ts";
import type { Model } from "./model.ts";
import type { Full } from "./logic.ts";

export const NN = -10000; // not given, default value

export class LoadSpec {
  path = "";
  blocks: number[] = [];
  x_col = NN;
  y_col = NN;
  sig_col = NN;
  format = "";
  options = "";
}

export function get_file_basename(path: string): string {
  const last_sep = path.lastIndexOf("/");
  const last_dot = path.lastIndexOf(".");
  const begin = last_sep === -1 ? 0 : last_sep + 1;
  return last_dot !== -1 && last_dot > begin ? path.slice(begin, last_dot) : path.slice(begin);
}

const valid_text_options = ["strict", "decimal-comma", "first-line-header", "last-line-header"];

/// Reads columns of numbers from text. Returns columns (index 0 is the 1st column).
/// Numbers can be separated by white space, comma, semicolon or colon; lines
/// that do not start with a number are skipped as comments or headers.
// shortcut: text files only, no column names and no multi-block files;
// port more xylib formats when someone needs them.
export function read_text_columns(text: string, options: string[]): number[][] {
  const strict = options.includes("strict");
  const decimal_comma = options.includes("decimal-comma");
  let rows: number[][] = [];
  let ncol = 0;
  const lines = text.split(/\r\n|\n|\r/);
  for (let ln = 0; ln < lines.length; ln++) {
    let line = lines[ln];
    if (decimal_comma) line = line.replace(/,/g, ".");
    const row: number[] = [];
    let pos = 0;
    for (;;) {
      while (pos < line.length && " \t,;:".includes(line[pos])) ++pos;
      if (pos >= line.length || line[pos] === "#") break;
      const [v, len] = strtod(line, pos);
      // a number must be followed by a separator or the end of line
      if (len === 0 || (pos + len < line.length && !" \t,;:#".includes(line[pos + len]))) {
        if (strict && row.length) throw new ExecuteError("Numbers not found in line " + (ln + 1));
        break;
      }
      row.push(v);
      pos += len;
    }
    if (row.length === 0) continue;
    if (ncol === 0) ncol = row.length;
    else if (row.length !== ncol) {
      if (strict)
        throw new ExecuteError("Number of columns differs in line " + (ln + 1));
      if (rows.length < 3) { rows = []; ncol = row.length; }      // first lines were a header
      else if (row.length < ncol) {
        if (lines.slice(ln + 1).every(l => l.trim() === "")) continue; // truncated last line
        ncol = row.length;                                        // use the common columns
      }
    }
    rows.push(row);
  }
  const cols: number[][] = [];
  for (let c = 0; c < ncol; c++) cols.push(rows.map(r => r[c]));
  return cols;
}

export class Data {
  private ctx: Full;
  readonly model: Model;
  private title = "";
  private spec = new LoadSpec(); // given when loading file
  private x_step = 0;             // 0.0 if not fixed
  private has_sigma = false;
  private p: Point[] = [];
  private active: number[] = [];
  xps_source_energy = 0;

  constructor(ctx: Full, model: Model) { this.ctx = ctx; this.model = model; }

  static load_columns(ctx: Full, filename: string, format: string, options: string): number[][] {
    if (format !== "" && format !== "text")
      throw new ExecuteError("File format `" + format + "' is not supported in the browser version"
                             + " (only text files with columns of numbers).");
    const opts = options.replace(/_/g, "-").split(/[ \t]+/).filter(w => w !== "");
    for (const w of opts)
      if (!valid_text_options.includes(w)) ctx.ui.warn("No such option for file type text: " + w);
    return read_text_columns(ctx.read_file(filename), opts);
  }
  static count_blocks(_ctx: Full, _filename: string, _format: string, _options: string): number { return 1; }
  static count_columns(ctx: Full, filename: string, format: string, options: string, _block: number): number {
    return Data.load_columns(ctx, filename, format, options).length;
  }

  points(): Point[] { return this.p; }
  get_x(n: number): number { return this.p[this.active[n]].x; }
  get_y(n: number): number { return this.p[this.active[n]].y; }
  get_sigma(n: number): number { return this.p[this.active[n]].sigma; }
  get_n(): number { return this.active.length; }
  get_xx(): number[] { return this.active.map(i => this.p[i].x); }
  is_empty(): boolean { return this.p.length === 0; }
  get_x_step(): number { return this.x_step; }
  get_title(): string { return this.title; }
  set_title(title: string): void { this.title = title; }
  get_filename(): string { return this.spec.path; }
  get_given_x(): number { return this.spec.x_col; }
  get_given_y(): number { return this.spec.y_col; }
  get_given_s(): number { return this.spec.sig_col; }

  get_info(): string {
    const spec = this.spec;
    let s = this.p.length === 0 ? "No data points."
      : this.p.length + " points, " + this.active.length + " active.";
    if (spec.path !== "") s += "\nFilename: " + spec.path;
    if (spec.x_col !== NN || spec.y_col !== NN || spec.sig_col !== NN)
      s += "\nColumns: " + (spec.x_col !== NN ? spec.x_col : "_") + ", " + (spec.y_col !== NN ? spec.y_col : "_");
    if (spec.sig_col !== NN) s += ", " + spec.sig_col;
    if (this.title !== "") s += "\nData title: " + this.title;
    if (this.active.length !== this.p.length) s += "\nActive data range: " + this.range_as_string();
    return s;
  }

  clear(): void {
    this.spec = new LoadSpec();
    this.title = "";
    this.p = [];
    this.x_step = 0;
    this.active = [];
    this.has_sigma = false;
    this.xps_source_energy = 0;
  }

  completely_empty(): boolean {
    return this.is_empty() && this.title === "" && this.model.ff.empty() && this.model.zz.empty();
  }

  private post_load(): void {
    if (this.p.length === 0) return;
    let inf = this.p.length + " points.";
    if (!this.has_sigma) {
      const dds = this.ctx.get_settings().default_sigma;
      if (dds === "sqrt") {
        for (const i of this.p) i.sigma = i.y > 1 ? Math.sqrt(i.y) : 1;
        inf += " No explicit std. dev. Set as sqrt(y)";
      } else if (dds === "one") {
        for (const i of this.p) i.sigma = 1;
        inf += " No explicit std. dev. Set as equal 1.";
      } else assert(false);
    }
    this.ctx.msg(inf);
    this.update_active_p();
  }

  load_arrays(x: ArrayLike<number>, y: ArrayLike<number>, sigma: ArrayLike<number>, title: string): number {
    assert(x.length === y.length);
    assert(sigma.length === 0 || sigma.length === y.length);
    this.clear();
    this.title = title;
    for (let i = 0; i !== y.length; ++i)
      this.p.push(sigma.length === 0 ? new Point(x[i], y[i]) : new Point(x[i], y[i], sigma[i]));
    if (sigma.length !== 0) this.has_sigma = true;
    this.sort_points();
    this.find_step();
    this.post_load();
    return this.p.length;
  }

  set_points(p: Point[]): void {
    this.p = p;
    this.sort_points();
    this.after_transform();
  }

  /// replaces the points (they must be handled by after_transform() later)
  replace_points(p: Point[]): void { this.p = p; }

  revert(): void {
    if (this.spec.path === "")
      throw new ExecuteError("Dataset can't be reverted, it was not loaded from file");
    const old_title = this.title;
    this.load_file(this.spec);
    this.title = old_title;
  }

  add_one_point(x: number, y: number, sigma: number): void {
    const p = this.p;
    let idx = 0;
    while (idx < p.length && p[idx].x <= x) ++idx; // upper_bound
    p.splice(idx, 0, new Point(x, y, sigma));
    this.update_active_p();
    if (p.length < 2) this.x_step = 0;
    else if (p.length === 2) this.x_step = p[1].x - p[0].x;
    else if (this.x_step !== 0) {
      // TODO use tiny_relat_diff
      const max_diff = 1e-4 * Math.abs(this.x_step);
      const same = (idx === 0 && Math.abs((p[1].x - p[0].x) - this.x_step) < max_diff)
        || (idx === p.length - 1 && Math.abs((p[idx].x - p[idx - 1].x) - this.x_step) < max_diff);
      if (!same) this.x_step = 0;
    }
  }

  update_active_for_one_point(_idx: number): void { this.update_active_p(); }

  load_file(spec: LoadSpec): void {
    if (spec.path === "") return;
    const cols = Data.load_columns(this.ctx, spec.path, spec.format, spec.options);
    const n = cols.length ? cols[0].length : 0;
    // column 0 is the index of the point, like in xylib
    const get_column = (c: number): number[] => {
      if (c === 0) return Array.from({ length: n }, (_, i) => i);
      const k = c < 0 ? cols.length + c : c - 1;
      if (k < 0 || k >= cols.length) throw new ExecuteError("column index out of range: " + c);
      return cols[k];
    };
    const bb = spec.blocks.length === 0 ? [0] : spec.blocks;
    for (const b of bb) if (b !== 0) throw new ExecuteError("no block #" + b + " in this file");
    const xcol = get_column(spec.x_col !== NN ? spec.x_col : 1);
    const ycol = get_column(spec.y_col !== NN ? spec.y_col : 2);
    const scol = spec.sig_col !== NN ? get_column(spec.sig_col) : null;
    this.clear(); // removing previous file
    if (n < 5) this.ctx.ui.warn("Only " + n + " data points found in file.");
    for (let i = 0; i < n; ++i)
      this.p.push(scol ? new Point(xcol[i], ycol[i], scol[i]) : new Point(xcol[i], ycol[i]));
    if (scol) this.has_sigma = true;
    this.title = get_file_basename(spec.path);
    if (spec.x_col !== NN && spec.y_col !== NN) this.title += ":" + spec.x_col + ":" + spec.y_col;
    this.sort_points();
    this.find_step();
    this.spec = Object.assign(new LoadSpec(), spec, { blocks: spec.blocks.slice() });
    this.post_load();
  }

  after_transform(): void { // update x_step, active
    const p = this.p;
    for (let i = 1; i < p.length; ++i)
      if (p[i].x < p[i - 1].x) { this.sort_points(); break; }
    this.find_step();
    this.update_active_p();
  }

  update_active_p(): void {
    this.active = [];
    for (let i = 0; i < this.p.length; i++) if (this.p[i].is_active) this.active.push(i);
  }

  // does anyone need it?
  range_as_string(): string {
    const active = this.active, p = this.p;
    if (active.length === 0) {
      this.ctx.ui.warn("File not loaded or all points inactive.");
      return "[]";
    }
    let old = active[0];
    let s = "[" + S(p[old].x) + " : ";
    for (let k = 1; k < active.length; ++k) {
      if (active[k] !== old + 1) s += S(p[old].x) + "] + [" + S(p[active[k]].x) + " : ";
      old = active[k];
    }
    return s + S(p[old].x) + "]";
  }

  /// check for fixed step; x_step = 0 if it is not fixed
  find_step(): void {
    const p = this.p;
    const tiny_relat_diff = 1e-4;
    const len = p.length;
    if (len < 2) { this.x_step = 0; return; }
    else if (len === 2) { this.x_step = p[1].x - p[0].x; return; }
    // first check for definitely unequal step
    const s1 = p[1].x - p[0].x;
    const s2 = p[len - 1].x - p[len - 2].x;
    if (Math.abs(s2 - s1) > tiny_relat_diff * Math.abs(s2 + s1)) { this.x_step = 0; return; }
    let min_step = s1, max_step = s1;
    for (let i = 2; i < len; ++i) {
      const step = p[i].x - p[i - 1].x;
      min_step = Math.min(min_step, step);
      max_step = Math.max(max_step, step);
    }
    const avg = (max_step + min_step) / 2;
    this.x_step = (max_step - min_step) < tiny_relat_diff * Math.abs(avg) ? avg : 0;
  }

  sort_points(): void { this.p.sort((a, b) => a.x - b.x); } // shortcut: NaN x is not ordered, like std::sort

  private lower(x: number): number {
    let lo = 0, hi = this.p.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.p[m].x < x) lo = m + 1; else hi = m; }
    return lo;
  }

  /// range of indices of active points, [first, second)
  get_index_range(range: RealRange): [number, number] {
    const p1 = this.lower(range.lo);
    let p2 = p1; // upper_bound
    { let lo = 0, hi = this.p.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (this.p[m].x <= range.hi) lo = m + 1; else hi = m; }
      p2 = lo; }
    const a = this.active;
    let a1 = 0; while (a1 < a.length && a[a1] < p1) ++a1;   // lower_bound
    let a2 = a1; while (a2 < a.length && a[a2] <= p2) ++a2; // upper_bound
    return [a1, a2];
  }

  /// index of the point at x (if any) or (usually) after it
  get_point_at(x: number): number { return this.lower(x); }

  get_x_min(): number {
    for (const i of this.p) if (isFinite(i.x)) return i.x;
    return 0;
  }
  get_x_max(): number {
    for (let i = this.p.length - 1; i >= 0; --i) if (isFinite(this.p[i].x)) return this.p[i].x;
    return 180;
  }
}
