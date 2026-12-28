// Model = sum of functions F plus x-correction Z of one dataset. Ported from model.h / model.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, assert, is_index } from "./common.ts";
import { simplify_formula } from "./ast.ts";
import type { VMModel } from "./vm.ts";
import type { ModelManager } from "./mgr.ts";
import type { Full } from "./logic.ts";

export class FunctionSum {
  names: string[] = [];
  idx: number[] = [];
  empty(): boolean { return this.names.length === 0; }
}

export class Model implements VMModel {
  private ctx: Full;
  private mgr: ModelManager;
  ff = new FunctionSum();
  zz = new FunctionSum();

  constructor(ctx: Full, mgr: ModelManager) { this.ctx = ctx; this.mgr = mgr; }

  destroy(): void { this.mgr.delete_model(this); }

  clear(): void { this.ff = new FunctionSum(); this.zz = new FunctionSum(); }

  get_fz(c: string): FunctionSum { return c === "F" ? this.ff : this.zz; }

  is_dependent_on_var(idx: number): boolean {
    const vv = this.mgr.variables;
    return [...this.ff.idx, ...this.zz.idx].some(
      i => this.mgr.get_function(i).used_vars.depends_on(idx, vv));
  }

  /// calculate value of the model (sum of functions with x-correction)
  value(x: number): number {
    x += this.zero_shift(x);
    let y = 0;
    for (const i of this.ff.idx) y += this.mgr.get_function(i).calculate_value(x);
    return y;
  }

  zero_shift(x: number): number {
    let z = 0;
    for (const i of this.zz.idx) z += this.mgr.get_function(i).calculate_value(x);
    return z;
  }

  /// calculate model for all points; x is changed by the x-correction
  compute_model(x: number[], y: number[], ignore_func = -1): void {
    // add x-correction to x
    for (const i of this.zz.idx) this.mgr.get_function(i).calculate_values(x, x);
    // add y-value to y
    for (const i of this.ff.idx)
      if (i !== ignore_func) this.mgr.get_function(i).calculate_values(x, y);
  }

  // calculate model (model values are added to y) and its derivatives
  // dy_da.length === y.length * (parameters.length + 1); the last one is dy/dx
  compute_model_with_derivs(x: number[], y: number[], dy_da: number[]): void {
    assert(y.length === x.length);
    if (x.length === 0) return;
    dy_da.fill(0);
    // add x-correction to x
    for (const i of this.zz.idx) this.mgr.get_function(i).calculate_values(x, x);
    // calculate value and derivatives
    for (const i of this.ff.idx) this.mgr.get_function(i).calculate_value_deriv(x, y, dy_da, false);
    for (const i of this.zz.idx) this.mgr.get_function(i).calculate_value_deriv(x, y, dy_da, true);
  }

  calculate_value_and_deriv(x: number, dy_da: number[]): number {
    const bufy = [0];
    this.compute_model_with_derivs([x], bufy, dy_da);
    return bufy[0];
  }

  /// returns [derivatives (the last item is dy/dx), y]
  get_symbolic_derivatives(x: number): [number[], number] {
    const dy_da = new Array<number>(this.mgr.parameters.length + 1).fill(0);
    const yy = [0];
    this.compute_model_with_derivs([x], yy, dy_da);
    return [dy_da, yy[0]];
  }

  get_numeric_derivatives(x: number, numerical_h: number): number[] {
    const av_numder = this.mgr.parameters.slice();
    const n = av_numder.length;
    const dy_da = new Array<number>(n + 1).fill(0);
    const small_number = 1e-10; // it only prevents h==0
    for (let k = 0; k < n; k++) {
      const acopy = av_numder[k];
      const h = Math.max(Math.abs(acopy), small_number) * numerical_h;
      av_numder[k] -= h;
      this.mgr.use_external_parameters(av_numder);
      const y_aless = this.value(x);
      av_numder[k] = acopy + h;
      this.mgr.use_external_parameters(av_numder);
      const y_amore = this.value(x);
      dy_da[k] = (y_amore - y_aless) / (2 * h);
      av_numder[k] = acopy;
    }
    this.mgr.use_parameters();
    const h = Math.max(Math.abs(x), small_number) * numerical_h;
    dy_da[n] = (this.value(x + h) - this.value(x - h)) / (2 * h);
    return dy_da;
  }

  // estimate max. value in given range (probe at peak centers and between)
  approx_max(x_min: number, x_max: number): number {
    this.mgr.use_parameters();
    let x = x_min;
    let y_max = this.value(x);
    const xx: number[] = [];
    for (const i of this.ff.idx) {
      const ctr = this.mgr.get_function(i).get_center();
      if (ctr !== null && x_min < ctr && ctr < x_max) xx.push(ctr);
    }
    xx.push(x_max);
    xx.sort((a, b) => a - b);
    for (const xi of xx) {
      const x_between = (x + xi) / 2;
      x = xi;
      const y = Math.max(this.value(x_between), this.value(x));
      if (y > y_max) y_max = y;
    }
    return y_max;
  }

  get_peak_parameters(errors: number[]): string {
    const sm = this.ctx.settings_mgr;
    const fd = (a: number | null) => "\t" + (a !== null ? sm.format_double(a) : "x");
    let s = "# PeakType\tCenter\tHeight\tArea\tFWHM\tparameters...\n";
    for (const i of this.ff.idx) {
      const p = this.mgr.get_function(i);
      s += "%" + p.name + "  " + p.tp.name
        + fd(p.get_center()) + fd(p.get_height()) + fd(p.get_area()) + fd(p.get_fwhm()) + "\t";
      for (let j = 0; j < p.used_vars.get_count(); ++j) {
        s += " " + sm.format_double(p.av[j]);
        if (errors.length) {
          const v = this.mgr.get_variable(p.used_vars.get_idx(j));
          s += v.is_simple() ? " +/- " + sm.format_double(errors[v.gpos]) : " +/- ?";
        }
      }
      s += "\n";
    }
    return s;
  }

  get_formula(simplify: boolean, num_fmt: string, extra_breaks: boolean): string {
    if (this.ff.names.length === 0) return "0";
    const simp = (expr: string) => (simplify ? simplify_formula(expr, num_fmt) : expr);
    let shift = "";
    for (const i of this.zz.idx)
      shift += "+" + simp(this.mgr.get_function(i).get_current_formula("x", num_fmt));
    const x = shift !== "" ? "(x" + shift + ")" : "x";
    return this.ff.idx.map(i => simp(this.mgr.get_function(i).get_current_formula(x, num_fmt)))
      .join(extra_breaks ? " +\n" : " + ");
  }

  get_func_name(c: string, idx: number): string {
    const names = this.get_fz(c).names;
    if (idx < 0) idx += names.length;
    if (!is_index(idx, names)) throw new ExecuteError("wrong [index]: " + idx);
    return names[idx];
  }

  numarea(x1: number, x2: number, nsteps: number): number {
    x1 += this.zero_shift(x1);
    x2 += this.zero_shift(x2);
    let a = 0;
    for (const i of this.ff.idx) a += this.mgr.get_function(i).numarea(x1, x2, nsteps);
    return a;
  }

  max_param_pos(): number {
    let n = 0;
    for (const i of [...this.ff.idx, ...this.zz.idx])
      n = Math.max(this.mgr.get_function(i).max_param_pos(), n);
    return n;
  }
}
