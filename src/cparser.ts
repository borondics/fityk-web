// Command parser. Ported from cparser.h / cparser.cpp
// Original: Copyright 2009 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, SyntaxError_, replace_words } from "./common.ts";
import { Lexer, T, kAll, nop, tok_str, token2str, tokentype2str } from "./lexer.ts";
import type { Token } from "./lexer.ts";
import { ExpressionParser, kAstMode, kDatasetTrMode, kNormalMode } from "./eparser.ts";
import { VMData } from "./vm.ts";
import { SettingsMgr, kEnum, kNotFound, kString } from "./settings.ts";
import { Tplate, kLinear, kPeak, kSigmoid } from "./func.ts";
import type { Component } from "./func.ts";
import { linear_traits, peak_traits, sigmoid_traits } from "./guess.ts";
import { prepare_ast_with_der } from "./ast.ts";
import { create_CompoundFunction, create_CustomFunction, create_SplitFunction } from "./tplate.ts";
import type { Full } from "./logic.ts";

export const Cmd = {
  Debug: 0, Define: 1, Delete: 2, DeleteP: 3, Exec: 4, Fit: 5, Guess: 6, Info: 7, Lua: 8,
  Plot: 9, Print: 10, Quit: 11, Reset: 12, Set: 13, Sleep: 14, Title: 15, Ui: 16, Undef: 17,
  Use: 18, Shell: 19, Load: 20, DatasetTr: 21, NameFunc: 22, NameVar: 23, AssignParam: 24,
  ChangeModel: 25, PointTr: 26, AllPointsTr: 27, ResizeP: 28, Null: 29,
} as const;
export type CommandType = number;

const cmd_names = ["Debug", "Define", "Delete", "Delete", "Exec", "Fit", "Guess", "Info", "Lua",
  "Plot", "Print", "Quit", "Reset", "Set", "Sleep", "Title", "Ui", "Undef", "Use", "Shell",
  "Load", "DatasetTr", "NameFunc", "NameVar", "AssignParam", "ChangeModel", "PointTr",
  "AllPointsTr", "ResizeP", "Null"];
export const commandtype2str = (c: CommandType) => cmd_names[c];

export interface Command {
  type: CommandType;
  args: Token[];
  defined_tp: Tplate | null; // used to parse the "define" command
}

export interface Statement {
  datasets: number[];
  with_args: Token[];
  commands: Command[];
  vdlist: VMData[];
}

// tables used for tab-expansion
export const command_list = ["debug", "define", "delete", "exec", "fit", "guess", "info", "lua",
  "plot", "print", "quit", "reset", "set", "sleep", "title", "ui", "undefine", "use", "with"];

export const info_args = ["version", "compiler", "variables", "types", "functions",
  "dataset_count", "view", "fit_history", "filename", "title", "data",
  "formula", "gnuplot_formula", "simplified_formula", "simplified_gnuplot_formula",
  "models", "state", "history_summary", "peaks", "peaks_err", "set",
  "history", "guess", "fit", "errors", "confidence", "cov", "refs", "prop"];

// "%" and "$" mean that any %functions and $variables are accepted as args
export const debug_args = ["parse", "lex", "expr", "der", "rd", "idx", "df", "%", "$"];

/// true if the token is cmd_base followed by a prefix of cmd_suffix
function is_command(token: Token, cmd_base: string, cmd_suffix: string): boolean {
  const s = tok_str(token);
  if (!s.startsWith(cmd_base)) return false;
  return cmd_suffix.startsWith(s.slice(cmd_base.length));
}

/// reads "(" and then tells if there is another comma-separated argument
class ArgReader {
  private lex: Lexer;
  private flag: number;
  constructor(lex: Lexer) {
    this.lex = lex;
    lex.get_expected_token(T.Open);
    this.flag = lex.get_token_if(T.Close).type === T.Close ? 0 : 1;
  }
  next_arg(): boolean {
    if (this.flag === 0) return false; // no args
    else if (this.flag === 1) { this.flag = 2; return true; } // at the beginning
    else return this.lex.get_expected_token(T.Comma, T.Close).type === T.Comma; // ',' or ')'
  }
}

const is_xysa = (c: string) => c === "X" || c === "Y" || c === "S" || c === "A";

export class Parser {
  private F: Full | null;
  private ep: ExpressionParser;
  st: Statement = { datasets: [], with_args: [], commands: [], vdlist: [] };

  constructor(F: Full | null) { this.F = F; this.ep = new ExpressionParser(F); }

  statement(): Statement { return this.st; }

  private first_ds(): number { return this.st.datasets.length === 0 ? 0 : this.st.datasets[0]; }

  private expr_token(lex: Lexer, type: number, parse: () => void): Token {
    const pos = lex.pchar();
    this.ep.clear_vm();
    parse();
    return { src: lex.input, pos, type, length: lex.pchar() - pos, d: 0 };
  }

  // expression that can be evaluated; the VM code is kept in the token
  private read_expr(lex: Lexer, mode = kNormalMode): Token {
    const t = this.expr_token(lex, T.Expr,
                              () => this.ep.parse_expr(lex, this.first_ds(), null, null, mode));
    t.extra = this.ep.vm.clone();
    return t;
  }

  private read_and_calc_expr(lex: Lexer): Token {
    const t = this.read_expr(lex);
    t.d = this.ep.calculate(0, this.F!.dk.data(this.first_ds()).points());
    return t;
  }

  // '~' is not allowed in defaults, but other expressions are
  private read_var(lex: Lexer): Token {
    const t = this.expr_token(lex, T.EVar,
                              () => this.ep.parse_expr(lex, this.st.datasets[0], null, null, kAstMode));
    t.d = this.st.vdlist.length;
    this.st.vdlist.push(this.ep.vm.clone());
    return t;
  }

  private read_define_arg(lex: Lexer, allowed_names: string[], new_names: string[] | null): Token {
    return this.expr_token(lex, T.Expr, () => this.ep.parse_expr(lex, -1, allowed_names, new_names));
  }

  // [ '[' [Number] ':' [Number] ']' ]
  // appends two tokens (kTokenExpr/kTokenNop) to args
  private parse_real_range(lex: Lexer, args: Token[]): void {
    if (lex.peek_token().type === T.LSquare) {
      lex.get_token(); // discard '['
      const t = lex.peek_token();
      if (t.type === T.Colon) {
        args.push(nop());
        lex.get_token(); // discard ':'
      } else if (t.type === T.RSquare) {
        args.push(nop()); // omitted ':', never mind
      } else {
        args.push(this.read_and_calc_expr(lex));
        lex.get_expected_token(T.Colon); // discard ':'
      }
      if (lex.peek_token().type === T.RSquare) {
        lex.get_token(); // discard ']'
        args.push(nop());
      } else {
        args.push(this.read_and_calc_expr(lex));
        lex.get_expected_token(T.RSquare); // discard ']'
      }
    } else {
      args.push(nop());
      args.push(nop()); // we always append two tokens in this function
    }
  }

  // %funcname | [@n.]('F'|'Z') '[' Number ']'
  // returns:   1 token:  Funcname
  //         or 2/3 tokens: Dataset|Nop, "F"|"Z", [expr]
  private parse_func_id(lex: Lexer, args: Token[], accept_fz: boolean): void {
    let t = lex.get_token();
    if (t.type === T.Funcname) { args.push(t); return; }
    if (t.type === T.Dataset) {
      args.push(t);
      lex.get_expected_token(T.Dot); // discard '.'
      t = lex.get_token();
    } else args.push(nop());
    if (tok_str(t) !== "F" && tok_str(t) !== "Z") lex.throw_syntax_error("expected %function ID");
    args.push(t);
    if (accept_fz && lex.peek_token().type !== T.LSquare) { args.push(nop()); return; }
    lex.get_expected_token(T.LSquare); // discard '['
    args.push(this.read_and_calc_expr(lex));
    lex.get_expected_token(T.RSquare); // discard ']'
  }

  private parse_set_args(lex: Lexer, args: Token[]): void {
    do {
      const key = lex.get_expected_token(T.Lname);
      lex.get_expected_token(T.Assign); // discard '='
      const t = SettingsMgr.get_value_type(tok_str(key));
      // exit_on_warning is unused since v. 1.1.1
      if (t === kNotFound && tok_str(key) !== "exit_on_warning")
        lex.throw_syntax_error("no such option: " + tok_str(key));
      const value = t === kString ? lex.get_expected_token(T.String)
                  : t === kEnum ? lex.get_expected_token(T.Lname)
                  : this.read_and_calc_expr(lex);
      args.push(key, value);
    } while (lex.discard_token_if(T.Comma));
  }

  // FuncType "(" [ArgExpr % ","] ")"
  private parse_component(lex: Lexer, lhs_vars: string[]): Component {
    const name = lex.get_expected_token(T.Cname);
    const p = this.F ? this.F.tplate_mgr.get_tp(tok_str(name)) : null;
    const cargs: VMData[] = [];
    const ar = new ArgReader(lex);
    while (ar.next_arg()) {
      this.read_define_arg(lex, lhs_vars, null);
      cargs.push(this.ep.vm.clone());
    }
    if (p && cargs.length !== p.fargs.length)
      lex.throw_syntax_error("function " + p.name + " should have " + p.fargs.length
                             + " parameters (not " + cargs.length + ")");
    // the C++ keeps a null template here and fails later; fail now instead
    if (!p) lex.throw_syntax_error("undefined function type: " + tok_str(name));
    return { p, cargs };
  }

  /// reads the RHS of a custom function with "where" substitutions applied
  read_define_rhs_with_custom_func(lex: Lexer, tp: Tplate): string {
    const extra_names: string[] = [];
    let rhs = tok_str(this.read_define_arg(lex, tp.fargs, extra_names));
    if (tok_str(lex.peek_token()) === "where") {
      lex.get_token(); // discard "where"
      do {
        const name = tok_str(lex.get_expected_token(T.Lname));
        lex.get_expected_token(T.Assign); // discard '='
        const idx = extra_names.indexOf(name);
        if (idx === -1) lex.throw_syntax_error("unused substitution: " + name);
        extra_names.splice(idx, 1);
        const s = this.read_define_arg(lex, tp.fargs, extra_names);
        rhs = replace_words(rhs, name, "(" + tok_str(s) + ")");
      } while (lex.discard_token_if(T.Comma));
    }
    for (const i of extra_names) if (i !== "x") lex.throw_syntax_error("unknown argument: " + i);
    return rhs;
  }

  parse_define_rhs(lex: Lexer, tp: Tplate): void {
    const t = lex.get_token();
    if (t.type === T.Cname) {
      // CompoundFunction, RHS: Component % "+"
      lex.go_back(t);
      do { tp.components.push(this.parse_component(lex, tp.fargs)); }
      while (lex.discard_token_if(T.Plus));
      tp.create = create_CompoundFunction;
      tp.kind = "compound";
    } else if (tok_str(t) === "x" && lex.discard_token_if(T.LT)) {
      // SplitFunction, RHS: "x" "<" Arg ? Component : Component
      this.read_define_arg(lex, tp.fargs, null);
      const cond: Component = { p: tp, cargs: [this.ep.vm.clone()] }; // p is unused here
      lex.get_expected_token(T.QMark); // discard '?'
      const left = this.parse_component(lex, tp.fargs);
      lex.get_expected_token(T.Colon); // discard ':'
      const right = this.parse_component(lex, tp.fargs);
      tp.components = [cond, left, right];
      tp.create = create_SplitFunction;
      tp.kind = "split";
    } else {
      // CustomFunction
      lex.go_back(t);
      const rhs = this.read_define_rhs_with_custom_func(lex, tp);
      const ep = new ExpressionParser(null);
      ep.parse_expr(new Lexer(rhs), -1, tp.fargs, null, kAstMode);
      tp.op_trees = prepare_ast_with_der(ep.vm, tp.fargs.length + 1);
      tp.create = create_CustomFunction;
      tp.kind = "custom";
    }
  }

  parse_define_args(lex: Lexer): Tplate {
    const tp = new Tplate();
    // FuncType
    tp.name = tok_str(lex.get_expected_token(T.Cname));
    // '(' [(arg_name ['=' default_value]) % ','] ')'
    const arg_reader = new ArgReader(lex);
    const new_vars: string[] = [];
    while (arg_reader.next_arg()) {
      const name = tok_str(lex.get_expected_token(T.Lname));
      if (name === "x") {
        if (lex.peek_token().type === T.Assign) lex.throw_syntax_error("do not use x at left-hand side.");
        continue; // ignore this "x"
      }
      tp.fargs.push(name);
      let default_value = "";
      if (lex.discard_token_if(T.Assign)) {
        const dv = this.read_define_arg(lex, [], new_vars);
        if (lex.peek_token().type === T.LSquare) { // domain after the default value
          this.parse_real_range(lex, []);
          dv.length = lex.pchar() - dv.pos;
        }
        default_value = tok_str(dv);
      } else new_vars.push(name);
      tp.defvals.push(default_value);
    }
    tp.traits = 0;
    if (new_vars.some(v => linear_traits.includes(v))) tp.traits |= kLinear;
    if (new_vars.some(v => peak_traits.includes(v))) tp.traits |= kPeak;
    if (new_vars.some(v => sigmoid_traits.includes(v))) tp.traits |= kSigmoid;
    // '='
    lex.get_expected_token(T.Assign); // discard '='
    let start_rhs = lex.pchar();
    while (/\s/.test(lex.input[start_rhs] ?? "")) ++start_rhs;
    this.parse_define_rhs(lex, tp);
    tp.rhs = lex.input.slice(start_rhs, lex.pchar());
    return tp;
  }

  private parse_delete_args(lex: Lexer, args: Token[]): void {
    do {
      // allow "delete %pd*" or %* or $foo* or $*.
      const t = lex.get_glob_token();
      if (t.type === T.Dataset || t.type === T.Funcname || t.type === T.Varname) args.push(t);
      else if (t.type === T.Lname && tok_str(t) === "file") args.push(lex.get_word_token());
      else lex.throw_syntax_error("unexpected arg after `delete'");
    } while (lex.discard_token_if(T.Comma));
  }

  private parse_fit_args(lex: Lexer, args: Token[]): void {
    const t = lex.get_token();
    if (t.type === T.Lname) {
      const name = tok_str(t);
      if (name === "undo" || name === "redo" || name === "clear_history") args.push(t);
      else if (name === "history") { args.push(t); args.push(this.read_and_calc_expr(lex)); }
      else lex.throw_syntax_error("unexpected name after `fit'");
    } else if (t.type === T.Number || t.type === T.Dataset) { // [n_iter] @n*
      args.push(t);
      while (lex.peek_token().type === T.Dataset) args.push(lex.get_token());
    } else lex.go_back(t); // no args
  }

  // [Funcname '='] Uname ['(' kwarg % ',' ')'] [range]
  private parse_guess_args(lex: Lexer, args: Token[]): void {
    let t = lex.get_expected_token(T.Cname, T.Funcname);
    if (t.type === T.Funcname) {
      args.push(t);
      lex.get_expected_token(T.Assign); // discard '='
      t = lex.get_expected_token(T.Cname);
    } else args.push(nop());
    args.push(t);
    if (lex.peek_token().type === T.Open) {
      lex.get_expected_token(T.Open);
      let t2 = lex.get_token_if(T.Close);
      while (t2.type !== T.Close) {
        args.push(lex.get_expected_token(T.Lname));
        lex.get_expected_token(T.Assign); // discard '='
        args.push(this.read_var(lex));
        t2 = lex.get_expected_token(T.Comma, T.Close);
      }
    }
    this.parse_real_range(lex, args);
  }

  private parse_redir(lex: Lexer, args: Token[]): void {
    if (lex.peek_token().type === T.GT || lex.peek_token().type === T.Append) {
      args.push(lex.get_token());
      const f = lex.get_word_token();
      if (f.type === T.Nop) lex.throw_syntax_error("expected filename");
      args.push(f);
    }
  }

  parse_info_args(lex: Lexer, args: Token[]): void {
    if (lex.peek_token().type === T.Nop) return; // no args
    this.parse_one_info_arg(lex, args);
    while (lex.discard_token_if(T.Comma)) this.parse_one_info_arg(lex, args);
    this.parse_redir(lex, args);
  }

  private parse_one_info_arg(lex: Lexer, args: Token[]): void {
    const token = lex.get_glob_token();
    const datasets_and_sep = () => {
      while (lex.peek_token().type === T.Dataset) args.push(lex.get_token());
      args.push(nop()); // separator
    };
    if (token.type === T.Lname) {
      const word = tok_str(token);
      if (!info_args.includes(word)) lex.throw_syntax_error("Unknown info argument: " + word);
      args.push(token);
      if (word === "set") args.push(lex.peek_token().type === T.Lname ? lex.get_token() : nop());
      else if (word === "history" || word === "guess") this.parse_real_range(lex, args);
      else if (word === "fit" || word === "errors" || word === "cov") datasets_and_sep();
      else if (word === "confidence") {
        if (lex.peek_token().type === T.Nop) lex.throw_syntax_error("specify level, e.g. confidence 95");
        args.push(lex.get_expected_token(T.Number));
        datasets_and_sep();
      } else if (word === "refs") args.push(lex.get_expected_token(T.Varname));
      else if (word === "prop") args.push(lex.get_expected_token(T.Funcname));
    } else if (token.type === T.Cname || token.type === T.Funcname || token.type === T.Varname) {
      args.push(token);
    } else if ((token.type === T.Uletter && (tok_str(token) === "F" || tok_str(token) === "Z"))
               || token.type === T.Dataset) {
      // handle [@n.]F/Z['['expr']']
      args.push(token);
      if (token.type === T.Dataset) {
        lex.get_expected_token(T.Dot); // discard '.'
        args.push(lex.get_expected_token("F", "Z"));
      }
      if (lex.peek_token().type === T.LSquare) {
        lex.get_token(); // discard '['
        args.push(this.read_and_calc_expr(lex));
        lex.get_expected_token(T.RSquare); // discard ']'
      }
    } else lex.throw_syntax_error("Unknown info argument: " + tok_str(token));
  }

  parse_print_args(lex: Lexer, args: Token[]): void {
    // the first arg means:
    //  ':'   -> "all ":"
    //  expr  -> "if" expr ":"
    //  nop   -> execute once
    let once = true;
    if (tok_str(lex.peek_token()) === "all") {
      lex.get_token(); // discard "all"
      args.push(lex.get_expected_token(T.Colon)); // mark "all"
      once = false;
    } else if (tok_str(lex.peek_token()) === "if") {
      lex.get_token(); // discard "if"
      args.push(this.read_expr(lex));
      lex.get_expected_token(T.Colon); // discard ':'
      once = false;
    } else args.push(nop());
    do {
      const p = lex.peek_token();
      if (p.type === T.String) args.push(lex.get_token());
      else if (tok_str(p) === "filename" || tok_str(p) === "title") args.push(lex.get_token());
      else args.push(once ? this.read_and_calc_expr(lex) : this.read_expr(lex));
    } while (lex.discard_token_if(T.Comma));
    this.parse_redir(lex, args);
  }

  private parse_xysa_args(lex: Lexer, args: Token[]): CommandType {
    const t = lex.get_expected_token(T.Assign, T.LSquare);
    const next_letter = () => {
      const a = lex.get_expected_token(T.Uletter);
      if (!is_xysa(tok_str(a))) lex.throw_syntax_error("unexpected letter");
      args.push(a);
    };
    if (t.type === T.Assign) { // X =
      for (;;) {
        args.push(this.read_expr(lex));
        if (!lex.discard_token_if(T.Comma)) break;
        next_letter();
        lex.get_expected_token(T.Assign); // discard '='
      }
      return Cmd.AllPointsTr;
    }
    for (;;) { // X [expr] =
      args.push(this.read_and_calc_expr(lex));
      lex.get_expected_token(T.RSquare); // discard ']'
      lex.get_expected_token(T.Assign);  // discard '='
      args.push(this.read_and_calc_expr(lex));
      if (!lex.discard_token_if(T.Comma)) break;
      next_letter();
      lex.get_expected_token(T.LSquare); // discard '['
    }
    return Cmd.PointTr;
  }

  private parse_assign_var(lex: Lexer, args: Token[]): void {
    if (tok_str(lex.peek_token()) === "copy") {
      args.push(lex.get_token()); // "copy"
      lex.get_expected_token(T.Open); // discard '('
      if (lex.peek_token().type === T.Varname) args.push(lex.get_token()); // $orig
      else {
        this.parse_func_id(lex, args, false);
        lex.get_expected_token(T.Dot); // discard '.'
        args.push(lex.get_expected_token(T.Lname));
      }
      lex.get_expected_token(T.Close); // discard ')'
    } else args.push(this.read_var(lex));
  }

  private parse_assign_func(lex: Lexer, args: Token[]): void {
    const f = lex.get_expected_token(T.Cname, "copy");
    if (f.type === T.Cname) {
      // Uname '(' ([Lname '='] v_expr) % ',' ')'
      args.push(f);
      let has_kwarg = false;
      const arg_reader = new ArgReader(lex);
      while (arg_reader.next_arg()) {
        const t = lex.get_token();
        if (lex.discard_token_if(T.Assign)) {
          if (t.type !== T.Lname) lex.throw_syntax_error("wrong token before '='");
          args.push(t);
          has_kwarg = true;
        } else {
          if (has_kwarg) lex.throw_syntax_error("non-keyword arg after keyword arg");
          args.push(nop());
          lex.go_back(t);
        }
        args.push(this.read_var(lex));
      }
    } else {
      // "copy" '(' func_id ')'
      args.push(f); // "copy"
      lex.get_expected_token(T.Open); // discard '('
      this.parse_func_id(lex, args, false);
      lex.get_expected_token(T.Close); // discard ')'
    }
  }

  private parse_fz(lex: Lexer, cmd: Command): void {
    const t = lex.get_token();
    if (t.type === T.Assign || t.type === T.AddAssign) {
      // F=..., F+=...
      // ('='|'+=') (0 | %f | Type(...) | copy(%f) | F | copy(F)) % '+'
      cmd.type = Cmd.ChangeModel;
      cmd.args.push(t);
      for (;;) {
        const p = lex.peek_token();
        if (p.type === T.Cname) this.parse_assign_func(lex, cmd.args); // Type(...)
        else if (tok_str(p) === "0") cmd.args.push(lex.get_token());   // 0
        else if (tok_str(p) === "copy") {
          cmd.args.push(lex.get_token()); // "copy"
          lex.get_expected_token(T.Open); // discard '('
          this.parse_func_id(lex, cmd.args, true);
          lex.get_expected_token(T.Close); // discard ')'
        } else this.parse_func_id(lex, cmd.args, true);
        if (lex.peek_token().type === T.Plus) cmd.args.push(lex.get_token()); // '+'
        else break;
      }
    } else if (t.type === T.Dot) { // F.param= ...
      lex.throw_syntax_error("Illegal syntax, did you mean F[*].par= ?");
    } else if (t.type === T.LSquare) { // F[Number]...
      const tok_idx = lex.peek_token().type === T.Mult ? lex.get_token() // F[*]
                                                       : this.read_and_calc_expr(lex); // F[expr]
      cmd.args.push(tok_idx);
      lex.get_expected_token(T.RSquare); // discard ']'
      const k = lex.get_expected_token(T.Assign, T.Dot);
      if (k.type === T.Assign) { // F[Number]=...
        if (tok_idx.type === T.Mult) lex.throw_syntax_error("Illegal syntax F[*]=...");
        cmd.type = Cmd.ChangeModel;
        if (lex.peek_token().type === T.Funcname) cmd.args.push(lex.get_token()); // ...=%func
        else this.parse_assign_func(lex, cmd.args);                               // ...=Func(...)
      } else { // F[Number].param=...
        cmd.type = Cmd.AssignParam;
        cmd.args.push(lex.get_expected_token(T.Lname));
        lex.get_expected_token(T.Assign); // discard '='
        cmd.args.push(this.read_var(lex));
      }
    } else lex.throw_syntax_error("unexpected token after F/Z");
  }

  private add_to_datasets(n: number): void {
    if (n === kAll) for (let j = 0; j !== this.F!.dk.count(); ++j) this.st.datasets.push(j);
    else this.st.datasets.push(n);
  }

  // Parses statement. Throws SyntaxError. Returns false if no tokens are left.
  parse_statement(lex: Lexer): boolean {
    const st = this.st = { datasets: [], with_args: [], commands: [], vdlist: [] } as Statement;
    const new_cmd = (): Command => {
      const c = { type: Cmd.Null, args: [], defined_tp: null };
      st.commands.push(c);
      return c;
    };
    const first = { ...lex.peek_token() };
    if (first.type === T.Nop) return false;
    if (first.type === T.Dataset) {
      lex.get_token();
      let t = lex.get_token();
      if (t.type === T.Dataset || t.type === T.Colon) {
        this.add_to_datasets(first.d);
        while (t.type === T.Dataset) {
          this.add_to_datasets(t.d);
          t = lex.get_expected_token(T.Dataset, T.Colon);
        }
      } else lex.go_back(first);
    }
    if (st.datasets.length === 0) st.datasets.push(this.F!.dk.default_idx);
    if (lex.peek_token().type === T.Lname && is_command(lex.peek_token(), "w", "ith")) {
      lex.get_token(); // discard "with"
      this.parse_set_args(lex, st.with_args);
    }
    this.parse_command(lex, new_cmd());
    // the check for Nop below is to allows ';' at the end of line
    while (lex.discard_token_if(T.Semicolon) && lex.peek_token().type !== T.Nop)
      this.parse_command(lex, new_cmd());
    if (lex.peek_token().type !== T.Nop)
      lex.throw_syntax_error("unexpected token: `" + tokentype2str(lex.peek_token().type) + "'");
    return true;
  }

  private parse_command(lex: Lexer, cmd: Command): void {
    cmd.type = Cmd.Null; // initial value, will be changed
    const token = lex.get_token();
    const next = () => lex.peek_token().type;
    const ts = tok_str(token);
    if (token.type === T.Lname) {
      if (is_command(token, "deb", "ug")) {
        cmd.type = Cmd.Debug;
        cmd.args.push(lex.get_token());
        cmd.args.push(lex.get_rest_of_line());
      } else if (is_command(token, "def", "ine")) {
        cmd.type = Cmd.Define;
        cmd.defined_tp = this.parse_define_args(lex);
      } else if (is_command(token, "del", "ete")) {
        if (next() === T.Open) {
          cmd.type = Cmd.DeleteP;
          lex.get_expected_token(T.Open); // discard '('
          cmd.args.push(this.read_expr(lex));
          lex.get_expected_token(T.Close); // discard ')'
        } else {
          cmd.type = Cmd.Delete;
          this.parse_delete_args(lex, cmd.args);
        }
      } else if (is_command(token, "e", "xecute")) {
        cmd.type = Cmd.Exec;
        if (lex.discard_token_if(T.Bang)) cmd.args.push(lex.get_rest_of_line());
        else if (next() === T.Assign) {
          cmd.args.push(lex.get_token());
          cmd.args.push(lex.get_rest_of_line());
        } else cmd.args.push(lex.get_word_token());
      } else if (is_command(token, "f", "it")) {
        cmd.type = Cmd.Fit;
        this.parse_fit_args(lex, cmd.args);
      } else if (is_command(token, "g", "uess")) {
        cmd.type = Cmd.Guess;
        this.parse_guess_args(lex, cmd.args);
      } else if (is_command(token, "i", "nfo")) {
        cmd.type = Cmd.Info;
        this.parse_info_args(lex, cmd.args);
      } else if (is_command(token, "l", "ua")) {
        cmd.type = Cmd.Lua;
        cmd.args.push(lex.get_rest_of_line());
      } else if (is_command(token, "pl", "ot")) {
        cmd.type = Cmd.Plot;
        this.parse_real_range(lex, cmd.args);
        this.parse_real_range(lex, cmd.args);
        while (next() === T.Dataset) cmd.args.push(lex.get_token());
        this.parse_redir(lex, cmd.args);
      } else if (is_command(token, "p", "rint")) {
        cmd.type = Cmd.Print;
        this.parse_print_args(lex, cmd.args);
      } else if (is_command(token, "quit", "")) {
        cmd.type = Cmd.Quit;
      } else if (is_command(token, "s", "et")
                 && !(token.length === 1 && (next() === T.Assign || next() === T.LSquare))) {
        // "s" starts either kCmdSet or kCmdAllPointsTr("s=...") or kCmdPointTr("s[...]=...")
        cmd.type = Cmd.Set;
        this.parse_set_args(lex, cmd.args);
      } else if (is_command(token, "ui", "")) {
        cmd.type = Cmd.Ui;
        const key = lex.get_expected_token(T.Lname);
        lex.get_expected_token(T.Assign); // discard '='
        cmd.args.push(key, lex.get_rest_of_cmd());
      } else if (is_command(token, "undef", "ine")) {
        cmd.type = Cmd.Undef;
        do { cmd.args.push(lex.get_expected_token(T.Cname)); } while (lex.discard_token_if(T.Comma));
      } else if (is_command(token, "reset", "")) {
        cmd.type = Cmd.Reset;
      } else if (is_command(token, "sleep", "")) {
        cmd.type = Cmd.Sleep;
        cmd.args.push(this.read_and_calc_expr(lex));
      } else if (is_command(token, "title", "")) {
        // [@n:] "title" '='
        cmd.type = Cmd.Title;
        lex.get_expected_token(T.Assign); // discard '='
        cmd.args.push(lex.get_word_token());
      } else if (is_command(token, "use", "")) {
        cmd.type = Cmd.Use;
        cmd.args.push(lex.get_expected_token(T.Dataset));
      } else if (token.length === 1 && "xysa".includes(ts)) {
        cmd.args.push(token);
        cmd.type = this.parse_xysa_args(lex, cmd.args);
      }
    } else if (token.type === T.Uletter) {
      if (ts === "F" || ts === "Z") {
        cmd.args.push(nop()); // dataset
        cmd.args.push(token); // F/Z
        this.parse_fz(lex, cmd);
      } else if (ts === "M") {
        cmd.type = Cmd.ResizeP;
        lex.get_expected_token(T.Assign);
        cmd.args.push(this.read_and_calc_expr(lex));
      } else if (is_xysa(ts)) {
        cmd.args.push(token);
        cmd.type = this.parse_xysa_args(lex, cmd.args);
      } else lex.throw_syntax_error("unknown name: " + ts);
    } else if (token.type === T.Assign) {
      cmd.type = Cmd.Lua;
      cmd.args.push(token);
      cmd.args.push(lex.get_rest_of_line());
    } else if (token.type === T.Bang) {
      cmd.type = Cmd.Shell;
      cmd.args.push(lex.get_rest_of_line());
    } else if (token.type === T.Varname && next() === T.Assign) { // $var=...
      if (ts[1] === "*") lex.throw_syntax_error("$* cannot be assigned");
      cmd.type = Cmd.NameVar;
      cmd.args.push(token);
      lex.get_token(); // discard '='
      this.parse_assign_var(lex, cmd.args);
    } else if (token.type === T.Funcname && next() === T.Assign) { // %func=...
      if (ts[1] === "*") lex.throw_syntax_error("%* cannot be assigned");
      cmd.type = Cmd.NameFunc;
      cmd.args.push(token);
      lex.get_token(); // discard '='
      this.parse_assign_func(lex, cmd.args);
    } else if (token.type === T.Funcname && next() === T.Dot) { // %func.param=...
      cmd.type = Cmd.AssignParam;
      if (ts[1] === "*") {
        cmd.args.push(nop()); // see Runner::command_assign_all()
        cmd.args.push(nop());
      }
      cmd.args.push(token);
      lex.get_token(); // discard '.'
      cmd.args.push(lex.get_expected_token(T.Lname));
      lex.get_expected_token(T.Assign); // discard '='
      cmd.args.push(this.read_var(lex));
    } else if (token.type === T.Dataset && next() === T.Dot) {
      cmd.args.push(token); // dataset
      lex.get_token(); // discard '.'
      const arg = tok_str(lex.peek_token());
      if (arg === "F" || arg === "Z") {
        cmd.args.push(lex.get_token()); // F/Z
        this.parse_fz(lex, cmd);
      } else lex.throw_syntax_error("@n. must be followed by F or Z");
    } else if (token.type === T.Dataset && next() === T.LT) {
      cmd.type = Cmd.Load;
      cmd.args.push(token);
      lex.get_token(); // discard '<'
      cmd.args.push(lex.get_word_token());
      // Normally columns are parsed as a part of filename ('foo.xy:1:2::'),
      // which is weird, so let's handle also separated 'foo.xy' :1:2:3::.
      if (next() === T.Colon) {
        cmd.args.push(lex.get_word_token());
        const cols = Lexer.get_string(cmd.args[cmd.args.length - 1]);
        if (cols.split(":").length - 1 !== 4) lex.throw_syntax_error("4 colons required in column spec");
      }
      while (next() === T.Lname) cmd.args.push(lex.get_token());
    } else if (token.type === T.Dataset && next() === T.Assign) {
      cmd.type = Cmd.DatasetTr;
      cmd.args.push(token);
      lex.get_token(); // discard '='
      cmd.args.push(this.read_expr(lex, kDatasetTrMode));
    }
    if (cmd.type === Cmd.Null) lex.throw_syntax_error("unexpected token at command beginning");
  }

  // Returns true on success.
  check_syntax(str: string): boolean {
    try { this.parse_statement(new Lexer(str)); }
    catch (e) {
      // SyntaxError is also thrown when resolving %functions and $variables fails
      if (e instanceof ExecuteError || e instanceof SyntaxError_) return false;
      throw e;
    }
    return true;
  }

  // for debugging only
  get_statements_repr(): string {
    const st = this.st;
    let r = "datasets: " + st.datasets.join(" ");
    if (st.with_args.length) {
      r += "\nWith:";
      for (const i of st.with_args) r += "\n\t" + token2str(i);
    }
    for (const c of st.commands) {
      r += "\n" + commandtype2str(c.type);
      for (const j of c.args) r += "\n\t" + token2str(j);
    }
    return r;
  }
}
