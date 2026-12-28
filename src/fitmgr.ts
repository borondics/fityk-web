// Registry of fitting methods and history of parameters. Ported from fit.h / fit.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, is_index } from "./common.ts";
import { Fit, LMfit, NMfit } from "./fit.ts";
import { MPfit } from "./cmpfit.ts";
import { GAfit } from "./gafit.ts";
import { method_list } from "./settings.ts";
import type { Variable } from "./var.ts";
import type { Full } from "./logic.ts";

interface HistoryItem { names: string[]; values: number[]; }

/// Handles parameter history. The C++ restores values by position, so undo after
/// deleting or fixing a parameter shifts values to wrong parameters; here values
/// are kept with names of variables and restored by name.
export class ParameterHistoryMgr {
  protected F: Full;
  private param_history: HistoryItem[] = []; // old parameter vectors
  private param_hist_ptr = 0;                // points to the current/last parameter vector
  constructor(F: Full) { this.F = F; }

  private item(values: number[]): HistoryItem {
    return { names: values.map((_, i) => this.F.mgr.gpos_to_var(i).name), values: values.slice() };
  }
  private static same(a: HistoryItem, b: HistoryItem): boolean {
    return a.values.length === b.values.length
      && a.values.every((v, i) => v === b.values[i] && a.names[i] === b.names[i]);
  }
  private is_current(h: HistoryItem): boolean {
    return ParameterHistoryMgr.same(h, this.item(this.F.mgr.parameters));
  }

  /// if the parameters are different than the last ones, add them to the history
  push_param_history(aa: number[]): boolean {
    const h = this.param_history, it = this.item(aa);
    this.param_hist_ptr = h.length - 1;
    if (h.length === 0 || !ParameterHistoryMgr.same(h[h.length - 1], it)) {
      h.push(it);
      ++this.param_hist_ptr;
      return true;
    }
    return false;
  }
  clear_param_history(): void { this.param_history = []; this.param_hist_ptr = 0; }
  get_param_history_size(): number { return this.param_history.length; }

  /// load parameters from the history; relative is used for undo/redo
  load_param_history(item_nr: number, relative: boolean): void {
    const h = this.param_history, mgr = this.F.mgr;
    if (item_nr === -1 && relative && h.length !== 0 // undo
        && !this.is_current(h[this.param_hist_ptr]))
      item_nr = 0; // load parameters from param_hist_ptr
    if (relative) item_nr += this.param_hist_ptr;
    else if (item_nr < 0) item_nr += h.length;
    if (item_nr < 0 || item_nr >= h.length)
      throw new ExecuteError("There is no parameter history item #" + item_nr + ".");
    const { names, values } = h[item_nr];
    mgr.put_new_parameters(mgr.parameters.map((old, i) => {
      const k = names.indexOf(mgr.gpos_to_var(i).name);
      return k === -1 ? old : values[k];
    }));
    this.param_hist_ptr = item_nr;
  }
  has_param_history_rel_item(rel_nr: number): boolean {
    return is_index(this.param_hist_ptr + rel_nr, this.param_history);
  }
  can_undo(): boolean {
    const h = this.param_history;
    return h.length !== 0 && (this.param_hist_ptr > 0 || !this.is_current(h[0]));
  }
  param_history_info(): string {
    let s = "Parameter history contains " + this.param_history.length + " items.";
    if (this.param_history.length !== 0) s += " Now at #" + this.param_hist_ptr;
    return s;
  }
  get_item(n: number): number[] { return this.param_history[n].values; }
  get_active_nr(): number { return this.param_hist_ptr; }
}

/// gives access to fitting methods, enables swithing between them;
/// also stores the parameter history
export class FitManager extends ParameterHistoryMgr {
  methods: Fit[];
  private errors_cache: number[] = [];
  private dirty_error_cache = true;

  constructor(F: Full) {
    super(F);
    this.methods = [
      new LMfit(F, method_list[0][0]), new MPfit(F, method_list[1][0]),
      new NMfit(F, method_list[2][0]), new GAfit(F, method_list[3][0]),
    ];
  }

  /// Fit::get_covariance_matrix() and get_standard_errors() are done by MPFIT
  error_estimator(): Fit { return new MPfit(this.F, ""); }

  get_method(name: string): Fit {
    const m = this.methods.find(x => x.name === name);
    if (!m) throw new ExecuteError("fitting method `" + name + "' not available.");
    return m;
  }

  get_standard_error(v: Variable): number {
    if (!v.is_simple()) return -1; // value signaling unknown standard error
    if (this.dirty_error_cache || this.errors_cache.length !== this.F.mgr.parameters.length) {
      this.errors_cache = this.F.get_fit().get_standard_errors(this.F.dk.datas);
      // the C++ never clears the dirty flag, so errors are recomputed on every use
    }
    return this.errors_cache[v.gpos];
  }
  outdated_error_cache(): void { this.dirty_error_cache = true; }
}
