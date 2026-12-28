// Functions to execute commands: info, debug, print. Ported from info.h / info.cpp
// Original: Copyright 2009 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, RealRange, S, SyntaxError_, VERSION, assert, eS, eps, fityk_version_line,
         iround, is_index, is_neq, match_glob, replace_words } from "./common.ts";
import { Lexer, T, tok_str, token2str } from "./lexer.ts";
import type { Token } from "./lexer.ts";
import { Cmd, Parser, debug_args, info_args } from "./cparser.ts";
import type { CommandType } from "./cparser.ts";
import { ExpressionParser, kAstMode, kDatasetTrMode, kNormalMode } from "./eparser.ts";
import { TplateMgr } from "./tplate.ts";
import { SettingsMgr } from "./settings.ts";
import { ModelManager } from "./mgr.ts";
import { Guess, linear_traits, peak_traits, sigmoid_traits } from "./guess.ts";
import { get_derivatives_str } from "./ast.ts";
import { vm2str } from "./vm.ts";
import { UserInterface } from "./ui.ts";
import { args2range, token_to_data } from "./runner.ts";
import type { Data } from "./data.ts";
import type { Variable } from "./var.ts";
import type { Full } from "./logic.ts";

/// get standard formula and make it parsable by the gnuplot program
export function gnuplotize_formula(formula: string): string {
  formula = formula.split("^").join("**");
  formula = replace_words(formula, "ln", "log");
  // avoid integer division (1/2 == 0)
  return formula.replace(/(\/ *\d+)(?![\d.])/g, "$1.");
}

export function models_as_script(F: Full, commented_defines: boolean): string {
  let r = "# ------------  (un)defines  ------------";
  const default_tpm = new TplateMgr();
  default_tpm.add_builtin_types(new Parser(F));
  for (const i of default_tpm.tpvec) {
    const t = F.tplate_mgr.get_tp(i.name);
    if (t === null || t.as_formula() !== i.as_formula()) r += "\nundefine " + i.name;
  }
  for (const i of F.tplate_mgr.tpvec) {
    const formula = i.as_formula();
    const t = default_tpm.get_tp(i.name);
    if (t === null || t.as_formula() !== formula) r += "\ndefine " + formula;
    else if (commented_defines) r += "\n# define " + formula;
  }
  r += "\n\n# ------------  variables and functions  ------------";
  // The script must not trigger ModelManager::remove_unreferred()
  // or ModelManager::auto_remove_functions() until all references are reproduced.
  for (const v of F.mgr.variables) r += "\n$" + v.name + " = " + v.get_formula(F.mgr.parameters);
  r += "\n";
  for (const f of F.mgr.functions) r += "\n" + f.get_basic_assignment();
  r += "\n\n# ------------  models  ------------";
  for (let i = 0; i !== F.dk.count(); ++i) {
    const model = F.dk.get_model(i);
    if (model.ff.names.length) r += "\n@" + i + ": F = %" + model.ff.names.join(" + %");
    if (model.zz.names.length) r += "\n@" + i + ": Z = %" + model.zz.names.join(" + %");
  }
  return r;
}

export function build_info(): string {
  return "Fityk " + VERSION + ", rewritten in TypeScript; runs in the browser without native libraries";
}

function get_variable_info(F: Full, v: Variable): string {
  let s = "$" + v.name + " = " + v.get_formula(F.mgr.parameters)
    + " = " + F.settings_mgr.format_double(v.value) + v.domain.str();
  if (ModelManager.is_auto(v.name)) s += "  [auto]";
  return s;
}

function info_functions(F: Full, name: string): string {
  if (!name.includes("*")) return F.mgr.find_function(name).get_basic_assignment();
  return F.mgr.functions.filter(f => match_glob(f.name, name)).map(f => f.get_basic_assignment()).join("\n");
}

function info_variables(F: Full, name: string): string {
  if (!name.includes("*")) return get_variable_info(F, F.mgr.find_variable(name));
  return F.mgr.variables.filter(v => match_glob(v.name, name)).map(v => get_variable_info(F, v)).join("\n");
}

function info_func_type(F: Full, functype: string): string {
  const tp = F.tplate_mgr.get_tp(functype);
  if (tp === null) return "undefined";
  let r = tp.as_formula();
  if (tp.op_trees.length) {
    const fmt = { num_format: F.get_settings().numeric_format, vars: [...tp.fargs, "x"] };
    r += "\n = " + tp.op_trees[tp.op_trees.length - 1].str(fmt);
  }
  return r;
}

function info_func_props(F: Full, name: string): string {
  const f = F.mgr.find_function(name);
  let s = f.tp.as_formula();
  for (let i = 0; i < f.used_vars.get_count(); ++i)
    s += "\n" + f.get_param(i) + " = " + get_variable_info(F, F.mgr.get_variable(f.used_vars.get_idx(i)));
  const add = (label: string, a: number | null, farg: string) => {
    if (a !== null && !f.tp.fargs.includes(farg)) s += "\n" + label + ": " + S(a);
  };
  add("Center", f.get_center(), "center");
  add("Height", f.get_height(), "height");
  add("FWHM", f.get_fwhm(), "fwhm");
  add("Area", f.get_area(), "area");
  for (const i of f.get_other_prop_names()) s += "\n" + i + ": " + S(f.get_other_prop(i) ?? 0);
  return s;
}

function info_history(F: Full, t1: Token, t2: Token): string {
  const cmds = F.ui.cmds;
  let from = 0, to = cmds.length;
  if (t1.type === T.Expr) { from = iround(t1.d); if (from < 0) from += cmds.length; }
  if (t2.type === T.Expr) { to = iround(t2.d); if (to < 0) to += cmds.length; }
  if (from < 0 || to > cmds.length) throw new ExecuteError("wrong history range");
  return cmds.slice(from, Math.max(from, to)).map(c => UserInterface.cmd_str(c) + "\n").join("");
}

function info_guess(F: Full, ds: number, range: RealRange): string {
  if (range.lo >= range.hi) return "invalid range";
  const g = new Guess(F.get_settings());
  g.set_data(F.dk.data(ds), range, -1);
  const fmt = (names: string[], v: number[], n: number) =>
    names.slice(0, n).map((k, i) => k + ": " + S(v[i])).join(", ");
  return fmt(linear_traits, g.estimate_linear_parameters(), 3) + "\n"
    + fmt(peak_traits, g.estimate_peak_parameters(), 4) + "\n"
    + fmt(sigmoid_traits, g.estimate_sigmoid_parameters(), 4);
}

export function save_state(F: Full): string {
  const sm = F.settings_mgr;
  const out: string[] = [];
  out.push(fityk_version_line + ". Created: " + new Date().toString());
  out.push("set verbosity = -1 #the rest of the file is not shown");
  out.push("set autoplot = 0");
  out.push("reset");
  out.push("# ------------  settings  ------------");
  // do not set autoplot and verbosity here
  for (const i of SettingsMgr.get_key_list("")) {
    if (i === "autoplot" || i === "verbosity") continue;
    const v = sm.get_as_string(i);
    if (i === "cwd" && v === "''") continue; // avoid this: set cwd=''
    out.push("set " + i + " = " + v);
  }
  out.push("");
  out.push("# ------------  datasets ------------");
  for (let i = 0; i !== F.dk.count(); ++i) {
    const data = F.dk.data(i);
    if (i !== 0) out.push("@+ = 0");
    out.push("use @" + i);
    out.push("title = '" + data.get_title() + "'");
    out.push("M=" + data.points().length);
    out.push("X=" + eS(data.get_x_max()) + "# =max(x), prevents sorting.");
    data.points().forEach((p, j) => {
      const idx = "[" + j + "]=";
      out.push("X" + idx + eS(p.x) + ", Y" + idx + eS(p.y) + ", S" + idx + eS(p.sigma)
               + ", A" + idx + (p.is_active ? "1" : "0"));
    });
    out.push("");
  }
  out.push("");
  out.push(models_as_script(F, true));
  out.push(F.ui.ui_state_as_script());
  out.push("");
  out.push("plot " + F.view.str());
  out.push("use @" + F.dk.default_idx);
  out.push("set autoplot = " + sm.get_as_string("autoplot"));
  out.push("set verbosity = " + sm.get_as_string("verbosity"));
  return out.join("\n");
}

function format_error_info(F: Full, errors: number[]): string {
  const sm = F.settings_mgr;
  const pp = F.mgr.parameters;
  assert(pp.length === errors.length);
  const fit = F.get_fit();
  let s = "";
  errors.forEach((err, i) => {
    if (fit.is_param_used(i))
      s += "\n$" + F.mgr.gpos_to_var(i).name + " = " + sm.format_double(pp[i])
        + " +- " + (err === 0 ? "??" : sm.format_double(err));
  });
  return s;
}

/// evaluates args[n...] and returns [text, number of tokens used]
function eval_one_info_arg(F: Full, ds: number, args: Token[], n: number): [string, number] {
  const t = args[n];
  const fmt = F.get_settings().numeric_format;
  if (t.type === T.Lname) {
    const word = tok_str(t);
    switch (word) {
      // no args
      case "version": return ["Fityk " + VERSION, 1];
      case "compiler": return [build_info(), 1];
      case "variables": return [F.mgr.variables.map(v => "$" + v.name).join(" "), 1];
      case "types": return [F.tplate_mgr.tpvec.map(tp => tp.name + " ").join(""), 1];
      case "functions": return [F.mgr.functions.map(f => "%" + f.name).join(" "), 1];
      case "dataset_count": return [String(F.dk.count()), 1];
      case "view": return [F.view.str(), 1];
      case "fit_history": return [F.fit_manager.param_history_info(), 1];
      case "filename": return [F.dk.data(ds).get_filename(), 1];
      case "title": return [F.dk.data(ds).get_title(), 1];
      case "data": return [F.dk.data(ds).get_info(), 1];
      case "formula": return [F.dk.get_model(ds).get_formula(false, fmt, false), 1];
      case "gnuplot_formula":
        return [gnuplotize_formula(F.dk.get_model(ds).get_formula(false, fmt, false)), 1];
      case "simplified_formula": return [F.dk.get_model(ds).get_formula(true, fmt, false), 1];
      case "simplified_gnuplot_formula":
        return [gnuplotize_formula(F.dk.get_model(ds).get_formula(true, fmt, false)), 1];
      case "models": return [models_as_script(F, false), 1];
      case "state": return [save_state(F), 1];
      case "peaks": return [F.dk.get_model(ds).get_peak_parameters([]), 1];
      case "peaks_err": {
        // FIXME: assumes the dataset was fitted separately
        const errors = F.get_fit().get_standard_errors([F.dk.data(ds)]);
        return [F.dk.get_model(ds).get_peak_parameters(errors), 1];
      }
      case "history_summary": return [F.ui.get_history_summary(), 1];
      case "set": {
        const sm = F.settings_mgr;
        if (args[n + 1].type === T.Lname) {
          const key = tok_str(args[n + 1]);
          return [sm.get_as_string(key) + "\ntype: " + SettingsMgr.get_type_desc(key), 2];
        }
        return ["Available options:" + SettingsMgr.get_key_list("").map(i =>
          "\n " + i + " <" + SettingsMgr.get_type_desc(i) + "> = " + sm.get_as_string(i)).join(""), 2];
      }
      // optional range
      case "history": return [info_history(F, args[n + 1], args[n + 2]), 3];
      case "guess": return [info_guess(F, ds, args2range(args[n + 1], args[n + 2])), 3];
      // optionally takes datasets as args
      case "fit": case "errors": case "cov": case "confidence": {
        let k = n + 1;
        let level = 0;
        if (word === "confidence") {
          level = args[k++].d;
          if (level <= 0 || level >= 100) throw new ExecuteError("confidence level outside of (0,100)");
        }
        const v: Data[] = [];
        while (args[k].type === T.Dataset) token_to_data(F, args[k++], v);
        assert(args[k].type === T.Nop); // separator
        const used = k + 1 - n;
        if (v.length === 0) v.push(F.dk.data(ds));
        const fit = F.get_fit();
        if (word === "fit") return [fit.get_goodness_info(v), used];
        else if (word === "errors")
          return ["Standard errors:" + format_error_info(F, fit.get_standard_errors(v)), used];
        else if (word === "confidence")
          return [S(level) + "% confidence intervals:"
                  + format_error_info(F, fit.get_confidence_limits(v, level)), used];
        else return [fit.get_cov_info(v), used];
      }
      // one arg: $var
      case "refs": return [F.mgr.get_variable_references(Lexer.get_string(args[n + 1])).join(", "), 2];
      // one arg: %func
      case "prop": return [info_func_props(F, Lexer.get_string(args[n + 1])), 2];
      default: return ["", 1];
    }
  }
  if (t.type === T.Cname) return [info_func_type(F, tok_str(t)), 1];
  if (t.type === T.Funcname) return [info_functions(F, Lexer.get_string(t)), 1];
  if (t.type === T.Varname) return [info_variables(F, Lexer.get_string(t)), 1];
  // handle [@n.]F/Z['['expr']']
  let k = n;
  let d = ds;
  if (t.type === T.Dataset) { d = t.d; ++k; }
  const model = F.dk.get_model(d);
  const fz = tok_str(args[k]);
  if (is_index(k + 1, args) && args[k + 1].type === T.Expr) {
    const name = model.get_func_name(fz, iround(args[k + 1].d));
    return [F.mgr.find_function(name).get_basic_assignment(), k + 2 - n];
  }
  const names = model.get_fz(fz).names;
  return [names.length ? "%" + names.join(" + %") : "", k + 1 - n];
}

function eval_one_print_arg(F: Full, ds: number, t: Token): string {
  if (t.type === T.String) return Lexer.get_string(t);
  else if (t.type === T.Expr) return F.settings_mgr.format_double(t.d);
  else if (tok_str(t) === "filename") return F.dk.data(ds).get_filename();
  else if (tok_str(t) === "title") return F.dk.data(ds).get_title();
  assert(false);
  return "";
}

function eval_print_args(F: Full, ds: number, args: Token[], len: number): string {
  // args: condition (expr|string|"filename"|"title")+
  const sep = " ";
  const list = args.slice(1, len);
  if (args[0].type === T.Nop) return list.map(t => eval_one_print_arg(F, ds, t)).join(sep);
  const parse = (t: Token) => {
    if (t.type !== T.Expr) return null;
    const ep = new ExpressionParser(F);
    ep.parse_expr(new Lexer(tok_str(t)), ds);
    return ep;
  };
  const cond = parse(args[0]);
  const eps_ = list.map(parse);
  const points = F.dk.data(ds).points();
  const rows: string[] = [];
  for (let k = 0; k !== points.length; ++k) {
    if (cond && Math.abs(cond.calculate(k, points)) < 0.5) continue;
    rows.push(list.map((t, i) => {
      const ep = eps_[i];
      return ep ? F.settings_mgr.format_double(ep.calculate(k, points)) : eval_one_print_arg(F, ds, t);
    }).join(sep));
  }
  return rows.join("\n");
}

/// output of the "info" command
export function eval_info_args(F: Full, ds: number, args: Token[], len: number): string {
  if (len === 0) // special case
    return "Available arguments:\n" + info_args.map(a => a + " ").join("") + "%* $* AnyFunctionT";
  let result = "";
  let n = 0;
  while (n < len) {
    if (result !== "") result += "\n";
    const [text, used] = eval_one_info_arg(F, ds, args, n);
    result += text;
    n += used;
  }
  return result;
}

/// handles commands info and print
export function command_redirectable(F: Full, ds: number, cmd: CommandType, args: Token[]): void {
  const len = args.length;
  const redir = len >= 2 && (args[len - 2].type === T.GT || args[len - 2].type === T.Append);
  const n_args = redir ? len - 2 : len;
  let info = cmd === Cmd.Info ? eval_info_args(F, ds, args, n_args) : eval_print_args(F, ds, args, n_args);
  if (!redir) { // no redirection to file
    const max_screen_info_length = 2048;
    const more = info.length - max_screen_info_length;
    if (more > 0) info = info.slice(0, max_screen_info_length) + "\n[... " + more + " characters more...]";
    F.ui.mesg(info);
  } else {
    const filename = Lexer.get_string(args[len - 1]);
    if (args[len - 2].type === T.GT) F.write_file(filename, info + "\n");
    else F.append_file(filename, info + "\n");
  }
}

export function command_debug(F: Full, ds: number, key: Token, rest: Token): void {
  // args: any-token rest-of-line
  let r = "";
  const word = tok_str(key);
  const text = tok_str(rest);
  if (word === "parse") {
    const parser = new Parser(F);
    try {
      const lex = new Lexer(text);
      while (parser.parse_statement(lex)) r += parser.get_statements_repr();
    } catch (e) {
      if (!(e instanceof SyntaxError_)) throw e;
      r += "ERR: " + e.message;
    }
  } else if (word === "lex") {
    const lex = new Lexer(text);
    for (let t = lex.get_token(); t.type !== T.Nop; t = lex.get_token()) r += token2str(t) + "\n";
  } else if (word === "expr") {
    // Possible options: dt|ast, new. Example: debug expr ast new a*x^2
    const lex = new Lexer(text);
    try {
      const parser = new ExpressionParser(F);
      let mode = kNormalMode;
      if (tok_str(lex.peek_token()) === "ast") { mode = kAstMode; lex.get_token(); }
      else if (tok_str(lex.peek_token()) === "dt") { mode = kDatasetTrMode; lex.get_token(); }
      let new_names: string[] | null = null;
      if (tok_str(lex.peek_token()) === "new") { new_names = []; lex.get_token(); }
      parser.parse_expr(lex, -1, null, new_names, mode);
      r += vm2str(parser.vm);
      if (new_names !== null) r += "\nnew names: " + new_names.join(", ");
    } catch (e) {
      if (!(e instanceof SyntaxError_)) throw e;
      r += "ERROR at " + lex.scanned_chars() + ": " + e.message;
    }
    if (lex.peek_token().type !== T.Nop) r += "\nnext token: " + token2str(lex.peek_token());
  } else if (word === "der") {
    r += get_derivatives_str(text);
  } else if (word === "rd") { // show values of derivatives for all variables
    for (const v of F.mgr.variables) {
      r += "$" + v.name + ": ";
      for (const i of v.recursive_derivatives)
        r += "p" + i.p + "=$" + F.mgr.gpos_to_var(i.p).name + " *" + S(i.mult) + "    ";
      r += "\n";
    }
  } else if (word === "idx") { // show used_vars
    const show = (sigil: string, items: { name: string; used_vars: { names: string[]; indices: number[] } }[]) =>
      items.map((it, i) => i + ": " + sigil + it.name + ": "
        + it.used_vars.names.map((nm, j) => nm + "/" + it.used_vars.indices[j] + " ").join("") + "\n").join("");
    r += show("%", F.mgr.functions) + show("$", F.mgr.variables);
  } else if (word === "df") { // compares numeric and symbolic derivatives
    const ep = new ExpressionParser(F);
    ep.parse_expr(new Lexer(text), ds);
    const x = ep.calculate();
    const model = F.dk.get_model(ds);
    const [symb, y] = model.get_symbolic_derivatives(x);
    const num = model.get_numeric_derivatives(x, 1e4 * eps.v);
    const n = symb.length - 1;
    r += "F(" + S(x) + ")=" + S(model.value(x)) + "=" + S(y);
    r += "\nusing h=1e4*epsilon=" + S(1e4 * eps.v);
    for (let i = 0; i < n; ++i)
      if (is_neq(symb[i], 0) || is_neq(num[i], 0))
        r += "\ndF / d$" + F.mgr.gpos_to_var(i).name + " = (symb.) " + S(symb[i]) + " = (num.) " + S(num[i]);
    r += "\ndF / dx = (symb.) " + S(symb[n]) + " = (num.) " + S(num[n]);
  } else if (key.type === T.Funcname) { // show %function's bytecode
    r += F.mgr.find_function(Lexer.get_string(key)).get_bytecode();
  } else if (key.type === T.Varname) { // show derivatives of $variable
    const v = F.mgr.find_variable(Lexer.get_string(key));
    const fmt = { num_format: F.get_settings().numeric_format, vars: v.used_vars.names.map(n => "$" + n) };
    r += v.used_vars.names.map((nm, i) => "d($" + v.name + ")/d($" + nm + "): "
      + v.op_trees[i].str(fmt) + " == " + F.settings_mgr.format_double(v.get_derivative(i))).join("\n");
  } else if (word === "glob") { // tests match_glob()
    const lex = new Lexer(text);
    const pattern = tok_str(lex.get_word_token());
    for (let t = lex.get_word_token(); t.type !== T.Nop; t = lex.get_word_token())
      if (match_glob(tok_str(t), pattern)) r += tok_str(t) + " ";
  } else r += "unexpected arg: " + word + "\nShould be one of: " + debug_args.join(" ");
  F.ui.mesg(r);
}

export function parse_and_eval_info(F: Full, s: string, dataset: number): string {
  const lex = new Lexer(s);
  const parser = new Parser(F);
  parser.st.datasets.push(dataset);
  const args: Token[] = [];
  parser.parse_info_args(lex, args);
  if (lex.peek_token().type !== T.Nop) lex.throw_syntax_error("unexpected argument");
  return eval_info_args(F, dataset, args, args.length);
}
