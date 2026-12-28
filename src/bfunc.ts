// Built-in function definitions. Ported from bfunc.h / bfunc.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
// The val()/der() bodies were converted from the CALCULATE_* blocks of bfunc.cpp
// by a script; the Voigt functions run in double precision (float in C++).
/* eslint-disable prefer-const */
import { eps } from "./common.ts";
import { Func } from "./func.ts";
import { humdev, humlik } from "./voigt.ts";
import { erfc, get_interpolation_segment, get_linear_interpolation, get_spline_interpolation,
         lgamma, prepare_spline_interpolation } from "./numfuncs.ts";
import type { PointD, PointQ } from "./numfuncs.ts";

type Range = [number, number] | null;

export class FuncConstant extends Func {
  override calculate_value_in_range(_xx: number[], yy: number[], first: number, last: number): void {
    for (let i = first; i < last; ++i) yy[i] += this.av[0];
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
        dy_dv[0] = 1.;
    this.dy_dx = 0;
    return av[0];
  }
}

export class FuncLinear extends Func {
  protected override val(x: number): number {
    const av = this.av;
    return av[0] + x*av[1];
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    dy_dv[0] = 1.;
    dy_dv[1] = x;
    this.dy_dx = av[1];
    return av[0] + x*av[1];
  }
}

export class FuncQuadratic extends Func {
  protected override val(x: number): number {
    const av = this.av;
    return av[0] + x*av[1] + x*x*av[2];
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    dy_dv[0] = 1.;
    dy_dv[1] = x;
    dy_dv[2] = x*x;
    this.dy_dx = av[1] + 2*x*av[2];
    return av[0] + x*av[1] + x*x*av[2];
  }
}

export class FuncCubic extends Func {
  protected override val(x: number): number {
    const av = this.av;
    return av[0] + x*av[1] + x*x*av[2] + x*x*x*av[3];
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    dy_dv[0] = 1.;
    dy_dv[1] = x;
    dy_dv[2] = x*x;
    dy_dv[3] = x*x*x;
    this.dy_dx = av[1] + 2*x*av[2] + 3*x*x*av[3];
    return av[0] + x*av[1] + x*x*av[2] + x*x*x*av[3];
  }
}

export class FuncPolynomial4 extends Func {
  protected override val(x: number): number {
    const av = this.av;
    return av[0] + x*av[1] + x*x*av[2] + x*x*x*av[3]
                                          + x*x*x*x*av[4];
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    dy_dv[0] = 1.;
    dy_dv[1] = x;
    dy_dv[2] = x*x;
    dy_dv[3] = x*x*x;
    dy_dv[4] = x*x*x*x;
    this.dy_dx = av[1] + 2*x*av[2] + 3*x*x*av[3] + 4*x*x*x*av[4];
    return av[0] + x*av[1] + x*x*av[2] + x*x*x*av[3]
                                      + x*x*x*x*av[4];
  }
}

export class FuncPolynomial5 extends Func {
  protected override val(x: number): number {
    const av = this.av;
    return av[0] + x*av[1] + x*x*av[2]
                       + x*x*x*av[3] + x*x*x*x*av[4] + x*x*x*x*x*av[5];
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    dy_dv[0] = 1.;
    dy_dv[1] = x;
    dy_dv[2] = x*x;
    dy_dv[3] = x*x*x;
    dy_dv[4] = x*x*x*x;
    dy_dv[5] = x*x*x*x*x;
    this.dy_dx = av[1] + 2*x*av[2] + 3*x*x*av[3] + 4*x*x*x*av[4]
               + 5*x*x*x*x*av[5];
    return av[0] + x*av[1] + x*x*av[2]
                          + x*x*x*av[3] + x*x*x*x*av[4] + x*x*x*x*x*av[5];
  }
}

export class FuncPolynomial6 extends Func {
  protected override val(x: number): number {
    const av = this.av;
    return av[0] + x*av[1] + x*x*av[2] + x*x*x*av[3] +
                        x*x*x*x*av[4] + x*x*x*x*x*av[5] + x*x*x*x*x*x*av[6];
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    dy_dv[0] = 1.;
    dy_dv[1] = x;
    dy_dv[2] = x*x;
    dy_dv[3] = x*x*x;
    dy_dv[4] = x*x*x*x;
    dy_dv[5] = x*x*x*x*x;
    dy_dv[6] = x*x*x*x*x*x;
    this.dy_dx = av[1] + 2*x*av[2] + 3*x*x*av[3] + 4*x*x*x*av[4]
                + 5*x*x*x*x*av[5] + 6*x*x*x*x*x*av[6];
    return av[0] + x*av[1] + x*x*av[2] + x*x*x*av[3] +
                        x*x*x*x*av[4] + x*x*x*x*x*av[5] + x*x*x*x*x*x*av[6];
  }
}

/// range for peaks whose half-width at given level is w
function peak_range(level: number, av: number[], w: () => number): Range {
  if (level === 0) return null;
  else if (Math.abs(level) >= Math.abs(av[0])) return [0, 0];
  const t = w();
  return [av[1] - t, av[1] + t];
}

export class FuncGaussian extends Func {
  override more_precomputations(): void {
    if (Math.abs(this.av[2]) < eps.v) this.av[2] = eps.v;
  }
  protected override val(x: number): number {
    const av = this.av;
    let xa1a2 = (x - av[1]) / av[2];
    let ex = Math.exp(- Math.LN2 * xa1a2 * xa1a2);
    return av[0] * ex;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let xa1a2 = (x - av[1]) / av[2];
    let ex = Math.exp(- Math.LN2 * xa1a2 * xa1a2);
    dy_dv[0] = ex;
    let dcenter = 2 * Math.LN2 * av[0] * ex * xa1a2 / av[2];
    dy_dv[1] = dcenter;
    dy_dv[2] = dcenter * xa1a2;
    this.dy_dx = -dcenter;
    return av[0]*ex;
  }
  override get_nonzero_range(level: number): Range {
    const av = this.av;
    return peak_range(level, av, () => Math.sqrt(Math.log(Math.abs(av[0] / level)) / Math.LN2) * av[2]);
  }
  override is_symmetric(): boolean { return true; }
  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null { return this.av[0]; }
  override get_fwhm(): number | null { return 2 * Math.abs(this.av[2]); }
  override get_area(): number | null {
    return this.av[0] * Math.abs(this.av[2]) * Math.sqrt(Math.PI / Math.LN2);
  }
}

export class FuncSplitGaussian extends Func {
  override more_precomputations(): void {
    if (Math.abs(this.av[2]) < eps.v) this.av[2] = eps.v;
    if (Math.abs(this.av[3]) < eps.v) this.av[3] = eps.v;
  }
  protected override val(x: number): number {
    const av = this.av;
    let hwhm = (x < av[1] ? av[2] : av[3]);
    let xa1a2 = (x - av[1]) / hwhm;
    let ex = Math.exp(- Math.LN2 * xa1a2 * xa1a2);
    return av[0] * ex;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let hwhm = (x < av[1] ? av[2] : av[3]);
    let xa1a2 = (x - av[1]) / hwhm;
    let ex = Math.exp(- Math.LN2 * xa1a2 * xa1a2);
    dy_dv[0] = ex;
    let dcenter = 2 * Math.LN2 * av[0] * ex * xa1a2 / hwhm;
    dy_dv[1] = dcenter;
    if (x < av[1]) {
        dy_dv[2] = dcenter * xa1a2;
        dy_dv[3] = 0;
    } else {
        dy_dv[2] = 0;
        dy_dv[3] = dcenter * xa1a2;
    }
    this.dy_dx = -dcenter;
    return av[0]*ex;
  }
  override get_nonzero_range(level: number): Range {
    const av = this.av;
    if (level === 0) return null;
    else if (Math.abs(level) >= Math.abs(av[0])) return [0, 0];
    const t = Math.sqrt(Math.log(Math.abs(av[0] / level)) / Math.LN2);
    return [av[1] - t * av[2], av[1] + t * av[3]];
  }
  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null { return this.av[0]; }
  override get_fwhm(): number | null { return Math.abs(this.av[2]) + Math.abs(this.av[3]); }
  override get_area(): number | null {
    const av = this.av;
    return av[0] * (Math.abs(av[2]) + Math.abs(av[3])) / 2 * Math.sqrt(Math.PI / Math.LN2);
  }
}

export class FuncLorentzian extends Func {
  override more_precomputations(): void {
    if (Math.abs(this.av[2]) < eps.v) this.av[2] = eps.v;
  }
  protected override val(x: number): number {
    const av = this.av;
    let xa1a2 = (x - av[1]) / av[2];
    let inv_denomin = 1. / (1 + xa1a2 * xa1a2);
    return av[0] * inv_denomin;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let xa1a2 = (x - av[1]) / av[2];
    let inv_denomin = 1. / (1 + xa1a2 * xa1a2);
    dy_dv[0] = inv_denomin;
    let dcenter = 2 * av[0] * xa1a2 / av[2] * inv_denomin * inv_denomin;
    dy_dv[1] = dcenter;
    dy_dv[2] = dcenter * xa1a2;
    this.dy_dx = -dcenter;
    return av[0] * inv_denomin;
  }
  override get_nonzero_range(level: number): Range {
    const av = this.av;
    return peak_range(level, av, () => Math.sqrt(Math.abs(av[0] / level) - 1) * av[2]);
  }
  override is_symmetric(): boolean { return true; }
  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null { return this.av[0]; }
  override get_fwhm(): number | null { return 2 * Math.abs(this.av[2]); }
  override get_area(): number | null { return this.av[0] * Math.abs(this.av[2]) * Math.PI; }
}

export class FuncPearson7 extends Func {
  override more_precomputations(): void {
    const av = this.av;
    if (Math.abs(av[2]) < eps.v) av[2] = eps.v;
    // not checking for av[3]>0.5 nor even >0
    av[4] = Math.pow(2, 1 / av[3]) - 1;
  }
  protected override val(x: number): number {
    const av = this.av;
    let xa1a2 = (x - av[1]) / av[2];
    let xa1a2sq = xa1a2 * xa1a2;
    let pow_2_1_a3_1 = av[4]; //Math.pow(2, 1. / a3) - 1;
    let denom_base = 1 + xa1a2sq * pow_2_1_a3_1;
    let inv_denomin = Math.pow(denom_base, - av[3]);
    return av[0] * inv_denomin;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let xa1a2 = (x - av[1]) / av[2];
    let xa1a2sq = xa1a2 * xa1a2;
    let pow_2_1_a3_1 = av[4]; //Math.pow(2, 1. / a3) - 1;
    let denom_base = 1 + xa1a2sq * pow_2_1_a3_1;
    let inv_denomin = Math.pow(denom_base, - av[3]);
    dy_dv[0] = inv_denomin;
    let dcenter = 2 * av[0] * av[3] * pow_2_1_a3_1 * xa1a2 * inv_denomin /
                                                      (denom_base * av[2]);
    dy_dv[1] = dcenter;
    dy_dv[2] = dcenter * xa1a2;
    dy_dv[3] = av[0] * inv_denomin * (Math.LN2 * (pow_2_1_a3_1 + 1)
                       * xa1a2sq / (denom_base * av[3]) - Math.log(denom_base));
    this.dy_dx = -dcenter;
    return av[0] * inv_denomin;
  }
  override get_nonzero_range(level: number): Range {
    const av = this.av;
    return peak_range(level, av, () => Math.sqrt((Math.pow(Math.abs(av[0] / level), 1 / av[3]) - 1)
                                                  / (Math.pow(2, 1 / av[3]) - 1)) * av[2]);
  }
  override is_symmetric(): boolean { return true; }
  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null { return this.av[0]; }
  override get_fwhm(): number | null { return 2 * Math.abs(this.av[2]); }
  override get_area(): number | null {
    const av = this.av;
    if (av[3] <= 0.5) return null;
    const g = Math.exp(lgamma(av[3] - 0.5) - lgamma(av[3]));
    return av[0] * 2 * Math.abs(av[2]) * Math.sqrt(Math.PI) * g / (2 * Math.sqrt(av[4]));
  }
}

export class FuncSplitPearson7 extends Func {
  override more_precomputations(): void {
    const av = this.av;
    if (Math.abs(av[2]) < eps.v) av[2] = eps.v;
    if (Math.abs(av[3]) < eps.v) av[3] = eps.v;
    av[6] = Math.pow(2, 1 / av[4]) - 1;
    av[7] = Math.pow(2, 1 / av[5]) - 1;
  }
  protected override val(x: number): number {
    const av = this.av;
    let lr = x < av[1] ? 0 : 1;
    let xa1a2 = (x - av[1]) / av[2+lr];
    let xa1a2sq = xa1a2 * xa1a2;
    let pow_2_1_a3_1 = av[6+lr]; //Math.pow(2, 1./shape) - 1;
    let denom_base = 1 + xa1a2sq * pow_2_1_a3_1;
    let inv_denomin = Math.pow(denom_base, - av[4+lr]);
    return av[0] * inv_denomin;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let lr = x < av[1] ? 0 : 1;
    let hwhm = av[2+lr];
    let shape = av[4+lr];
    let xa1a2 = (x - av[1]) / hwhm;
    let xa1a2sq = xa1a2 * xa1a2;
    let pow_2_1_a3_1 = av[6+lr]; //Math.pow(2, 1./shape) - 1;
    let denom_base = 1 + xa1a2sq * pow_2_1_a3_1;
    let inv_denomin = Math.pow(denom_base, -shape);
    dy_dv[0] = inv_denomin;
    let dcenter = 2 * av[0] * shape * pow_2_1_a3_1 * xa1a2 * inv_denomin /
                                                      (denom_base * hwhm);
    dy_dv[1] = dcenter;
    dy_dv[2] = dy_dv[3] = dy_dv[4] = dy_dv[5] = 0;
    dy_dv[2+lr] = dcenter * xa1a2;
    dy_dv[4+lr] = av[0] * inv_denomin * (Math.LN2 * (pow_2_1_a3_1 + 1)
                           * xa1a2sq / (denom_base * shape) - Math.log(denom_base));
    this.dy_dx = -dcenter;
    return av[0] * inv_denomin;
  }
  override get_nonzero_range(level: number): Range {
    const av = this.av;
    if (level === 0) return null;
    else if (Math.abs(level) >= Math.abs(av[0])) return [0, 0];
    const t1 = (Math.pow(Math.abs(av[0] / level), 1 / av[4]) - 1) / (Math.pow(2, 1 / av[4]) - 1);
    const t2 = (Math.pow(Math.abs(av[0] / level), 1 / av[5]) - 1) / (Math.pow(2, 1 / av[5]) - 1);
    return [av[1] - Math.sqrt(t1) * av[2], av[1] + Math.sqrt(t2) * av[3]];
  }
  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null { return this.av[0]; }
  override get_fwhm(): number | null { return Math.abs(this.av[2]) + Math.abs(this.av[3]); }
  override get_area(): number | null {
    const av = this.av;
    if (av[4] <= 0.5 || av[5] <= 0.5) return null;
    const g1 = Math.exp(lgamma(av[4] - 0.5) - lgamma(av[4]));
    const g2 = Math.exp(lgamma(av[5] - 0.5) - lgamma(av[5]));
    return av[0] * Math.abs(av[2]) * Math.sqrt(Math.PI) * g1 / (2 * Math.sqrt(av[6]))
         + av[0] * Math.abs(av[3]) * Math.sqrt(Math.PI) * g2 / (2 * Math.sqrt(av[7]));
  }
}

export class FuncPseudoVoigt extends Func {
  override more_precomputations(): void {
    if (Math.abs(this.av[2]) < eps.v) this.av[2] = eps.v;
  }
  protected override val(x: number): number {
    const av = this.av;
    let xa1a2 = (x - av[1]) / av[2];
    let ex = Math.exp(- Math.LN2 * xa1a2 * xa1a2);
    let lor = 1. / (1 + xa1a2 * xa1a2);
    let without_height =  (1-av[3]) * ex + av[3] * lor;
    return av[0] * without_height;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let xa1a2 = (x - av[1]) / av[2];
    let ex = Math.exp(- Math.LN2 * xa1a2 * xa1a2);
    let lor = 1. / (1 + xa1a2 * xa1a2);
    let without_height =  (1-av[3]) * ex + av[3] * lor;
    dy_dv[0] = without_height;
    let dcenter = 2 * av[0] * xa1a2 / av[2]
                        * (av[3]*lor*lor + (1-av[3])*Math.LN2*ex);
    dy_dv[1] = dcenter;
    dy_dv[2] = dcenter * xa1a2;
    dy_dv[3] =  av[0] * (lor - ex);
    this.dy_dx = -dcenter;
    return av[0] * without_height;
  }
  override get_nonzero_range(level: number): Range {
    const av = this.av;
    // neglecting Gaussian part and adding 4.0 to compensate it
    return peak_range(level, av, () => (Math.sqrt(av[3] * Math.abs(av[0] / level) - 1) + 4) * av[2]);
  }
  override is_symmetric(): boolean { return true; }
  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null { return this.av[0]; }
  override get_fwhm(): number | null { return 2 * Math.abs(this.av[2]); }
  override get_area(): number | null {
    const av = this.av;
    return av[0] * Math.abs(av[2]) * ((av[3] * Math.PI) + (1 - av[3]) * Math.sqrt(Math.PI / Math.LN2));
  }
}

/// estimation according to
/// http://en.wikipedia.org/w/index.php?title=Voigt_profile&oldid=115518205
///  fV ~= 0.5346fL + sqrt(0.2166 fL^2 + fG^2)
/// (Olivero & Longbothum, 1977, http://dx.doi.org/10.1016/0022-4073(77)90161-3)
/// Voigt parameters used in fityk (gwidth, shape) are equal:
///   gwidth = sqrt(2) * sigma;  shape = gamma / (sqrt(2) * sigma)
function voigt_fwhm(gwidth: number, shape: number): number {
  const sigma = Math.abs(gwidth) / Math.SQRT2;
  const gamma = Math.abs(gwidth) * shape;
  const fG = 2 * sigma * Math.sqrt(2 * Math.LN2);
  const fL = 2 * gamma;
  return 0.5346 * fL + Math.sqrt(0.2165975 * fL * fL + fG * fG);
}

export class FuncVoigt extends Func {
  override more_precomputations(): void {
    const av = this.av;
    const [k, , , dkdy] = humdev(0, Math.abs(av[3]));
    av[4] = 1 / k;
    av[5] = dkdy / k;
    if (Math.abs(av[2]) < eps.v) av[2] = eps.v;
  }
  protected override val(x: number): number {
    const av = this.av;
    // humdev/humlik routines require the y (a3 here) parameter >0.
    let xa1a2 = (x - av[1]) / av[2];
    const k = humlik(xa1a2, Math.abs(av[3]));
    return av[0] * av[4] * k;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    // humdev/humlik routines require with y (a3 here) parameter >0.
    // here Math.abs(av[3]) is used, and dy_dv[3] is negated if av[3]<0.
    let xa1a2 = (x-av[1]) / av[2];
    let a0a4 = av[0] * av[4];
    const [k, , dkdx, dkdy] = humdev(xa1a2, Math.abs(av[3]));
    dy_dv[0] = av[4] * k;
    let dcenter = -a0a4 * dkdx / av[2];
    dy_dv[1] = dcenter;
    dy_dv[2] = dcenter * xa1a2;
    dy_dv[3] = a0a4 * (dkdy - k * av[5]);
    if (av[3] < 0)
        dy_dv[3] = -dy_dv[3];
    this.dy_dx = -dcenter;
    return a0a4 * k;
  }
  override get_nonzero_range(level: number): Range {
    const av = this.av;
    if (level === 0) return null;
    const t = Math.abs(av[0] / level);
    if (t <= 1) return [0, 0];
    // There is no ready-to-use approximation of the Voigt inverse; the sum of
    // the Lorentzian and Gaussian widths is an upper bound at given level.
    const w = (av[3] * Math.sqrt(t - 1) + Math.sqrt(Math.log(t))) * av[2];
    return [av[1] - w, av[1] + w];
  }
  override is_symmetric(): boolean { return true; }
  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null { return this.av[0]; }
  override get_fwhm(): number | null { return voigt_fwhm(this.av[2], this.av[3]); }
  override get_area(): number | null {
    return this.av[0] * Math.abs(this.av[2] * Math.sqrt(Math.PI) * this.av[4]);
  }
  override get_other_prop_names(): string[] { return ["GaussianFWHM", "LorentzianFWHM"]; }
  override get_other_prop(pname: string): number | null {
    if (pname === "GaussianFWHM")
      return 2 * (Math.abs(this.av[2]) / Math.SQRT2) * Math.sqrt(2 * Math.LN2);
    else if (pname === "LorentzianFWHM") return 2 * Math.abs(this.av[2]) * this.av[3];
    return null;
  }
}

export class FuncVoigtA extends Func {
  override more_precomputations(): void {
    const av = this.av;
    av[4] = 1 / humlik(0, Math.abs(av[3]));
    if (Math.abs(av[2]) < eps.v) av[2] = eps.v;
  }
  protected override val(x: number): number {
    const av = this.av;
    // humdev/humlik routines require the y (a3 here) parameter >0.
    let xa1a2 = (x - av[1]) / av[2];
    const k = humlik(xa1a2, Math.abs(av[3]));
    return av[0] / (Math.sqrt(Math.PI) * av[2]) * k;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    // humdev/humlik routines require the y (a3 here) parameter >0.
    // Here Math.abs(av[3]) is used, and dy_dv[3] is negated if av[3]<0.
    let xa1a2 = (x-av[1]) / av[2];
    let f = av[0] / (Math.sqrt(Math.PI) * av[2]);
    const [k, , dkdx, dkdy] = humdev(xa1a2, Math.abs(av[3]));
    dy_dv[0] = k / (Math.sqrt(Math.PI) * av[2]);
    let dcenter = -f * dkdx / av[2];
    dy_dv[1] = dcenter;
    dy_dv[2] = dcenter * xa1a2 - f * k / av[2];
    dy_dv[3] = f * dkdy;
    if (av[3] < 0)
        dy_dv[3] = -dy_dv[3];
    this.dy_dx = -dcenter;
    return f * k;
  }
  override get_nonzero_range(level: number): Range {
    if (level !== 0 && Math.abs(level) >= Math.abs(this.av[0])) return [0, 0];
    return null; // Voigt's non-zero range is not estimated
  }
  override is_symmetric(): boolean { return true; }
  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null {
    return this.av[0] / Math.abs(this.av[2] * Math.sqrt(Math.PI) * this.av[4]);
  }
  override get_fwhm(): number | null { return voigt_fwhm(this.av[2], this.av[3]); }
  override get_area(): number | null { return this.av[0]; }
}

// approximation to erfc(x) * exp(x*x) for |x| > 4;
// if x < -26.something exp(x*x) in the last line returns inf;
// based on "Rational Chebyshev approximations for the error function"
// by W.J. Cody, Math. Comp., 1969, 631-638.
function erfcexp_x4(x: number): number {
  const ax = Math.abs(x);
  const p = [3.05326634961232344e-1, 3.60344899949804439e-1,
             1.25781726111229246e-1, 1.60837851487422766e-2];
  const q = [2.56852019228982242, 1.87295284992346047,
             5.27905102951428412e-1, 6.05183413124413191e-2];
  const rsq = 1 / (ax * ax);
  let xnum = 1.63153871373020978e-2 * rsq;
  let xden = rsq;
  for (let i = 0; i < 4; ++i) {
    xnum = (xnum + p[i]) * rsq;
    xden = (xden + q[i]) * rsq;
  }
  const t = rsq * (xnum + 6.58749161529837803e-4) / (xden + 2.33520497626869185e-3);
  const v = (1 / Math.sqrt(Math.PI) - t) / ax;
  return x >= 0 ? v : 2 * Math.exp(x * x) - v;
}

export class FuncEMG extends Func {
  protected override val(x: number): number {
    const av = this.av;
    let a = av[0];
    let bx = av[1] - x;
    let c = av[2];
    let d = av[3];
    let fact = c*Math.sqrt(Math.PI/2)/d;
    let erf_arg = (bx/c + c/d) / Math.SQRT2;
    // e_arg == bx/d + c*c/(2*d*d)
    // erf_arg^2 == bx^2/(2*c^2) + bx/d  + c^2/(2*d^2)
    // e_arg == erf_arg^2 - bx^2/(2*c^2)
    let t: number;
    // type let cannot handle erfc(x) for x >= 28
    if (Math.abs(erf_arg) < 20) {
        let e_arg = bx/d + c*c/(2*d*d);
        // t = fact * Math.exp(e_arg) * (d >= 0 ? 1-erf(erf_arg) : -1-erf(erf_arg));
        t = fact * Math.exp(e_arg) * (d >= 0 ? erfc(erf_arg) : -erfc(-erf_arg));
    } else if ((d >= 0 && erf_arg > -26) || (d < 0 && -erf_arg > -26)) {
        let h = Math.exp(-bx*bx/(2*c*c));
        let ee = d >= 0 ? erfcexp_x4(erf_arg) : -erfcexp_x4(-erf_arg);
        t = fact * h * ee;
    } else
        t = 0;
    return a*t;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let a = av[0];
    let bx = av[1] - x;
    let c = av[2];
    let d = av[3];
    let fact = c*Math.sqrt(Math.PI/2)/d;
    let erf_arg = (bx/c + c/d) / Math.SQRT2; //== (c*c+b*d-d*x)/(Math.SQRT2*c*d);
    let ee: number;
    if (Math.abs(erf_arg) < 20)
        ee = Math.exp(erf_arg*erf_arg) * (d >= 0 ? erfc(erf_arg) : -erfc(-erf_arg));
    else if ((d >= 0 && erf_arg > -26) || (d < 0 && -erf_arg > -26))
        ee = d >= 0 ? erfcexp_x4(erf_arg) : -erfcexp_x4(-erf_arg);
    else
        ee = 0;
    let h = Math.exp(-bx*bx/(2*c*c));
    let t = fact * h * ee;
    dy_dv[0] = t;
    dy_dv[1] = -a/d * h + a*t/d;
    dy_dv[2] = -a/(c*d*d) * (h * (c*c - bx*d) - t * (c*c + d*d));
    dy_dv[3] =  a/(d*d*d) * (h * c*c - t * (c*c + d*d + bx*d));
    this.dy_dx = -dy_dv[1];
    return a*t;
  }
  override get_center(): number | null { return this.av[1]; }
  override get_area(): number | null { return this.av[0] * this.av[2] * Math.sqrt(2 * Math.PI); }
}

export class FuncDoniachSunjic extends Func {
  protected override val(x: number): number {
    const av = this.av;
    let h = av[0];
    let a = av[1];
    let F = av[2];
    let xE = x - av[3];
    let t = h * Math.cos(Math.PI*a/2 + (1-a)*Math.atan(xE/F)) / Math.pow(F*F+xE*xE, (1-a)/2);
    return t;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let h = av[0];
    let a = av[1];
    let F = av[2];
    let xE = x - av[3];
    let fe2 = F*F+xE*xE;
    let ac = 1-a;
    let p = Math.pow(fe2, -ac/2);
    let at = Math.atan(xE/F);
    let cos_arg = Math.PI*a/2 + ac*at;
    let co = Math.cos(cos_arg);
    let si = Math.sin(cos_arg);
    let t = co * p;
    dy_dv[0] = t;
    dy_dv[1] = h * p * (co/2 * Math.log(fe2) + (at-Math.PI/2) * si);
    dy_dv[2] = h * ac*p/fe2 * (xE*si - F*co);
    dy_dv[3] = h * ac*p/fe2 * (xE*co + si*F);
    this.dy_dx = -dy_dv[3];
    return h*t;
  }
  override get_center(): number | null { return this.av[3]; }
}

export class FuncPielaszekCube extends Func {
  protected override val(x: number): number {
    const av = this.av;
    let height = av[0];
    let center = av[1];
    let R = av[2];
    let s = av[3];
    let s2 = s*s;
    let s4 = s2*s2;
    let R2 = R*R;

    let q = (x-center);
    let q2 = q*q;
    let t = height * (-3*R*(-1 - (R2*(-1 +
                          Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))
                          * Math.cos(2*(-1.5 + R2/(2.*s2)) * Math.atan((q*s2)/R))))/
           (2.*q2*(-1.5 + R2/(2.*s2))* (-1 + R2/(2.*s2))*s4)))/
      (Math.sqrt(2*Math.PI)*q2*(-0.5 + R2/(2.*s2))* s2);
    return t;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let height = av[0];
    let center = av[1];
    let R = av[2];
    let s = av[3];
    let s2 = s*s;
    let s3 = s*s2;
    let s4 = s2*s2;
    let R2 = R*R;
    let R4 = R2*R2;
    let R3 = R*R2;

    let q = (x-center);
    let q2 = q*q;
    let t = (-3*R*(-1 - (R2*(-1 +
                              Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))
                              * Math.cos(2*(-1.5 + R2/(2.*s2)) * Math.atan((q*s2)/R))))/
               (2.*q2*(-1.5 + R2/(2.*s2))* (-1 + R2/(2.*s2))*s4)))/
          (Math.sqrt(2*Math.PI)*q2*(-0.5 + R2/(2.*s2))* s2);

    let dcenter = height * (
            (3*Math.sqrt(2/Math.PI)*R*(-1 -
                        (R2* (-1 + Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))*
             Math.cos(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))))/
        (2.*q2*(-1.5 + R2/(2.*s2))* (-1 + R2/(2.*s2))*s4)))/
   (q*q2*(-0.5 + R2/(2.*s2))*s2) - (3*R*((R2*(-1 +
            Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))*
             Math.cos(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))))/
        (q*q2*(-1.5 + R2/(2.*s2))* (-1 + R2/(2.*s2))*s4) -
       (R2*((2*q*(1.5 - R2/(2.*s2))* s4*
               Math.pow(1 + (q2*s4)/R2, 0.5 - R2/(2.*s2))*
               Math.cos(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R)))/R2 -
            (2*(-1.5 + R2/(2.*s2))*s2* Math.pow(1 + (q2*s4)/R2,
                0.5 - R2/(2.*s2))* Math.sin(2*(-1.5 + R2/(2.*s2))*
                 Math.atan((q*s2)/R)))/R))/
        (2.*q2*(-1.5 + R2/(2.*s2))* (-1 + R2/(2.*s2))*s4)))/
   (Math.sqrt(2*Math.PI)*q2*(-0.5 + R2/(2.*s2))* s2));

    let dR = height * (
        (3*R2*(-1 - (R2* (-1 + Math.pow(1 + (q2*s4)/R2,
              1.5 - R2/(2.*s2))* Math.cos(2*(-1.5 + R2/(2.*s2))*
               Math.atan((q*s2)/R))))/ (2.*q2*(-1.5 + R2/(2.*s2))*
          (-1 + R2/(2.*s2))*s4)))/ (Math.sqrt(2*Math.PI)*q2*Math.pow(-0.5 + R2/(2.*s2),2)*
     s4) - (3*(-1 - (R2*(-1 + Math.pow(1 + (q2*s4)/R2,
              1.5 - R2/(2.*s2))* Math.cos(2*(-1.5 + R2/(2.*s2))*
               Math.atan((q*s2)/R))))/ (2.*q2*(-1.5 + R2/(2.*s2))*
          (-1 + R2/(2.*s2))*s4)))/ (Math.sqrt(2*Math.PI)*q2*(-0.5 + R2/(2.*s2))*
     s2) - (3*R*((R3* (-1 + Math.pow(1 + (q2*s4)/R2,
              1.5 - R2/(2.*s2))* Math.cos(2*(-1.5 + R2/(2.*s2))*
               Math.atan((q*s2)/R))))/ (2.*q2*(-1.5 + R2/(2.*s2))*
          Math.pow(-1 + R2/(2.*s2),2)*s4*s2) + (R3*(-1 + Math.pow(1 + (q2*s4)/R2,
              1.5 - R2/(2.*s2))* Math.cos(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))))/
        (2.*q2*Math.pow(-1.5 + R2/(2.*s2),2)* (-1 + R2/(2.*s2))*(s4*s2)) -
       (R*(-1 + Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))*
             Math.cos(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))))/
        (q2*(-1.5 + R2/(2.*s2))* (-1 + R2/(2.*s2))*s4) -
       (R2*(Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))*
             Math.cos(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))*
             ((-2*q2*(1.5 - R2/(2.*s2))* s4)/ (R3*
                  (1 + (q2*s4)/R2)) - (R*Math.log(1 + (q2*s4)/R2))/ s2) +
            Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))* ((2*q*(-1.5 + R2/(2.*s2))*
                  s2)/ (R2* (1 + (q2*s4)/R2)) - (2*R*Math.atan((q*s2)/R))/s2)*
             Math.sin(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))))/
        (2.*q2*(-1.5 + R2/(2.*s2))* (-1 + R2/(2.*s2))*s4)))/
   (Math.sqrt(2*Math.PI)*q2*(-0.5 + R2/(2.*s2))* s2));

    let ds = height * (
            (-3*R3*(-1 - (R2* (-1 + Math.pow(1 + (q2*s4)/R2,
              1.5 - R2/(2.*s2))* Math.cos(2*(-1.5 + R2/(2.*s2))*
               Math.atan((q*s2)/R))))/ (2.*q2*(-1.5 + R2/(2.*s2))*
          (-1 + R2/(2.*s2))*s4)))/
   (Math.sqrt(2*Math.PI)*q2*Math.pow(-0.5 + R2/(2.*s2),2)* (s4*s)) + (3*Math.sqrt(2/Math.PI)*R*
     (-1 - (R2*(-1 + Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))*
             Math.cos(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))))/
        (2.*q2*(-1.5 + R2/(2.*s2))* (-1 + R2/(2.*s2))*s4)))/
   (q2*(-0.5 + R2/(2.*s2))*s3) - (3*R*(-(R4*(-1 +
             Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))*
              Math.cos(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))))/
        (2.*q2*(-1.5 + R2/(2.*s2))* Math.pow(-1 + R2/(2.*s2),2)*(s4*s3)) -
       (R4*(-1 + Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))*
             Math.cos(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))))/
        (2.*q2*Math.pow(-1.5 + R2/(2.*s2),2)* (-1 + R2/(2.*s2))*(s4*s3)) +
       (2*R2*(-1 + Math.pow(1 + (q2*s4)/R2,
              1.5 - R2/(2.*s2))* Math.cos(2*(-1.5 + R2/(2.*s2))*
               Math.atan((q*s2)/R))))/ (q2*(-1.5 + R2/(2.*s2))*
          (-1 + R2/(2.*s2))*(s4*s)) - (R2*(Math.pow(1 + (q2*s4)/R2,
              1.5 - R2/(2.*s2))* Math.cos(2*(-1.5 + R2/(2.*s2))*
               Math.atan((q*s2)/R))* ((4*q2*(1.5 - R2/(2.*s2))* s3)/
                (R2* (1 + (q2*s4)/R2)) + (R2*Math.log(1 +
                    (q2*s4)/R2))/ s3) +
            Math.pow(1 + (q2*s4)/R2, 1.5 - R2/(2.*s2))*
             ((-4*q*(-1.5 + R2/(2.*s2))*s)/ (R*(1 + (q2*s4)/R2)) +
               (2*R2*Math.atan((q*s2)/R))/ s3)*
             Math.sin(2*(-1.5 + R2/(2.*s2))* Math.atan((q*s2)/R))))/
        (2.*q2*(-1.5 + R2/(2.*s2))* (-1 + R2/(2.*s2))*s4)))/
   (Math.sqrt(2*Math.PI)*q2*(-0.5 + R2/(2.*s2))* s2));

    dy_dv[0] = t;
    dy_dv[1] = -dcenter;
    dy_dv[2] = dR;
    dy_dv[3] = ds;
    this.dy_dx = dcenter;
    return height*t;
  }
  override get_center(): number | null { return this.av[1]; }
}

// Implemented by Mirko Scholz. The formula is taken from:
// Bingemann, D.; Ernsting, N. P. J. Chem. Phys. 1995, 102, 2691-2700.
export class FuncLogNormal extends Func {
  override more_precomputations(): void {
    const av = this.av;
    if (Math.abs(av[2]) < eps.v) av[2] = eps.v;
    if (Math.abs(av[3]) < eps.v) av[3] = 0.001;
  }
  protected override val(x: number): number {
    const av = this.av;
    let a = 2.0 * av[3] * (x - av[1]) / av[2];
    let ex = 0.0;
    if (a > -1.0) {
        let b = Math.log(1 + a) / av[3];
        ex = av[0] * Math.exp(-Math.LN2 * b * b);
    }
    return ex;
  }
  protected override der(x: number, dy_dv: number[]): number {
    const av = this.av;
    let a = 2.0 * av[3] * (x - av[1]) / av[2];
    let ex: number;
    if (a > -1.0) {
        let b = Math.log(1 + a) / av[3];
        ex = Math.exp(-Math.LN2 * b * b);
        dy_dv[0] = ex;
        ex *= av[0];
        dy_dv[1] = 4.0*Math.LN2/(av[2]*(a+1))*ex*b;
        dy_dv[2] = 4.0*(x-av[1])*Math.LN2/(av[2]*av[2]*(a+1))*ex*b;
        dy_dv[3] = ex*(2.0*Math.LN2*b*b/av[3]
            -4.0*(x-av[1])*Math.log(a+1)*Math.LN2/(av[2]*av[3]*av[3]*(a+1)));
        this.dy_dx = -4.0*Math.LN2/(av[2]*(a+1))*ex*b;
    } else {
        ex = 0.0;
        dy_dv[0] = 0.0;
        dy_dv[1] = 0.0;
        dy_dv[2] = 0.0;
        dy_dv[3] = 0.0;
        this.dy_dx = 0.0;
    }
    return ex;
  }
  override get_nonzero_range(level: number): Range { /* untested */
    const av = this.av;
    if (level === 0) return null;
    else if (Math.abs(level) >= Math.abs(av[0])) return [0, 0];
    const t = Math.sqrt(Math.log(Math.abs(av[0] / level)) / Math.LN2) * av[3];
    const w1 = (1 - Math.exp(t)) * av[2] / 2.0 / av[3] + av[1];
    const w0 = (1 - Math.exp(-t)) * av[2] / 2.0 / av[3] + av[1];
    return w1 > w0 ? [w0, w1] : [w1, w0];
  }
  override get_center(): number | null { return this.av[1]; }
  override get_height(): number | null { return this.av[0]; }
  // cf. eq. 28 of Maroncelli, M.; Fleming, G.R. J. Phys. Chem. 1987, 86, 6221-6239
  override get_fwhm(): number | null { return this.av[2] * Math.sinh(this.av[3]) / this.av[3]; }
  override get_area(): number | null {
    const av = this.av;
    return av[0] / Math.sqrt(Math.LN2 / Math.PI) / (2.0 / av[2]) / Math.exp(-av[3] * av[3] / 4.0 / Math.LN2);
  }
}

// so far all the va functions have parameters x1,y1,x2,y2,...
abstract class VarArgFunction extends Func {
  override init(): void { this.center_idx = -1; }
  override get_param(n: number): string {
    return n >= 0 && n < this.av.length ? (n % 2 === 0 ? "x" : "y") + (Math.floor(n / 2) + 1) : "";
  }
}

export class FuncSpline extends VarArgFunction {
  private q: PointQ[] = [];
  override more_precomputations(): void {
    this.q = [];
    for (let i = 0; i < Math.floor(this.nv() / 2); ++i)
      this.q.push({ x: this.av[2 * i], y: this.av[2 * i + 1], q: 0 });
    prepare_spline_interpolation(this.q);
  }
  protected override val(x: number): number {
    let t = get_spline_interpolation(this.q, x);
    return t;
  }
  protected override der(x: number, dy_dv: number[]): number {
    this.dy_dx = 0; // unused
    let t = get_spline_interpolation(this.q, x);
    return t;
  }
}

export class FuncPolyline extends VarArgFunction {
  private q: PointD[] = [];
  override more_precomputations(): void {
    this.q = [];
    for (let i = 0; i < Math.floor(this.nv() / 2); ++i)
      this.q.push({ x: this.av[2 * i], y: this.av[2 * i + 1] });
  }
  protected override val(x: number): number {
    let t = get_linear_interpolation(this.q, x);
    return t;
  }
  protected override der(x: number, dy_dv: number[]): number {
    let value: number;
    dy_dv.fill(0); // the C++ leaves values from previous points here
    if (this.q.length === 0) {
        this.dy_dx = 0;
        value = 0.;
    } else if (this.q.length === 1) {
        //dy_dv[0] = 0; // 0 -> p_x
        dy_dv[1] = 1; // 1 -> p_y
        this.dy_dx = 0;
        value = this.q[0].y;
    } else {
        // value = p0.y + (p1.y - p0.y) / (p1.x - p0.x) * (x - p0.x);
        const npos = get_interpolation_segment(this.q, x);
        const p0 = this.q[npos], p1 = this.q[npos + 1];
        let lx = p1.x - p0.x;
        let ly = p1.y - p0.y;
        let d = x - p0.x;
        let a = ly / lx;
        dy_dv[2*npos+0] = a*d/lx - a; // p0.x
        dy_dv[2*npos+1] = 1 - d/lx; // p0.y
        dy_dv[2*npos+2] = -a*d/lx; // p1.x
        dy_dv[2*npos+3] = d/lx; // p1.y
        this.dy_dx = a;
        value = p0.y + a * d;
    }
    return value;
  }
}
