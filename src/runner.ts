// Execution of parsed commands. Ported from runner.h / runner.cpp
// Original: Copyright 2009 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, ExitRequested, Point, RealRange, assert, iround, match_glob } from "./common.ts";
import { Lexer, T, kAll, kNew, tok_str } from "./lexer.ts";
import type { Token } from "./lexer.ts";
import { ExpressionParser, kAstMode, kDatasetTrMode } from "./eparser.ts";
import { OP, VMData, run_code_for_variable } from "./vm.ts";
import { Cmd, Parser } from "./cparser.ts";
import type { Command, Statement } from "./cparser.ts";
import { kLinear, kPeak, kSigmoid } from "./func.ts";
import { reorder_args } from "./tplate.ts";
import { Data } from "./data.ts";
import { FunctionSum } from "./model.ts";
import { Guess, linear_traits, peak_traits, sigmoid_traits } from "./guess.ts";
import { run_data_transform } from "./transform.ts";
import { command_debug, command_redirectable } from "./info.ts";
import { kRepaintImmediately } from "./ui.ts";
import type { Full } from "./logic.ts";

export function args2range(t1: Token, t2: Token): RealRange {
  const range = new RealRange();
  if (t1.type === T.Expr) range.lo = t1.d;
  if (t2.type === T.Expr) range.hi = t2.d;
  return range;
}

export function token_to_data(F: Full, token: Token, ds: Data[]): void {
  if (token.d === kAll) { ds.length = 0; ds.push(...F.dk.datas); }
  else ds.push(F.dk.data(token.d));
}

export class Runner {
  private F: Full;
  private vdlist: VMData[] = [];
  private ep: ExpressionParser;
  constructor(F: Full) { this.F = F; this.ep = new ExpressionParser(F); }

  // a copy: the model manager changes the code it is given
  private get_vm_from_token(t: Token): VMData {
    assert(t.type === T.EVar);
    return this.vdlist[t.d].clone();
  }

  private command_set(args: Token[]): void {
    const sm = this.F.settings_mgr;
    for (let i = 1; i < args.length; i += 2) {
      const key = tok_str(args[i - 1]);
      if (key === "exit_on_warning") { // unused since 1.1.1
        this.F.msg("Option `exit_on_warning' is obsolete.");
        continue;
      }
      if (args[i].type === T.Expr) sm.set_as_number(key, args[i].d);
      else sm.set_as_string(key, Lexer.get_string(args[i]));
    }
  }

  private command_delete(args: Token[]): void {
    const F = this.F;
    const dd: number[] = [], vars: string[] = [], funcs: string[] = [], files: string[] = [];
    for (const arg of args) {
      if (arg.type === T.Dataset) dd.push(arg.d);
      else if (arg.type === T.Funcname) funcs.push(Lexer.get_string(arg));
      else if (arg.type === T.Varname) vars.push(Lexer.get_string(arg));
      else files.push(Lexer.get_string(arg));
    }
    dd.sort((a, b) => b - a);
    for (const j of dd) F.dk.remove(j);
    // the C++ leaves a dangling default dataset here
    if (F.dk.default_idx >= F.dk.count()) F.dk.set_default_idx(0);
    F.mgr.delete_funcs(funcs);
    F.mgr.delete_variables(vars);
    for (const f of files)
      if (!F.delete_file(f) && F.get_verbosity() >= 1) F.ui.mesg("Cannot remove file: " + f);
    if (dd.length || funcs.length) F.outdated_plot();
  }

  private command_delete_points(args: Token[], ds: number): void {
    this.ep.clear_vm();
    this.ep.parse_expr(new Lexer(tok_str(args[0])), ds);
    const data = this.F.dk.data(ds);
    const p = data.points();
    data.set_points(p.filter((_, n) => Math.abs(this.ep.calculate(n, p)) < 0.5));
    this.F.outdated_plot();
  }

  private command_exec(t: Token, str: string): void {
    // exec ! program
    if (t.type === T.Rest)
      throw new ExecuteError("shell commands are not available in the browser");
    // exec filename
    if (str.endsWith(".lua")) this.F.lua_bridge.exec_lua_script(str);
    else this.F.ui.exec_fityk_script(str);
  }

  private command_fit(args: Token[], ds: number): void {
    const F = this.F;
    if (args.length === 0) F.get_fit().fit(-1, [F.dk.data(ds)]);
    else if (args[0].type === T.Dataset) {
      const datas: Data[] = [];
      for (const arg of args) token_to_data(F, arg, datas);
      F.get_fit().fit(-1, datas);
    } else if (args[0].type === T.Number) {
      const n_steps = iround(args[0].d);
      const datas: Data[] = [];
      for (const arg of args.slice(1)) token_to_data(F, arg, datas);
      if (datas.length === 0) datas.push(F.dk.data(ds));
      F.get_fit().fit(n_steps, datas);
    } else switch (tok_str(args[0])) {
      case "undo": F.fit_manager.load_param_history(-1, true); break;
      case "redo": F.fit_manager.load_param_history(+1, true); break;
      case "history": F.fit_manager.load_param_history(iround(args[1].d), false); break;
      case "clear_history": F.fit_manager.clear_param_history(); return;
    }
    F.outdated_plot();
  }

  private command_guess(args: Token[], ds: number): void {
    const F = this.F;
    const data = F.dk.data(ds);
    let name: string; // optional function name
    let ignore_idx = -1;
    if (args[0].type === T.Funcname) {
      name = Lexer.get_string(args[0]);
      ignore_idx = F.mgr.find_function_nr(name);
    } else name = F.mgr.next_func_name();
    // function type
    const ftype = tok_str(args[1]);
    const tp = F.tplate_mgr.get_tp(ftype);
    if (!tp) throw new ExecuteError("undefined function type: " + ftype);
    // kwargs
    const par_names: string[] = [];
    const par_values: VMData[] = [];
    for (let n = 2; n < args.length - 3; n += 2) {
      par_names.push(tok_str(args[n]));
      par_values.push(this.get_vm_from_token(args[n + 1]));
    }
    const func_args = reorder_args(tp, par_names, par_values);
    // range
    const range = args2range(args[args.length - 2], args[args.length - 1]);
    if (range.lo >= range.hi) throw new ExecuteError("invalid range");
    // initialize guess
    const g = new Guess(F.get_settings());
    g.set_data(data, range, ignore_idx);
    // guess
    const gkeys: string[] = [];
    const gvals: number[] = [];
    if (tp.traits & kLinear) { gkeys.push(...linear_traits); gvals.push(...g.estimate_linear_parameters()); }
    if (tp.traits & kPeak) { gkeys.push(...peak_traits); gvals.push(...g.estimate_peak_parameters()); }
    if (tp.traits & kSigmoid) { gkeys.push(...sigmoid_traits); gvals.push(...g.estimate_sigmoid_parameters()); }
    // calculate default values
    const vms = func_args.map((a, i) =>
      a ?? this.defval_to_vm(tp.defvals[i] === "" ? tp.fargs[i] : tp.defvals[i], gkeys, gvals));
    // add function
    const idx = F.mgr.assign_func(name, tp, vms);
    const ff = data.model.ff;
    if (!ff.names.includes(name)) {
      ff.names.push(name);
      ff.idx.push(idx);
    }
    F.mgr.use_parameters();
    F.outdated_plot();
  }

  private command_plot(args: Token[], ds: number): void {
    const F = this.F;
    const hor = args2range(args[0], args[1]);
    const ver = args2range(args[2], args[3]);
    const dd: number[] = [];
    for (let i = 4; i < args.length && args[i].type === T.Dataset; ++i) {
      const n = args[i].d;
      if (n === kAll) for (let j = 0; j !== F.dk.count(); ++j) dd.push(j);
      else dd.push(n);
    }
    if (dd.length === 0) dd.push(ds);
    F.view.change_view(hor, ver, dd);
    const last = args[args.length - 1];
    const filename = last.type === T.Word || last.type === T.String ? Lexer.get_string(last) : null;
    F.ui.draw_plot(kRepaintImmediately, filename);
  }

  private command_dataset_tr(args: Token[]): void {
    const F = this.F;
    const n = args[0].d;
    this.ep.clear_vm();
    this.ep.parse_expr(new Lexer(tok_str(args[1])), F.dk.default_idx, null, null, kDatasetTrMode);
    if (n === kNew) {
      const model = F.mgr.create_model();
      const data_out = new Data(F, model);
      try { run_data_transform(F.dk, this.ep.vm, data_out); }
      catch (e) { model.destroy(); throw e; }
      F.dk.append(data_out);
    } else run_data_transform(F.dk, this.ep.vm, F.dk.data(n));
    F.outdated_plot();
  }

  // Default values (example: "0.5*height") are evaluated.
  // 'names' and 'values' have corresponding items, such as
  // names=[center, height], values=[20.4, 300].
  // Returns vm code that creates simple-variable with obtained value.
  // This code is simply: TILDE NUMBER. In this example NUMBER would be 150.
  private defval_to_vm(dv: string, names: string[], values: number[]): VMData {
    const ep = this.ep;
    ep.clear_vm();
    const lex = new Lexer(dv);
    const r = ep.parse_full(lex, 0, names);
    let has_domain = false;
    try { has_domain = lex.peek_token().type === T.LSquare; } catch { /* not parsable, reported below */ }
    if (!r && !has_domain) throw new ExecuteError("Cannot guess or calculate `" + dv + "'");
    const value = ep.calculate_custom(values);
    const output = new VMData();
    output.append_code(OP.TILDE);
    output.append_number(value);
    if (has_domain) {
      const domain = ep.parse_domain(lex, 0);
      output.append_number(domain.lo);
      output.append_number(domain.hi);
    } else output.append_code(OP.TILDE);
    return output;
  }

  // returns the number of given args
  private make_func_from_template(name: string, args: Token[], pos: number): number {
    const F = this.F;
    const ftype = tok_str(args[pos]);
    const par_names: string[] = [];
    const par_values: VMData[] = [];
    for (let n = pos + 1; n < args.length; n += 2) {
      if (args[n].type !== T.Lname && args[n].type !== T.Nop) break;
      if (args[n].type === T.Lname) par_names.push(tok_str(args[n]));
      par_values.push(this.get_vm_from_token(args[n + 1]));
    }
    if (par_names.length && par_names.length !== par_values.length)
      throw new ExecuteError("mixed keyword and non-keyword args");
    const tp = F.tplate_mgr.get_tp(ftype);
    if (!tp) throw new ExecuteError("undefined type of function: " + ftype);
    let func_args: VMData[];
    if (par_names.length === 0) func_args = par_values;
    else {
      // calculate current values of VMs in par_values, it will be used
      // to handle default values
      const cvals = par_values.map(vm => run_code_for_variable(vm, F.mgr.variables, []));
      func_args = reorder_args(tp, par_names, par_values).map((a, i) => {
        if (a !== null) return a;
        if (tp.defvals.length && tp.defvals[i] !== "")
          return this.defval_to_vm(tp.defvals[i], par_names, cvals);
        throw new ExecuteError("missing parameter " + tp.fargs[i]);
      });
    }
    F.mgr.assign_func(name, tp, func_args);
    return par_values.length;
  }

  /// name of the function given as %f or [@n.]F[idx]; and the number of tokens
  private get_func(ds: number, args: Token[], a: number): [string, number] {
    if (args[a].type === T.Funcname) return [Lexer.get_string(args[a]), 1];
    assert(args[a].type === T.Dataset || args[a].type === T.Nop);
    if (args[a].type === T.Dataset) ds = args[a].d;
    return [this.F.dk.get_model(ds).get_func_name(tok_str(args[a + 1]), iround(args[a + 2].d)), 3];
  }

  private command_name_func(args: Token[], ds: number): void {
    const name = Lexer.get_string(args[0]);
    if (tok_str(args[1]) === "copy") // copy(%f) or copy(@n.F[idx])
      this.F.mgr.assign_func_copy(name, this.get_func(ds, args, 2)[0]);
    else // Foo(...)
      this.make_func_from_template(name, args, 1);
    this.F.mgr.use_parameters();
    this.F.outdated_plot();
  }

  private command_assign_param(args: Token[], ds: number): void {
    // args[2] is absent only in the short form: Funcname Lname EVar has 3 items
    if (args[2].type === T.Mult || args[1].type === T.Nop) this.command_assign_all(args, ds);
    else {
      // args: Funcname Lname EVar
      // args: (Dataset|Nop) (F|Z) Expr Lname EVar
      const [name] = this.get_func(ds, args, 0);
      this.F.mgr.substitute_func_param(name, tok_str(args[args.length - 2]),
                                       this.get_vm_from_token(args[args.length - 1]));
    }
    this.F.mgr.use_parameters();
    this.F.outdated_plot();
  }

  private command_assign_all(args: Token[], ds: number): void {
    // args: (Dataset|Nop) (F|Z|Nop) ('*'|Funcname) Lname EVar
    const F = this.F;
    if (args[0].type === T.Dataset) ds = args[0].d;
    const param = tok_str(args[3]);
    let names: string[];
    if (args[1].type === T.Uletter) {
      names = F.dk.get_model(ds).get_fz(tok_str(args[1])).names.slice();
    } else {
      const funcname = tok_str(args[2]).slice(1);
      names = F.mgr.functions.map(f => f.name).filter(n => match_glob(n, funcname));
    }
    let cnt = 0;
    for (const name of names)
      if (F.mgr.find_function(name).tp.fargs.includes(param)) {
        // Parsed anew for every function: a substitution can remove variables
        // and shift the indices in the code (the C++ reuses the stale code).
        this.ep.clear_vm();
        this.ep.parse_expr(new Lexer(tok_str(args[4])), ds, null, null, kAstMode);
        F.mgr.substitute_func_param(name, param, this.ep.vm.clone());
        cnt++;
      }
    if (F.get_verbosity() >= 1) F.ui.mesg(cnt + " parameters substituted.");
  }

  private command_name_var(args: Token[], ds: number): void {
    const F = this.F;
    const name = Lexer.get_string(args[0]);
    if (tok_str(args[1]) === "copy" && args[1].type === T.Lname) {
      let orig_name: string;
      if (args[2].type === T.Varname) orig_name = Lexer.get_string(args[2]); // $v = copy($orig)
      else { // $v = copy(%f.height)
        const [func_name] = this.get_func(ds, args, 2);
        orig_name = F.mgr.find_function(func_name).var_name(tok_str(args[args.length - 1]));
      }
      F.mgr.assign_var_copy(name, orig_name);
    } else F.mgr.make_variable(name, this.get_vm_from_token(args[1]));
    F.mgr.use_parameters();
    F.outdated_plot();
  }

  /// appends names of functions given as %f, F, or F[n]; returns the number of
  /// tokens read:  %func -> 1;  (Dataset|Nop) (F|Z) (Expr|Nop) -> 3
  private get_fz_or_func(ds: number, args: Token[], a: number, added: string[]): number {
    const t = args[a];
    if (t.type === T.Funcname) { added.push(Lexer.get_string(t)); return 1; }
    else if (t.type === T.Dataset || t.type === T.Nop) {
      const model = this.F.dk.get_model(t.type === T.Dataset ? t.d : ds);
      const c = tok_str(args[a + 1]);
      if (args[a + 2].type === T.Nop) added.push(...model.get_fz(c).names);
      else added.push(model.get_func_name(c, iround(args[a + 2].d)));
      return 3;
    }
    return 0;
  }

  private command_change_model(args: Token[], ds: number): void {
    // args (Dataset|Nop) ("F"|"Z") ("+"|"+=")
    //      ("0" | $func | Type ... | ("F"|"Z") (Expr|Nop)
    //       ("copy" ($func | Dataset ("F"|"Z") (Expr|Nop)))
    //      )+
    const F = this.F;
    const lhs_ds = args[0].type === T.Dataset ? args[0].d : ds;
    const sum = F.dk.get_model(lhs_ds).get_fz(tok_str(args[1]));
    // F[n]=...: replace one function. The C++ has only an unfinished version of
    // this (it ends up in an assertion), so the meaning here is the documented one.
    if (args[2].type === T.Expr) {
      this.replace_in_model(args, ds, sum);
      return;
    }
    let removed_functions = false;
    const old_names = sum.names.slice(), old_idx = sum.idx.slice();
    if (args[2].type === T.Assign && sum.names.length) {
      sum.names.length = 0;
      sum.idx.length = 0;
      removed_functions = true;
    }
    const new_names: string[] = [];
    try {
      for (let i = 3; i < args.length; i += 2) {
        // $func | Dataset ("F"|"Z"); names come from the model before the change
        const t = args[i];
        const n_tokens = this.get_fz_or_func(ds, args, i, new_names);
        if (n_tokens > 0) i += n_tokens - 1;
        else if (t.type === T.Number) { /* "0" */ }
        else if (t.type === T.Lname && tok_str(t) === "copy") {
          const vec: string[] = [];
          const n_tok = this.get_fz_or_func(ds, args, i + 1, vec);
          for (const j of vec) {
            const name = F.mgr.next_func_name();
            F.mgr.assign_func_copy(name, j);
            new_names.push(name);
          }
          i += n_tok;
        } else if (t.type === T.Cname) { // Foo(1,2)
          const name = F.mgr.next_func_name();
          const n_args = this.make_func_from_template(name, args, i);
          new_names.push(name);
          i += 2 * n_args;
        } else assert(false);
        assert(i + 1 === args.length || args[i + 1].type === T.Plus);
      }
      for (const name of new_names) {
        const n = F.mgr.find_function_nr(name);
        if (n === -1) throw new ExecuteError("undefined function: %" + name);
        if (sum.names.includes(name)) throw new ExecuteError("%" + name + " added twice");
        sum.names.push(name);
        sum.idx.push(n);
      }
    } catch (e) {
      // the C++ leaves the model half-changed; restore it instead
      sum.names = old_names;
      sum.idx = old_idx;
      F.mgr.update_indices_in_models();
      throw e;
    }
    if (removed_functions) F.mgr.auto_remove_functions();
    F.mgr.use_parameters();
    F.mgr.update_indices_in_models();
    F.outdated_plot();
  }

  private replace_in_model(args: Token[], ds: number, sum: FunctionSum): void {
    const F = this.F;
    let idx = iround(args[2].d);
    if (idx < 0) idx += sum.names.length;
    if (idx < 0 || idx >= sum.names.length) throw new ExecuteError("wrong [index]: " + idx);
    let name: string;
    const t = args[3];
    if (t.type === T.Funcname) name = Lexer.get_string(t);
    else {
      name = F.mgr.next_func_name();
      if (tok_str(t) === "copy" && t.type === T.Lname)
        F.mgr.assign_func_copy(name, this.get_func(ds, args, 4)[0]);
      else this.make_func_from_template(name, args, 3);
    }
    if (F.mgr.find_function_nr(name) === -1) throw new ExecuteError("undefined function: %" + name);
    if (sum.names.some((n, i) => n === name && i !== idx))
      throw new ExecuteError("%" + name + " added twice");
    sum.names[idx] = name;
    F.mgr.update_indices_in_models();
    F.mgr.auto_remove_functions();
    F.mgr.use_parameters();
    F.mgr.update_indices_in_models();
    F.outdated_plot();
  }

  private command_load(args: Token[]): void {
    const F = this.F;
    const dataset = args[0].d;
    let filename = Lexer.get_string(args[1]);
    if (filename === ".") { // revert from the file
      if (dataset === kNew) throw new ExecuteError("New dataset (@+) cannot be reverted");
      if (args.length > 2) throw new ExecuteError("Options can't be given when reverting data");
      F.dk.data(dataset).revert();
    } else { // read given file
      let format = "", options = "";
      let it = 2;
      if (it < args.length && args[it].type === T.Word) filename += tok_str(args[it++]);
      if (it < args.length) {
        format = tok_str(args[it++]);
        // "_" means any format (useful for passing option decimal_comma)
        if (format === "_") format = "";
        options = args.slice(it).map(tok_str).join(" ");
      }
      F.dk.import_dataset(dataset, filename, format, options, F);
      if (F.dk.count() === 1) F.view.change_view(new RealRange(), new RealRange(), [0]);
    }
    F.outdated_plot();
  }

  private command_all_points_tr(args: Token[], ds: number): void {
    // args: (kTokenUletter kTokenExpr)+
    this.ep.clear_vm();
    for (let i = 0; i < args.length; i += 2) {
      this.ep.parse_expr(new Lexer(tok_str(args[i + 1])), ds);
      this.ep.push_assign_lhs(args[i]);
    }
    const data = this.F.dk.data(ds);
    data.replace_points(this.ep.transform_data(data.points()));
    data.after_transform();
    this.F.outdated_plot();
  }

  private command_point_tr(args: Token[], ds: number): void {
    const data = this.F.dk.data(ds);
    const points = data.points();
    // args: (kTokenUletter kTokenExpr kTokenExpr)+
    let sorted = true, x_changed = false, active_changed = false;
    for (let n = 0; n < args.length; n += 3) {
      const c = tok_str(args[n]).toUpperCase();
      let idx = iround(args[n + 1].d);
      const val = args[n + 2].d;
      if (idx < 0) idx += points.length;
      if (idx < 0 || idx > points.length) throw new ExecuteError("wrong point index: " + idx);
      if (idx === points.length) {
        if (c !== "X") throw new ExecuteError("wrong index; to add point assign X first.");
        points.push(new Point());
        active_changed = true;
      }
      const p = points[idx];
      if (c === "X") {
        p.x = val;
        if ((idx !== 0 && points[idx - 1].x > val)
            || (idx + 1 < points.length && val > points[idx + 1].x)) sorted = false;
        x_changed = true;
      } else if (c === "Y") p.y = val;
      else if (c === "S") p.sigma = val;
      else if (c === "A") {
        const old_a = p.is_active;
        p.is_active = Math.abs(val) >= 0.5;
        if (old_a !== p.is_active) active_changed = true;
      }
    }
    if (!sorted) data.sort_points();
    if (x_changed) data.find_step();
    if (!sorted || active_changed) data.update_active_p();
    this.F.outdated_plot();
  }

  private command_resize_p(args: Token[], ds: number): void {
    const val = iround(args[0].d);
    if (!(val >= 0 && val <= 1e6)) throw new ExecuteError("wrong length: " + val);
    const data = this.F.dk.data(ds);
    const p = data.points();
    while (p.length < val) p.push(new Point());
    p.length = val;
    data.after_transform();
    this.F.outdated_plot();
  }

  private execute_command(c: Command, ds: number): void {
    const F = this.F;
    switch (c.type) {
      case Cmd.Debug: command_debug(F, ds, c.args[0], c.args[1]); break;
      case Cmd.Define: F.tplate_mgr.define(c.defined_tp!); break;
      case Cmd.Delete: this.command_delete(c.args); break;
      case Cmd.DeleteP: this.command_delete_points(c.args, ds); break;
      case Cmd.Fit: this.command_fit(c.args, ds); break;
      case Cmd.Guess: this.command_guess(c.args, ds); break;
      case Cmd.Info: command_redirectable(F, ds, Cmd.Info, c.args); break;
      case Cmd.Plot: this.command_plot(c.args, ds); break;
      case Cmd.Print: command_redirectable(F, ds, Cmd.Print, c.args); break;
      case Cmd.Reset: F.reset(); F.outdated_plot(); break;
      case Cmd.Set: this.command_set(c.args); break;
      case Cmd.Sleep: F.ui.wait(c.args[0].d); break;
      case Cmd.Ui: F.ui.hint_ui(tok_str(c.args[0]), tok_str(c.args[1])); break;
      case Cmd.Undef:
        for (const arg of c.args)
          F.tplate_mgr.undefine(tok_str(arg), tp => F.mgr.functions.filter(f => f.tp === tp).length);
        break;
      case Cmd.Use: F.dk.set_default_idx(c.args[0].d); F.outdated_plot(); break;
      case Cmd.Quit: throw new ExitRequested();
      case Cmd.Shell: throw new ExecuteError("shell commands are not available in the browser");
      case Cmd.Load: this.command_load(c.args); break;
      case Cmd.NameFunc: this.command_name_func(c.args, ds); break;
      case Cmd.DatasetTr: this.command_dataset_tr(c.args); break;
      case Cmd.AllPointsTr: this.command_all_points_tr(c.args, ds); break;
      case Cmd.PointTr: this.command_point_tr(c.args, ds); break;
      case Cmd.ResizeP: this.command_resize_p(c.args, ds); break;
      case Cmd.Title: F.dk.data(ds).set_title(Lexer.get_string(c.args[0])); break;
      case Cmd.AssignParam: this.command_assign_param(c.args, ds); break;
      case Cmd.NameVar: this.command_name_var(c.args, ds); break;
      case Cmd.ChangeModel: this.command_change_model(c.args, ds); break;
      default: assert(false, "command type " + c.type); // Exec and Lua are handled elsewhere
    }
  }

  private recalculate_command(c: Command, ds: number, st: Statement): void {
    // Don't evaluate commands that are parsed in command_*().
    if (c.type === Cmd.AllPointsTr || c.type === Cmd.DeleteP || c.type === Cmd.DatasetTr) return;
    const points = this.F.dk.data(ds).points();
    const ep = this.ep;
    for (const t of c.args)
      if (t.type === T.Expr) {
        ep.clear_vm();
        ep.parse_expr(new Lexer(tok_str(t)), ds);
        t.d = ep.calculate(0, points);
      } else if (t.type === T.EVar) {
        ep.clear_vm();
        ep.parse_expr(new Lexer(tok_str(t)), ds, null, null, kAstMode);
        st.vdlist[t.d] = ep.vm.clone();
      }
  }

  // Execute the last parsed string. Throws ExecuteError, ExitRequested.
  // The statement can be changed, because expressions in it can be re-parsed
  // when executing for multiple datasets.
  execute_statement(st: Statement): void {
    const F = this.F;
    const s_orig = st.with_args.length ? { ...F.get_settings() } : null;
    this.vdlist = st.vdlist;
    try {
      if (s_orig) this.command_set(st.with_args);
      let first = true;
      for (const ds of st.datasets) {
        for (const c of st.commands) {
          // The values of expression were calculated when parsing in the
          // context of the first dataset. We need to re-evaluate it for all but
          // the first dataset, and also if it is preceded by other command or
          // by "with" (e.g. epsilon can change the result)
          if (!first || s_orig) this.recalculate_command(c, ds, st);
          first = false;
          if (c.type === Cmd.Exec || c.type === Cmd.Lua) {
            // this command contains nested commands that use the same Parser/Runner
            const eq = c.args[0].type === T.Assign;
            const t = c.args[c.args.length - 1];
            const str = Lexer.get_string(t);
            const old_default_idx = F.dk.default_idx;
            F.dk.set_default_idx(ds);
            if (eq) {
              if (c.type === Cmd.Exec) F.lua_bridge.exec_lua_output(str);
              else F.lua_bridge.exec_lua_string("return " + str);
            } else if (c.type === Cmd.Exec) this.command_exec(t, str);
            else F.lua_bridge.exec_lua_string(str);
            // nested commands could delete datasets
            if (old_default_idx < F.dk.count()) F.dk.set_default_idx(old_default_idx);
            this.vdlist = st.vdlist;
          } else this.execute_command(c, ds);
        }
      }
    } finally {
      if (s_orig) F.settings_mgr.set_all(s_orig);
    }
  }
}

export class CommandExecutor {
  /// share parser -- it can be safely reused
  parser: Parser;
  private runner: Runner;
  constructor(F: Full) { this.parser = new Parser(F); this.runner = new Runner(F); }

  // Calls Parser::parse_statement() and Runner::execute_statement().
  raw_execute_line(str: string): void {
    const lex = new Lexer(str);
    while (this.parser.parse_statement(lex)) this.runner.execute_statement(this.parser.statement());
  }
}
