// Peak shape in Finger, Cox and Jephcoat model, J. Appl. Cryst. (1994) 27, 892,
// with improvements to the derivative calculations, see J. R. Hester,
// J. Appl. Cryst. (2013) 46, 1219-1220, http://dx.doi.org/10.1107/S0021889813016233
// Ported from f_fcjasym.h / f_fcjasym.cpp. Author: James Hester. Licence: GPL-2.0-or-later.
import { Func } from "./func.ts";

/// positive nodes and weights of n-point Gauss-Legendre quadrature (n even).
/// The C++ has them as a table for n=1024; here they are computed (Newton's method).
function gauss_legendre(n: number): [number[], number[]] {
  const x: number[] = [], w: number[] = [];
  for (let i = 0; i < n / 2; i++) {
    let z = Math.cos(Math.PI * (i + 0.75) / (n + 0.5));
    let pp = 0;
    for (let it = 0; it < 100; it++) {
      let p1 = 1, p2 = 0;
      for (let j = 1; j <= n; j++) {
        const p3 = p2;
        p2 = p1;
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j;
      }
      pp = n * (z * p1 - p2) / (z * z - 1);
      const dz = p1 / pp;
      z -= dz;
      if (Math.abs(dz) < 1e-16) break;
    }
    x.push(z);
    w.push(2 / ((1 - z * z) * pp * pp));
  }
  return [x.reverse(), w.reverse()]; // ascending x, like the C++ table
}
const [x1024, w1024] = gauss_legendre(1024);

const sq = (a: number) => a * a;
const radians = Math.PI / 180;

export class FuncFCJAsymm extends Func {
  private twopsiinfl = 0;
  private twopsimin = 0;
  private cent_rad = 0;
  private delta_n_neg = new Float64Array(512);
  private delta_n_pos = new Float64Array(512);
  private weight_neg = new Float64Array(512);
  private weight_pos = new Float64Array(512);
  private denom = 0;           // denominator constant for given parameters
  private denom_unscaled = 0;  // denominator for x-axis in radians
  private df_ds_factor = 0;    // derivative with respect to denominator
  private df_dh_factor = 0;

  /// The integral of the FCJ weight function; twotheta and twopsi in radians.
  /// The limit as twopsi -> twotheta is pi/2. Callers apply the 1/(2 h_l) factor.
  private dfunc_int(twopsi: number, twotheta: number): number {
    if (twopsi === 0) return 0;
    if (Math.abs(twopsi - twotheta) < 1e-8) return Math.PI / 2;
    const stwopsi = Math.sin(twopsi), stwoth = Math.sin(twotheta), ctwoth = Math.cos(twotheta);
    return 0.5 * (Math.asin((2 * ctwoth * ctwoth + 2 * stwopsi - 2) / (Math.abs(2 * stwopsi - 2) * stwoth))
                - Math.asin((2 * ctwoth * ctwoth - 2 * stwopsi - 2) / (Math.abs(2 * stwopsi + 2) * stwoth)));
  }

  override more_precomputations(): void {
    const av = this.av;
    this.denom = 0;
    const cent_rad = this.cent_rad = av[1] * radians;
    // If either of the below give a cosine greater than one, set to 0
    // Handle extrema by setting twopsimin to appropriate limit
    this.twopsimin = 0;
    if (cent_rad > Math.PI / 2) this.twopsimin = Math.PI;
    const cospsimin = Math.cos(cent_rad) * Math.sqrt(sq(av[4] + av[5]) + 1);
    if (Math.abs(cospsimin) < 1) this.twopsimin = Math.acos(cospsimin);
    this.twopsiinfl = 0;
    const cospsiinfl = Math.cos(cent_rad) * Math.sqrt(sq(av[4] - av[5]) + 1);
    if (Math.abs(cospsiinfl) < 1) this.twopsiinfl = Math.acos(cospsiinfl);
    const twopsimin = this.twopsimin, twopsiinfl = this.twopsiinfl;
    if (av[4] === 0 && av[5] === 0) { this.denom = 1; return; }
    // The denominator for the FCJ expression can be calculated analytically,
    // in terms of the integral of the weight function, dfunc_int.
    const u = 0.5 * this.dfunc_int(twopsimin, cent_rad) / av[4];
    const v = 0.5 * this.dfunc_int(twopsiinfl, cent_rad) / av[4];
    this.denom_unscaled = 2 * Math.min(av[5], av[4]) * (Math.PI / (4 * av[4]) - v) + (av[4] + av[5]) * (v - u)
      - (1 / (2 * av[4])) * 0.5 * (Math.log(Math.abs(Math.sin(twopsiinfl) + 1)) - Math.log(Math.abs(Math.sin(twopsiinfl) - 1))
                                   - Math.log(Math.abs(Math.sin(twopsimin) + 1)) + Math.log(Math.abs(Math.sin(twopsimin) - 1)));
    // Scale to [-1,1] interval of G-L integration
    this.denom = this.denom_unscaled * 2 / Math.abs(cent_rad - twopsimin);
    // analytic derivatives of the integral of D with respect to h_l and s_l
    const uu = this.dfunc_int(twopsiinfl, cent_rad);
    const vv = this.dfunc_int(twopsimin, cent_rad);
    this.df_dh_factor = (1 / (2 * av[4])) * (uu - vv) - (1 / av[4]) * this.denom_unscaled;
    if (av[4] < av[5]) {
      this.df_dh_factor += (1 / (2 * av[4])) * (Math.PI - 2 * uu);
      this.df_ds_factor = (1 / (2 * av[4])) * (uu - vv);
    } else this.df_ds_factor = (1 / (2 * av[4])) * (Math.PI - (uu + vv));
    // Precalculate the x and hfunc coefficients
    const weight = (delta: number) => {
      const hfunc = Math.sqrt(sq(Math.cos(delta)) / sq(Math.cos(cent_rad)) - 1);
      const w = Math.abs(Math.cos(delta)) > Math.abs(Math.cos(twopsiinfl))
        ? av[4] + av[5] - hfunc : 2 * Math.min(av[4], av[5]);
      return w / (2 * av[4] * hfunc * Math.abs(Math.cos(delta)));
    };
    for (let pt = 0; pt < 512; pt++) {
      this.delta_n_neg[pt] = (cent_rad + twopsimin) / 2 - (cent_rad - twopsimin) * x1024[pt] / 2;
      this.delta_n_pos[pt] = (cent_rad + twopsimin) / 2 + (cent_rad - twopsimin) * x1024[pt] / 2;
      // with Gauss-Legendre weights applied
      this.weight_neg[pt] = weight(this.delta_n_neg[pt]) * w1024[pt];
      this.weight_pos[pt] = weight(this.delta_n_pos[pt]) * w1024[pt];
    }
  }

  override get_nonzero_range(level: number): [number, number] | null {
    const av = this.av;
    if (level === 0) return null;
    else if (Math.abs(level) >= Math.abs(av[0])) return [0, 0];
    // As for Pseudo-Voigt, allow 4 half-widths for Gaussian
    const pvw = av[2] * (Math.sqrt(Math.abs(av[0] / (level * Math.PI * av[2]) - 1)) + 4);
    // The first non-zero point occurs when the convoluting PV reaches twopsimin;
    // the last when the convoluting PV moves completely past the centre
    if (av[1] < 90) return [this.twopsimin * 180 / Math.PI - pvw, av[1] + pvw];
    return [av[1] - pvw, this.twopsimin * 180 / Math.PI + pvw];
  }

  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null { return this.av[0]; }
  override get_fwhm(): number | null { return 2 * Math.abs(this.av[2]); }

  // Pseudo-Voigt with scaling factors as used in crystallography.
  private fcj_psv(x: number, location: number, fwhm: number, mixing: number): number {
    const xa1a2 = (location - x) / fwhm;
    const ex = Math.exp(-4 * Math.LN2 * xa1a2 * xa1a2) * Math.sqrt(4 * Math.LN2 / Math.PI) / fwhm;
    const lor = 2 / (Math.PI * fwhm * (1 + 4 * xa1a2 * xa1a2));
    return (1 - mixing) * ex + mixing * lor;
  }

  protected override val(x: number): number {
    const av = this.av;
    let numer = 0;
    const fwhm_rad = av[2] * 2 * Math.PI / 180; // Fityk uses hwhm, we use fwhm
    if ((av[4] === 0 && av[5] === 0) || this.cent_rad === Math.PI / 2) // Plain PseudoVoigt
      numer = this.fcj_psv(x * radians, this.cent_rad, fwhm_rad, av[3]);
    else // the sum over 1024 Gauss-Legendre points: negative and positive sides
      for (let pt = 0; pt < 512; pt++) {
        numer += this.weight_neg[pt] * this.fcj_psv(this.delta_n_neg[pt], x * radians, fwhm_rad, av[3]);
        numer += this.weight_pos[pt] * this.fcj_psv(this.delta_n_pos[pt], x * radians, fwhm_rad, av[3]);
      }
    // Radians scale below to make up for fwhm_rad in denominator of PV function
    return av[0] * Math.PI / 180 * numer / this.denom;
  }

  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    const cent_rad = this.cent_rad, denom = this.denom, denom_unscaled = this.denom_unscaled;
    const fwhm_rad = av[2] * 2 * Math.PI / 180;
    const cos_infl = Math.abs(Math.cos(this.twopsiinfl));
    let numer = 0;
    let sumWdGdh = 0; // derivative with respect to H/L
    let sumWdGds = 0; // derivative with respect to S/L
    let sumWdRdG = 0; // sum w_i * dR/dgamma * W(delta,twotheta)/H
    let sumWdRde = 0; // as above with dR/deta
    let sumWdRdt = 0; // as above with dR/d2theta
    // parameters are height,centre,hwhm,eta (mixing),H/L,S/L
    for (let pt = 0; pt < 512; pt++) {
      for (let side = 0; side < 2; side++) {
        const delta = side === 0 ? this.delta_n_neg[pt] : this.delta_n_pos[pt];
        const weight = side === 0 ? this.weight_neg[pt] : this.weight_pos[pt];
        const xa1a2 = (x * radians - delta) / fwhm_rad;
        const facta = -4 * Math.LN2 * xa1a2;
        const ex = Math.exp(facta * xa1a2) * Math.sqrt(4 * Math.LN2 / Math.PI) / fwhm_rad;
        const lor = 2 / (Math.PI * fwhm_rad * (1 + 4 * xa1a2 * xa1a2));
        const psvval = av[0] * ((1 - av[3]) * ex + av[3] * lor);
        numer += weight * psvval;
        const hfunc = 1 / (2 * av[4] * Math.sqrt(sq(Math.cos(delta)) / sq(Math.cos(cent_rad)) - 1));
        // pseudo-voigt derivatives: first fwhm. The parameter is expressed in
        // degrees, but our calculations use radians, so we scale at the end.
        let dRdg = ex / fwhm_rad * (-1 + -2 * facta * xa1a2); // gaussian part
        dRdg = av[0] * ((1 - av[3]) * dRdg + av[3] * (-1 * lor / fwhm_rad
                 + 16 * xa1a2 * xa1a2 / (Math.PI * (fwhm_rad * fwhm_rad)) * 1 / sq(1 + 4 * xa1a2 * xa1a2)));
        const dRde = av[0] * (lor - ex); // with respect to mixing
        const dRdtt = -1 * av[0] * ((1 - av[3]) * 2 * ex * facta / fwhm_rad
                                    - av[3] * lor * 8 * xa1a2 / (fwhm_rad * (1 + 4 * xa1a2 * xa1a2)));
        // d(FCJ)/d(param) = sum w[i]*dR/d(param) * W/H(delta)
        sumWdRdG += weight * dRdg;
        sumWdRde += weight * dRde;
        sumWdRdt += weight * dRdtt;
        // The derivative for h_l includes the convolution of dfunc with PV only
        // up to twopsiinfl when s_l < h_l as it is zero above this limit, and
        // likewise for s_l when h_l < s_l. The derivative for peak "centre"
        // ignores the contribution from changes in the weighting function.
        const angpt = Math.cos(delta);
        const dconvol = w1024[pt] * psvval * hfunc / Math.abs(angpt);
        if (Math.abs(angpt) > cos_infl) { // further from centre than psi_infl
          sumWdGdh += dconvol;
          sumWdGds += dconvol;
        }
        if (Math.abs(angpt) < cos_infl) { // closer to centre than psi_infl
          if (av[5] < av[4]) sumWdGds += 2 * dconvol; // H_L is larger
          else sumWdGdh += 2 * dconvol;               // S_L is larger
        }
      }
    }
    // Numerically integrated terms are scaled back to the correct interval;
    // the scale factor cancels for numer/denom, but not for e.g. numer/denom^2
    dy_dv[0] = Math.PI / 180 * numer / (av[0] * denom);       // height (numer contains height)
    dy_dv[1] = Math.PI * Math.PI / (180 * 180) * sumWdRdt / denom;     // peak position in degrees
    dy_dv[2] = 2 * Math.PI * Math.PI / (180 * 180) * sumWdRdG / denom; // fwhm/2 is hwhm, in degrees
    dy_dv[3] = Math.PI / 180 * sumWdRde / denom;              // mixing
    dy_dv[4] = Math.PI / 180 * (sumWdGdh / denom - 1 / av[4] * numer / denom
                                - this.df_dh_factor * numer / (denom_unscaled * denom)); // h_l
    dy_dv[5] = Math.PI / 180 * (sumWdGds / denom - this.df_ds_factor * numer / (denom * denom_unscaled)); // s_l
    this.dy_dx = -1 * dy_dv[1];
    return Math.PI / 180 * numer / denom;
  }
}
