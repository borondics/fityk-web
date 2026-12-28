// %functions: base class and function templates (types).
// Ported from func.h / func.cpp / tplate.h (and class Func from fityk.h)
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, format1, lower_bound, replace_words, upper_bound } from "./common.ts";
import { IndexedVars, Variable } from "./var.ts";
import type { Settings } from "./settings.ts";
import type { VMData, VMFunc } from "./vm.ts";
import type { OpTree } from "./ast.ts";

export const kLinear = 1, kPeak = 2, kSigmoid = 4;

export interface Component { p: Tplate; cargs: VMData[]; }
export type CreateFn = (settings: Settings, name: string, tp: Tplate, vars: string[]) => Func;

/// template -- function type, like Gaussian(height, center, hwhm) = ...
export class Tplate {
  name = "";
  fargs: string[] = [];
  defvals: string[] = [];
  rhs = "";               // used in info only, not in calculations
  traits = 0;             // 0 or combination of kLinear, kPeak and kSigmoid
  create: CreateFn | null = null;
  kind: "coded" | "compound" | "split" | "custom" | "" = "";
  components: Component[] = []; // CompoundFunction, SplitFunction
  op_trees: OpTree[] = [];      // CustomFunction
  docs_fragment: string | null = null;

  as_formula(): string {
    return this.name + "("
      + this.fargs.map((a, i) => a + (this.defvals[i] !== "" ? "=" + this.defvals[i] : "")).join(", ")
      + ") = " + this.rhs;
  }
  is_coded(): boolean { return this.kind === "coded"; }
}

export interface Multi { p: number; n: number; mult: number; }

export abstract class Func implements VMFunc {
  readonly name: string;
  used_vars: IndexedVars;
  protected settings: Settings;
  tp: Tplate;
  /// current values of arguments; derived classes may append temporary values
  av: number[];
  protected multi: Multi[] = [];
  protected center_idx = -1;
  protected dy_dx = 0; // set by der()

  constructor(settings: Settings, name: string, tp: Tplate, vars: string[]) {
    this.name = name;
    this.used_vars = new IndexedVars(vars);
    this.settings = settings;
    this.tp = tp;
    this.av = new Array<number>(vars.length).fill(0);
  }

  init(): void {
    this.center_idx = this.tp.fargs.indexOf("center");
    if (this.center_idx === -1 && (this.tp.traits & kSigmoid))
      this.center_idx = this.tp.fargs.indexOf("xmid");
    if (this.av.length !== this.tp.fargs.length)
      throw new ExecuteError("Function " + this.tp.name + " requires "
        + this.tp.fargs.length + " argument(s), got " + this.av.length + ".");
  }

  /// number of variables
  nv(): number { return this.tp.fargs.length === 0 ? this.av.length : this.tp.fargs.length; }

  /// value at x; coded functions implement val() and der() instead of the
  /// *_in_range methods (the CALCULATE_* macros of bfunc.h)
  protected val(_x: number): number { throw new Error("[internal] val()"); }
  /// value at x; puts dy/dv[i] to dy_dv and dy/dx to this.dy_dx
  protected der(_x: number, _dy_dv: number[]): number { throw new Error("[internal] der()"); }

  /// calculate value at x[i] and _add_ the result to y[i] (for each i)
  calculate_value_in_range(xx: number[], yy: number[], first: number, last: number): void {
    for (let i = first; i < last; ++i) yy[i] += this.val(xx[i]);
  }

  calculate_value_deriv_in_range(xx: number[], yy: number[], dy_da: number[], in_dx: boolean,
                                 first: number, last: number): void {
    const dyn = dy_da.length / xx.length;
    const dy_dv = new Array<number>(this.nv()).fill(0);
    const multi = this.multi;
    for (let i = first; i < last; ++i) {
      const value = this.der(xx[i], dy_dv);
      if (!in_dx) {
        yy[i] += value;
        for (const j of multi) dy_da[dyn * i + j.p] += dy_dv[j.n] * j.mult;
        dy_da[dyn * i + dyn - 1] += this.dy_dx;
      } else {
        for (const j of multi) dy_da[dyn * i + j.p] += dy_da[dyn * i + dyn - 1] * dy_dv[j.n] * j.mult;
      }
    }
  }

  private cut_range(x: number[]): [number, number] {
    const cut_level = this.settings.function_cutoff;
    const r = cut_level !== 0 ? this.get_nonzero_range(cut_level) : null;
    return r ? [lower_bound(x, r[0]), upper_bound(x, r[1])] : [0, x.length];
  }

  calculate_values(x: number[], y: number[]): void {
    const [first, last] = this.cut_range(x);
    this.calculate_value_in_range(x, y, first, last);
  }

  calculate_value(x: number): number {
    const bufy = [0];
    this.calculate_value_in_range([x], bufy, 0, 1);
    return bufy[0];
  }

  calculate_value_deriv(x: number[], y: number[], dy_da: number[], in_dx = false): void {
    const [first, last] = this.cut_range(x);
    this.calculate_value_deriv_in_range(x, y, dy_da, in_dx, first, last);
  }

  calculate_value_and_deriv(x: number, dy_da: number[]): number {
    const bufy = [0];
    this.calculate_value_deriv_in_range([x], bufy, dy_da, false, 0, 1);
    return bufy[0];
  }

  do_precomputations(variables: Variable[]): void {
    this.multi = [];
    for (let i = 0; i < this.used_vars.get_count(); ++i) {
      const v = variables[this.used_vars.get_idx(i)];
      this.av[i] = v.value;
      for (const pm of v.recursive_derivatives) this.multi.push({ p: pm.p, n: i, mult: pm.mult });
    }
    this.more_precomputations();
  }
  more_precomputations(): void {}

  erased_parameter(k: number): void { for (const m of this.multi) if (m.p > k) --m.p; }

  max_param_pos(): number {
    let n = 0;
    for (const m of this.multi) n = Math.max(m.p + 1, n);
    return n;
  }

  /// [left, right] outside of which |f(x)| < level, or null if unknown
  get_nonzero_range(_level: number): [number, number] | null { return null; }

  is_symmetric(): boolean { return false; }
  get_center(): number | null { return this.center_idx !== -1 ? this.av[this.center_idx] : null; }
  get_height(): number | null { return null; }
  get_fwhm(): number | null { return null; }
  get_area(): number | null { return null; }
  /// integral width := area / height
  get_ibreadth(): number | null {
    const area = this.get_area(), height = this.get_height();
    if (area === null || height === null) return null;
    return height !== 0 ? area / height : 0;
  }
  /// other properties (e.g. Lorentzian-FWHM of Voigt)
  get_other_prop_names(): string[] { return []; }
  get_other_prop(_name: string): number | null { return null; }

  get_basic_assignment(): string {
    return "%" + this.name + " = " + this.tp.name + "("
      + this.used_vars.names.map(n => "$" + n).join(", ") + ")";
  }

  get_current_assignment(variables: Variable[], parameters: number[]): string {
    const vs: string[] = [];
    for (let i = 0; i < this.used_vars.get_count(); ++i) {
      const v = variables[this.used_vars.get_idx(i)];
      vs.push(this.get_param(i) + "=" + (v.is_simple() ? v.get_formula(parameters) : "$" + v.name));
    }
    return "%" + this.name + " = " + this.tp.name + "(" + vs.join(", ") + ")";
  }

  protected replace_symbols_with_values(t: string, num_fmt: string): string {
    const isw = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c);
    for (let i = 0; i < this.tp.fargs.length; ++i) {
      const symbol = this.tp.fargs[i];
      const value = format1(num_fmt, this.av[i]);
      const k = symbol.length;
      let pos = 0;
      while ((pos = t.indexOf(symbol, pos)) !== -1) {
        if ((pos === 0 || !(isw(t[pos - 1]) || t[pos - 1] === "$"))
            && (pos + k === t.length || !isw(t[pos + k]))) {
          const new_word = pos + k < t.length && t[pos + k] === "^" && this.av[i] < 0
            ? "(" + value + ")" : value;
          t = t.slice(0, pos) + new_word + t.slice(pos + k);
          pos += new_word.length;
        } else pos++;
      }
    }
    return t;
  }

  get_current_formula(x: string, num_fmt: string): string {
    let t: string;
    if (this.tp.rhs.includes("#")) {
      t = this.tp.name + "(";
      for (let i = 0; i !== this.nv(); ++i)
        t += format1(num_fmt, this.av[i]) + (i + 1 < this.nv() ? ", " : ")");
    } else t = this.replace_symbols_with_values(this.tp.rhs, num_fmt);
    return replace_words(t, "x", x);
  }

  // VarArgFunction overrides this definition
  get_param(n: number): string { return n >= 0 && n < this.tp.fargs.length ? this.tp.fargs[n] : ""; }

  get_param_nr(param: string): number {
    const n = this.tp.fargs.indexOf(param);
    if (n === -1) throw new ExecuteError("%" + this.name + " has no parameter `" + param + "'");
    return n;
  }

  get_param_value(param: string): number {
    if (param !== "" && param[0] >= "a" && param[0] <= "z") return this.av[this.get_param_nr(param)];
    const a = param === "Center" ? this.get_center() : param === "Height" ? this.get_height()
            : param === "FWHM" ? this.get_fwhm() : param === "Area" ? this.get_area()
            : param === "IB" ? this.get_ibreadth() : null;
    const r = a ?? this.get_other_prop(param);
    if (r === null)
      throw new ExecuteError("%" + this.name + " (" + this.tp.name + ") has no parameter `" + param + "'");
    return r;
  }

  numarea(x1: number, x2: number, nsteps: number): number {
    if (nsteps <= 1) return 0;
    const xmin = Math.min(x1, x2), xmax = Math.max(x1, x2);
    const h = (xmax - xmin) / (nsteps - 1);
    const xx = new Array<number>(nsteps), yy = new Array<number>(nsteps).fill(0);
    for (let i = 0; i < nsteps; ++i) xx[i] = xmin + i * h;
    this.calculate_values(xx, yy);
    let a = (yy[0] + yy[nsteps - 1]) / 2;
    for (let i = 1; i < nsteps - 1; ++i) a += yy[i];
    return a * h;
  }

  get_bytecode(): string { return "No bytecode"; }
  update_var_indices(variables: Variable[]): void { this.used_vars.update_indices(variables); }
  set_param_name(n: number, new_p: string): void { this.used_vars.set_name(n, new_p); }
  get_template_name(): string { return this.tp.name; }
  var_name(param: string): string { return this.used_vars.get_name(this.get_param_nr(param)); }
  value_at(x: number): number { return this.calculate_value(x); }
}
