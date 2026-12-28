// Virtual machine - calculates expressions by executing bytecode. Ported from vm.h / vm.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, Point, S, assert, iround, is_eq, is_ge, is_gt, is_index, is_le,
         is_lt, is_neq } from "./common.ts";
import { humdev_dkdx, humdev_dkdy, humlik } from "./voigt.ts";
import { digamma, erf, erfc, find_extremum, find_x_with_value, gamma, lgamma, rand_gauss,
         rand_uniform } from "./numfuncs.ts";
import type { ValueDeriv } from "./numfuncs.ts";

// The order matters: ONE_ARG..TWO_ARG ranges are used by OpTree (ast.ts)
const opNames = ["NUMBER", "SYMBOL", "X", "PUT_DERIV",
  "NEG", "EXP", "ERFC", "ERF", "SIN", "COS", "TAN", "SINH", "COSH", "TANH",
  "ASIN", "ACOS", "ATAN", "LOG10", "LN", "SQRT", "GAMMA", "LGAMMA", "DIGAMMA",
  "ABS", "ROUND",
  "POW", "MUL", "DIV", "ADD", "SUB", "VOIGT", "DVOIGT_DX", "DVOIGT_DY", "MOD",
  "MIN2", "MAX2", "RANDNORM", "RANDU",
  "GT", "GE", "LT", "LE", "EQ", "NEQ",
  "NOT", "OR", "AFTER_OR", "AND", "AFTER_AND",
  "TERNARY", "TERNARY_MID", "AFTER_TERNARY",
  "XINDEX",
  "PX", "PY", "PS", "PA", "Px", "Py", "Ps", "Pa", "Pn", "PM",
  "ASSIGN_X", "ASSIGN_Y", "ASSIGN_S", "ASSIGN_A",
  "FUNC", "SUM_F", "SUM_Z",
  "NUMAREA", "FINDX", "FIND_EXTR",
  "TILDE",
  "DATASET", "DT_SUM_SAME_X", "DT_AVG_SAME_X", "DT_SHIRLEY_BG", "DT_SNIP_BG",
  "OPEN_ROUND", "OPEN_SQUARE"] as const;

type OpName = typeof opNames[number];
export const OP = Object.fromEntries(opNames.map((n, i) => [n, i])) as { [K in OpName]: number };
export const OP_ONE_ARG = OP.NEG;
export const OP_TWO_ARG = OP.POW;

export function op2str(op: number): string { return opNames[op] ?? String(op); }

/// handles VM (virtual machine) data and provides low-level access to it
export class VMData {
  code: number[] = [];
  numbers: number[] = [];

  static has_idx(op: number): boolean {
    return op === OP.NUMBER || op === OP.SYMBOL || op === OP.PUT_DERIV || op === OP.DATASET;
  }
  clone(): VMData {
    const v = new VMData();
    v.code = this.code.slice(); v.numbers = this.numbers.slice();
    return v;
  }
  append_code(op: number): void { this.code.push(op); }
  append_number(d: number): void {
    this.code.push(OP.NUMBER, this.numbers.length);
    this.numbers.push(d);
  }
  clear_data(): void { this.code = []; this.numbers = []; }

  replace_symbols(vv: number[]): void {
    const c = this.code;
    for (let i = 0; i < c.length; ++i) {
      if (c[i] === OP.SYMBOL) {
        c[i] = OP.NUMBER;
        ++i;
        const value = vv[c[i]];
        const x = this.numbers.indexOf(value);
        if (x !== -1) c[i] = x;
        else { c[i] = this.numbers.length; this.numbers.push(value); }
      } else if (VMData.has_idx(c[i])) ++i;
    }
  }

  /// switches between non-negative and negative indices (a -> -1-a),
  /// the point of having negative indices is to avoid conflicts with opcodes.
  flip_indices(): void {
    const c = this.code;
    for (let i = 0; i < c.length; ++i)
      if (VMData.has_idx(c[i])) { ++i; c[i] = -1 - c[i]; }
  }

  has_op(op: number): boolean {
    const c = this.code;
    for (let i = 0; i < c.length; ++i) {
      if (c[i] === op) return true;
      if (VMData.has_idx(c[i])) ++i;
    }
    return false;
  }
  single_symbol(): boolean { return this.code.length === 2 && this.code[0] === OP.SYMBOL; }
}

export function vm2str(vm: VMData): string {
  let s = "";
  const code = vm.code;
  for (let i = 0; i < code.length; ++i) {
    s += op2str(code[i]);
    if (code[i] === OP.NUMBER) {
      ++i;
      s += "[" + code[i] + "](" + S(vm.numbers[code[i]]) + ")";
    } else if (VMData.has_idx(code[i])) {
      ++i;
      s += "[" + code[i] + "]";
    }
    s += " ";
  }
  return s;
}

/// what the VM needs from the rest of the program (%f(...), F(...), Z(...))
export interface VMFunc extends ValueDeriv {
  calculate_value(x: number): number;
  numarea(x1: number, x2: number, nsteps: number): number;
}
export interface VMModel extends ValueDeriv {
  value(x: number): number;
  zero_shift(x: number): number;
  numarea(x1: number, x2: number, nsteps: number): number;
}
export interface VMContext {
  vm_function(i: number): VMFunc;
  vm_model(i: number): VMModel;
}

function skip_code(code: number[], i: number, start_op: number, finish_op: number): number {
  let counter = 1;
  while (counter) {
    ++i;
    if (code[i] === finish_op) counter--;
    else if (code[i] === start_op) counter++;
    else if (VMData.has_idx(code[i])) ++i;
  }
  return i;
}

type Field = "x" | "y" | "sigma" | "is_active";
function get_var_with_idx(idx: number, points: Point[], t: Field): number {
  if (points.length === 0) return 0;
  else if (idx <= 0) return +points[0][t];
  else if (idx >= points.length - 1) return +points[points.length - 1][t];
  else if (is_eq(idx, iround(idx))) return +points[iround(idx)][t];
  else {
    const flo = Math.floor(idx);
    const fra = idx - flo;
    return (1 - fra) * +points[flo][t] + fra * +points[flo + 1][t];
  }
}

/// returns floating-point "index" of x in sorted vec of points
function find_idx_in_sorted(pp: Point[], x: number): number {
  if (pp.length === 0) return 0;
  else if (x <= pp[0].x) return 0;
  else if (x >= pp[pp.length - 1].x) return pp.length - 1;
  let lo = 0, hi = pp.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pp[mid].x < x) lo = mid + 1; else hi = mid;
  }
  if (is_eq(x, pp[lo].x)) return lo;
  return lo - (pp[lo].x - x) / (pp[lo].x - pp[lo - 1].x);
}

const as_bool = (d: number) => (Math.abs(d) < 0.5 ? 0 : 1);
const SQRT_PI = Math.sqrt(Math.PI);
const STACK = 16;

// Machine state shared by the run_* functions: st is the stack, sp the top index,
// ip the instruction pointer (the C++ passes these by reference).
const st = new Float64Array(1024);
let sp = -1;
let ip = 0;

function run_const_op(F: VMContext | null, numbers: number[], code: number[], n: number,
                      old_points: Point[], new_points: Point[]): void {
  switch (code[ip]) {
    // unary operators
    case OP.NEG: st[sp] = -st[sp]; break;
    case OP.SQRT: st[sp] = Math.sqrt(st[sp]); break;
    case OP.GAMMA: st[sp] = gamma(st[sp]); break;
    case OP.LGAMMA: st[sp] = lgamma(st[sp]); break;
    case OP.DIGAMMA: st[sp] = digamma(st[sp]); break;
    case OP.EXP: st[sp] = Math.exp(st[sp]); break;
    case OP.ERFC: st[sp] = erfc(st[sp]); break;
    case OP.ERF: st[sp] = erf(st[sp]); break;
    case OP.LOG10: st[sp] = Math.log10(st[sp]); break;
    case OP.LN: st[sp] = Math.log(st[sp]); break;
    case OP.SIN: st[sp] = Math.sin(st[sp]); break;
    case OP.COS: st[sp] = Math.cos(st[sp]); break;
    case OP.TAN: st[sp] = Math.tan(st[sp]); break;
    case OP.SINH: st[sp] = Math.sinh(st[sp]); break;
    case OP.COSH: st[sp] = Math.cosh(st[sp]); break;
    case OP.TANH: st[sp] = Math.tanh(st[sp]); break;
    case OP.ATAN: st[sp] = Math.atan(st[sp]); break;
    case OP.ASIN: st[sp] = Math.asin(st[sp]); break;
    case OP.ACOS: st[sp] = Math.acos(st[sp]); break;
    case OP.ABS: st[sp] = Math.abs(st[sp]); break;
    case OP.ROUND: st[sp] = Math.floor(st[sp] + 0.5); break;
    case OP.XINDEX: st[sp] = find_idx_in_sorted(old_points, st[sp]); break;

    case OP.FUNC: ip++; st[sp] = F!.vm_function(code[ip]).calculate_value(st[sp]); break;
    case OP.SUM_F: ip++; st[sp] = F!.vm_model(code[ip]).value(st[sp]); break;
    case OP.SUM_Z: ip++; st[sp] = F!.vm_model(code[ip]).zero_shift(st[sp]); break;
    case OP.NUMAREA:
      ip += 2; sp -= 2;
      if (code[ip - 1] === OP.FUNC)
        st[sp] = F!.vm_function(code[ip]).numarea(st[sp], st[sp + 1], iround(st[sp + 2]));
      else if (code[ip - 1] === OP.SUM_F)
        st[sp] = F!.vm_model(code[ip]).numarea(st[sp], st[sp + 1], iround(st[sp + 2]));
      else throw new ExecuteError("Z.numarea() is not implemented. Does anyone need it?");
      break;
    case OP.FINDX:
      ip += 2; sp -= 2;
      if (code[ip - 1] === OP.FUNC)
        st[sp] = find_x_with_value(F!.vm_function(code[ip]), st[sp], st[sp + 1], st[sp + 2]);
      else if (code[ip - 1] === OP.SUM_F)
        st[sp] = find_x_with_value(F!.vm_model(code[ip]), st[sp], st[sp + 1], st[sp + 2]);
      else throw new ExecuteError("Z.findx() is not implemented. Does anyone need it?");
      break;
    case OP.FIND_EXTR:
      ip += 2; sp -= 1;
      if (code[ip - 1] === OP.FUNC)
        st[sp] = find_extremum(F!.vm_function(code[ip]), st[sp], st[sp + 1]);
      else if (code[ip - 1] === OP.SUM_F)
        st[sp] = find_extremum(F!.vm_model(code[ip]), st[sp], st[sp + 1]);
      else throw new ExecuteError("Z.extremum() is not implemented. Does anyone need it?");
      break;

    // binary operators
    case OP.MIN2: sp--; st[sp] = Math.min(st[sp], st[sp + 1]); break;
    case OP.MAX2: sp--; st[sp] = Math.max(st[sp], st[sp + 1]); break;
    case OP.RANDU: sp--; st[sp] = rand_uniform(st[sp], st[sp + 1]); break;
    case OP.RANDNORM: sp--; st[sp] += rand_gauss() * st[sp + 1]; break;
    case OP.ADD: sp--; st[sp] += st[sp + 1]; break;
    case OP.SUB: sp--; st[sp] -= st[sp + 1]; break;
    case OP.MUL: sp--; st[sp] *= st[sp + 1]; break;
    case OP.DIV: sp--; st[sp] /= st[sp + 1]; break;
    case OP.MOD: sp--; st[sp] -= Math.floor(st[sp] / st[sp + 1]) * st[sp + 1]; break;
    case OP.POW: sp--; st[sp] = Math.pow(st[sp], st[sp + 1]); break;
    case OP.VOIGT: sp--; st[sp] = humlik(st[sp], st[sp + 1]) / SQRT_PI; break;
    case OP.DVOIGT_DX: sp--; st[sp] = humdev_dkdx(st[sp], st[sp + 1]) / SQRT_PI; break;
    case OP.DVOIGT_DY: sp--; st[sp] = humdev_dkdy(st[sp], st[sp + 1]) / SQRT_PI; break;

    // comparisons
    case OP.LT: sp--; st[sp] = +is_lt(st[sp], st[sp + 1]); break;
    case OP.GT: sp--; st[sp] = +is_gt(st[sp], st[sp + 1]); break;
    case OP.LE: sp--; st[sp] = +is_le(st[sp], st[sp + 1]); break;
    case OP.GE: sp--; st[sp] = +is_ge(st[sp], st[sp + 1]); break;
    case OP.EQ: sp--; st[sp] = +is_eq(st[sp], st[sp + 1]); break;
    case OP.NEQ: sp--; st[sp] = +is_neq(st[sp], st[sp + 1]); break;

    // putting number on the stack
    case OP.NUMBER: sp++; ip++; st[sp] = numbers[code[ip]]; break;
    case OP.Pn: sp++; st[sp] = n; break;
    case OP.PM: sp++; st[sp] = old_points.length; break;

    case OP.Px: st[sp] = get_var_with_idx(st[sp], old_points, "x"); break;
    case OP.Py: st[sp] = get_var_with_idx(st[sp], old_points, "y"); break;
    case OP.Ps: st[sp] = get_var_with_idx(st[sp], old_points, "sigma"); break;
    case OP.Pa: st[sp] = as_bool(get_var_with_idx(st[sp], old_points, "is_active")); break;
    case OP.PX: st[sp] = get_var_with_idx(st[sp], new_points, "x"); break;
    case OP.PY: st[sp] = get_var_with_idx(st[sp], new_points, "y"); break;
    case OP.PS: st[sp] = get_var_with_idx(st[sp], new_points, "sigma"); break;
    case OP.PA: st[sp] = as_bool(get_var_with_idx(st[sp], new_points, "is_active")); break;

    // logical; can skip part of VM code !
    case OP.NOT: st[sp] = +is_eq(st[sp], 0); break;
    case OP.AND:
      if (is_neq(st[sp], 0)) sp--;               // return second
      else ip = skip_code(code, ip, OP.AND, OP.AFTER_AND); // return first
      break;
    case OP.OR:
      if (is_neq(st[sp], 0)) ip = skip_code(code, ip, OP.OR, OP.AFTER_OR); // return first
      else sp--;                                  // return second
      break;
    case OP.TERNARY:
      if (!st[sp]) ip = skip_code(code, ip, OP.TERNARY, OP.TERNARY_MID);
      sp--;
      break;
    case OP.TERNARY_MID:
      // if we are here, condition was true. Skip.
      ip = skip_code(code, ip, OP.TERNARY_MID, OP.AFTER_TERNARY);
      break;
    case OP.AFTER_AND: case OP.AFTER_OR: case OP.AFTER_TERNARY: case OP.TILDE:
      break;
    case OP.DATASET:
      throw new ExecuteError("@n can not be used in this context");
    default:
      assert(false, "Unknown operator in VM code: " + code[ip]);
  }
}

function run_mutab_op(F: VMContext | null, numbers: number[], code: number[], n: number,
                      old_points: Point[], new_points: Point[]): void {
  switch (code[ip]) {
    case OP.ASSIGN_X: new_points[n].x = st[sp]; sp--; break;
    case OP.ASSIGN_Y: new_points[n].y = st[sp]; sp--; break;
    case OP.ASSIGN_S: new_points[n].sigma = st[sp]; sp--; break;
    case OP.ASSIGN_A: new_points[n].is_active = is_neq(st[sp], 0); sp--; break;
    default: run_const_op(F, numbers, code, n, old_points, new_points);
  }
}

function run_func_op(numbers: number[], code: number[]): void {
  switch (code[ip]) {
    case OP.NEG: st[sp] = -st[sp]; break;
    case OP.SQRT: st[sp] = Math.sqrt(st[sp]); break;
    case OP.EXP: st[sp] = Math.exp(st[sp]); break;
    case OP.ERFC: st[sp] = erfc(st[sp]); break;
    case OP.ERF: st[sp] = erf(st[sp]); break;
    case OP.LOG10: st[sp] = Math.log10(st[sp]); break;
    case OP.LN: st[sp] = Math.log(st[sp]); break;
    case OP.SINH: st[sp] = Math.sinh(st[sp]); break;
    case OP.COSH: st[sp] = Math.cosh(st[sp]); break;
    case OP.TANH: st[sp] = Math.tanh(st[sp]); break;
    case OP.SIN: st[sp] = Math.sin(st[sp]); break;
    case OP.COS: st[sp] = Math.cos(st[sp]); break;
    case OP.TAN: st[sp] = Math.tan(st[sp]); break;
    case OP.ATAN: st[sp] = Math.atan(st[sp]); break;
    case OP.ASIN: st[sp] = Math.asin(st[sp]); break;
    case OP.ACOS: st[sp] = Math.acos(st[sp]); break;
    case OP.LGAMMA: st[sp] = lgamma(st[sp]); break;
    case OP.DIGAMMA: st[sp] = digamma(st[sp]); break;
    case OP.ABS: st[sp] = Math.abs(st[sp]); break;

    case OP.ADD: sp--; st[sp] += st[sp + 1]; break;
    case OP.SUB: sp--; st[sp] -= st[sp + 1]; break;
    case OP.MUL: sp--; st[sp] *= st[sp + 1]; break;
    case OP.DIV: sp--; st[sp] /= st[sp + 1]; break;
    case OP.POW: sp--; st[sp] = Math.pow(st[sp], st[sp + 1]); break;
    case OP.VOIGT: sp--; st[sp] = humlik(st[sp], st[sp + 1]) / SQRT_PI; break;
    case OP.DVOIGT_DX: sp--; st[sp] = humdev_dkdx(st[sp], st[sp + 1]) / SQRT_PI; break;
    case OP.DVOIGT_DY: sp--; st[sp] = humdev_dkdy(st[sp], st[sp + 1]) / SQRT_PI; break;

    case OP.NUMBER: sp++; ip++; st[sp] = numbers[code[ip]]; break;

    case OP.TILDE:
      // used for default values in Runner::make_func_from_template()
      // compare with ModelManager::eval_tilde()
      assert(code[ip + 1] === OP.NUMBER);
      sp++;
      st[sp] = numbers[code[ip + 2]];
      ip += (code[ip + 3] === OP.TILDE ? 3 : 6);
      break;

    default:
      throw new ExecuteError("op " + op2str(code[ip]) +
                             " is not allowed for variables and functions");
  }
}

// Evaluation can nest (F(x) inside an expression runs a custom function's
// code), so every entry point works above the current stack top and restores
// sp/ip on exit. The C++ uses a local 16-element stack per call.
function run<T>(body: (base: number) => T): T {
  const base = sp, ip0 = ip;
  try { return body(base); } finally { sp = base; ip = ip0; }
}
function overflow_check(base: number): void {
  if (sp - base > STACK) throw new ExecuteError("stack overflow");
}

export class ExprCalculator {
  F: VMContext | null;
  vm = new VMData();
  constructor(F: VMContext | null) { this.F = F; }

  /// transform data (X=..., Y=..., S=..., A=...); returns the new points
  transform_data(points: Point[]): Point[] {
    if (points.length === 0) return points;
    const new_points = points.map(p => p.clone());
    const code = this.vm.code, numbers = this.vm.numbers;
    return run(base => {
      for (let n = 0; n !== points.length; ++n) {
        sp = base;
        for (ip = 0; ip < code.length; ++ip) {
          run_mutab_op(this.F, numbers, code, n, points, new_points);
          if (n === 0) overflow_check(base);
        }
      }
      return new_points;
    });
  }

  /// calculate value of expression that may depend on dataset
  calculate(n = 0, points: Point[] = []): number {
    const code = this.vm.code, numbers = this.vm.numbers;
    return run(base => {
      for (ip = 0; ip < code.length; ++ip) {
        run_const_op(this.F, numbers, code, n, points, points);
        overflow_check(base);
      }
      assert(sp === base + 1, "VM stack");
      return st[sp];
    });
  }

  /// calculate value of expression that was parsed with custom_vars set
  calculate_custom(custom_val: number[]): number {
    const code = this.vm.code, numbers = this.vm.numbers;
    const dummy: Point[] = [];
    return run(base => {
      for (ip = 0; ip < code.length; ++ip) {
        if (code[ip] === OP.SYMBOL) {
          sp++; ++ip;
          if (is_index(code[ip], custom_val)) st[sp] = custom_val[code[ip]];
          else throw new ExecuteError("[internal] variable mismatch");
        } else run_const_op(this.F, numbers, code, 0, dummy, dummy);
        overflow_check(base);
      }
      assert(sp === base + 1, "VM stack");
      return st[sp];
    });
  }
}

/// executes VM code, sets derivatives and returns value
export function run_code_for_variable(vm: VMData, variables: { value: number }[],
                                      derivatives: number[]): number {
  const code = vm.code;
  const base = sp, ip0 = ip;
  for (ip = 0; ip < code.length; ++ip) {
    if (code[ip] === OP.SYMBOL) {
      sp++; ++ip;
      st[sp] = variables[code[ip]].value;
    } else if (code[ip] === OP.PUT_DERIV) {
      ++ip;
      // the derivative is calculated with respect to n'th variable
      derivatives[code[ip]] = st[sp];
      sp--;
    } else run_func_op(vm.numbers, code);
  }
  const r = st[sp];
  sp = base; ip = ip0;
  return r;
}

export function run_code_for_custom_func(vm: VMData, x: number, derivatives: number[]): number {
  const code = vm.code;
  const base = sp, ip0 = ip;
  for (ip = 0; ip < code.length; ++ip) {
    if (code[ip] === OP.X) { sp++; st[sp] = x; }
    else if (code[ip] === OP.PUT_DERIV) { ++ip; derivatives[code[ip]] = st[sp]; sp--; }
    else run_func_op(vm.numbers, code);
  }
  const r = st[sp];
  sp = base; ip = ip0;
  return r;
}

export function run_code_for_custom_func_value(vm: VMData, x: number, code_offset: number): number {
  const code = vm.code;
  const base = sp, ip0 = ip;
  for (ip = code_offset; ip < code.length; ++ip) {
    if (code[ip] === OP.X) { sp++; st[sp] = x; }
    else run_func_op(vm.numbers, code);
  }
  const r = st[sp];
  sp = base; ip = ip0;
  return r;
}
