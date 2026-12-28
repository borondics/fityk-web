// Abstract syntax tree, symbolic derivatives and simplification. Ported from ast.h / ast.cpp
// Original: Copyright 2005 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, SyntaxError_, assert, format1, is_eq, is_index } from "./common.ts";
import { OP, OP_ONE_ARG, OP_TWO_ARG, VMData, op2str } from "./vm.ts";
import { humdev_dkdx, humdev_dkdy, humlik } from "./voigt.ts";
import { digamma, erf, erfc, lgamma } from "./numfuncs.ts";
import { Lexer } from "./lexer.ts";
import { ExpressionParser, kAstMode } from "./eparser.ts";

export interface OpTreeFormat { num_format: string; vars: string[] | null; }

/// Node in abstract syntax tree (AST)
/// op < 0: variable (n=-op-1); op == 0 (== OP_NUMBER): constant; op > 0: operator
/// There is no OP_X in OpTree, x (if there is x) is the last variable
export class OpTree {
  op: number;
  c1: OpTree | null;
  c2: OpTree | null;
  val: number;
  constructor(op: number, c1: OpTree | null = null, c2: OpTree | null = null, val = 0) {
    this.op = op; this.c1 = c1; this.c2 = c2; this.val = val;
  }
  static num(v: number): OpTree { return new OpTree(0, null, null, v); }
  static sym(n: number): OpTree { return new OpTree(-1 - n); }

  str(fmt: OpTreeFormat): string {
    const op = this.op;
    if (op < 0) {
      const v_nr = -op - 1;
      return fmt.vars === null || fmt.vars.length === 0 ? "var" + v_nr : fmt.vars[v_nr];
    }
    const c1 = this.c1!, c2 = this.c2!;
    const fn = (name: string) => name + "(" + c1.str(fmt) + ")";
    const fn2 = (name: string) => name + "(" + c1.str(fmt) + "," + c2.str(fmt) + ")";
    switch (op) {
      case OP.NUMBER: return format1(fmt.num_format, this.val);
      case OP.NEG: return "-" + c1.str_b(c1.op >= OP.POW, fmt);
      case OP.EXP: return fn("exp");
      case OP.ERFC: return fn("erfc");
      case OP.ERF: return fn("erf");
      case OP.SINH: return fn("sinh");
      case OP.COSH: return fn("cosh");
      case OP.TANH: return fn("tanh");
      case OP.SIN: return fn("sin");
      case OP.COS: return fn("cos");
      case OP.TAN: return fn("tan");
      case OP.ASIN: return fn("asin");
      case OP.ACOS: return fn("acos");
      case OP.ATAN: return fn("atan");
      case OP.LGAMMA: return fn("lgamma");
      case OP.DIGAMMA: return fn("digamma");
      case OP.ABS: return fn("abs");
      case OP.LOG10: return fn("log10");
      case OP.LN: return fn("ln");
      case OP.SQRT: return fn("sqrt");
      case OP.VOIGT: return fn2("voigt");
      case OP.DVOIGT_DX: return fn2("dvoigt_dx");
      case OP.DVOIGT_DY: return fn2("dvoigt_dy");
      case OP.POW: return c1.str_b(c1.op >= OP.POW, fmt) + "^" + c2.str_b(c2.op >= OP.POW, fmt);
      case OP.ADD: return c1.str(fmt) + "+" + c2.str(fmt);
      case OP.SUB: return c1.str(fmt) + "-" + c2.str_b(c2.op >= OP.ADD, fmt);
      case OP.MUL: return c1.str_b(c1.op >= OP.ADD, fmt) + "*" + c2.str_b(c2.op >= OP.ADD, fmt);
      case OP.DIV: return c1.str_b(c1.op >= OP.ADD, fmt) + "/" + c2.str_b(c2.op >= OP.MUL, fmt);
      default: assert(false, "OpTree.str"); return "";
    }
  }
  str_b(b: boolean, fmt: OpTreeFormat): string { return b ? "(" + this.str(fmt) + ")" : this.str(fmt); }

  clone(): OpTree {
    return new OpTree(this.op, this.c1 && this.c1.clone(), this.c2 && this.c2.clone(), this.val);
  }
  equals(t: OpTree): boolean {
    return this.op === t.op && this.val === t.val
      && (this.c1 === t.c1 || (this.c1 !== null && t.c1 !== null && this.c1.equals(t.c1)))
      && (this.c2 === t.c2 || (this.c2 !== null && t.c2 !== null && this.c2.equals(t.c2)));
  }
}

// Nodes are never shared between trees (some functions below change nodes in
// place), so clone() is called wherever the C++ code calls it.
const num = OpTree.num;

function do_neg(a: OpTree): OpTree {
  if (a.op === 0) return num(-a.val);
  else if (a.op === OP.NEG) return a.c1!;
  else return new OpTree(OP.NEG, a);
}

function do_add(op: number, a: OpTree, b: OpTree): OpTree {
  const flip = op === OP.ADD ? OP.SUB : OP.ADD;
  if (a.op === 0 && b.op === 0) // p + q
    return num(op === OP.ADD ? a.val + b.val : a.val - b.val);
  else if (a.op === 0 && is_eq(a.val, 0)) // 0 + t
    return op === OP.ADD ? b : do_neg(b);
  else if (b.op === 0 && is_eq(b.val, 0)) // t + 0
    return a;
  else if (b.op === OP.NEG) // t + -u
    return do_add(flip, a, b.c1!);
  else if ((b.op === OP.MUL || b.op === OP.DIV) && b.c1!.op === 0 && b.c1!.val < 0) { // t + -p*v
    b.c1!.val = -b.c1!.val;
    return do_add(flip, a, b);
  } else if (a.equals(b)) {
    if (op === OP.ADD) return do_multiply(num(2), a); // t + t
    else return num(0); // t - t
  } else return new OpTree(op, a, b);
}
const do_sub = (a: OpTree, b: OpTree) => do_add(OP.SUB, a, b);
const do_plus = (a: OpTree, b: OpTree) => do_add(OP.ADD, a, b);

function do_multiply(a: OpTree, b: OpTree): OpTree {
  if (a.op === 0 && b.op === 0) return num(a.val * b.val);
  else if ((a.op === 0 && is_eq(a.val, 0)) || (b.op === 0 && is_eq(b.val, 0))) return num(0);
  else if (a.op === 0 && is_eq(a.val, 1)) return b;
  else if (b.op === 0 && is_eq(b.val, 1)) return a;
  else if (a.op === 0 && is_eq(a.val, -1)) return do_neg(b);
  else if (b.op === 0 && is_eq(b.val, -1)) return do_neg(a);
  else if (a.op === 0 && b.op === OP.DIV && b.c1!.op === 0) { // const1 * (const2 / ...)
    b.c1!.val *= a.val;
    return b;
  } else return new OpTree(OP.MUL, a, b);
}

function do_divide(a: OpTree, b: OpTree): OpTree {
  // no check for division by zero
  if (a.op === 0 && b.op === 0) return num(a.val / b.val);
  else if (a.op === 0 && is_eq(a.val, 0)) return num(0);
  else if (b.op === 0 && is_eq(b.val, 1)) return a;
  else return new OpTree(OP.DIV, a, b);
}

const do_sqr = (a: OpTree) => do_multiply(a, a.clone());
const do_oneover = (a: OpTree) => do_divide(num(1), a);

type Fn1 = (a: OpTree) => OpTree;
const one_arg = (f: (x: number) => number, op: number): Fn1 => (a: OpTree) =>
  a.op === 0 ? num(f(a.val)) : new OpTree(op, simplify_terms(a));

const do_exp = one_arg(Math.exp, OP.EXP);
const do_erf = one_arg(erf, OP.ERF);
const do_erfc = one_arg(erfc, OP.ERFC);
const do_sqrt: Fn1 = a => (a.op === 0 ? num(Math.sqrt(a.val)) : new OpTree(OP.SQRT, a));
const do_log10 = one_arg(Math.log10, OP.LOG10);
const do_ln = one_arg(Math.log, OP.LN);
const do_sinh = one_arg(Math.sinh, OP.SINH);
const do_cosh = one_arg(Math.cosh, OP.COSH);
const do_tanh = one_arg(Math.tanh, OP.TANH);
const do_sin = one_arg(Math.sin, OP.SIN);
const do_cos = one_arg(Math.cos, OP.COS);
const do_tan = one_arg(Math.tan, OP.TAN);
const do_atan = one_arg(Math.atan, OP.ATAN);
const do_asin = one_arg(Math.asin, OP.ASIN);
const do_acos = one_arg(Math.acos, OP.ACOS);
const do_lgamma = one_arg(lgamma, OP.LGAMMA);
const do_digamma = one_arg(digamma, OP.DIGAMMA);
const do_abs = one_arg(Math.abs, OP.ABS);

function do_pow(a: OpTree, b: OpTree): OpTree {
  if (a.op === 0 && b.op === 0) return num(Math.pow(a.val, b.val));
  else if (a.op === 0 && is_eq(a.val, 0)) return num(0);
  else if ((b.op === 0 && is_eq(b.val, 0)) || (a.op === 0 && is_eq(a.val, 1))) return num(1);
  else if (b.op === 0 && is_eq(b.val, 1)) return a;
  else if (b.op === 0 && is_eq(b.val, -1)) return do_oneover(a);
  else return new OpTree(OP.POW, a, simplify_terms(b));
}

const SQRT_PI = Math.sqrt(Math.PI);
const two_arg = (f: (x: number, y: number) => number, op: number) => (a: OpTree, b: OpTree) =>
  a.op === 0 && b.op === 0 ? num(f(a.val, b.val) / SQRT_PI)
                           : new OpTree(op, simplify_terms(a), simplify_terms(b));
const do_voigt = two_arg(humlik, OP.VOIGT);
const do_dvoigt_dx = two_arg(humdev_dkdx, OP.DVOIGT_DX);
const do_dvoigt_dy = two_arg(humdev_dkdy, OP.DVOIGT_DY);

////////////////////////////////////////////////////////////////////////////

interface MultFactor { t: OpTree | null; e: OpTree; } // factor t^e

/// recursively walk though OP_MUL, OP_DIV, OP_NEG, OP_SQRT, OP_POW
/// and builds list of nodes with factors, such that tree a is equal to
/// constant * (v[0].t)^(v[0].e) * (v[1].t)^(v[1].e) * ...
function get_factors(a: OpTree, expo: OpTree, c: { v: number }, v: MultFactor[]): void {
  if (a.op === OP.ADD || a.op === OP.SUB) a = simplify_terms(a);
  if (a.op === 0 && expo.op === 0) c.v *= Math.pow(a.val, expo.val);
  else if (a.op === OP.MUL) {
    get_factors(a.c1!, expo, c, v);
    get_factors(a.c2!, expo, c, v);
  } else if (a.op === OP.DIV) {
    get_factors(a.c1!, expo, c, v);
    get_factors(a.c2!, do_neg(expo.clone()), c, v);
  } else if (a.op === OP.NEG) {
    get_factors(a.c1!, expo, c, v);
    get_factors(num(-1), expo, c, v);
  } else if (a.op === OP.SQRT) {
    get_factors(a.c1!, do_multiply(num(0.5), expo.clone()), c, v);
  } else if (a.op === OP.POW) {
    get_factors(a.c1!, do_multiply(a.c2!, expo.clone()), c, v);
  } else {
    for (const i of v)
      if (i.t !== null && i.t.equals(a)) {
        i.e = do_plus(i.e, expo.clone());
        return;
      }
    v.push({ t: a, e: expo.clone() });
  }
}

const opposite = (i: MultFactor, j: MultFactor) =>
  (j.e.op === 0 && i.e.op === 0 && j.e.val === -i.e.val)
  || (j.e.op === OP.NEG && j.e.c1!.equals(i.e))
  || (i.e.op === OP.NEG && i.e.c1!.equals(j.e));

function simplify_factors(a: OpTree): OpTree {
  const v: MultFactor[] = [];
  const c = { v: 1 };
  get_factors(a, num(1), c, v);

  // tan*cos -> sin; tan/sin -> cos
  for (const i of v)
    if (i.t && i.t.op === OP.TAN)
      for (const j of v) {
        if (j.t && j.t.op === OP.COS && j.e.equals(i.e)) { i.t.op = OP.SIN; j.t = null; }
        if (j.t && j.t.op === OP.SIN && opposite(i, j)) { i.t.op = OP.COS; j.t = null; }
      }
  // sin/cos -> tan
  for (const i of v)
    if (i.t && i.t.op === OP.SIN)
      for (const j of v)
        if (j.t && j.t.op === OP.COS && opposite(i, j)) { i.t.op = OP.TAN; j.t = null; }

  // -> tree: preparing expression as (tu / tb)
  let tu: OpTree | null = null, tb: OpTree | null = null;
  for (const i of v)
    if (i.t) {
      if ((i.e.op === 0 && i.e.val < 0) || i.e.op === OP.NEG) {
        const p = do_pow(i.t, do_neg(i.e));
        tb = tb === null ? p : do_multiply(tb, p);
      } else {
        const p = do_pow(i.t, i.e);
        tu = tu === null ? p : do_multiply(tu, p);
      }
    }
  const constant_t = num(c.v);
  if (tu) return tb ? do_multiply(constant_t, do_divide(tu, tb)) : do_multiply(constant_t, tu);
  return tb ? do_divide(constant_t, tb) : constant_t;
}

////////////////////////////////////////////////////////////////////////////

interface MultTerm { t: OpTree | null; k: number; }

function get_terms(a: OpTree, multiplier: number, v: MultTerm[]): void {
  if (a.op === OP.MUL || a.op === OP.DIV || a.op === OP.SQRT || a.op === OP.POW)
    a = simplify_factors(a);

  if (a.op === OP.ADD) { // p + q
    get_terms(a.c1!, multiplier, v);
    get_terms(a.c2!, multiplier, v);
  } else if (a.op === OP.SUB) { // p - q
    get_terms(a.c1!, multiplier, v);
    get_terms(a.c2!, -multiplier, v);
  } else if (a.op === OP.NEG) { // - p
    get_terms(a.c1!, -multiplier, v);
  } else if (a.op === OP.MUL && a.c1!.op === 0) { // const * p
    get_terms(a.c2!, multiplier * a.c1!.val, v);
  } else if (a.op === OP.DIV && a.c1!.op === 0 && a.c1!.val !== 1) {
    // const / p for const != 1 (to avoid loop)
    get_terms(do_oneover(a.c2!), multiplier * a.c1!.val, v);
  } else { // a can't be split
    for (const i of v) {
      if (a.op === 0 && i.t && i.t.op === 0) { // number (not the first)
        i.k += multiplier * a.val;
        return;
      }
      if (i.t && i.t.equals(a)) { // token already in v
        i.k += multiplier;
        return;
      }
    }
    if (a.op === 0) v.push({ t: num(1), k: multiplier * a.val }); // add number
    else v.push({ t: a, k: multiplier }); // add token
  }
}

function is_sqr_of(t: OpTree | null, op: number): boolean {
  return t !== null && t.op === OP.POW && t.c1!.op === op && t.c2!.op === 0 && is_eq(t.c2!.val, 2);
}

function simplify_terms(a: OpTree): OpTree {
  // not handled: (x+y) * (x-y) == x^2 - y^2;  (x+/-y)^2 == x^2 +/- 2xy + y^2
  if (a.op === OP.MUL || a.op === OP.DIV || a.op === OP.SQRT || a.op === OP.POW)
    return simplify_factors(a);
  else if (!(a.op === OP.ADD || a.op === OP.SUB || a.op === OP.NEG))
    return a;
  const v: MultTerm[] = [];
  get_terms(a, 1, v);

  // sin^2(x) + cos^2(x) = 1
  let to_add = 0;
  for (const i of v)
    if (is_sqr_of(i.t, OP.SIN))
      for (const j of v)
        if (is_sqr_of(j.t, OP.COS)) {
          const k = j.k;
          i.k -= k;
          j.t = null;
          to_add += k;
        }
  if (to_add) get_terms(num(1), to_add, v);

  // -> tree
  let t: OpTree | null = null;
  for (const i of v)
    if (i.t && !is_eq(i.k, 0)) {
      if (!t) t = do_multiply(num(i.k), i.t);
      else if (i.k > 0) t = do_plus(t, do_multiply(num(i.k), i.t));
      else t = do_sub(t, do_multiply(num(-i.k), i.t));
    }
  return t ?? num(0);
}

////////////////////////////////////////////////////////////////////////////

const ONE_ARG_DER: Record<number, [Fn1, (larg: OpTree) => OpTree]> = {
  [OP.SQRT]: [do_sqrt, l => do_divide(num(0.5), do_sqrt(l))],
  [OP.EXP]: [do_exp, l => do_exp(l)],
  // d/dz erfc(z) = -2/sqrt(pi) * exp(-z^2)
  [OP.ERFC]: [do_erfc, l => do_multiply(do_exp(do_neg(do_sqr(l))), num(-2 / SQRT_PI))],
  [OP.ERF]: [do_erf, l => do_multiply(do_exp(do_neg(do_sqr(l))), num(2 / SQRT_PI))],
  [OP.LOG10]: [do_log10, l => do_oneover(do_multiply(l, do_ln(num(10))))],
  [OP.LN]: [do_ln, l => do_oneover(l)],
  [OP.SINH]: [do_sinh, l => do_cosh(l)],
  [OP.COSH]: [do_cosh, l => do_sinh(l)],
  [OP.TANH]: [do_tanh, l => do_oneover(do_sqr(do_cosh(l)))],
  [OP.SIN]: [do_sin, l => do_cos(l)],
  [OP.COS]: [do_cos, l => do_neg(do_sin(l))],
  [OP.TAN]: [do_tan, l => do_oneover(do_sqr(do_cos(l)))],
  [OP.ASIN]: [do_asin, l => do_oneover(do_sqrt(do_sub(num(1), do_sqr(l))))],
  [OP.ACOS]: [do_acos, l => do_divide(num(-1), do_sqrt(do_sub(num(1), do_sqr(l))))],
  [OP.ATAN]: [do_atan, l => do_oneover(do_plus(num(1), do_sqr(l)))],
  [OP.LGAMMA]: [do_lgamma, l => do_digamma(l)],
  // the C++ uses larg after passing it to do_abs(); a clone keeps trees unshared
  [OP.ABS]: [do_abs, l => do_divide(do_abs(l.clone()), l)],
};

/// returns array of trees: first len derivatives and the last tree for value
function calculate_deriv(pos: { i: number }, len: number, vm: VMData): OpTree[] {
  const code = vm.code;
  const results = new Array<OpTree>(len + 1);
  --pos.i;
  assert(pos.i >= 0);
  if (code[pos.i] < 0) {
    --pos.i;
    assert(pos.i >= 0 && VMData.has_idx(code[pos.i]));
  }
  const op = code[pos.i];
  switch (op) {
    case OP.NUMBER: {
      for (let k = 0; k < len; ++k) results[k] = num(0);
      const idx = -1 - code[pos.i + 1];
      assert(is_index(idx, vm.numbers));
      results[len] = num(vm.numbers[idx]);
      break;
    }
    case OP.SYMBOL: {
      const idx = -1 - code[pos.i + 1];
      assert(idx <= len);
      for (let k = 0; k < len; ++k) results[k] = num(k === idx ? 1 : 0);
      results[len] = OpTree.sym(idx);
      break;
    }
    case OP.X: {
      const n = len - 1;
      for (let k = 0; k < len; ++k) results[k] = num(k === n ? 1 : 0);
      results[len] = OpTree.sym(n);
      break;
    }
    case OP.VOIGT: {
      const right = calculate_deriv(pos, len, vm);
      const left = calculate_deriv(pos, len, vm);
      const d1 = do_dvoigt_dx(left[len].clone(), right[len].clone());
      const d2 = do_dvoigt_dy(left[len].clone(), right[len].clone());
      for (let k = 0; k < len; ++k)
        results[k] = do_plus(do_multiply(d1.clone(), left[k]), do_multiply(d2.clone(), right[k]));
      results[len] = do_voigt(left[len], right[len]);
      break;
    }
    case OP.POW: {
      const right = calculate_deriv(pos, len, vm);
      const left = calculate_deriv(pos, len, vm);
      // this special case is needed, because in cases like -2^4
      // there was a problem with logarithm in formula below
      if (left[len].op === 0 && right[len].op === 0) {
        for (let k = 0; k < len; ++k) results[k] = num(0);
      } else {
        for (let k = 0; k < len; ++k) {
          const a = left[len], b = right[len], ap = left[k], bp = right[k];
          //        b(x)            b(x)  b(x) a'(x)
          //    (a(x)   )'    = a(x)     (---------- + ln(a(x)) b'(x))
          //                                 a(x)
          const pow_a_b = do_pow(a.clone(), b.clone());
          const term1 = do_divide(do_multiply(b.clone(), ap), a.clone());
          const term2 = do_multiply(do_ln(a.clone()), bp);
          results[k] = do_multiply(pow_a_b, do_plus(term1, term2));
        }
      }
      results[len] = do_pow(left[len], right[len]);
      break;
    }
    case OP.NEG: {
      const arg = calculate_deriv(pos, len, vm);
      for (let k = 0; k < len + 1; ++k) results[k] = do_neg(arg[k]);
      break;
    }
    case OP.MUL: {
      const right = calculate_deriv(pos, len, vm);
      const left = calculate_deriv(pos, len, vm);
      for (let k = 0; k < len; ++k) // a*b' + a'*b
        results[k] = do_plus(do_multiply(left[len].clone(), right[k]),
                             do_multiply(left[k], right[len].clone()));
      results[len] = do_multiply(left[len], right[len]);
      break;
    }
    case OP.DIV: {
      const right = calculate_deriv(pos, len, vm);
      const left = calculate_deriv(pos, len, vm);
      for (let k = 0; k < len; ++k) { // (a'*b - b'*a) / (b*b)
        const upper = do_sub(do_multiply(left[k], right[len].clone()),
                             do_multiply(right[k], left[len].clone()));
        results[k] = do_divide(upper, do_sqr(right[len].clone()));
      }
      results[len] = do_divide(left[len], right[len]);
      break;
    }
    case OP.ADD: case OP.SUB: {
      const right = calculate_deriv(pos, len, vm);
      const left = calculate_deriv(pos, len, vm);
      for (let k = 0; k < len + 1; ++k) results[k] = do_add(op, left[k], right[k]);
      break;
    }
    default: {
      const d = ONE_ARG_DER[op];
      // not differentiated: gamma, round, mod, min2, max2, comparisons, logic
      if (d === undefined)
        throw new ExecuteError("`" + op2str(op) + "' is not allowed for variables/functions");
      const arg = calculate_deriv(pos, len, vm);
      const der = d[1](arg[len].clone());
      for (let k = 0; k < len; ++k) results[k] = do_multiply(der.clone(), arg[k]);
      results[len] = d[0](arg[len]);
    }
  }
  for (let k = 0; k < len + 1; ++k) results[k] = simplify_terms(results[k]);
  return results;
}

export function prepare_ast_with_der(vm: VMData, len: number): OpTree[] {
  assert(vm.code.length > 0);
  vm.flip_indices();
  try {
    const pos = { i: vm.code.length };
    const r = calculate_deriv(pos, len, vm);
    assert(pos.i === 0);
    return r;
  } finally { vm.flip_indices(); }
}

/// simplify exportable formula, i.e. mathematical function f(x),
/// without variables other than x
export function simplify_formula(formula: string, num_fmt: string): string {
  const ep = new ExpressionParser(null);
  // if the formula has not-expanded-functions, like Voigt(2,3,4,5), it throws SyntaxError
  try {
    ep.parse_expr(new Lexer(formula), -1, null, null, kAstMode);
    // derivatives are calculated only as a side effect
    const trees = prepare_ast_with_der(ep.vm, 1);
    return trees[trees.length - 1].str({ num_format: num_fmt, vars: ["x"] });
  } catch (e) {
    if (e instanceof SyntaxError_ || e instanceof ExecuteError) return formula;
    throw e;
  }
}

/// debug utility, shows symbolic derivatives of given formula
export function get_derivatives_str(formula: string): string {
  const ep = new ExpressionParser(null);
  const vars: string[] = [];
  ep.parse_expr(new Lexer(formula), -1, null, vars);
  const trees = prepare_ast_with_der(ep.vm, vars.length);
  const fmt = { num_format: "%g", vars };
  let result = "f(" + vars.join(", ") + ") = " + trees[trees.length - 1].str(fmt);
  for (let i = 0; i !== vars.length; ++i)
    result += "\ndf / d " + vars[i] + " = " + trees[i].str(fmt);
  return result;
}

export function add_bytecode_from_tree(tree: OpTree, symbol_map: number[], vm: VMData): void {
  const op = tree.op;
  if (op < 0) {
    const n = -op - 1;
    if (n === symbol_map.length) vm.append_code(OP.X);
    else {
      assert(is_index(n, symbol_map));
      vm.append_code(OP.SYMBOL);
      vm.append_code(symbol_map[n]);
    }
  } else if (op === 0) vm.append_number(tree.val);
  else if (op >= OP_ONE_ARG && op < OP_TWO_ARG) { // one argument
    add_bytecode_from_tree(tree.c1!, symbol_map, vm);
    vm.append_code(op);
  } else if (op >= OP_TWO_ARG) { // two arguments
    add_bytecode_from_tree(tree.c1!, symbol_map, vm);
    add_bytecode_from_tree(tree.c2!, symbol_map, vm);
    vm.append_code(op);
  }
}
