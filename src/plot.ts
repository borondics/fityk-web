// Drawing the data, the model and the residuals on a canvas.
import { S } from "./common.ts";
import type { Full } from "./logic.ts";

const M = { l: 68, r: 14, t: 10, b: 26 };
const GAP = 16;
const RES = 0.2; // part of the height used by the residuals

export interface Layout { w: number; h: number; mainB: number; resT: number; resB: number; }

function ticks(lo: number, hi: number, n: number): number[] {
  const raw = (hi - lo) / n;
  if (!(raw > 0) || !isFinite(raw)) return [];
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].map(k => k * p).find(s => s >= raw)!;
  const out: number[] = [];
  for (let i = Math.ceil(lo / step); i * step <= hi + step * 1e-9; ++i) out.push(i * step + 0); // + 0: no "-0"
  return out;
}

export class Plot {
  private F: Full;
  canvas: HTMLCanvasElement;
  private lay: Layout = { w: 0, h: 0, mainB: 0, resT: 0, resB: 0 };
  drag: [number, number] | null = null; // selected x range, in pixels
  hover: number | null = null;          // x of the crosshair, in pixels

  constructor(F: Full, canvas: HTMLCanvasElement) { this.F = F; this.canvas = canvas; }

  px(x: number): number {
    const v = this.F.view;
    return M.l + (x - v.left()) / v.width() * (this.lay.w - M.l - M.r);
  }
  x_at(px: number): number {
    const v = this.F.view;
    return v.left() + (px - M.l) / (this.lay.w - M.l - M.r) * v.width();
  }
  private py(y: number): number {
    const v = this.F.view;
    const H = this.lay.mainB - M.t;
    const f = v.log_y ? Math.log(Math.max(y, 1e-300) / v.bottom()) / Math.log(v.top() / v.bottom())
                      : (y - v.bottom()) / v.height();
    return this.lay.mainB - f * H;
  }

  draw(): void {
    const F = this.F, c = this.canvas;
    const w = c.clientWidth, h = c.clientHeight;
    if (w < 50 || h < 50) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    }
    const resB = h - M.b, resT = resB - (h - M.t - M.b) * RES;
    this.lay = { w, h, mainB: resT - GAP, resT, resB };
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const css = getComputedStyle(document.documentElement);
    const col = (n: string) => css.getPropertyValue(n).trim();
    const v = F.view, { mainB } = this.lay;
    const right = w - M.r;

    // grid and axis labels
    g.font = "11px system-ui, sans-serif";
    g.lineWidth = 1;
    g.strokeStyle = col("--grid");
    g.fillStyle = col("--text2");
    const hline = (y: number) => { g.beginPath(); g.moveTo(M.l, y); g.lineTo(right, y); g.stroke(); };
    g.textAlign = "center"; g.textBaseline = "top";
    for (const t of ticks(v.left(), v.right(), Math.max(3, w / 110))) {
      const x = Math.round(this.px(t)) + 0.5;
      g.beginPath(); g.moveTo(x, M.t); g.lineTo(x, mainB); g.moveTo(x, resT); g.lineTo(x, resB); g.stroke();
      g.fillText(S(t), x, resB + 6);
    }
    g.textAlign = "right"; g.textBaseline = "middle";
    let yt = v.log_y ? [] as number[] : ticks(v.bottom(), v.top(), Math.max(3, mainB / 55));
    if (v.log_y) {
      const e0 = Math.ceil(Math.log10(v.bottom())), e1 = Math.floor(Math.log10(v.top()));
      const step = Math.max(1, Math.ceil((e1 - e0 + 1) / 8));
      for (let e = e0; e <= e1; e += step) yt.push(Math.pow(10, e));
      if (yt.length < 2) yt = ticks(v.bottom(), v.top(), 5).filter(t => t > 0);
    }
    for (const t of yt) { const y = Math.round(this.py(t)) + 0.5; hline(y); g.fillText(S(t), M.l - 7, y); }

    const data = F.dk.data(F.dk.default_idx), model = data.model, pts = data.points();
    const clip = (t: number, b: number, f: () => void) => {
      g.save(); g.beginPath(); g.rect(M.l, t, right - M.l, b - t); g.clip(); f(); g.restore();
    };
    const visible = pts.filter(p => p.x >= v.left() - v.width() * 0.01 && p.x <= v.right() + v.width() * 0.01);
    // model on a pixel grid, plus peak centers so narrow peaks keep their tips
    const xs: number[] = [];
    for (let x = M.l; x <= right; x += 0.5) xs.push(this.x_at(x));
    const funcs = model.ff.idx.map(i => F.mgr.get_function(i));
    for (const f of funcs) { const ctr = f.get_center(); if (ctr !== null && ctr > v.left() && ctr < v.right()) xs.push(ctr); }
    xs.sort((a, b) => a - b);
    const curve = (ys: number[], color: string, width: number) => {
      g.strokeStyle = color; g.lineWidth = width; g.beginPath();
      let pen = false;
      xs.forEach((x, i) => {
        if (!isFinite(ys[i])) { pen = false; return; }
        const X = this.px(x), Y = Math.max(-1e4, Math.min(1e4, this.py(ys[i])));
        if (pen) g.lineTo(X, Y); else g.moveTo(X, Y);
        pen = true;
      });
      g.stroke();
    };
    clip(M.t, mainB, () => {
      const r = visible.length > w ? 1.2 : visible.length > w / 4 ? 1.8 : 2.8;
      for (const active of [false, true]) {
        g.fillStyle = col(active ? "--data" : "--off");
        g.beginPath();
        for (const p of visible)
          if (p.is_active === active && isFinite(p.y) && !(v.log_y && p.y <= 0)) {
            const X = this.px(p.x), Y = this.py(p.y);
            g.moveTo(X + r, Y); g.arc(X, Y, r, 0, 7);
          }
        g.fill();
      }
      if (funcs.length) {
        // functions are drawn at x corrected by Z, like the whole model
        const sx = xs.slice();
        for (const i of model.zz.idx) F.mgr.get_function(i).calculate_values(sx, sx);
        const sum = new Array<number>(xs.length).fill(0);
        for (const f of funcs) {
          const y = new Array<number>(xs.length).fill(0);
          f.calculate_values(sx, y);
          y.forEach((q, i) => { sum[i] += q; });
          if (funcs.length > 1) curve(y, col("--comp"), 1);
        }
        curve(sum, col("--model"), 2);
      }
    });

    // residuals: data - model
    g.textAlign = "left"; g.textBaseline = "bottom"; g.fillStyle = col("--text2");
    g.fillText(funcs.length ? "data − model" : "data − model (no model yet)", M.l + 2, resT - 2);
    if (funcs.length && visible.length) {
      const rx = visible.map(p => p.x), ry = new Array<number>(rx.length).fill(0);
      model.compute_model(rx, ry);
      const d = visible.map((p, i) => p.y - ry[i]);
      let m = 0;
      visible.forEach((p, i) => { if (p.is_active && isFinite(d[i])) m = Math.max(m, Math.abs(d[i])); });
      if (m === 0) m = 1;
      const mid = (resT + resB) / 2, k = (resB - resT) / 2 / (m * 1.08);
      g.strokeStyle = col("--line"); g.lineWidth = 1; hline(Math.round(mid) + 0.5);
      g.textAlign = "right"; g.textBaseline = "middle";
      g.fillText("0", M.l - 7, mid);
      g.fillText(S(Number(m.toPrecision(2))), M.l - 7, mid - m * k + 4);
      clip(resT, resB, () => {
        for (const active of [false, true]) {
          g.fillStyle = col(active ? "--data" : "--off");
          visible.forEach((p, i) => { if (p.is_active === active) g.fillRect(this.px(p.x) - 1, mid - d[i] * k - 1, 2, 2); });
        }
      });
    }

    if (this.drag) {
      const [a, b] = [Math.min(...this.drag), Math.max(...this.drag)];
      g.globalAlpha = 0.15; g.fillStyle = col("--accent"); g.fillRect(a, M.t, b - a, resB - M.t); g.globalAlpha = 1;
    } else if (this.hover !== null && this.hover >= M.l && this.hover <= right) {
      g.strokeStyle = col("--text2"); g.lineWidth = 1; g.beginPath();
      const x = Math.round(this.hover) + 0.5; g.moveTo(x, M.t); g.lineTo(x, resB); g.stroke();
    }
  }

  /// text for the tooltip: the data point nearest to the pixel position
  describe(px: number): string | null {
    const data = this.F.dk.data(this.F.dk.default_idx), pts = data.points();
    if (pts.length === 0 || px < M.l || px > this.lay.w - M.r) return null;
    const x = this.x_at(px);
    let i = Math.min(data.get_point_at(x), pts.length - 1);
    if (i > 0 && Math.abs(pts[i - 1].x - x) < Math.abs(pts[i].x - x)) --i;
    const p = pts[i];
    return "x  " + S(p.x) + "\ny  " + S(p.y)
      + (data.model.ff.empty() ? "" : "\nmodel  " + S(data.model.value(p.x))) + (p.is_active ? "" : "\nexcluded");
  }
}
