// Wrapper around MPFIT (the "mpfit" fitting method). Ported from CMPfit.h / CMPfit.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { Fit, count_points } from "./fit.ts";
import type { Data } from "./data.ts";
import { MP_ERR_BOUNDS, MP_ERR_DOF, MP_ERR_INITBOUNDS, MP_ERR_INPUT, MP_ERR_MEMORY, MP_ERR_NAN,
         MP_ERR_NFREE, MP_ERR_NPOINTS, MP_ERR_FUNC, MP_ERR_PARAM, MP_FTOL, MP_GTOL, MP_MAXITER,
         MP_NO_ITER, MP_OK_BOTH, MP_OK_CHI, MP_OK_DIR, MP_OK_PAR, MP_XTOL, mpfit } from "./mpfit.ts";
import type { MpConfig, MpPar, MpResult } from "./mpfit.ts";

function mpstatus_to_string(n: number): string {
  switch (n) {
    case MP_ERR_INPUT: return "General input parameter error";
    case MP_ERR_NAN: return "User function produced non-finite values";
    case MP_ERR_FUNC: return "No user function was supplied";
    case MP_ERR_NPOINTS: return "No user data points were supplied";
    case MP_ERR_NFREE: return "No free parameters";
    case MP_ERR_MEMORY: return "Memory allocation error";
    case MP_ERR_INITBOUNDS: return "Initial values inconsistent w constraints";
    case MP_ERR_BOUNDS: return "Initial constraints inconsistent";
    case MP_ERR_PARAM: return "General input parameter error";
    case MP_ERR_DOF: return "Not enough degrees of freedom";
    // Potential success status codes
    case MP_OK_CHI: return "Convergence in chi-square value";
    case MP_OK_PAR: return "Convergence in parameter value";
    case MP_OK_BOTH: return "Convergence in chi2 and parameter value";
    case MP_OK_DIR: return "Convergence in orthogonality";
    case MP_MAXITER: return "Maximum number of evaluations reached";
    case MP_FTOL: return "ftol is too small; no further improvement";
    case MP_XTOL: return "xtol is too small; no further improvement";
    case MP_GTOL: return "gtol is too small; no further improvement";
    // user-defined codes
    case -1: return "One of user-defined criteria stopped fitting.";
    default: return "unexpected status code";
  }
}

const zero_result = (): MpResult => ({
  bestnorm: 0, orignorm: 0, niter: 0, nfev: 0, status: 0, npar: 0, nfree: 0, npegged: 0,
  nfunc: 0, xerror: null, covar: null });

// 0 value means default
const init_config = (): MpConfig => ({
  ftol: 0, xtol: 0, gtol: 1e-100, stepfactor: 0, covtol: 0, maxiter: 0, maxfev: 0, nprint: 0,
  douserscale: 0, nofinitecheck: 0 });

/// Wrapper around CMPFIT
export class MPfit extends Fit {
  private mp_conf = init_config();
  private result = zero_result();

  private run_mpfit(datas: Data[], parameters: number[], param_usage: boolean[], a: number[]): number {
    const F = this.F;
    for (let i = 0; i !== parameters.length; ++i) a[i] = parameters[i];
    const pars: MpPar[] = param_usage.map(u => ({ fixed: !u, limited: [false, false], limits: [0, 0] }));
    if (F.get_settings().box_constraints) {
      for (let i = 0; i < parameters.length; ++i) {
        const v = F.mgr.gpos_to_var(i);
        if (!v.domain.lo_inf()) { pars[i].limited[0] = true; pars[i].limits[0] = v.domain.lo; }
        if (!v.domain.hi_inf()) { pars[i].limited[1] = true; pars[i].limits[1] = v.domain.hi; }
      }
    }
    // the callback uses fitted_datas, like in the C++
    const saved = this.fitted_datas;
    this.fitted_datas = datas;
    try {
      return mpfit((_m, _npar, par, deviates, derivs) => {
        // MP_NO_ITER is used only to calculate covariance matrix
        if (this.mp_conf.maxiter !== MP_NO_ITER && this.common_termination_criteria())
          return -1; // error code reserved for user function
        if (F.get_verbosity() >= 1) this.output_tried_parameters(par);
        if (!derivs) this.compute_deviates(par, deviates);
        else this.compute_derivatives_mp(par, this.fitted_datas, derivs, deviates);
        return 0;
      }, count_points(datas), parameters.length, a, pars, this.mp_conf, this.result);
    } finally { this.fitted_datas = saved; }
  }

  protected run_method(best_a: number[]): number {
    const st = this.F.get_settings();
    this.mp_conf = init_config();
    this.mp_conf.maxiter = -2; // can't use 0 or 1 here (0=default, -1=MP_NO_ITER)
    this.mp_conf.maxfev = this.max_eval - 1; // MPFIT has 1 evaluation extra
    this.mp_conf.ftol = st.ftol_rel;
    this.mp_conf.xtol = st.xtol_rel;
    this.result = zero_result();
    best_a.length = 0;
    const status = this.run_mpfit(this.fitted_datas, this.a_orig, this.par_usage, best_a);
    this.F.msg("mpfit status: " + mpstatus_to_string(status));
    return this.result.bestnorm;
  }

  // pre: update_par_usage()
  override get_covariance_matrix(datas: Data[]): number[] {
    this.update_par_usage(datas);
    const na = this.na;
    this.mp_conf = init_config();
    this.mp_conf.maxiter = MP_NO_ITER;
    this.result = zero_result();
    const alpha = this.result.covar = new Array<number>(na * na).fill(0);
    this.run_mpfit(datas, this.F.mgr.parameters, this.par_usage, []);
    this.result.covar = null;
    return alpha;
  }

  // pre: update_par_usage()
  override get_standard_errors(datas: Data[]): number[] {
    const wssr = this.compute_wssr(this.F.mgr.parameters, datas, true);
    const err_factor = Math.sqrt(wssr / this.get_dof(datas));
    // `na' was set by get_dof() above, from update_par_usage()
    this.mp_conf = init_config();
    this.mp_conf.maxiter = MP_NO_ITER;
    this.result = zero_result();
    const errors = this.result.xerror = new Array<number>(this.na).fill(0);
    this.run_mpfit(datas, this.F.mgr.parameters, this.par_usage, []);
    this.result.xerror = null;
    return errors.map(e => e * err_factor);
  }
}
