// $variables. Ported from var.h / var.cpp (and class Var from fityk.h)
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, RealRange, assert, eS, is_index } from "./common.ts";
import { OP, VMData, run_code_for_variable } from "./vm.ts";
import { OpTree, add_bytecode_from_tree } from "./ast.ts";

export class IndexedVars {
  names: string[];
  indices: number[] = [];
  constructor(vars: string[] = []) { this.names = vars.slice(); }
  get_count(): number { return this.names.length; }
  get_name(n: number): string { assert(is_index(n, this.names)); return this.names[n]; }
  get_idx(n: number): number { assert(is_index(n, this.indices)); return this.indices[n]; }
  get_max_idx(): number { return this.indices.length ? Math.max(...this.indices) : -1; }
  has_idx(idx: number): boolean { return this.indices.includes(idx); }
  depends_on(idx: number, variables: Variable[]): boolean {
    return this.indices.some(i => i === idx || variables[i].used_vars.depends_on(idx, variables));
  }
  set_name(n: number, new_p: string): void { assert(is_index(n, this.names)); this.names[n] = new_p; }
  update_indices(variables: Variable[]): void {
    this.indices = this.names.map(name => {
      const i = variables.findIndex(v => v.name === name);
      if (i === -1) throw new ExecuteError("Undefined variable: $" + name);
      return i;
    });
  }
}

export interface ParMult { p: number; mult: number; }

/// The variable is either simple-variable and has gpos (index in vector of
/// parameters), or is "compound variable" (gpos == -1) and has formula.
/// gpos == -2 is a "mirror" variable used by CompoundFunction.
export class Variable {
  readonly name: string;
  domain = new RealRange();
  value = 0;
  gpos: number;
  used_vars: IndexedVars;
  private derivatives: number[];
  recursive_derivatives: ParMult[] = [];
  op_trees: OpTree[];
  private vm = new VMData();
  private original: Variable | null = null;

  /// simple variable (gpos >= 0) or mirror variable (gpos == -2); or, with
  /// vars and op_trees, a compound variable
  constructor(name: string, gpos: number, vars: string[] = [], op_trees: OpTree[] = []) {
    assert(name !== "");
    this.name = name;
    this.gpos = gpos;
    this.used_vars = new IndexedVars(vars);
    this.derivatives = new Array<number>(vars.length).fill(0);
    this.op_trees = op_trees;
    if (gpos >= 0) this.recursive_derivatives.push({ p: gpos, mult: 1 });
  }
  static compound(name: string, vars: string[], op_trees: OpTree[]): Variable {
    return new Variable(name, -1, vars, op_trees);
  }

  is_simple(): boolean { return this.gpos !== -1; }
  is_constant(): boolean { return this.gpos === -1 && this.op_trees[this.op_trees.length - 1].op === 0; }
  get_derivative(n: number): number { return this.derivatives[n]; }
  set_original(orig: Variable): void { assert(this.gpos === -2); this.original = orig; }

  set_var_idx(variables: Variable[]): void {
    this.used_vars.update_indices(variables);
    if (this.gpos === -1) {
      assert(this.used_vars.indices.length + 1 === this.op_trees.length);
      this.vm.clear_data();
      const n = this.op_trees.length - 1;
      for (let i = 0; i < n; ++i) {
        add_bytecode_from_tree(this.op_trees[i], this.used_vars.indices, this.vm);
        this.vm.append_code(OP.PUT_DERIV);
        this.vm.append_code(i);
      }
      add_bytecode_from_tree(this.op_trees[n], this.used_vars.indices, this.vm);
    }
  }

  get_formula(parameters: number[]): string {
    if (this.gpos >= 0) return "~" + eS(parameters[this.gpos]) + this.domain.str();
    assert(this.gpos === -1);
    const vn = this.used_vars.names.map(n => "$" + n);
    return this.op_trees[this.op_trees.length - 1].str({ num_format: "%.12g", vars: vn });
  }

  recalculate(variables: Variable[], parameters: number[]): void {
    if (this.gpos >= 0) {
      assert(this.gpos < parameters.length);
      this.value = parameters[this.gpos];
    } else if (this.gpos === -1) {
      this.value = run_code_for_variable(this.vm, variables, this.derivatives);
      this.recursive_derivatives = [];
      for (let i = 0; i < this.derivatives.length; ++i) {
        const v = variables[this.used_vars.get_idx(i)];
        for (const j of v.recursive_derivatives)
          this.recursive_derivatives.push({ p: j.p, mult: j.mult * this.derivatives[i] });
      }
    } else if (this.gpos === -2) {
      if (this.original) {
        this.value = this.original.value;
        this.recursive_derivatives = this.original.recursive_derivatives.map(j => ({ ...j }));
      }
    } else assert(false);
  }

  erased_parameter(k: number): void {
    if (this.gpos !== -1 && this.gpos > k) --this.gpos;
    for (const i of this.recursive_derivatives) if (i.p > k) --i.p;
  }
}
