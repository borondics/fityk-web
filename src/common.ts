// fityk-web: TypeScript port of fityk (https://github.com/wojdyr/fityk)
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
// Ported from common.h / common.cpp / fityk.h

export const VERSION = "1.3.2-web";
export const fityk_version_line = "# Fityk script. Fityk version: " + VERSION;

export class ExecuteError extends Error {}
export class SyntaxError_ extends Error {}
export class ExitRequested extends Error {}

export function assert(cond: unknown, msg = "assertion failed"): asserts cond {
  if (!cond) throw new Error("[internal] " + msg);
}

/// epsilon is used for comparison of real numbers; changed through settings
export const eps = { v: 1e-12 };
export const is_eq = (a: number, b: number) => Math.abs(a - b) <= eps.v;
export const is_neq = (a: number, b: number) => Math.abs(a - b) > eps.v;
export const is_lt = (a: number, b: number) => a < b - eps.v;
export const is_gt = (a: number, b: number) => a > b + eps.v;
export const is_le = (a: number, b: number) => a <= b + eps.v;
export const is_ge = (a: number, b: number) => a >= b - eps.v;
export const is_zero = (a: number) => Math.abs(a) <= eps.v;
export const iround = (d: number) => Math.floor(d + 0.5);

function expForm(d: number, prec: number, upper: boolean): string {
  let s = d.toExponential(prec);
  const m = /^(.*)e([+-])(\d+)$/.exec(s)!;
  s = m[1] + "e" + m[2] + (m[3].length < 2 ? "0" + m[3] : m[3]);
  return upper ? s.toUpperCase() : s;
}

function fmtOne(conv: string, flags: string, prec: number | undefined, d: number): string {
  const upper = conv === conv.toUpperCase();
  if (!isFinite(d)) {
    const s = isNaN(d) ? "nan" : d < 0 ? "-inf" : "inf";
    return upper ? s.toUpperCase() : s;
  }
  const c = conv.toLowerCase();
  if (c === "d" || c === "i") return String(Math.trunc(d));
  if (c === "f") return d.toFixed(Math.min(prec ?? 6, 100));
  if (c === "e") return expForm(d, Math.min(prec ?? 6, 100), upper);
  // %g
  let p = prec ?? 6;
  if (p === 0) p = 1;
  if (p > 100) p = 100;
  if (d === 0) return Object.is(d, -0) ? "-0" : "0";
  const x = parseInt(d.toExponential(p - 1).split("e")[1], 10);
  let s: string;
  if (x < -4 || x >= p) {
    s = expForm(d, p - 1, upper);
    if (!flags.includes("#")) s = s.replace(/\.?0+([eE])/, "$1");
  } else {
    s = d.toFixed(p - 1 - x);
    if (!flags.includes("#") && s.includes(".")) s = s.replace(/\.?0+$/, "");
  }
  return s;
}

/// printf-like formatting of one number, e.g. format1("%.12g", 0.5)
export function format1(fmt: string, d: number): string {
  return fmt.replace(/%([-+ #0]*)(\d+)?(?:\.(\d+))?[lL]?([dieEfFgG%])/g,
    (_m, flags: string, width: string | undefined, prec: string | undefined, conv: string) => {
      if (conv === "%") return "%";
      let s = fmtOne(conv, flags, prec === undefined ? undefined : parseInt(prec, 10), d);
      if (flags.includes("+") && d >= 0) s = "+" + s;
      else if (flags.includes(" ") && d >= 0) s = " " + s;
      if (width !== undefined) {
        const w = parseInt(width, 10);
        if (flags.includes("-")) s = s.padEnd(w);
        else if (flags.includes("0") && isFinite(d)) {
          const sign = /^[-+ ]/.test(s) ? s[0] : "";
          s = sign + s.slice(sign.length).padStart(w - sign.length, "0");
        } else s = s.padStart(w);
      }
      return s;
    });
}

/// S() converts number to string like printf("%g")
export const S = (d: number) => format1("%g", d);
/// more exact version of S(): 12 significant digits
export const eS = (d: number) => format1("%.12g", d);

export function strip_string(s: string): string {
  return s.replace(/^[ \r\n\t]+|[ \r\n\t]+$/g, "");
}

export const is_index = (idx: number, v: ArrayLike<unknown>) => idx >= 0 && idx < v.length;

const isWordCh = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c);

/// replaces all words `old_word' in text with `new_word'
///  word `foo' is in: "4*foo+1" but not in: "foobar", "_foo", "$foo"
export function replace_words(t: string, old_word: string, new_word: string): string {
  let pos = 0;
  const k = old_word.length;
  for (;;) {
    pos = t.indexOf(old_word, pos);
    if (pos === -1) break;
    if ((pos === 0 || !(isWordCh(t[pos - 1]) || t[pos - 1] === "$"))
        && (pos + k === t.length || !isWordCh(t[pos + k]))) {
      t = t.slice(0, pos) + new_word + t.slice(pos + k);
      pos += new_word.length;
    } else pos++;
  }
  return t;
}

/// find matching bracket for (, [ or {, return position in string
export function find_matching_bracket(formula: string, left_pos: number): number {
  if (left_pos === -1) return -1;
  const opening = formula[left_pos];
  const closing = opening === "(" ? ")" : opening === "[" ? "]" : "}";
  let level = 1;
  for (let p = left_pos + 1; p < formula.length && level > 0; ++p) {
    if (formula[p] === closing) {
      if (level === 1) return p;
      --level;
    } else if (formula[p] === opening) ++level;
  }
  throw new ExecuteError("Matching bracket `" + closing + "' not found.");
}

/// matches name against pattern containing '*' (wildcard)
export function match_glob(name: string, pattern: string): boolean {
  const re = pattern.split("*").map(p => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp("^" + re + "$").test(name);
}

export function get_directory(filename: string): string {
  const i = filename.lastIndexOf("/");
  return i === -1 ? "" : filename.slice(0, i + 1);
}

/// strtod-like: parse the longest numeric prefix; returns [value, length] (length 0 = no number)
export function strtod(s: string, start = 0): [number, number] {
  const m = /^[ \t\r\n]*[-+]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|inf(?:inity)?|nan)/i.exec(
    start ? s.slice(start) : s);
  if (!m) return [0, 0];
  const t = m[0].trim().toLowerCase();
  const v = t.includes("inf") ? (t[0] === "-" ? -Infinity : Infinity)
          : t.includes("nan") ? NaN : Number(t);
  return [v, m[0].length];
}

export class RealRange {
  lo: number; hi: number;
  constructor(lo = -Infinity, hi = Infinity) { this.lo = lo; this.hi = hi; }
  lo_inf() { return this.lo === -Infinity; }
  hi_inf() { return this.hi === Infinity; }
  str(): string {
    if (this.lo_inf() && this.hi_inf()) return "";
    return " [" + (this.lo_inf() ? "" : eS(this.lo)) + ":" + (this.hi_inf() ? "" : eS(this.hi)) + "]";
  }
}

export class Point {
  x: number; y: number; sigma: number; is_active: boolean;
  constructor(x = 0, y = 0, sigma = 1, is_active = true) {
    this.x = x; this.y = y; this.sigma = sigma; this.is_active = is_active;
  }
  clone() { return new Point(this.x, this.y, this.sigma, this.is_active); }
}

/// index of the first element not less than v (std::lower_bound on a sorted array)
export function lower_bound(a: ArrayLike<number>, v: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < v) lo = mid + 1; else hi = mid; }
  return lo;
}
/// index of the first element greater than v (std::upper_bound)
export function upper_bound(a: ArrayLike<number>, v: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] <= v) lo = mid + 1; else hi = mid; }
  return lo;
}
