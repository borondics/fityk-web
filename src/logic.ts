// The top-level object that keeps everything together. Ported from logic.h / logic.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, is_index } from "./common.ts";
import { ModelManager } from "./mgr.ts";
import { Data, LoadSpec, NN } from "./data.ts";
import type { Model } from "./model.ts";
import { View } from "./view.ts";
import { SettingsMgr } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { UserInterface } from "./ui.ts";
import type { Fit } from "./fit.ts";
import { FitManager } from "./fitmgr.ts";
import { TplateMgr } from "./tplate.ts";
import { CommandExecutor } from "./runner.ts";
import { kNew } from "./lexer.ts";
import type { VMContext, VMFunc, VMModel } from "./vm.ts";

/// keeps all datasets (with their models)
export class DataKeeper {
  datas: Data[] = [];
  default_idx = 0;

  append(data: Data): void { this.datas.push(data); }
  clear(): void { for (const d of this.datas) d.model.destroy(); this.datas = []; }
  count(): number { return this.datas.length; }
  private index_check(n: number): void {
    if (!is_index(n, this.datas)) throw new ExecuteError("No such dataset: @" + n);
  }
  data(n: number): Data { this.index_check(n); return this.datas[n]; }
  get_model(n: number): Model { return this.data(n).model; }
  set_default_idx(n: number): void { this.index_check(n); this.default_idx = n; }

  remove(d: number): void {
    this.index_check(d);
    if (this.datas.length === 1) {
      this.datas[0].model.clear();
      this.datas[0].clear();
    } else {
      this.datas[d].model.destroy();
      this.datas.splice(d, 1);
    }
  }

  // e.g.: "1,3..5,7" -> 1,3,4,5,7;  "4" -> 4;  "2,1" -> 2,1
  private static parse_int_range(s: string, maximum: number): number[] {
    const atoi_all = (t: string) => {
      if (!/^\s*[-+]?\d+$/.test(t)) throw new ExecuteError("integral number expected, got: " + t);
      return parseInt(t, 10);
    };
    const values: number[] = [];
    for (const i of s.split(",")) {
      const dots = i.indexOf("..");
      if (dots === -1) values.push(atoi_all(i));
      else {
        let m = atoi_all(i.slice(0, dots));
        const n_ = i.slice(dots + 2);
        let n = n_ === "" ? maximum : atoi_all(n_);
        if (m < 0) m += maximum;
        if (n < 0) n += maximum;
        if (m < 0 || n < 0) throw new ExecuteError("Negative number found in range: " + s);
        if (m <= n) for (let j = m; j <= n; ++j) values.push(j);
        else for (let j = m; j >= n; --j) values.push(j);
      }
    }
    return values;
  }

  import_dataset(slot: number, data_path: string, format: string, options: string, ctx: Full): void {
    const new_dataset = slot === kNew;
    // split "data_path" (e.g. "foo.dat:1:2,3::") into filename
    // and colon-separated indices
    const count_colons = data_path.split(":").length - 1;
    const spec = new LoadSpec();
    const indices: number[][] = [[], [], []];
    if (count_colons >= 4) {
      const parts = data_path.split(":");
      const [xs, ys, ss, bs] = parts.slice(-4);
      spec.path = parts.slice(0, -4).join(":");
      if (bs !== "") {
        const block_count = Data.count_blocks(ctx, spec.path, format, options);
        spec.blocks = DataKeeper.parse_int_range(bs, block_count - 1);
      }
      const first_block = spec.blocks.length === 0 ? 0 : spec.blocks[0];
      const col_count = Data.count_columns(ctx, spec.path, format, options, first_block);
      [xs, ys, ss].forEach((r, i) => {
        if (r !== "") indices[i] = DataKeeper.parse_int_range(r, col_count);
      });
    } else spec.path = data_path;

    if (indices[0].length > 1) throw new ExecuteError("Only one column x can be specified");
    if (indices[2].length > 1) throw new ExecuteError("Only one column sigma can be specified");
    if (indices[1].length > 1 && !new_dataset)
      throw new ExecuteError("Multiple y columns can be specified only with @+");
    if (indices[0].length) spec.x_col = indices[0][0];
    if (indices[2].length) spec.sig_col = indices[2][0];
    spec.format = format;
    spec.options = options;
    if (indices[1].length === 0) indices[1].push(NN);
    for (const y of indices[1]) {
      spec.y_col = y;
      this.do_import_dataset(new_dataset, slot, spec, ctx);
    }
  }

  do_import_dataset(new_dataset: boolean, slot: number, spec: LoadSpec, ctx: Full): void {
    if (!new_dataset) this.data(slot).load_file(spec);
    else if (this.count() === 1 && this.data(0).completely_empty()) this.data(0).load_file(spec); // reusable slot 0
    else { // new slot
      const model = ctx.mgr.create_model();
      const d = new Data(ctx, model);
      try { d.load_file(spec); } catch (e) { model.destroy(); throw e; }
      this.append(d);
    }
  }
}

/// what `lua`, `=` and `exec file.lua` need; the page plugs a Lua interpreter in
export interface LuaBridge {
  exec_lua_script(filename: string): void;
  exec_lua_string(str: string): void;
  exec_lua_output(str: string): void; // runs Lua code and executes its output as fityk commands
}

const no_lua: LuaBridge = {
  exec_lua_script() { throw new ExecuteError("Lua support is not loaded."); },
  exec_lua_string() { throw new ExecuteError("Lua support is not loaded."); },
  exec_lua_output() { throw new ExecuteError("Lua support is not loaded."); },
};

/// Full context: settings, data, models, fitting, user interface callbacks
export class Full implements VMContext {
  mgr: ModelManager;
  dk = new DataKeeper();
  view: View;
  settings_mgr!: SettingsMgr;
  ui: UserInterface;
  fit_manager!: FitManager;
  tplate_mgr!: TplateMgr;
  lua_bridge: LuaBridge = no_lua;
  private cmd_executor: CommandExecutor;
  /// files the scripts can read and write: there is no disk in a browser
  files = new Map<string, string>();

  constructor() {
    this.mgr = new ModelManager(this);
    this.view = new View(this.dk);
    this.cmd_executor = new CommandExecutor(this);
    this.ui = new UserInterface(this, this.cmd_executor);
    this.initialize();
  }

  // ---- BasicContext ----
  get_settings(): Settings { return this.settings_mgr.m; }
  get_verbosity(): number { return this.get_settings().verbosity; }
  msg(s: string): void { if (this.get_verbosity() >= 0) this.ui.mesg(s); }

  // ---- VMContext ----
  vm_function(i: number): VMFunc { return this.mgr.get_function(i); }
  vm_model(i: number): VMModel { return this.dk.get_model(i); }

  // ---- files ----
  /// name under which the file is kept: as given, relative to `cwd`, or
  /// (a script written on a PC names files by full paths) by its last component
  private resolve(path: string): string | null {
    const cwd = this.settings_mgr.m.cwd;
    const base = path.replace(/^.*[\\/]/, "");
    const candidates = [path, cwd !== "" ? cwd.replace(/\/?$/, "/") + path : path, base];
    for (const c of candidates) if (this.files.has(c)) return c;
    return null;
  }
  read_file(path: string): string {
    const p = this.resolve(path);
    if (p === null) throw new ExecuteError("Can't open file: " + path);
    return this.files.get(p)!;
  }
  write_file(path: string, text: string): void { this.files.set(this.resolve(path) ?? path, text); }
  append_file(path: string, text: string): void {
    const p = this.resolve(path) ?? path;
    this.files.set(p, (this.files.get(p) ?? "") + text);
  }
  delete_file(path: string): boolean {
    const p = this.resolve(path);
    return p !== null && this.files.delete(p);
  }

  // initializations common for ctor and reset()
  private initialize(): void {
    // SettingsMgr ctor is using the list of fitting methods
    this.settings_mgr = new SettingsMgr(this);
    this.fit_manager = new FitManager(this);
    this.tplate_mgr = new TplateMgr();
    this.tplate_mgr.add_builtin_types(this.cmd_executor.parser);
    this.view = new View(this.dk);
    this.ui.mark_plot_dirty();
    this.dk.append(new Data(this, this.mgr.create_model()));
    this.dk.set_default_idx(0);
    this.settings_mgr.do_srand();
  }

  // reset everything but UserInterface (and related settings)
  reset(): void {
    const verbosity = this.get_settings().verbosity;
    const autoplot = this.get_settings().autoplot;
    this.dk.clear();
    this.mgr.do_reset();
    this.initialize();
    if (verbosity !== this.get_settings().verbosity) this.settings_mgr.set_as_number("verbosity", verbosity);
    if (autoplot !== this.get_settings().autoplot) this.settings_mgr.set_as_number("autoplot", +autoplot);
  }

  get_fit(): Fit { return this.fit_manager.get_method(this.get_settings().fitting_method); }

  // called after changes that (possibly) need to be reflected in the plot
  outdated_plot(): void {
    this.ui.mark_plot_dirty();
    this.fit_manager.outdated_error_cache();
  }

  // check if given models share common parameters
  are_independent(dd: Data[]): boolean {
    for (let i = 0; i !== this.mgr.variables.length; ++i)
      if (this.mgr.get_variable(i).is_simple()) {
        let dep = false;
        for (const d of dd)
          if (d.model.is_dependent_on_var(i)) {
            if (dep) return false;
            dep = true;
          }
      }
    return true;
  }

  private is_fityk_script(filename: string): boolean {
    let text: string;
    try { text = this.read_file(filename); } catch { return false; }
    return /\.(fit|fityk)$/.test(filename) || text.startsWith("# Fityk");
  }

  /// what the C++ program does with a command-line argument: run a script or load data
  process_cmd_line_arg(arg: string): void {
    if (arg.startsWith("=->")) this.ui.exec_and_log(arg.slice(3));
    else if (arg.endsWith(".lua")) this.lua_bridge.exec_lua_script(arg);
    else if (this.is_fityk_script(arg)) this.ui.exec_fityk_script(arg);
    else this.ui.exec_and_log("@+ <'" + arg + "'");
  }

  check_syntax(str: string): boolean { return this.cmd_executor.parser.check_syntax(str); }
  parse_and_execute_line(str: string): void { this.cmd_executor.raw_execute_line(str); }
}
