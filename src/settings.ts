// Settings (the `set` command). Ported from settings.h / settings.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, S, assert, eps, fityk_version_line, iround } from "./common.ts";
import { srand } from "./numfuncs.ts";

// [name, description]; the NLopt methods of the C++ program are not ported
export const method_list: [string, string, string][] = [
  ["levenberg_marquardt", "Lev-Mar (own)", "Levenberg-Marquardt"],
  ["mpfit", "Lev-Mar (from MPFIT)", "Levenberg-Marquardt"],
  ["nelder_mead_simplex", "Nelder-Mead Simplex", "(own implementation)"],
  ["genetic_algorithms", "Genetic Algorithm", "(not really maintained)"],
];

const on_error_enum = ["nothing", "stop", "exit"];
const default_sigma_enum = ["sqrt", "one"];
const nm_distribution_enum = ["bound", "uniform", "gauss", "lorentz"];

export const defaults = {
  verbosity: 0,
  autoplot: true,
  on_error: "stop",
  epsilon: 1e-12,
  default_sigma: "sqrt",
  pseudo_random_seed: 0,
  numeric_format: "%g",
  logfile: "",
  log_output: false,
  function_cutoff: 0,
  cwd: "",
  height_correction: 1,
  width_correction: 1,
  guess_uses_weights: true,
  fitting_method: method_list[0][0],
  max_wssr_evaluations: 1000,
  max_fitting_time: 0,
  refresh_period: 4,
  fit_replot: false,
  domain_percent: 30,
  box_constraints: true,
  lm_lambda_start: 0.001,
  lm_lambda_up_factor: 10,
  lm_lambda_down_factor: 10,
  lm_max_lambda: 1e+15,
  lm_stop_rel_change: 1e-7,
  ftol_rel: 0,
  xtol_rel: 0,
  nm_convergence: 0.0001,
  nm_move_all: false,
  nm_distribution: "bound",
  nm_move_factor: 1,
};
export type Settings = typeof defaults;
type Key = keyof Settings;

export const kInt = 0, kDouble = 1, kBool = 2, kString = 3, kEnum = 4, kNotFound = 5;

const int_opts = ["verbosity", "pseudo_random_seed", "max_wssr_evaluations", "refresh_period"];
const enums: Record<string, string[]> = {
  on_error: on_error_enum, default_sigma: default_sigma_enum,
  nm_distribution: nm_distribution_enum, fitting_method: method_list.map(m => m[0]),
};

function find_option(name: string): Key {
  if (Object.hasOwn(defaults, name)) return name as Key;
  if (name === "log_full") return "log_output"; // old name used in fityk 1.2.9 and older
  throw new ExecuteError("Unknown option: " + name);
}

export interface SettingsHost {
  msg(s: string): void;
  append_file(path: string, text: string): void;
}

export class SettingsMgr {
  m: Settings = { ...defaults };
  private ctx: SettingsHost;
  constructor(ctx: SettingsHost) { this.ctx = ctx; }

  static get_value_type(k: string): number {
    let key: Key;
    try { key = find_option(k); } catch { return kNotFound; }
    if (Object.hasOwn(enums, key)) return kEnum;
    const v = defaults[key];
    if (typeof v === "boolean") return kBool;
    if (typeof v === "string") return kString;
    return int_opts.includes(key) ? kInt : kDouble;
  }

  static get_type_desc(k: string): string {
    switch (SettingsMgr.get_value_type(find_option(k))) {
      case kInt: return "integer number";
      case kDouble: return "real number";
      case kBool: return "boolean (0/1)";
      case kString: return "'string'";
      default: return "one of: " + enums[find_option(k)].join(", ");
    }
  }

  static get_key_list(start: string): string[] {
    return Object.keys(defaults).filter(k => k.startsWith(start)).sort();
  }

  static get_allowed_values(k: string): string[] | null { return enums[find_option(k)] ?? null; }

  get_as_string(k: string, quote_str = true): string {
    const key = find_option(k);
    const v = this.m[key];
    if (typeof v === "number") return S(v);
    if (typeof v === "boolean") return v ? "1" : "0";
    return SettingsMgr.get_value_type(key) === kString && quote_str ? "'" + v + "'" : v;
  }

  get_as_number(k: string): number {
    const v = this.m[find_option(k)];
    if (typeof v === "string") throw new ExecuteError("Not a number: option " + k);
    return +v;
  }

  get_enum_index(k: string): number {
    const key = find_option(k);
    return enums[key].indexOf(this.m[key] as string);
  }

  set_as_string(k: string, v: string): void {
    if (this.get_as_string(k) === v) {
      this.ctx.msg("Option '" + k + "' already has value: " + v);
      return;
    }
    const key = find_option(k);
    const vtype = SettingsMgr.get_value_type(key);
    assert(vtype === kString || vtype === kEnum);
    if (vtype === kString) {
      if (key === "logfile" && v !== "")
        this.ctx.append_file(v, fityk_version_line + ". LOG START: " + new Date().toString() + "\n");
      else if (key === "numeric_format") {
        if (v.split("%").length - 1 !== 1)
          throw new ExecuteError("Exactly one `%' expected, e.g. '%.9g'");
      }
      // "cwd": there is no real directory in a browser; it prefixes relative paths
    } else if (!enums[key].includes(v))
      throw new ExecuteError("`" + v + "' is not a valid value for `" + k + "'");
    (this.m as Record<string, unknown>)[key] = v;
  }

  set_as_number(k: string, d: number): void {
    const sp = this.get_as_string(k);
    if (sp === S(d)) {
      this.ctx.msg("Option '" + k + "' already has value: " + sp);
      return;
    }
    const key = find_option(k);
    const m = this.m as Record<string, unknown>;
    switch (SettingsMgr.get_value_type(key)) {
      case kInt:
        m[key] = iround(d);
        if (key === "pseudo_random_seed") this.do_srand();
        break;
      case kDouble:
        if (key === "epsilon") {
          if (d <= 0) throw new ExecuteError("Value of epsilon must be positive.");
          eps.v = d;
        }
        m[key] = d;
        break;
      case kBool: m[key] = Math.abs(d) >= 0.5; break;
      default: assert(false, "set_as_number: " + k);
    }
  }

  set_all(s: Settings): void { Object.assign(this.m, s); eps.v = s.epsilon; } // in place: functions keep a reference to m

  do_srand(): void {
    const seed = this.m.pseudo_random_seed;
    srand(seed === 0 ? Date.now() : seed);
  }

  format_double(d: number): string { return format_with(this.m.numeric_format, d); }
}

import { format1 } from "./common.ts";
const format_with = (fmt: string, d: number) => format1(fmt, d);
