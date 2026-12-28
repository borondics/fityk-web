// Data expression parser (shunting-yard). Ported from eparser.h / eparser.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, Point, RealRange, assert, iround } from "./common.ts";
import { Lexer, T, kAll, kNew, tok_str } from "./lexer.ts";
import type { Token, TokenType } from "./lexer.ts";
import { ExprCalculator, OP } from "./vm.ts";
import type { Full } from "./logic.ts";

function get_op_priority(op: number): number {
  switch (op) {
    case OP.POW: return 9;
    case OP.NEG: return 8;
    case OP.MUL: case OP.DIV: return 7;
    case OP.ADD: case OP.SUB: return 6;
    case OP.GT: case OP.GE: case OP.LT: case OP.LE: case OP.EQ: case OP.NEQ: return 5;
    case OP.NOT: return 4;
    case OP.AFTER_AND: return 3;
    case OP.AFTER_OR: return 2;
    case OP.TERNARY_MID: case OP.AFTER_TERNARY: return 1;
    default: return 0;
  }
}

// name -> [op, number of args]; functions usable in expressions
const FUNCS: Record<string, number> = {
  sqrt: OP.SQRT, gamma: OP.GAMMA, lgamma: OP.LGAMMA, erfc: OP.ERFC, erf: OP.ERF,
  exp: OP.EXP, log10: OP.LOG10, ln: OP.LN, sinh: OP.SINH, cosh: OP.COSH,
  tanh: OP.TANH, sin: OP.SIN, cos: OP.COS, tan: OP.TAN, atan: OP.ATAN,
  asin: OP.ASIN, acos: OP.ACOS, abs: OP.ABS, round: OP.ROUND, index: OP.XINDEX,
  mod: OP.MOD, min2: OP.MIN2, max2: OP.MAX2, voigt: OP.VOIGT,
  randnormal: OP.RANDNORM, randuniform: OP.RANDU,
};
const DT_FUNCS: Record<string, number> = {
  sum_same_x: OP.DT_SUM_SAME_X, avg_same_x: OP.DT_AVG_SAME_X,
  shirley_bg: OP.DT_SHIRLEY_BG, snip_bg: OP.DT_SNIP_BG,
};
const NARG = new Map<number, [string, number]>([
  ...Object.entries(FUNCS).map(([k, v]) =>
    [v, [k, ["mod", "min2", "max2", "voigt", "randnormal", "randuniform"].includes(k) ? 2 : 1]] as [number, [string, number]]),
  [OP.DT_SUM_SAME_X, ["sum_same_x", 1]], [OP.DT_AVG_SAME_X, ["avg_same_x", 1]],
  [OP.DT_SHIRLEY_BG, ["shirley_bg", 1]], [OP.DT_SNIP_BG, ["snip_bg", 5]],
  [OP.DVOIGT_DX, ["dvoigt_dx", 2]], [OP.DVOIGT_DY, ["dvoigt_dy", 2]],
  [OP.FUNC, ["%function", 1]], [OP.SUM_F, ["F", 1]], [OP.SUM_Z, ["Z", 1]],
  [OP.NUMAREA, ["numarea", 3]], [OP.FINDX, ["findx", 3]], [OP.FIND_EXTR, ["extremum", 2]],
]);
const get_function_narg = (op: number) => NARG.get(op)?.[1] ?? 0;
const is_function = (op: number) => get_function_narg(op) !== 0;
const is_array_var = (op: number) => op >= OP.PX && op <= OP.Pa;

/// aggregate functions (sum, min, avg, etc.)
interface Aggreg {
  nparams?: number;
  add_param?(p: number): void;
  put(x: number, n: number): void; // x - expression value, n - index of the point
  value(): number;
}

function make_aggreg(word: string, points: Point[]): Aggreg | null {
  let counter = 0, v = 0, aux = 0;
  const val = () => v;
  switch (word) {
    case "sum": return { put(x) { v += x; }, value: val };
    case "count": return { put(x) { if (Math.abs(x) >= 0.5) v += 1; }, value: val };
    case "min": return { put(x) { if (++counter === 1 || x < v) v = x; }, value: val };
    case "max": return { put(x) { if (++counter === 1 || x > v) v = x; }, value: val };
    case "argmin": return { put(x, n) { if (++counter === 1 || x < aux) { aux = x; v = points[n].x; } }, value: val };
    case "argmax": return { put(x, n) { if (++counter === 1 || x > aux) { aux = x; v = points[n].x; } }, value: val };
    case "darea": return {
      put(x, n) {
        const M = points.length;
        v += x * (points[Math.min(n + 1, M - 1)].x - points[Math.max(n - 1, 0)].x) / 2;
      }, value: val };
    case "avg": return { put(x) { v += (x - v) / ++counter; }, value: val };
    case "stddev": return {
      // see: http://en.wikipedia.org/wiki/Algorithms_for_calculating_variance
      put(x) { const delta = x - aux; aux += delta / ++counter; v += delta * (x - aux); },
      value: () => Math.sqrt(v / (counter - 1)) };
    case "centile": {
      const values: number[] = [];
      return {
        nparams: 1,
        add_param(p) { aux = p; },
        put(x) { values.push(x); },
        value() {
          if (values.length === 0) return 0;
          let n = iround(aux / 100 * values.length);
          n = Math.min(Math.max(n, 0), values.length - 1);
          return values.sort((a, b) => a - b)[n];
        } };
    }
    default: return null;
  }
}

const kOperator = 0, kValue = 1, kIndex = 2;
export const kNormalMode = 0, kAstMode = 1, kDatasetTrMode = 2;

export class ExpressionParser extends ExprCalculator {
  declare F: Full | null;
  private opstack: number[] = [];
  // expected type of the next token (basic shunting-yard would accept "1 2")
  private expected = kValue;
  // set to true when the next token is not part of the expression
  private finished = false;

  // if F is null, $variables, %functions, etc. are not handled
  constructor(F: Full | null) { super(F); }

  clear_vm(): void { this.vm.clear_data(); }

  private pop_onto_que(): void { this.vm.append_code(this.opstack.pop()!); }

  private put_number(value: number): void {
    if (this.expected === kOperator) { this.finished = true; return; }
    this.vm.append_number(value);
    this.expected = kOperator;
  }

  private put_unary_op(op: number): void {
    if (this.expected === kOperator) { this.finished = true; return; }
    this.opstack.push(op);
    this.expected = kValue;
  }

  private put_binary_op(op: number): void {
    if (this.expected !== kOperator) { this.finished = true; return; }
    const pri = get_op_priority(op);
    const s = this.opstack;
    while (s.length && get_op_priority(s[s.length - 1]) >= pri) this.pop_onto_que();
    s.push(op);
    this.expected = kValue;
  }

  private put_function(op: number): void {
    this.opstack.push(0); // argument counter
    this.opstack.push(op);
    this.expected = kValue;
  }

  private put_ag_function(lex: Lexer, ds: number, ag: Aggreg): void {
    lex.get_expected_token(T.Open); // discard '('
    const ep = new ExpressionParser(this.F);
    const points = this.F!.dk.data(ds).points();
    for (let i = 0; i < (ag.nparams ?? 0); ++i) {
      ep.parse_expr(lex, ds);
      lex.get_expected_token(T.Comma);
      ag.add_param!(ep.calculate(0, points));
      ep.clear_vm();
    }
    ep.parse_expr(lex, ds);
    const t = lex.get_expected_token(T.Close, "if");
    if (t.type === T.Close) {
      for (let n = 0; n !== points.length; ++n) ag.put(ep.calculate(n, points), n);
    } else { // "if"
      const cond_p = new ExpressionParser(this.F);
      cond_p.parse_expr(lex, ds);
      lex.get_expected_token(T.Close); // discard ')'
      for (let n = 0; n !== points.length; ++n)
        if (Math.abs(cond_p.calculate(n, points)) >= 0.5) ag.put(ep.calculate(n, points), n);
    }
    this.put_number(ag.value());
  }

  private get_value_from(lex: Lexer, ds: number, trailer: TokenType): number {
    const ep = new ExpressionParser(this.F);
    ep.parse_expr(lex, ds);
    lex.get_expected_token(trailer); // discard '}' or another token
    return ep.calculate(0, this.F ? this.F.dk.data(ds).points() : []);
  }

  private put_array_var(has_index: boolean, op: number): void {
    if (has_index) {
      this.opstack.push(op);
      this.expected = kIndex;
    } else {
      this.vm.append_code(OP.Pn);
      this.vm.append_code(op);
      this.expected = kOperator;
    }
  }

  private put_variable_sth(lex: Lexer, name: string, ast_mode: boolean): void {
    const F = this.F;
    if (F === null) lex.throw_syntax_error("$variables can not be used here");
    const v = F.mgr.find_variable(name);
    if (lex.peek_token().type === T.Dot) {
      lex.get_token(); // discard '.'
      lex.get_expected_token("error"); // discard "error"
      const e = F.fit_manager.get_standard_error(v);
      if (e === -1)
        lex.throw_syntax_error("unknown error of $" + v.name + "; it is not simple variable");
      this.put_number(e);
    } else if (ast_mode) {
      this.vm.append_code(OP.SYMBOL);
      this.vm.append_code(F.mgr.find_variable_nr(name));
      this.expected = kOperator;
    } else this.put_number(v.value);
  }

  private put_method(lex: Lexer, word: string, what: string): void {
    if (word === "numarea") this.put_function(OP.NUMAREA);
    else if (word === "findx") this.put_function(OP.FINDX);
    else if (word === "extremum") this.put_function(OP.FIND_EXTR);
    else lex.throw_syntax_error(what);
  }

  private put_func_sth(lex: Lexer, name: string, ast_mode: boolean): void {
    const F = this.F;
    if (F === null) lex.throw_syntax_error("%functions can not be used here");
    const func_nr = () => {
      const n = F.mgr.find_function_nr(name);
      if (n === -1) throw new ExecuteError("undefined function: %" + name);
      return n;
    };
    if (lex.peek_token().type === T.Open) {
      this.opstack.push(func_nr()); // we will put n into code when handling ')'
      this.put_function(OP.FUNC);
    } else if (lex.peek_token().type === T.Dot) {
      lex.get_token(); // discard '.'
      const arg = lex.get_expected_token(T.Lname, T.Cname);
      const word = tok_str(arg);
      if (arg.type === T.Cname) {
        this.put_number(F.mgr.find_function(name).get_param_value(word));
      } else if (lex.peek_token().type === T.Open) { // method of %function
        this.opstack.push(func_nr());
        this.opstack.push(OP.FUNC);
        this.put_method(lex, word, "unknown method: " + word);
      } else { // property of %function (= $variable)
        const f = F.mgr.find_function(name);
        this.put_variable_sth(lex, f.used_vars.get_name(f.get_param_nr(word)), ast_mode);
      }
    } else lex.throw_syntax_error("expected '.' or '(' after %function");
  }

  private put_fz_sth(lex: Lexer, fz: string, ds: number, ast_mode: boolean): void {
    const F = this.F;
    if (F === null || ds < 0) lex.throw_syntax_error("F/Z can not be used here");
    const sum_op = fz === "F" ? OP.SUM_F : OP.SUM_Z;
    if (lex.peek_token().type === T.LSquare) {
      lex.get_token(); // discard '['
      const ep = new ExpressionParser(F);
      ep.parse_expr(lex, ds);
      lex.get_expected_token(T.RSquare); // discard ']'
      const idx = iround(ep.calculate());
      this.put_func_sth(lex, F.dk.get_model(ds).get_func_name(fz, idx), ast_mode);
    } else if (lex.peek_token().type === T.Open) {
      this.opstack.push(ds); // we will put ds into code when handling ')'
      this.put_function(sum_op);
    } else if (lex.peek_token().type === T.Dot) {
      lex.get_token(); // discard '.'
      const word = tok_str(lex.get_expected_token(T.Lname));
      if (lex.peek_token().type !== T.Open)
        lex.throw_syntax_error("F/Z has no .properties, only .methods()");
      this.opstack.push(ds);
      this.opstack.push(sum_op);
      this.put_method(lex, word, "unknown method of F/Z");
    } else lex.throw_syntax_error("unexpected token after F/Z");
  }

  private put_name(lex: Lexer, word: string, custom_vars: string[] | null,
                   new_vars: string[] | null, ast_mode: boolean): void {
    if (word === "pi") return this.put_number(Math.PI);
    if (word === "true") return this.put_number(1);
    if (word === "false") return this.put_number(0);

    if (ast_mode && word === "x") {
      this.vm.append_code(OP.X);
      this.expected = kOperator;
      return;
    }
    if (custom_vars !== null) {
      const idx = custom_vars.indexOf(word);
      if (idx !== -1) {
        this.vm.append_code(OP.SYMBOL);
        this.vm.append_code(idx);
        this.expected = kOperator;
        return;
      }
    }
    if (new_vars !== null) {
      let idx = new_vars.indexOf(word);
      if (idx === -1) { idx = new_vars.length; new_vars.push(word); }
      this.vm.append_code(OP.SYMBOL);
      // new_vars is to be appended to custom_vars later
      this.vm.append_code((custom_vars !== null ? custom_vars.length : 0) + idx);
      this.expected = kOperator;
      return;
    }
    if (custom_vars === null && new_vars === null && !ast_mode) { // data points
      const has_index = lex.peek_token().type === T.LSquare;
      switch (word) {
        case "x": return this.put_array_var(has_index, OP.Px);
        case "y": return this.put_array_var(has_index, OP.Py);
        case "s": return this.put_array_var(has_index, OP.Ps);
        case "a": return this.put_array_var(has_index, OP.Pa);
        case "n":
          this.vm.append_code(OP.Pn);
          this.expected = kOperator;
          return;
      }
    }
    lex.throw_syntax_error("unknown name: " + word);
  }

  parse_domain(lex: Lexer, ds: number): RealRange {
    const range = new RealRange(); // default lo/hi values correspond to [:]
    lex.get_token(); // discard '['
    if (lex.peek_token().type === T.Colon) lex.get_token(); // discard ':'
    else if (lex.peek_token().type === T.RSquare) { /* omitted ':', never mind */ }
    else range.lo = this.get_value_from(lex, ds, T.Colon); // discards ':'
    if (lex.peek_token().type === T.RSquare) lex.get_token(); // discard ']'
    else range.hi = this.get_value_from(lex, ds, T.RSquare); // discards ']'
    return range;
  }

  private put_tilde_var(lex: Lexer, ds: number): void {
    if (this.expected === kOperator) lex.throw_syntax_error("unexpected `~'");
    this.vm.append_code(OP.TILDE);
    const token = lex.get_token();
    let val = 0;
    if (token.type === T.Number) val = token.d;
    else if (token.type === T.Minus) {
      const num = lex.get_token();
      if (num.type !== T.Number) lex.throw_syntax_error("expecting number after ~-");
      // let's make ~-NUM^NUM illegal to make parsing precedence clear
      if (lex.peek_token().type === T.Power)
        lex.throw_syntax_error("use ~{-NUM}^NUM instead of  ~-NUM^NUM");
      val = -num.d;
    } else if (token.type === T.LCurly) val = this.get_value_from(lex, ds, T.RCurly);
    else lex.throw_syntax_error("unexpected token after `~'");
    this.put_number(val);
    if (lex.peek_token().type === T.LSquare) {
      const range = this.parse_domain(lex, ds);
      this.vm.append_number(range.lo);
      this.vm.append_number(range.hi);
    } else this.vm.append_code(OP.TILDE); // artificial mark that there is no domain
    assert(this.expected === kOperator);
  }

  private pop_until_bracket(): void {
    const s = this.opstack;
    while (s.length) {
      const op = s[s.length - 1];
      if (op === OP.OPEN_ROUND || op === OP.OPEN_SQUARE || op === OP.TERNARY_MID) break;
      s.pop();
      this.vm.append_code(op);
    }
  }

  // does not throw; returns true if all string is parsed
  parse_full(lex: Lexer, default_ds: number, custom_vars: string[] | null = null): boolean {
    try { this.parse_expr(lex, default_ds, custom_vars); } catch { return false; }
    return lex.peek_token().type === T.Nop;
  }

  // implementation of the shunting-yard algorithm
  parse_expr(lex: Lexer, default_ds: number, custom_vars: string[] | null = null,
             new_vars: string[] | null = null, mode = kNormalMode): void {
    const s: number[] = this.opstack = [];
    const vm = this.vm;
    const F = this.F;
    const top = () => s[s.length - 1];
    this.finished = false;
    this.expected = kValue;
    if (F !== null && default_ds >= F.dk.count()) lex.throw_syntax_error("wrong dataset index");
    while (!this.finished) {
      const token = lex.get_token();
      switch (token.type) {
        case T.Number: this.put_number(token.d); break;
        case T.Lname: {
          const word = tok_str(token);
          // "not", "and", "or" can be followed by '(' or not.
          if (word === "not") this.put_unary_op(OP.NOT);
          else if (word === "and") { this.put_binary_op(OP.AFTER_AND); vm.append_code(OP.AND); }
          else if (word === "or") { this.put_binary_op(OP.AFTER_OR); vm.append_code(OP.OR); }
          else if (word === "if") {
            this.pop_until_bracket();
            if (this.expected === kOperator && s.length === 0) this.finished = true;
            else lex.throw_syntax_error("unexpected `if'");
          } else if (lex.peek_token().type === T.Open) {
            if (this.expected === kOperator) { this.finished = true; break; }
            if (Object.hasOwn(FUNCS, word)) this.put_function(FUNCS[word]);
            else if (mode === kDatasetTrMode && Object.hasOwn(DT_FUNCS, word))
              this.put_function(DT_FUNCS[word]);
            else {
              if (F === null && make_aggreg(word, []) !== null)
                lex.throw_syntax_error(word + ": unknown @dataset");
              const ag = F === null ? null : make_aggreg(word, F.dk.data(default_ds).points());
              if (ag === null) lex.throw_syntax_error("unknown function: " + word);
              this.put_ag_function(lex, default_ds, ag);
            }
          } else {
            if (this.expected === kOperator) { this.finished = true; break; }
            this.put_name(lex, word, custom_vars, new_vars, mode === kAstMode);
          }
          break;
        }
        case T.Uletter: {
          if (this.expected === kOperator) { this.finished = true; break; }
          const has_index = lex.peek_token().type === T.LSquare;
          const c = tok_str(token);
          if (c === "X") this.put_array_var(has_index, OP.PX);
          else if (c === "Y") this.put_array_var(has_index, OP.PY);
          else if (c === "S") this.put_array_var(has_index, OP.PS);
          else if (c === "A") this.put_array_var(has_index, OP.PA);
          else if (c === "M") { vm.append_code(OP.PM); this.expected = kOperator; }
          else if (c === "F" || c === "Z") this.put_fz_sth(lex, c, default_ds, mode === kAstMode);
          else lex.throw_syntax_error("unknown name: " + c);
          break;
        }
        case T.Dataset: {
          if (this.expected === kOperator) { this.finished = true; break; }
          if (lex.peek_token().type === T.Dot) {
            lex.get_token(); // discard '.'
            const t = tok_str(lex.get_expected_token(T.Uletter));
            if (t === "F" || t === "Z") this.put_fz_sth(lex, t, token.d, mode === kAstMode);
            else lex.throw_syntax_error("unknown name: " + tok_str(token));
          } else {
            if (mode !== kDatasetTrMode) lex.get_expected_token(T.Dot);
            const n = token.d;
            if (n === kAll || n === kNew) lex.throw_syntax_error("@*/@+ not allowed at RHS");
            vm.append_code(OP.DATASET);
            vm.append_code(n);
            this.expected = kOperator;
          }
          break;
        }
        case T.Open:
          if (this.expected === kOperator) { this.finished = true; break; }
          s.push(OP.OPEN_ROUND);
          this.expected = kValue;
          break;
        case T.LSquare:
          if (this.expected !== kIndex) { this.finished = true; break; }
          s.push(OP.OPEN_SQUARE);
          this.expected = kValue;
          break;
        case T.Close:
          this.pop_until_bracket();
          if (s.length === 0) { this.finished = true; break; }
          else if (top() === OP.OPEN_SQUARE) lex.throw_syntax_error("mismatching '[' and ')'");
          else if (top() === OP.TERNARY_MID) lex.throw_syntax_error("mismatching '?' and ')'");
          s.pop(); // OP_OPEN_ROUND
          // check if this is closing bracket of func()
          if (s.length) {
            const t = top();
            if (is_function(t)) {
              this.pop_onto_que();
              const n = s.pop()! + 1;
              const expected_n = get_function_narg(t);
              if (n !== expected_n)
                lex.throw_syntax_error("function " + NARG.get(t)![0] + " expects "
                                       + expected_n + " arguments, not " + n);
              if (t === OP.FUNC || t === OP.SUM_F || t === OP.SUM_Z)
                this.pop_onto_que(); // pop function index
              else if (t === OP.NUMAREA || t === OP.FINDX || t === OP.FIND_EXTR) {
                this.pop_onto_que(); // pop OP_FUNC/OP_SUM_F/Z
                this.pop_onto_que(); // pop function index
              }
            }
          }
          this.expected = kOperator;
          break;
        case T.Comma:
          this.pop_until_bracket();
          if (s.length === 0) { this.finished = true; break; }
          else if (top() === OP.OPEN_SQUARE) lex.throw_syntax_error("unexpected ',' after '['");
          else if (top() === OP.TERNARY_MID) lex.throw_syntax_error("unexpected ',' after '?'");
          else if (s.length < 3 || !is_function(s[s.length - 2]))
            lex.throw_syntax_error("',' outside of function");
          else ++s[s.length - 3]; // don't pop OP_OPEN_ROUND from the stack
          this.expected = kValue;
          break;
        case T.RSquare:
          this.pop_until_bracket();
          if (s.length === 0) { this.finished = true; break; }
          else if (top() === OP.OPEN_ROUND) lex.throw_syntax_error("mismatching '(' and ']'");
          else if (top() === OP.TERNARY_MID) lex.throw_syntax_error("mismatching '?' and ']'");
          s.pop(); // OP_OPEN_SQUARE
          if (s.length === 0 || !is_array_var(top()))
            lex.throw_syntax_error("[index] can be used only after x, y, s, a, X, Y, S or A.");
          this.pop_onto_que();
          this.expected = kOperator;
          break;
        case T.Nop: this.finished = true; break;
        case T.Power: this.put_binary_op(OP.POW); break;
        case T.Mult: this.put_binary_op(OP.MUL); break;
        case T.Div: this.put_binary_op(OP.DIV); break;
        case T.Plus:
          if (this.expected === kOperator) this.put_binary_op(OP.ADD);
          // do nothing for unary +
          break;
        case T.Minus:
          if (this.expected === kOperator) this.put_binary_op(OP.SUB);
          else if (lex.peek_token().type === T.Number) {
            // In '-3', '-3+5', '5*-3', etc. '-3' is parsed as a number. The
            // exception is '-3^5', where '-3' is parsed as OP_NEG and number,
            // because '^' has higher precedence than '-'
            const num = lex.get_token();
            if (lex.peek_token().type !== T.Power) this.put_number(-num.d);
            else { this.put_unary_op(OP.NEG); this.put_number(num.d); }
          } else this.put_unary_op(OP.NEG);
          break;
        case T.GT:
          // '>' followed by string is redirection: "print x, y > 'filename'"
          if (lex.peek_token().type === T.String) this.finished = true;
          else this.put_binary_op(OP.GT);
          break;
        case T.GE: this.put_binary_op(OP.GE); break;
        case T.LT: this.put_binary_op(OP.LT); break;
        case T.LE: this.put_binary_op(OP.LE); break;
        case T.EQ: this.put_binary_op(OP.EQ); break;
        case T.NE: this.put_binary_op(OP.NEQ); break;
        case T.QMark:
          // special case for SplitFunction: ... expr "?" TypeName ":" ...
          if (lex.peek_token().type === T.Cname) { this.finished = true; break; }
          this.put_binary_op(OP.TERNARY_MID);
          vm.append_code(OP.TERNARY);
          break;
        case T.Colon:
          for (;;) {
            if (s.length === 0) { this.finished = true; break; }
            // pop OP_TERNARY_MID from the stack onto the que
            const op = s.pop()!;
            vm.append_code(op);
            if (op === OP.TERNARY_MID) break;
          }
          if (!this.finished) this.put_binary_op(OP.AFTER_TERNARY);
          break;
        case T.Varname: this.put_variable_sth(lex, Lexer.get_string(token), mode === kAstMode); break;
        case T.Funcname: this.put_func_sth(lex, Lexer.get_string(token), mode === kAstMode); break;
        case T.Tilde: this.put_tilde_var(lex, default_ds); break;
        case T.LCurly: this.put_number(this.get_value_from(lex, default_ds, T.RCurly)); break;
        default: // String, Cname, !, >>, +=, -=, .., +-, }, =, ;, .
          this.finished = true;
      }
      if (this.finished && token.type !== T.Nop) lex.go_back(token);
    }
    // the expression should not end with operator
    if (this.expected !== kOperator) lex.throw_syntax_error("unexpected token or end of expression");
    // no more tokens to read
    this.pop_until_bracket(); // there should be no bracket
    if (s.length) lex.throw_syntax_error("mismatching bracket");
  }

  /// adds OP_ASSIGN_? to the code
  push_assign_lhs(t: Token): void {
    const c = tok_str(t)[0].toUpperCase();
    this.vm.append_code(c === "X" ? OP.ASSIGN_X : c === "Y" ? OP.ASSIGN_Y
                        : c === "S" ? OP.ASSIGN_S : OP.ASSIGN_A);
  }
}
