// Estimation of initial parameters (the `guess` command). Ported from guess.h / guess.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, RealRange, eps } from "./common.ts";
import type { Settings } from "./settings.ts";
import type { Data } from "./data.ts";

export const linear_traits = ["slope", "intercept", "avgy"];
export const peak_traits = ["center", "height", "hwhm", "area"];
export const sigmoid_traits = ["lower", "upper", "xmid", "wsig"];

export class Guess {
  private settings: Settings;
  private xx: number[] = [];
  private yy: number[] = [];
  private sigma: number[] = [];
  constructor(settings: Settings) { this.settings = settings; }

  set_data(data: Data, range: RealRange, ignore_idx: number): void {
    const [first, second] = data.get_index_range(range);
    const len = second - first;
    if (len === 0) throw new ExecuteError("guess: empty range");
    this.xx = [];
    for (let j = 0; j !== len; ++j) this.xx.push(data.get_x(first + j));
    this.sigma = [];
    if (this.settings.guess_uses_weights)
      for (let j = 0; j !== len; ++j) this.sigma.push(data.get_sigma(first + j));
    this.yy = new Array<number>(len).fill(0);
    data.model.compute_model(this.xx, this.yy, ignore_idx);
    for (let j = 0; j !== len; ++j) this.yy[j] = data.get_y(first + j) - this.yy[j];
  }

  /// returns [hwhm, area]
  private find_hwhm(pos: number): [number, number] {
    const yy = this.yy, xx = this.xx;
    const hm = 0.5 * yy[pos];
    const n = 3;
    let left_pos = 0;
    let right_pos = yy.length - 1;
    // first we search the width of the left side of the peak
    let counter = 0;
    for (let i = pos; i > 0; --i) {
      if (yy[i] > hm) {
        if (counter > 0) --counter; // previous point had y < hm: only fluctuation
      } else {
        ++counter;
        // we found a point below `hm', but we need to find `n' points below
        // `hm' to be sure that it's not a fluctuation
        if (counter === n) { left_pos = i + counter; break; }
      }
    }
    // do the same for the right side
    counter = 0;
    for (let i = pos; i < right_pos; i++) {
      if (yy[i] > hm) {
        if (counter > 0) counter--;
      } else {
        counter++;
        if (counter === n) { right_pos = i - counter + 1; break; }
      }
    }
    let area = 0;
    for (let i = left_pos; i < right_pos; ++i) area += (xx[i + 1] - xx[i]) * (yy[i] + yy[i + 1]) / 2;
    const hwhm = (xx[right_pos] - xx[left_pos]) / 2;
    return [Math.max(hwhm, eps.v), area];
  }

  // outputs vector with: center, height, hwhm, area
  estimate_peak_parameters(): number[] {
    const yy = this.yy, sigma = this.sigma;
    // find the highest point, which must be higher than the previous point
    // and not lower than the next one (-> it cannot be the first/last point)
    let pos = -1;
    if (sigma.length) {
      for (let i = 1; i < yy.length - 1; ++i) {
        const t = pos === -1 ? i - 1 : pos;
        if (sigma[t] * yy[i] > sigma[i] * yy[t] && sigma[i + 1] * yy[i] >= sigma[i] * yy[i + 1])
          pos = i;
      }
    } else {
      for (let i = 1; i < yy.length - 1; ++i) {
        const t = pos === -1 ? i - 1 : pos;
        if (yy[i] > yy[t] && yy[i] >= yy[i + 1]) pos = i;
      }
    }
    if (pos === -1) throw new ExecuteError("Peak outside of the range.");
    const height = yy[pos] * this.settings.height_correction;
    const center = this.xx[pos];
    const [hw, area] = this.find_hwhm(pos);
    return [center, height, hw * this.settings.width_correction, area];
  }

  private linreg(xs: number[], ys: number[]): [number, number, number] {
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    const n = ys.length;
    for (let i = 0; i !== n; ++i) {
      sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i];
    }
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    return [slope, (sy - slope * sx) / n, sy / n];
  }

  // outputs vector with: slope, intercept, avgy
  estimate_linear_parameters(): number[] { return this.linreg(this.xx, this.yy); }

  // ad-hoc method for guessing sigmoid parameters: lower, upper, xmid, wsig
  estimate_sigmoid_parameters(): number[] {
    const yy = this.yy;
    const ycopy = yy.slice().sort((a, b) => a - b);
    let lower: number, upper: number;
    if (ycopy.length < 10) { lower = ycopy[0]; upper = ycopy[ycopy.length - 1]; }
    else {
      lower = ycopy[Math.floor(ycopy.length / 5)];
      upper = ycopy[Math.floor(ycopy.length * 4 / 5)];
    }
    // fitting ax+b to linearized sigmoid
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i !== yy.length; ++i) {
      if (yy[i] <= lower || yy[i] >= upper) continue;
      xs.push(this.xx[i]);
      // normalize: y = (y - lower) / (upper - lower); then y = -log(1/y - 1)
      ys.push(-Math.log((upper - lower) / (yy[i] - lower) - 1));
    }
    const [a, b] = this.linreg(xs, ys);
    return [lower, upper, -b / a, 1 / a];
  }
}
