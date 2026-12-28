// User-defined function kinds: Compound, Custom and Split. Ported from udf.h / udf.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, S, assert, is_eq, is_neq, lower_bound, replace_words } from "./common.ts";
import { Func } from "./func.ts";
import type { Component, Tplate } from "./func.ts";
import { Variable } from "./var.ts";
import type { Settings } from "./settings.ts";
import { OP, VMData, run_code_for_custom_func, run_code_for_custom_func_value, vm2str } from "./vm.ts";
import { add_bytecode_from_tree } from "./ast.ts";
import { make_compound_variable } from "./mgr.ts";
import { Lexer } from "./lexer.ts";
import { Parser } from "./cparser.ts";

function init_component(func_name: string, c: Component, variables: Variable[],
                        settings: Settings): Func {
  const varnames: string[] = [];
  for (const j of c.cargs) {
    let var_name: string;
    if (j.single_symbol()) var_name = variables[j.code[1]].name;
    else {
      var_name = "_i" + (variables.length + 1);
      const vm = j.clone();
      if (vm.has_op(OP.TILDE)) throw new ExecuteError("unexpected `~' in UDF");
      const v = make_compound_variable(var_name, vm, variables);
      v.set_var_idx(variables);
      variables.push(v);
    }
    varnames.push(var_name);
  }
  const func = c.p.create!(settings, func_name, c.p, varnames);
  func.init();
  func.update_var_indices(variables);
  return func;
}

abstract class WithInternals extends Func {
  protected intern_variables: Variable[] = [];

  protected init_mirrors(): void {
    super.init();
    for (let j = 0; j !== this.nv(); ++j)
      this.intern_variables.push(new Variable(this.used_vars.get_name(j), -2));
  }
  override update_var_indices(variables: Variable[]): void {
    super.update_var_indices(variables);
    for (let i = 0; i < this.nv(); ++i)
      this.intern_variables[i].set_original(variables[this.used_vars.get_idx(i)]);
  }
  protected recalc_internals(): void {
    for (const v of this.intern_variables) v.recalculate(this.intern_variables, []);
  }
}

export class CompoundFunction extends WithInternals {
  protected intern_functions: Func[] = [];

  override init(): void {
    this.init_mirrors();
    for (const c of this.tp.components)
      this.intern_functions.push(init_component("_i" + (this.intern_functions.length + 1), c,
                                                this.intern_variables, this.settings));
  }
  override more_precomputations(): void {
    this.recalc_internals();
    for (const f of this.intern_functions) f.do_precomputations(this.intern_variables);
  }
  override calculate_value_in_range(xx: number[], yy: number[], first: number, last: number): void {
    for (const f of this.intern_functions) f.calculate_value_in_range(xx, yy, first, last);
  }
  override calculate_value_deriv_in_range(xx: number[], yy: number[], dy_da: number[],
                                          in_dx: boolean, first: number, last: number): void {
    for (const f of this.intern_functions)
      f.calculate_value_deriv_in_range(xx, yy, dy_da, in_dx, first, last);
  }
  override get_current_formula(x: string, num_fmt: string): string {
    return this.intern_functions.map(f => f.get_current_formula(x, num_fmt)).join("+");
  }
  override is_symmetric(): boolean {
    return this.get_center() !== null && this.intern_functions.every(f => f.is_symmetric());
  }
  override get_center(): number | null {
    const c = super.get_center();
    if (c !== null) return c;
    const ff = this.intern_functions;
    const a = ff[0].get_center();
    if (a === null) return null;
    for (let i = 1; i < ff.length; ++i) {
      const b = ff[i].get_center();
      if (b === null || is_neq(a, b)) return null;
    }
    return a;
  }
  override get_height(): number | null {
    const ff = this.intern_functions;
    if (ff.length === 1) return ff[0].get_height();
    if (this.get_center() === null) return null;
    let sum = 0;
    for (const f of ff) {
      const h = f.get_height();
      if (h === null) return null;
      sum += h;
    }
    return sum;
  }
  override get_fwhm(): number | null {
    return this.intern_functions.length === 1 ? this.intern_functions[0].get_fwhm() : null;
  }
  override get_area(): number | null {
    let sum = 0;
    for (const f of this.intern_functions) {
      const a = f.get_area();
      if (a === null) return null;
      sum += a;
    }
    return sum;
  }
  override get_nonzero_range(level: number): [number, number] | null {
    return this.intern_functions.length === 1 ? this.intern_functions[0].get_nonzero_range(level) : null;
  }
}

export class CustomFunction extends Func {
  private derivatives: number[];
  private vm = new VMData();
  private substituted_vm = new VMData(); // made by substituting symbols with numbers in vm
  private value_offset = 0;

  constructor(settings: Settings, name: string, tp: Tplate, vars: string[]) {
    super(settings, name, tp, vars);
    this.derivatives = new Array<number>(vars.length + 1).fill(0);
  }

  override update_var_indices(variables: Variable[]): void {
    super.update_var_indices(variables);
    const trees = this.tp.op_trees;
    assert(this.used_vars.get_count() + 2 === trees.length);
    const symbol_map = this.used_vars.names.map((_, i) => i);
    this.vm.clear_data();
    const n = trees.length - 1;
    for (let i = 0; i < n; ++i) {
      add_bytecode_from_tree(trees[i], symbol_map, this.vm);
      this.vm.append_code(OP.PUT_DERIV);
      this.vm.append_code(i);
    }
    this.value_offset = this.vm.code.length;
    add_bytecode_from_tree(trees[n], symbol_map, this.vm);
  }

  override more_precomputations(): void {
    this.substituted_vm = this.vm.clone();
    this.substituted_vm.replace_symbols(this.av);
  }

  override calculate_value_in_range(xx: number[], yy: number[], first: number, last: number): void {
    for (let i = first; i < last; ++i)
      yy[i] += run_code_for_custom_func_value(this.substituted_vm, xx[i], this.value_offset);
  }

  override calculate_value_deriv_in_range(xx: number[], yy: number[], dy_da: number[],
                                          in_dx: boolean, first: number, last: number): void {
    const dyn = dy_da.length / xx.length;
    const d = this.derivatives;
    for (let i = first; i < last; ++i) {
      const y = run_code_for_custom_func(this.substituted_vm, xx[i], d);
      if (!in_dx) {
        yy[i] += y;
        for (const j of this.multi) dy_da[dyn * i + j.p] += d[j.n] * j.mult;
        dy_da[dyn * i + dyn - 1] += d[d.length - 1];
      } else {
        for (const j of this.multi)
          dy_da[dyn * i + j.p] += dy_da[dyn * i + dyn - 1] * d[j.n] * j.mult;
      }
    }
  }

  override get_bytecode(): string {
    const s = this.substituted_vm;
    const part = (from: number, to: number) => {
      const v = new VMData();
      v.code = s.code.slice(from, to); v.numbers = s.numbers;
      return vm2str(v);
    };
    return "code with symbols: " + vm2str(this.vm)
      + "\nderivatives: " + part(0, this.value_offset)
      + "\nvalue: " + part(this.value_offset, s.code.length);
  }

  override get_current_formula(x: string, num_fmt: string): string {
    const lex = new Lexer(this.tp.rhs);
    let s = new Parser(null).read_define_rhs_with_custom_func(lex, this.tp);
    s = this.replace_symbols_with_values(s, num_fmt);
    return replace_words(s, "x", x);
  }
}

export class SplitFunction extends WithInternals {
  private left!: Func;
  private right!: Func;

  override init(): void {
    this.init_mirrors();
    const c = this.tp.components;
    this.left = init_component("l", c[1], this.intern_variables, this.settings);
    this.right = init_component("r", c[2], this.intern_variables, this.settings);
    const vm = c[0].cargs[0].clone();
    if (vm.has_op(OP.TILDE)) throw new ExecuteError("unexpected `~' in condition in UDF");
    const v = make_compound_variable("split", vm, this.intern_variables);
    v.set_var_idx(this.intern_variables);
    this.intern_variables.push(v);
  }
  private xsplit(): number { return this.intern_variables[this.intern_variables.length - 1].value; }

  override more_precomputations(): void {
    this.recalc_internals();
    this.left.do_precomputations(this.intern_variables);
    this.right.do_precomputations(this.intern_variables);
  }
  // xx is not sorted when called for a single point or by a caller with
  // unsorted x; lower_bound then behaves like in the C++ (same assumption)
  override calculate_value_in_range(xx: number[], yy: number[], first: number, last: number): void {
    const t = lower_bound(xx, this.xsplit());
    this.left.calculate_value_in_range(xx, yy, first, t);
    this.right.calculate_value_in_range(xx, yy, t, last);
  }
  override calculate_value_deriv_in_range(xx: number[], yy: number[], dy_da: number[],
                                          in_dx: boolean, first: number, last: number): void {
    const t = lower_bound(xx, this.xsplit());
    this.left.calculate_value_deriv_in_range(xx, yy, dy_da, in_dx, first, t);
    this.right.calculate_value_deriv_in_range(xx, yy, dy_da, in_dx, t, last);
  }
  override get_current_formula(x: string, num_fmt: string): string {
    return "x < " + S(this.xsplit()) + " ? " + this.left.get_current_formula(x, num_fmt)
                                  + " : " + this.right.get_current_formula(x, num_fmt);
  }
  override get_height(): number | null {
    const a = this.left.get_height(), h2 = this.right.get_height();
    return a !== null && h2 !== null && is_eq(a, h2) ? a : null;
  }
  override get_center(): number | null {
    const c = super.get_center();
    if (c !== null) return c;
    const a = this.left.get_center(), c2 = this.right.get_center();
    return a !== null && c2 !== null && is_eq(a, c2) ? a : null;
  }
  private two_halves(): boolean {
    const xsplit = this.xsplit();
    const c1 = this.left.get_center(), c2 = this.right.get_center();
    return this.left.is_symmetric() && this.right.is_symmetric()
      && c1 !== null && is_eq(c1, xsplit) && c2 !== null && is_eq(c2, xsplit);
  }
  override get_fwhm(): number | null {
    if (!this.two_halves()) return null;
    const f1 = this.left.get_fwhm(), f2 = this.right.get_fwhm();
    return f1 !== null && f2 !== null ? (f1 + f2) / 2 : null;
  }
  override get_area(): number | null {
    if (!this.two_halves()) return null;
    const a1 = this.left.get_area(), a2 = this.right.get_area();
    return a1 !== null && a2 !== null ? (a1 + a2) / 2 : null;
  }
  override get_nonzero_range(level: number): [number, number] | null {
    const l = this.left.get_nonzero_range(level), r = this.right.get_nonzero_range(level);
    return l && r ? [l[0], r[1]] : null;
  }
}
