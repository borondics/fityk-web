// View: x and y range visible currently to the user. Ported from view.h / view.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, RealRange, eps, format1 } from "./common.ts";
import type { Data } from "./data.ts";
import type { Model } from "./model.ts";
import type { DataKeeper } from "./logic.ts";

/// user can set view in `plot' command, using string like "[20:][-100:1000]"
/// If the visible range is to be fitted to data/model, given datasets are used.
export class View {
  static readonly relative_x_margin = 1 / 20;
  static readonly relative_y_margin = 1 / 20;
  hor = new RealRange(0, 180);
  ver = new RealRange(-50, 1e3);
  private dk: DataKeeper;
  log_x = false;
  log_y = false;
  y0_factor = 10;

  constructor(dk: DataKeeper) { this.dk = dk; }

  left(): number { return this.hor.lo; }
  right(): number { return this.hor.hi; }
  bottom(): number { return this.ver.lo; }
  top(): number { return this.ver.hi; }
  width(): number { return this.hor.hi - this.hor.lo; }
  height(): number { return this.ver.hi - this.ver.lo; }

  str(): string {
    const f = (d: number) => format1("%.12g", d);
    return "[" + f(this.hor.lo) + ":" + f(this.hor.hi) + "] [" + f(this.ver.lo) + ":" + f(this.ver.hi) + "]";
  }

  set_log_scale(log_x: boolean, log_y: boolean): void { this.log_x = log_x; this.log_y = log_y; }

  private static fit_edges(r: RealRange, vmin: number, vmax: number, log: boolean, rel: number): void {
    if (vmin === vmax) { vmin -= 0.1; vmax += 0.1; }
    if (log) {
      vmin = Math.max(eps.v, vmin); // 'max' is intentional
      vmax = Math.max(eps.v, vmax);
      const margin = Math.log(vmax / vmin) * rel;
      if (r.lo_inf()) r.lo = Math.exp(Math.log(vmin) - margin);
      if (r.hi_inf()) r.hi = Math.exp(Math.log(vmax) + margin);
    } else {
      const margin = (vmax - vmin) * rel;
      if (r.lo_inf()) r.lo = vmin - margin;
      if (r.hi_inf()) r.hi = vmax + margin;
    }
  }

  /// fit specified edges to the data range
  change_view(hor_r: RealRange, ver_r: RealRange, datasets: number[]): void {
    this.hor = new RealRange(hor_r.lo, hor_r.hi);
    this.ver = new RealRange(ver_r.lo, ver_r.hi);
    // For the first dataset in `datasets' (@n, it doesn't contain @*) both
    // data points and models are considered. For the next ones only data points.
    const datas = datasets.map(i => this.dk.data(i));
    const models = [datas[0].model];
    if (this.hor.lo_inf() || this.hor.hi_inf()) {
      const [x_min, x_max] = this.get_x_range(datas);
      View.fit_edges(this.hor, x_min, x_max, this.log_x, View.relative_x_margin);
    }
    if (this.ver.lo_inf() || this.ver.hi_inf()) {
      const [y_min, y_max] = this.get_y_range(datas, models);
      View.fit_edges(this.ver, y_min, y_max, this.log_y, View.relative_y_margin);
    }
  }

  private get_x_range(datas: Data[]): [number, number] {
    if (datas.length === 0) throw new ExecuteError("Can't find x-y axes ranges for plot");
    let x_min = datas[0].get_x_min(), x_max = datas[0].get_x_max();
    for (const d of datas.slice(1)) {
      x_min = Math.min(x_min, d.get_x_min());
      x_max = Math.max(x_max, d.get_x_max());
    }
    return [x_min, x_max];
  }

  private get_y_range(datas: Data[], models: Model[]): [number, number] {
    if (datas.length === 0) throw new ExecuteError("Can't find x-y axes ranges for plot");
    let y_min = 0, y_max = 0;
    let min_max_set = false;
    for (const d of datas) {
      const p = d.points();
      const l = d.get_point_at(this.hor.hi);
      // first we are searching for minimal and max. y in active points
      for (let j = d.get_point_at(this.hor.lo); j < l; ++j)
        if (p[j].is_active && isFinite(p[j].y)) {
          if (min_max_set) {
            if (p[j].y > y_max) y_max = p[j].y;
            if (p[j].y < y_min) y_min = p[j].y;
          } else {
            y_min = y_max = p[j].y;
            min_max_set = true;
          }
        }
    }
    if (!min_max_set || y_min === y_max) {
      // none or 1 active point, so now we search for min. and max. y in all points
      for (const d of datas) {
        const p = d.points();
        const l = d.get_point_at(this.hor.hi);
        for (let j = d.get_point_at(this.hor.lo); j < l; ++j) {
          if (!isFinite(p[j].y)) continue;
          if (p[j].y > y_max) y_max = p[j].y;
          if (p[j].y < y_min) y_min = p[j].y;
        }
      }
    }
    for (const model of models) {
      if (model.ff.empty()) continue;
      // estimated model maximum
      const model_y_max = model.approx_max(this.hor.lo, this.hor.hi);
      if (model_y_max > y_max) y_max = model_y_max;
      if (model_y_max < y_min) y_min = model_y_max;
    }
    // include or not include zero
    if (!this.log_y && this.y0_factor > 0) {
      const dy = y_max - y_min;
      if (y_min > 0 && this.y0_factor * dy > y_max) y_min = 0;
      else if (y_max < 0 && this.y0_factor * dy > Math.abs(y_min)) y_max = 0;
    }
    return [y_min, y_max];
  }
}
