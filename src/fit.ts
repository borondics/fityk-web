// Fitting: common code, Levenberg-Marquardt and Nelder-Mead methods.
// Ported from fit.h / fit.cpp, LMfit.cpp, NMfit.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, S, assert, eps, format1, is_zero } from "./common.ts";
import { format_matrix, invert_matrix, jordan_solve, rand_1_1, rand_bool, rand_cauchy, rand_gauss,
         students_t_quantile_complement } from "./numfuncs.ts";
import type { Data } from "./data.ts";
import type { Full } from "./logic.ts";
import { kRepaintImmediately, user_interrupt } from "./ui.ts";

export function count_points(datas: Data[]): number {
  let n = 0;
  for (const d of datas) n += d.get_n();
  return n;
}

export abstract class Fit {
  readonly name: string;
  protected F: Full;
  protected fitted_datas: Data[] = [];
  protected evaluations = 0; // zeroed in fit() initialization, ++'ed in other places
  protected initial_wssr = 0;
  protected a_orig: number[] = [];
  protected na = 0;          // number of fitted parameters, equal to par_usage.length
  protected max_eval = 0;
  protected par_usage: boolean[] = [];
  private last_refresh_time = 0;
  private start_time = 0;
  private best_shown_wssr = 0;

  constructor(F: Full, m: string) { this.F = F; this.name = m; }

  protected abstract run_method(best_a: number[]): number; // fills best_a, returns WSSR

  is_param_used(n: number): boolean { return this.par_usage[n]; }

  /// dof = degrees of freedom = (number of points - number of parameters)
  get_dof(datas: Data[]): number {
    this.update_par_usage(datas);
    return count_points(datas) - this.par_usage.filter(Boolean).length;
  }

  get_goodness_info(datas: Data[]): string {
    const sm = this.F.settings_mgr;
    const pp = this.F.mgr.parameters;
    const dof = this.get_dof(datas);
    const wssr = this.compute_wssr(pp, datas, true);
    return "WSSR=" + sm.format_double(wssr)
      + "  DoF=" + dof
      + "  WSSR/DoF=" + sm.format_double(wssr / dof)
      + "  SSR=" + sm.format_double(this.compute_wssr(pp, datas, false))
      + "  R2=" + sm.format_double(this.compute_r_squared(pp, datas));
  }

  get_covariance_matrix(datas: Data[]): number[] {
    this.update_par_usage(datas);
    return this.F.fit_manager.error_estimator().get_covariance_matrix(datas);
  }

  get_standard_errors(datas: Data[]): number[] {
    this.update_par_usage(datas);
    return this.F.fit_manager.error_estimator().get_standard_errors(datas);
  }

  get_confidence_limits(datas: Data[], level_percent: number): number[] {
    const stderrors = this.get_standard_errors(datas);
    const dof = this.get_dof(datas);
    const level = 1 - level_percent / 100;
    const t = students_t_quantile_complement(dof, level / 2);
    return stderrors.map(x => x * t);
  }

  get_cov_info(datas: Data[]): string {
    const sm = this.F.settings_mgr;
    const alpha = this.get_covariance_matrix(datas);
    const na = this.na, mgr = this.F.mgr;
    let s = "\nCovariance matrix\n    ";
    for (let i = 0; i < na; ++i) if (this.par_usage[i]) s += "\t$" + mgr.gpos_to_var(i).name;
    for (let i = 0; i < na; ++i)
      if (this.par_usage[i]) {
        s += "\n$" + mgr.gpos_to_var(i).name;
        for (let j = 0; j < na; ++j)
          if (this.par_usage[j]) s += "\t" + sm.format_double(alpha[na * i + j]);
      }
    return s;
  }

  /// writes deviates (y - model) / sigma of all fitted datasets; returns their number
  compute_deviates(A: number[], deviates: number[] | Float64Array): number {
    ++this.evaluations;
    this.F.mgr.use_external_parameters(A); // that's the only side-effect
    let ntot = 0;
    for (const data of this.fitted_datas) {
      const n = data.get_n();
      const xx = data.get_xx();
      const yy = new Array<number>(n).fill(0);
      data.model.compute_model(xx, yy);
      for (let j = 0; j < n; ++j) deviates[ntot + j] = (data.get_y(j) - yy[j]) / data.get_sigma(j);
      ntot += n;
    }
    return ntot;
  }

  compute_wssr(A: number[], datas: Data[], weigthed = true): number {
    let wssr = 0;
    this.F.mgr.use_external_parameters(A); // that's the only side-effect
    for (const data of datas) wssr += Fit.compute_wssr_for_data(data, weigthed);
    ++this.evaluations;
    return wssr;
  }

  static compute_wssr_for_data(data: Data, weigthed: boolean): number {
    const n = data.get_n();
    const xx = data.get_xx();
    const yy = new Array<number>(n).fill(0);
    data.model.compute_model(xx, yy);
    // the C++ sums in long double; here the sum is compensated (Neumaier)
    // to keep the result as close to it as double allows
    let wssr = 0, comp = 0;
    for (let j = 0; j < n; j++) {
      let dy = data.get_y(j) - yy[j];
      if (weigthed) dy /= data.get_sigma(j);
      const term = dy * dy;
      const t = wssr + term;
      comp += Math.abs(wssr) >= Math.abs(term) ? (wssr - t) + term : (term - t) + wssr;
      wssr = t;
    }
    return wssr + comp;
  }

  // R-squared: http://en.wikipedia.org/wiki/Coefficient_of_determination
  compute_r_squared(A: number[], datas: Data[]): number {
    let sum_err = 0, sum_tot = 0;
    this.F.mgr.use_external_parameters(A);
    for (const data of datas) {
      const [, se, st] = Fit.compute_r_squared_for_data(data);
      sum_err += se;
      sum_tot += st;
    }
    return 1 - (sum_err / sum_tot);
  }

  /// returns [R2, ss_err, ss_tot]
  static compute_r_squared_for_data(data: Data): [number, number, number] {
    const n = data.get_n();
    const xx = data.get_xx();
    const yy = new Array<number>(n).fill(0);
    data.model.compute_model(xx, yy);
    let ysum = 0;
    let ss_err = 0; // Sum of squares of dist. between fitted curve and data
    for (let j = 0; j < n; j++) {
      ysum += data.get_y(j);
      const dy = data.get_y(j) - yy[j];
      ss_err += dy * dy;
    }
    const mean = ysum / n;
    let ss_tot = 0; // Sum of squares of distances between mean and data
    for (let j = 0; j < n; j++) {
      const dy = data.get_y(j) - mean;
      ss_tot += dy * dy;
    }
    return [1 - (ss_err / ss_tot), ss_err, ss_tot];
  }

  // calculate beta (-1/2 * gradient) and alpha (approx. of 1/2 * hessian);
  // alpha and beta are zeroed first
  protected compute_derivatives(A: number[], datas: Data[], alpha: number[], beta: number[]): void {
    const na = this.na;
    assert(A.length === na && alpha.length === na * na && beta.length === na);
    alpha.fill(0);
    beta.fill(0);
    this.F.mgr.use_external_parameters(A);
    for (const data of datas) this.compute_derivatives_for(data, alpha, beta);
    // only half of the alpha matrix was computed above
    for (let j = 1; j < na; j++)
      for (let k = 0; k < j; k++) alpha[na * k + j] = alpha[na * j + k];
  }

  private compute_derivatives_for(data: Data, alpha: number[], beta: number[]): void {
    const na = this.na;
    const n = data.get_n();
    const dyn = na + 1;
    const xx = data.get_xx();
    const yy = new Array<number>(n).fill(0);
    const dy_da = new Array<number>(n * dyn).fill(0);
    data.model.compute_model_with_derivs(xx, yy, dy_da);
    for (let i = 0; i !== n; ++i) {
      const inv_sig = 1.0 / data.get_sigma(i);
      const dy_sig = (data.get_y(i) - yy[i]) * inv_sig;
      const t = i * dyn;
      // the last item in dy_da is dy/dx, not used here
      for (let j = 0; j !== na; ++j) {
        if (this.par_usage[j] && dy_da[t + j] !== 0) {
          dy_da[t + j] *= inv_sig;
          for (let k = j; k !== -1; --k) // half of alpha[]
            alpha[na * j + k] += dy_da[t + j] * dy_da[t + k];
          beta[j] += dy_sig * dy_da[t + j];
        }
      }
    }
  }

  // similar to compute_derivatives(), but adjusted for MPFIT interface
  compute_derivatives_mp(A: number[], datas: Data[], derivs: (Float64Array | null)[],
                         deviates: Float64Array): void {
    ++this.evaluations;
    this.F.mgr.use_external_parameters(A);
    const na = this.na, dyn = na + 1;
    let offset = 0;
    for (const data of datas) {
      const n = data.get_n();
      const xx = data.get_xx();
      const yy = new Array<number>(n).fill(0);
      const dy_da = new Array<number>(n * dyn).fill(0);
      data.model.compute_model_with_derivs(xx, yy, dy_da);
      for (let i = 0; i !== n; ++i) deviates[offset + i] = (data.get_y(i) - yy[i]) / data.get_sigma(i);
      for (let j = 0; j !== na; ++j) {
        const d = derivs[j];
        if (d !== null)
          for (let i = 0; i !== n; ++i) d[offset + i] = -dy_da[i * dyn + j] / data.get_sigma(i);
      }
      offset += n;
    }
  }

  // similar to compute_derivatives(), but adjusted for the NLopt interface
  compute_wssr_gradient(A: number[], datas: Data[], grad: number[]): number {
    const na = this.na, dyn = na + 1;
    assert(A.length === na);
    ++this.evaluations;
    this.F.mgr.use_external_parameters(A);
    let wssr = 0;
    grad.fill(0);
    for (const data of datas) {
      const n = data.get_n();
      const xx = data.get_xx();
      const yy = new Array<number>(n).fill(0);
      const dy_da = new Array<number>(n * dyn).fill(0);
      data.model.compute_model_with_derivs(xx, yy, dy_da);
      for (let i = 0; i !== n; i++) {
        const sig = data.get_sigma(i);
        const dy_sig = (data.get_y(i) - yy[i]) / sig;
        wssr += dy_sig * dy_sig;
        for (let j = 0; j !== na; ++j) grad[j] += -2 * dy_sig * dy_da[i * dyn + j] / sig;
      }
    }
    return wssr;
  }

  protected draw_a_from_distribution(gpos: number, distribution = "u", mult = 1): number {
    assert(gpos >= 0 && gpos < this.na);
    if (!this.par_usage[gpos]) return this.a_orig[gpos];
    const dv = distribution === "g" ? rand_gauss() : distribution === "l" ? rand_cauchy()
             : distribution === "b" ? (rand_bool() ? -1 : 1) : rand_1_1();
    return this.F.mgr.variation_of_a(gpos, dv * mult);
  }

  /// initialization and finalization of fitting
  fit(max_eval: number, datas: Data[]): void {
    const F = this.F;
    this.start_time = performance.now();
    this.last_refresh_time = Date.now();
    F.ui.hint_ui("busy", "1");
    try {
      this.update_par_usage(datas);
      this.fitted_datas = datas;
      this.a_orig = F.mgr.parameters.slice();
      F.fit_manager.push_param_history(this.a_orig);
      this.evaluations = 0;
      user_interrupt.v = false;
      this.max_eval = max_eval > 0 ? max_eval : F.get_settings().max_wssr_evaluations;
      const nu = this.par_usage.filter(Boolean).length;
      F.msg("Fitting " + nu + " (of " + this.na + ") parameters to " + count_points(datas) + " points ...");
      this.initial_wssr = this.compute_wssr(this.a_orig, this.fitted_datas);
      this.best_shown_wssr = this.initial_wssr;
      const sm = F.settings_mgr;
      if (F.get_verbosity() >= 1)
        F.ui.mesg("Method: " + this.name + ". Initial WSSR=" + sm.format_double(this.initial_wssr));
      const best_a: number[] = [];
      const wssr = this.run_method(best_a);
      F.msg(this.name + ": " + this.evaluations + " evaluations, "
            + format1("%.2f", this.elapsed()) + " s. of CPU time.");
      if (wssr < this.initial_wssr) {
        F.fit_manager.push_param_history(best_a);
        F.mgr.put_new_parameters(best_a);
        const percent_change = (wssr - this.initial_wssr) / this.initial_wssr * 100;
        F.msg("WSSR: " + sm.format_double(wssr) + " (" + S(percent_change) + "%)");
      } else {
        F.msg("Better fit NOT found (WSSR = " + sm.format_double(wssr)
              + ", was " + sm.format_double(this.initial_wssr) + ").\nParameters NOT changed");
        F.mgr.use_external_parameters(this.a_orig);
        if (F.get_settings().fit_replot) F.ui.draw_plot(kRepaintImmediately);
      }
    } finally { F.ui.hint_ui("busy", ""); }
  }

  // sets na and par_usage based on F.mgr and datas
  update_par_usage(datas: Data[]): void {
    const mgr = this.F.mgr;
    if (mgr.parameters.length === 0) throw new ExecuteError("there are no fittable parameters.");
    if (datas.length === 0) throw new ExecuteError("No datasets to fit.");
    this.na = mgr.parameters.length;
    this.par_usage = [];
    for (let idx = 0; idx < this.na; ++idx) {
      const var_idx = mgr.gpos_to_vpos(idx);
      this.par_usage.push(datas.some(d => d.model.is_dependent_on_var(var_idx)));
    }
    if (!this.par_usage.some(Boolean))
      throw new ExecuteError("No parametrized functions are used in the model.");
  }

  /// checks termination criteria common for all fitting methods
  common_termination_criteria(): boolean {
    const F = this.F;
    let stop = false;
    if (user_interrupt.v) {
      F.msg("Fitting stopped manually.");
      stop = true;
    }
    const max_time = F.get_settings().max_fitting_time;
    if (max_time > 0 && this.elapsed() >= max_time) {
      F.msg("Maximum processor time exceeded.");
      stop = true;
    }
    if (this.max_eval > 0 && this.evaluations >= this.max_eval) {
      F.msg("Maximum evaluations number reached.");
      stop = true;
    }
    return stop;
  }

  protected iteration_plot(A: number[], wssr: number): void {
    const F = this.F;
    const p = F.get_settings().refresh_period;
    if (p < 0 || (p > 0 && (Date.now() - this.last_refresh_time) / 1000 < p)) return;
    if (F.get_settings().fit_replot) {
      F.mgr.use_external_parameters(A);
      F.ui.draw_plot(kRepaintImmediately);
    }
    F.msg(this.iteration_info(wssr) + "  CPU time: " + format1("%.2f", this.elapsed()) + "s.");
    F.ui.hint_ui("yield", "");
    this.last_refresh_time = Date.now();
  }

  output_tried_parameters(a: number[]): void {
    const sm = this.F.settings_mgr;
    this.F.ui.mesg("Trying ( " + a.map(j => sm.format_double(j)).join(", ") + " )");
  }

  private elapsed(): number { return (performance.now() - this.start_time) / 1000; }

  protected iteration_info(wssr: number): string { // changes best_shown_wssr
    const sm = this.F.settings_mgr;
    const last_change = (this.best_shown_wssr - wssr) / this.best_shown_wssr * 100;
    const total_change = (this.initial_wssr - wssr) / this.initial_wssr * 100;
    let first_char = " ";
    if (wssr < this.best_shown_wssr) {
      this.best_shown_wssr = wssr;
      first_char = "*";
    }
    return first_char + " eval: " + this.evaluations
      + "/" + (this.max_eval > 0 ? String(this.max_eval) : "oo")
      + "  WSSR=" + sm.format_double(wssr)
      + format1("  (%+.3g%%,", last_change)
      + format1(" total %+.3g%%)", total_change)
      + format1("  CPU: %.2fs.", this.elapsed());
  }
}

/// Levenberg-Marquardt method (fityk's own implementation)
export class LMfit extends Fit {
  private alpha: number[] = []; // matrix
  private beta: number[] = [];  // and vector
  private temp_beta: number[] = [];

  protected run_method(best_a: number[]): number {
    const F = this.F, st = F.get_settings(), na = this.na;
    const stop_rel = st.lm_stop_rel_change;
    const max_lambda = st.lm_max_lambda;
    let lambda = st.lm_lambda_start;
    this.alpha = new Array<number>(na * na).fill(0);
    this.beta = new Array<number>(na).fill(0);
    let best = this.a_orig.slice();
    if (F.get_verbosity() >= 2) {
      F.ui.mesg(format_matrix(this.a_orig, 1, na, "Initial A"));
      F.ui.mesg("Starting with lambda=" + S(lambda));
      if (stop_rel > 0)
        F.ui.mesg("Will stop when relative change of WSSR is twice in row below "
                  + S(stop_rel * 100) + "%");
    }
    let chi2 = this.initial_wssr;
    this.compute_derivatives(this.a_orig, this.fitted_datas, this.alpha, this.beta);
    let small_change_counter = 0;
    for (let iter = 0; !this.common_termination_criteria(); iter++) {
      this.prepare_next_parameters(lambda, best); // -> temp_beta
      const new_chi2 = this.compute_wssr(this.temp_beta, this.fitted_datas);
      if (F.get_verbosity() >= 1)
        F.ui.mesg(this.iteration_info(new_chi2) + format1("  lambda=%.5g", lambda)
                  + "  iter #" + iter);
      if (new_chi2 < chi2) {
        const rel_change = (chi2 - new_chi2) / chi2;
        chi2 = new_chi2;
        best = this.temp_beta.slice();
        if (rel_change < stop_rel || chi2 === 0) {
          small_change_counter++;
          if (small_change_counter >= 2 || chi2 === 0) {
            F.msg("... converged.");
            break;
          }
        } else small_change_counter = 0;
        this.compute_derivatives(best, this.fitted_datas, this.alpha, this.beta);
        lambda /= st.lm_lambda_down_factor;
      } else { // worse fitting
        if (lambda > max_lambda) {
          F.msg("In L-M method: lambda=" + S(lambda) + " > " + S(max_lambda) + ", stopped.");
          break;
        }
        lambda *= st.lm_lambda_up_factor;
      }
      this.iteration_plot(best, chi2);
    }
    best_a.length = 0;
    best_a.push(...best);
    return chi2;
  }

  // puts result into temp_beta
  private prepare_next_parameters(lambda: number, a: number[]): void {
    const na = this.na, F = this.F;
    const temp_alpha = this.alpha.slice();
    for (let j = 0; j < na; j++) temp_alpha[na * j + j] *= (1.0 + lambda);
    this.temp_beta = this.beta.slice();
    if (F.get_verbosity() > 2) { // level: debug
      F.ui.mesg(format_matrix(this.temp_beta, 1, na, "beta"));
      F.ui.mesg(format_matrix(temp_alpha, na, na, "alpha'"));
    }
    // Matrix solution (Ax=b)  temp_alpha * da == temp_beta
    jordan_solve(temp_alpha, this.temp_beta, na);
    for (let i = 0; i < na; i++) this.temp_beta[i] = a[i] + this.temp_beta[i];
    if (F.get_verbosity() >= 2) this.output_tried_parameters(this.temp_beta);
  }

  // pre: update_par_usage()
  override get_covariance_matrix(datas: Data[]): number[] {
    this.update_par_usage(datas);
    const na = this.na;
    const alpha = new Array<number>(na * na).fill(0);
    const beta = new Array<number>(na).fill(0);
    this.compute_derivatives(this.F.mgr.parameters, datas, alpha, beta);
    // To avoid singular matrix, put fake values corresponding to unused parameters.
    for (let i = 0; i < na; ++i) if (!this.par_usage[i]) alpha[i * na + i] = 1;
    // We may have unused parameters with par_usage[] set true, e.g. SplitGaussian
    // with center < min(active x) will have hwhm1 unused. Find them.
    const undef: number[] = [];
    for (let i = 0; i < na; ++i) {
      let has_nonzero = false;
      for (let j = 0; j < na; j++) if (alpha[na * i + j] !== 0) { has_nonzero = true; break; }
      if (!has_nonzero) { undef.push(i); alpha[i * na + i] = 1; }
    }
    // the covariance matrix C = alpha^-1
    invert_matrix(alpha, na);
    for (const i of undef) alpha[i * na + i] = 0;
    return alpha;
  }

  override get_standard_errors(datas: Data[]): number[] {
    const wssr = this.compute_wssr(this.F.mgr.parameters, datas, true);
    const dof = this.get_dof(datas);
    const alpha = this.get_covariance_matrix(datas);
    const na = this.na;
    const errors = new Array<number>(na);
    // `na' was set by get_dof() above, from update_par_usage()
    for (let i = 0; i < na; ++i) errors[i] = Math.sqrt(wssr / dof * alpha[i * na + i]);
    return errors;
  }
}

interface Vertex { a: number[]; wssr: number; }

/// Nelder-Mead simplex method
export class NMfit extends Fit {
  private vertices: Vertex[] = [];
  private best = 0;
  private s_worst = 0; // second worst
  private worst = 0;
  private coord_sum: number[] = [];
  private volume_factor = 1;

  private compute_v(v: Vertex): void { v.wssr = this.compute_wssr(v.a, this.fitted_datas); }

  private init(): void {
    const st = this.F.get_settings(), na = this.na;
    const move_all = st.nm_move_all;
    const distrib = st.nm_distribution[0];
    const factor = st.nm_move_factor;
    // 1. all n+1 vertices are the same
    this.vertices = [];
    for (let i = 0; i <= na; ++i) this.vertices.push({ a: this.a_orig.slice(), wssr: 0 });
    // 2. na of na+1 vertices has one coordinate changed; computing WSSR
    for (let i = 0; i < na; ++i) {
      this.vertices[i + 1].a[i] = this.draw_a_from_distribution(i, distrib, factor);
      if (move_all) {
        const d2 = (this.vertices[i + 1].a[i] - this.vertices[0].a[i]) / 2;
        for (const j of this.vertices) j.a[i] -= d2;
      }
    }
    for (const v of this.vertices) this.compute_v(v);
    // 3.
    this.find_best_worst();
    this.compute_coord_sum();
    this.volume_factor = 1;
  }

  private find_best_worst(): void {
    const v = this.vertices;
    if (v[0].wssr < v[1].wssr) { this.worst = 1; this.s_worst = this.best = 0; }
    else { this.worst = 0; this.s_worst = this.best = 1; }
    for (let i = 0; i < v.length; ++i) {
      if (v[i].wssr < v[this.best].wssr) this.best = i;
      if (v[i].wssr > v[this.worst].wssr) { this.s_worst = this.worst; this.worst = i; }
      else if (v[i].wssr > v[this.s_worst].wssr && i !== this.worst) this.s_worst = i;
    }
  }

  protected run_method(best_a: number[]): number {
    this.init();
    const convergence = this.F.get_settings().nm_convergence;
    for (let iter = 0; !this.termination_criteria(iter, convergence); ++iter) {
      this.change_simplex();
      this.find_best_worst();
      this.iteration_plot(this.vertices[this.best].a, this.vertices[this.best].wssr);
    }
    best_a.length = 0;
    best_a.push(...this.vertices[this.best].a);
    return this.vertices[this.best].wssr;
  }

  private change_simplex(): void {
    const v = this.vertices, na = this.na;
    const t = this.try_new_worst(-1);
    if (t <= v[this.best].wssr) this.try_new_worst(2);
    else if (t >= v[this.s_worst].wssr) {
      const old = v[this.worst].wssr;
      const t2 = this.try_new_worst(0.5);
      if (t2 >= old) { // than multiple contraction
        for (let i = 0; i < v.length; ++i) {
          if (i === this.best) continue;
          for (let j = 0; j < na; ++j) v[i].a[j] = (v[i].a[j] + v[this.best].a[j]) / 2;
          this.compute_v(v[i]);
          this.volume_factor *= 0.5;
        }
        this.compute_coord_sum();
      }
    }
  }

  // extrapolates by a factor f through the face of the simplex across from
  // the high point, tries it, and replaces the high point if the new point is better.
  private try_new_worst(f: number): number {
    const na = this.na, worst = this.vertices[this.worst];
    const t: Vertex = { a: new Array<number>(na), wssr: 0 };
    const f1 = (1 - f) / na;
    const f2 = f1 - f;
    for (let i = 0; i < na; ++i) t.a[i] = this.coord_sum[i] * f1 - worst.a[i] * f2;
    this.compute_v(t);
    if (t.wssr < worst.wssr) {
      for (let i = 0; i < na; ++i) this.coord_sum[i] += t.a[i] - worst.a[i];
      this.vertices[this.worst] = t;
      this.volume_factor *= f;
    }
    return t.wssr;
  }

  private compute_coord_sum(): void {
    this.coord_sum = new Array<number>(this.na).fill(0);
    for (let i = 0; i < this.na; ++i) for (const j of this.vertices) this.coord_sum[i] += j.a[i];
  }

  private termination_criteria(iter: number, convergence: number): boolean {
    const F = this.F;
    const best = this.vertices[this.best], worst = this.vertices[this.worst];
    if (F.get_verbosity() >= 1)
      F.ui.mesg("#" + iter + " (ev:" + this.evaluations + "): best:" + S(best.wssr)
                + " worst:" + S(worst.wssr) + ", " + S(this.vertices[this.s_worst].wssr)
                + " [V * |" + S(this.volume_factor) + "|]");
    let stop = false;
    if (this.volume_factor === 1 && iter !== 0) {
      F.msg("Simplex got stuck.");
      stop = true;
    }
    this.volume_factor = 1;
    if (this.common_termination_criteria()) stop = true;
    if (is_zero(worst.wssr)) {
      F.msg("All vertices have WSSR < epsilon=" + S(eps.v));
      return true;
    }
    const r_diff = 2 * (worst.wssr - best.wssr) / (best.wssr + worst.wssr);
    if (r_diff < convergence) {
      F.msg("Relative difference between worst and best vertex is only " + S(r_diff) + ". Stop");
      stop = true;
    }
    return stop;
  }
}
