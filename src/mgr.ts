// Manager of parameters, $variables, %functions and models. Ported from mgr.h / mgr.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, RealRange, S, assert, match_glob } from "./common.ts";
import { Variable } from "./var.ts";
import { OP, VMData } from "./vm.ts";
import { prepare_ast_with_der } from "./ast.ts";
import type { Func, Tplate } from "./func.ts";
import { FunctionSum, Model } from "./model.ts";
import type { Full } from "./logic.ts";

export function make_compound_variable(name: string, vd: VMData, all_variables: Variable[]): Variable {
  if (vd.has_op(OP.X)) throw new ExecuteError("variable can't depend on x.");
  // re-index variables
  const used_vars: string[] = [];
  const code = vd.code;
  for (let i = 0; i < code.length; ++i) {
    if (code[i] === OP.SYMBOL) {
      ++i;
      const vname = all_variables[code[i]].name;
      let idx = used_vars.indexOf(vname);
      if (idx === -1) { idx = used_vars.length; used_vars.push(vname); }
      code[i] = idx;
    } else if (VMData.has_idx(code[i])) ++i;
  }
  return Variable.compound(name, used_vars, prepare_ast_with_der(vd, used_vars.length));
}

export class ModelManager {
  private ctx: Full;
  private models: Model[] = [];
  parameters: number[] = [];
  variables: Variable[] = [];
  functions: Func[] = [];
  private var_autoname_counter = 0;  // for names of "anonymous" variables
  private func_autoname_counter = 0; // for names of "anonymous" functions

  constructor(ctx: Full) { this.ctx = ctx; }

  static is_auto(name: string): boolean { return name !== "" && name[0] === "_"; }

  create_model(): Model {
    const m = new Model(this.ctx, this);
    this.models.push(m);
    return m;
  }
  delete_model(m: Model): void {
    const k = this.models.indexOf(m);
    assert(k !== -1);
    this.models.splice(k, 1);
  }

  get_variable(n: number): Variable { return this.variables[n]; }
  get_function(n: number): Func { return this.functions[n]; }

  // sort variables by dependency
  private sort_variables(): void {
    const vars = this.variables;
    for (const v of vars) v.set_var_idx(vars);
    let pos = 0;
    while (pos < vars.length) {
      const M = vars[pos].used_vars.get_max_idx();
      if (M > pos) {
        [vars[pos], vars[M]] = [vars[M], vars[pos]];
        for (const v of vars) v.set_var_idx(vars);
      } else ++pos;
    }
  }

  private eval_tilde(op: number, code: number[], nums: number[]): void {
    assert(code[op] === OP.TILDE);
    code[op] = OP.SYMBOL;
    ++op;
    assert(code[op] === OP.NUMBER);
    code[op] = this.variables.length;
    ++op;
    const value = nums[code[op]];
    const tilde_var = new Variable(this.next_var_name(), this.parameters.length);
    if (code[op + 1] === OP.TILDE) { // TILDE,NUMBER,N1,TILDE -> SYMBOL,N2
      code.splice(op, 2);
    } else { // TILDE,NUMBER,N1,NUMBER,N2,NUMBER,N3 -> SYMBOL,N4
      assert(code[op + 1] === OP.NUMBER);
      tilde_var.domain.lo = nums[code[op + 2]];
      assert(code[op + 3] === OP.NUMBER);
      tilde_var.domain.hi = nums[code[op + 4]];
      code.splice(op, 5);
    }
    this.parameters.push(value);
    this.variables.push(tilde_var);
  }

  /// makes (or replaces) a variable; returns its index. Changes vd.
  make_variable(name: string, vd: VMData): number {
    assert(name !== "");
    const code = vd.code, nums = vd.numbers;
    // simple variable [OP_TILDE OP_NUMBER idx OP_TILDE] or
    // [OP_TILDE OP_NUMBER idx OP_NUMBER idx OP_NUMBER idx]
    if (code.length >= 4 && code[0] === OP.TILDE && code[1] === OP.NUMBER
        && code.length === (code[3] === OP.TILDE ? 4 : 7)) {
      const val = nums[code[2]];
      // avoid changing order of parameters in case of "$_1 = ~1.23"
      let old_pos = this.find_variable_nr(name);
      let v: Variable;
      if (old_pos !== -1 && this.variables[old_pos].is_simple()) {
        v = this.variables[old_pos];
        this.parameters[v.gpos] = val; // variable at old_pos will be deleted
      } else {
        old_pos = -1;
        v = new Variable(name, this.parameters.length);
      }
      let old_domain = true;
      if (code.length === 7) {
        v.domain = new RealRange(nums[code[4]], nums[code[6]]);
        old_domain = false;
      }
      if (old_pos === -1) {
        this.parameters.push(val);
        return this.add_variable(v, old_domain);
      }
      return old_pos;
    }
    // compound variable
    for (let op = 0; op < code.length; ++op) {
      if (code[op] === OP.TILDE) { this.eval_tilde(op, code, nums); ++op; }
      else if (VMData.has_idx(code[op])) ++op;
    }
    return this.add_variable(make_compound_variable(name, vd, this.variables), true);
  }

  private is_variable_referred(i: number): string | null {
    // a variable can be referred only by variables with larger index
    for (let j = i + 1; j < this.variables.length; ++j)
      if (this.variables[j].used_vars.has_idx(i)) return "$" + this.variables[j].name;
    for (const f of this.functions) if (f.used_vars.has_idx(i)) return "%" + f.name;
    return null;
  }

  get_variable_references(name: string): string[] {
    const idx = this.find_variable_nr(name);
    const refs: string[] = [];
    for (const v of this.variables) if (v.used_vars.has_idx(idx)) refs.push("$" + v.name);
    for (const f of this.functions)
      for (let j = 0; j < f.used_vars.get_count(); ++j)
        if (f.used_vars.get_idx(j) === idx) refs.push("%" + f.name + "." + f.get_param(j));
    return refs;
  }

  // set indices corresponding to variable names in all functions and variables
  private reindex_all(): void {
    for (const v of this.variables) v.set_var_idx(this.variables);
    for (const f of this.functions) f.update_var_indices(this.variables);
  }

  remove_unreferred(): void {
    // remove auto-delete marked variables that are not referred by others
    for (let i = this.variables.length - 1; i >= 0; --i)
      if (ModelManager.is_auto(this.variables[i].name) && this.is_variable_referred(i) === null)
        this.variables.splice(i, 1);
    // re-index all functions and variables (in any case)
    this.reindex_all();
    // remove unreferred parameters
    for (let i = this.parameters.length - 1; i >= 0; --i) {
      if (this.variables.some(v => v.gpos === i)) continue;
      this.parameters.splice(i, 1);
      // take care about parameter indices in variables and functions
      for (const v of this.variables) v.erased_parameter(i);
      for (const f of this.functions) f.erased_parameter(i);
    }
  }

  private add_variable(v: Variable, old_domain: boolean): number {
    v.set_var_idx(this.variables);
    let pos = this.find_variable_nr(v.name);
    if (pos === -1) {
      pos = this.variables.length;
      this.variables.push(v);
    } else {
      if (v.used_vars.depends_on(pos, this.variables)) // check for loops
        throw new ExecuteError("loop in dependencies of $" + v.name);
      if (old_domain) v.domain = this.variables[pos].domain;
      this.variables[pos] = v;
      if (v.used_vars.get_max_idx() > pos) this.sort_variables();
      this.remove_unreferred();
    }
    return pos;
  }

  private copy_and_add_variable(newname: string, orig: Variable, varmap: Map<number, string>): number {
    let v: Variable;
    if (orig.is_simple()) {
      this.parameters.push(orig.value);
      v = new Variable(newname, this.parameters.length - 1);
    } else {
      const vars = orig.used_vars.indices.map(v_idx => {
        assert(varmap.has(v_idx));
        return varmap.get(v_idx)!;
      });
      v = Variable.compound(newname, vars, orig.op_trees.map(t => t.clone()));
    }
    v.domain = new RealRange(orig.domain.lo, orig.domain.hi);
    return this.add_variable(v, false);
  }

  private copy_dependencies(used: { depends_on(i: number, vars: Variable[]): boolean }): Map<number, string> {
    const var_copies = new Map<number, string>();
    for (let i = 0; i < this.variables.length; ++i)
      if (used.depends_on(i, this.variables)) {
        const var_orig = this.variables[i];
        const newname = this.name_var_copy(var_orig);
        this.copy_and_add_variable(newname, var_orig, var_copies);
        var_copies.set(i, newname);
      }
    return var_copies;
  }

  assign_var_copy(name: string, orig: string): number {
    assert(name !== "");
    const ov = this.find_variable(orig);
    return this.copy_and_add_variable(name, ov, this.copy_dependencies(ov.used_vars));
  }

  private collect(names: string[], items: { name: string }[], what: string, sigil: string): number[] {
    const nn = new Set<number>();
    for (const name of names) {
      if (!name.includes("*")) {
        const k = items.findIndex(v => v.name === name);
        if (k === -1) throw new ExecuteError("undefined " + what + ": " + sigil + name);
        nn.add(k);
      } else items.forEach((v, j) => { if (match_glob(v.name, name)) nn.add(j); });
    }
    return [...nn].sort((a, b) => b - a); // descending
  }

  delete_variables(names: string[]): void {
    if (names.length === 0) return;
    for (const i of this.collect(names, this.variables, "variable", "$")) {
      const first_referrer = this.is_variable_referred(i);
      if (first_referrer !== null) {
        const vname = this.variables[i].name;
        this.reindex_all();
        this.remove_unreferred(); // post-delete
        throw new ExecuteError("can't delete $" + vname + " because " + first_referrer + " depends on it.");
      }
      this.variables.splice(i, 1);
    }
    this.reindex_all();
    this.remove_unreferred();
  }

  delete_funcs(names: string[]): void {
    if (names.length === 0) return;
    for (const i of this.collect(names, this.functions, "function", "%")) this.functions.splice(i, 1);
    this.remove_unreferred();
    this.update_indices_in_models();
  }

  is_function_referred(n: number): boolean {
    return this.models.some(m => m.ff.idx.includes(n) || m.zz.idx.includes(n));
  }

  // post: call update_indices_in_models()
  auto_remove_functions(): void {
    const func_size = this.functions.length;
    for (let i = func_size - 1; i >= 0; --i)
      if (ModelManager.is_auto(this.functions[i].name) && !this.is_function_referred(i))
        this.functions.splice(i, 1);
    if (func_size !== this.functions.length) this.remove_unreferred();
  }

  find_function_nr(name: string): number { return this.functions.findIndex(f => f.name === name); }
  find_function(name: string): Func {
    const n = this.find_function_nr(name);
    if (n === -1) throw new ExecuteError("undefined function: %" + name);
    return this.functions[n];
  }
  find_variable_nr(name: string): number { return this.variables.findIndex(v => v.name === name); }
  find_variable(name: string): Variable {
    const n = this.find_variable_nr(name);
    if (n === -1) throw new ExecuteError("undefined variable: $" + name);
    return this.variables[n];
  }

  gpos_to_vpos(gpos: number): number {
    assert(gpos >= 0 && gpos < this.parameters.length);
    const i = this.variables.findIndex(v => v.gpos === gpos);
    assert(i !== -1);
    return i;
  }
  gpos_to_var(gpos: number): Variable { return this.variables[this.gpos_to_vpos(gpos)]; }

  /// calculate value and derivatives of all variables;
  /// do precomputations for all functions
  use_parameters(): void { this.use_external_parameters(this.parameters); }

  use_external_parameters(ext_param: number[]): void {
    for (const v of this.variables) v.recalculate(this.variables, ext_param);
    for (const f of this.functions) f.do_precomputations(this.variables);
  }

  put_new_parameters(aa: number[]): void {
    const n = Math.min(aa.length, this.parameters.length);
    for (let i = 0; i < n; ++i) this.parameters[i] = aa[i];
    this.use_parameters();
  }

  set_domain(n: number, domain: RealRange): void { this.variables[n].domain = domain; }

  /// returns index of the new function. Changes VMs in args.
  assign_func(name: string, tp: Tplate, args: VMData[]): number {
    const varnames = args.map(vm => {
      const idx = vm.single_symbol() ? vm.code[1] : this.make_variable(this.next_var_name(), vm);
      return this.variables[idx].name;
    });
    const func = tp.create!(this.ctx.get_settings(), name, tp, varnames);
    func.init();
    return this.add_func(func);
  }

  assign_func_copy(name: string, orig: string): number {
    assert(name !== "");
    const of = this.find_function(orig);
    const var_copies = this.copy_dependencies(of.used_vars);
    const varnames = of.used_vars.indices.map(v_idx => {
      assert(var_copies.has(v_idx));
      return var_copies.get(v_idx)!;
    });
    const func = of.tp.create!(this.ctx.get_settings(), name, of.tp, varnames);
    func.init();
    return this.add_func(func);
  }

  private add_func(func: Func): number {
    func.update_var_indices(this.variables);
    // if there is already function with the same name -- replace
    let nr = this.find_function_nr(func.name);
    if (nr !== -1) {
      this.functions[nr] = func;
      this.remove_unreferred();
      this.ctx.msg("%" + func.name + " replaced.");
    } else {
      nr = this.functions.length;
      this.functions.push(func);
      this.ctx.msg("%" + func.name + " created.");
    }
    return nr;
  }

  private name_var_copy(v: Variable): string {
    if (v.name[0] === "_") return this.next_var_name();
    // for other variables "01" is appended to the name
    const vs = v.name.length;
    let appendix = 0;
    let core = v.name;
    if (vs > 2 && /^\s*[-+]?\d+\s*$/.test(v.name.slice(vs - 2))) { // foo02
      appendix = parseInt(v.name.slice(vs - 2), 10);
      core = v.name.slice(0, vs - 2);
    }
    for (;;) {
      ++appendix;
      const new_varname = core + Math.floor(appendix / 10) + (appendix % 10);
      if (this.find_variable_nr(new_varname) === -1) return new_varname;
    }
  }

  substitute_func_param(name: string, param: string, vd: VMData): void {
    const nr = this.find_function_nr(name);
    if (nr === -1) throw new ExecuteError("undefined function: %" + name);
    const k = this.functions[nr];
    const v_idx = vd.single_symbol() ? vd.code[1] : this.make_variable(this.next_var_name(), vd);
    k.set_param_name(k.get_param_nr(param), this.variables[v_idx].name);
    k.update_var_indices(this.variables);
    this.remove_unreferred();
  }

  /// returns the value of the n-th variable changed by variat (-1..1) within its domain
  variation_of_a(n: number, variat: number): number {
    assert(0 <= n && n < this.parameters.length);
    const v = this.get_variable(n);
    let lo = v.domain.lo, hi = v.domain.hi;
    const percent = this.ctx.get_settings().domain_percent;
    if (v.domain.lo_inf()) lo = v.value * (1 - 0.01 * percent);
    if (v.domain.hi_inf()) hi = v.value * (1 + 0.01 * percent);
    return lo + 0.5 * (variat + 1) * (hi - lo);
  }

  next_var_name(): string {
    for (;;) {
      const t = "_" + ++this.var_autoname_counter;
      if (this.find_variable_nr(t) === -1) return t;
    }
  }
  next_func_name(): string {
    for (;;) {
      const t = "_" + ++this.func_autoname_counter;
      if (this.find_function_nr(t) === -1) return t;
    }
  }

  do_reset(): void {
    this.functions = [];
    this.variables = [];
    this.var_autoname_counter = 0;
    this.func_autoname_counter = 0;
    this.parameters = [];
    this.update_indices_in_models();
  }

  private update_indices(sum: FunctionSum): void {
    sum.idx = [];
    let i = 0;
    while (i < sum.names.length) {
      const k = this.find_function_nr(sum.names[i]);
      if (k === -1) sum.names.splice(i, 1);
      else { sum.idx.push(k); ++i; }
    }
  }

  update_indices_in_models(): void {
    for (const m of this.models) { this.update_indices(m.ff); this.update_indices(m.zz); }
  }

  /// commands that share (or un-share) parameter `par` among all functions
  share_par_cmd(par: string, share: boolean): string[] {
    const cmds: string[] = [];
    const varname = "_" + par;
    let val_str: string;
    const nr = this.find_variable_nr(varname);
    if (share) {
      const values: number[] = [];
      for (const f of this.functions) {
        const idx = f.tp.fargs.indexOf(par);
        if (idx !== -1) values.push(f.av[idx]);
      }
      if (values.length === 0) return cmds;
      if (nr === -1) {
        values.sort((a, b) => a - b);
        cmds.push("$" + varname + " = ~" + S(values[Math.floor((values.length - 1) / 2)]));
      }
      val_str = "$" + varname;
    } else { // undoing
      if (nr === -1) return cmds;
      val_str = this.get_variable(nr).get_formula(this.parameters);
    }
    cmds.push("%*." + par + " = " + val_str);
    return cmds;
  }
}
