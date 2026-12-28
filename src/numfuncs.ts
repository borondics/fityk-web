// Numerical helpers. Ported from numfuncs.h / numfuncs.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, S, assert, is_eq } from "./common.ts";

export interface PointD { x: number; y: number; }
export interface PointQ { x: number; y: number; q: number; }

/// Returns index pos in sorted array of points: points pos and pos+1
/// can be used for interpolation of a value at x.
export function get_interpolation_segment(bb: PointD[], x: number): number {
  assert(bb.length > 1);
  // when outside of the range, use the first or the last segment
  if (x <= bb[1].x) return 0;
  if (x >= bb[bb.length - 1].x) return bb.length - 2;
  let lo = 0, hi = bb.length; // lower_bound
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bb[mid].x < x) lo = mid + 1; else hi = mid;
  }
  return lo - 1;
}

/// must be run before computing value of cubic spline in point x
/// results are written in PointQ.q (based on Numerical Recipes)
export function prepare_spline_interpolation(bb: PointQ[]): void {
  const n = bb.length;
  if (n === 0) return;
  bb[0].q = 0; // natural spline
  const u = new Array<number>(n).fill(0);
  for (let k = 1; k <= n - 2; k++) {
    const b = bb[k], bm = bb[k - 1], bp = bb[k + 1];
    const sig = (b.x - bm.x) / (bp.x - bm.x);
    const t = sig * bm.q + 2;
    b.q = (sig - 1) / t;
    u[k] = (bp.y - b.y) / (bp.x - b.x) - (b.y - bm.y) / (b.x - bm.x);
    u[k] = (6 * u[k] / (bp.x - bm.x) - sig * u[k - 1]) / t;
  }
  bb[n - 1].q = 0;
  for (let k = n - 2; k >= 0; k--) bb[k].q = bb[k].q * bb[k + 1].q + u[k];
}

export function get_spline_interpolation(bb: PointQ[], x: number): number {
  if (bb.length === 0) return 0;
  if (bb.length === 1) return bb[0].y;
  const i = get_interpolation_segment(bb, x);
  const p = bb[i], p1 = bb[i + 1];
  const h = p1.x - p.x;
  const a = (p1.x - x) / h;
  const b = (x - p.x) / h;
  return a * p.y + b * p1.y + ((a * a * a - a) * p.q + (b * b * b - b) * p1.q) * (h * h) / 6;
}

export function get_linear_interpolation(bb: PointD[], x: number): number {
  if (bb.length === 0) return 0;
  if (bb.length === 1) return bb[0].y;
  const i = get_interpolation_segment(bb, x);
  const a = (bb[i + 1].y - bb[i].y) / (bb[i + 1].x - bb[i].x);
  return bb[i].y + a * (x - bb[i].x);
}

// ---- random number utilities ----
// The C++ uses rand()/srand(); sequences cannot match it. mulberry32 is seedable.
let rng_state = 1;
export function srand(seed: number): void { rng_state = seed >>> 0; saved_gauss = null; }
export function rand_0_1(): number {
  rng_state = (rng_state + 0x6D2B79F5) | 0;
  let t = Math.imul(rng_state ^ (rng_state >>> 15), 1 | rng_state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export const rand_1_1 = () => 2 * rand_0_1() - 1;
export const rand_uniform = (a: number, b: number) => a + rand_0_1() * (b - a);
export const rand_bool = () => rand_0_1() < 0.5;

const TINY = 1e-12;
let saved_gauss: number | null = null;
/// normal distribution, mean=0, variance=1
export function rand_gauss(): number {
  if (saved_gauss !== null) { const s = saved_gauss; saved_gauss = null; return s; }
  let rsq: number, x1: number, x2: number;
  do {
    x1 = rand_1_1(); x2 = rand_1_1();
    rsq = x1 * x1 + x2 * x2;
  } while (!(rsq >= TINY && rsq < 1));
  const f = Math.sqrt(-2 * Math.log(rsq) / rsq);
  saved_gauss = x1 * f;
  return x2 * f;
}
export function rand_cauchy(): number {
  for (;;) {
    const x1 = rand_1_1(), x2 = rand_1_1();
    const rsq = x1 * x1 + x2 * x2;
    if (rsq >= TINY && rsq < 1 && Math.abs(x1) >= TINY) return x2 / x1;
  }
}

/// format (for printing) matrix m x n stored in vec. `mname' is name/comment.
export function format_matrix(vec: ArrayLike<number>, m: number, n: number, mname: string): string {
  assert(vec.length === m * n);
  let h = mname + "={ ";
  if (m === 1) {
    for (let i = 0; i < n; i++) h += S(vec[i]) + (i < n - 1 ? ", " : " }");
  } else {
    const blanks = " ".repeat(mname.length + 1);
    for (let j = 0; j < m; j++) {
      if (j > 0) h += blanks + "  ";
      for (let i = 0; i < n; i++) h += S(vec[j * n + i]) + ", ";
      h += "\n";
    }
    h += blanks + "}";
  }
  return h;
}

/// Solves A * x = b using Gauss-Jordan elimination with partial pivoting.
/// Returns x in b, and 1-matrix in A. If i'th row, i'th column and i'th
/// element in b all contain zeros, it's just ignored.
export function jordan_solve(A: number[], b: number[], n: number): void {
  assert(A.length === n * n && b.length === n);
  for (let i = 0; i < n; i++) {
    let maxnr = -1, amax = 0;
    for (let j = i; j < n; j++)
      if (Math.abs(A[n * j + i]) > amax) { maxnr = j; amax = Math.abs(A[n * j + i]); }
    if (maxnr === -1) { // singular matrix
      for (let j = i; j < n; j++)
        if (A[n * i + j] || b[i])
          throw new ExecuteError("Trying to reverse singular matrix. Column " + i + " is zeroed.");
      continue; // x[i]=b[i], b[i]==0
    }
    if (maxnr !== i) {
      for (let j = i; j < n; j++) {
        const t = A[n * maxnr + j]; A[n * maxnr + j] = A[n * i + j]; A[n * i + j] = t;
      }
      const t = b[i]; b[i] = b[maxnr]; b[maxnr] = t;
    }
    const c = 1.0 / A[i * n + i];
    for (let j = i; j < n; j++) A[i * n + j] *= c;
    b[i] *= c;
    for (let k = 0; k < n; k++)
      if (k !== i) {
        const d = A[k * n + i];
        for (let j = i; j < n; j++) A[k * n + j] -= A[i * n + j] * d;
        b[k] -= b[i] * d;
      }
  }
}

/// Invert matrix using Gauss-Jordan elimination with partial pivoting.
export function invert_matrix(A: number[], n: number): void {
  assert(A.length === n * n);
  const row_swaps = new Array<number>(n);
  for (let i = 0; i !== n; ++i) {
    let maxnr = -1, amax = 0;
    for (let j = i; j !== n; ++j)
      if (Math.abs(A[j * n + i]) > amax) { maxnr = j; amax = Math.abs(A[j * n + i]); }
    row_swaps[i] = maxnr;
    if (maxnr === -1) {
      // singular matrix is allowed if both i-th column and row are zeroed
      for (let j = i; j !== n; ++j)
        if (A[i * n + j] !== 0)
          throw new ExecuteError("Singular matrix cannot be reversed. (zeroed column " + i + ").");
      continue;
    }
    if (maxnr !== i)
      for (let j = 0; j !== n; j++) {
        const t = A[maxnr * n + j]; A[maxnr * n + j] = A[i * n + j]; A[i * n + j] = t;
      }
    const inv_piv = 1 / A[i * n + i];
    for (let k = 0; k !== n; ++k)
      if (k !== i) {
        const d = A[k * n + i] * inv_piv;
        for (let j = 0; j !== n; ++j) {
          if (j === i) A[k * n + j] = -d;
          else A[k * n + j] -= A[i * n + j] * d;
        }
      }
    for (let j = 0; j !== n; ++j) A[i * n + j] *= inv_piv;
    A[i * n + i] = inv_piv;
  }
  // apply the swaps in reverse order - row swap becomes a column swap
  for (let i = n - 1; i >= 0; --i) {
    const p = row_swaps[i];
    if (p !== -1 && p !== i)
      for (let j = 0; j !== n; ++j) {
        const t = A[j * n + p]; A[j * n + p] = A[j * n + i]; A[j * n + i] = t;
      }
  }
}

/// Simple Polyline Convex Hull: takes points with increasing x
export class SimplePolylineConvex {
  vertices: PointD[] = [];
  static is_left(p0: PointD, p1: PointD, p2: PointD): boolean {
    return (p1.x - p0.x) * (p2.y - p0.y) > (p2.x - p0.x) * (p1.y - p0.y);
  }
  push_point(p: PointD): void {
    const v = this.vertices;
    while (v.length >= 2 && !SimplePolylineConvex.is_left(v[v.length - 2], v[v.length - 1], p))
      v.pop();
    v.push(p);
  }
}

/// what find_x_with_value / find_extremum need from a function or a model
export interface ValueDeriv {
  max_param_pos(): number;
  calculate_value_and_deriv(x: number, dy_da: number[]): number;
}

/// search x in [x1, x2] for which f(x)==val; bisection + Newton-Raphson
export function find_x_with_value(func: ValueDeriv, x1: number, x2: number, val: number): number {
  const max_iter = 1000;
  const dy_da = new Array<number>(func.max_param_pos() + 1).fill(0);
  const y1 = func.calculate_value_and_deriv(x1, dy_da) - val;
  const y2 = func.calculate_value_and_deriv(x2, dy_da) - val;
  if ((y1 > 0 && y2 > 0) || (y1 < 0 && y2 < 0))
    throw new ExecuteError("Value " + S(val) + " is not bracketed by "
      + S(x1) + "(" + S(y1 + val) + ") and " + S(x2) + "(" + S(y2 + val) + ").");
  if (y1 === 0) return x1;
  if (y2 === 0) return x2;
  if (y1 > 0) [x1, x2] = [x2, x1];
  let t = (x1 + x2) / 2;
  for (let i = 0; i < max_iter; ++i) {
    if (is_eq(x1, x2)) return (x1 + x2) / 2;
    dy_da[dy_da.length - 1] = 0;
    const f = func.calculate_value_and_deriv(t, dy_da) - val;
    const df = dy_da[dy_da.length - 1];
    if (f === 0) return t;
    else if (f < 0) x1 = t;
    else x2 = t;
    const dx = -f / df * 1.02; // 1.02 is to jump to the other side of point
    if ((t + dx > x2 && t + dx > x1) || (t + dx < x2 && t + dx < x1) || i % 20 === 19)
      t = (x1 + x2) / 2; // bisection
    else t += dx;
  }
  throw new ExecuteError("The search has not converged.");
}

/// finds root of derivative, using bisection method
export function find_extremum(func: ValueDeriv, x1: number, x2: number): number {
  const max_iter = 1000;
  const dy_da = new Array<number>(func.max_param_pos() + 1).fill(0);
  const deriv = (x: number) => {
    dy_da[dy_da.length - 1] = 0;
    func.calculate_value_and_deriv(x, dy_da);
    return dy_da[dy_da.length - 1];
  };
  const y1 = deriv(x1), y2 = deriv(x2);
  if ((y1 > 0 && y2 > 0) || (y1 < 0 && y2 < 0))
    throw new ExecuteError("Derivatives at " + S(x1) + " and " + S(x2) + " have the same sign.");
  if (y1 === 0) return x1;
  if (y2 === 0) return x2;
  if (y1 > 0) [x1, x2] = [x2, x1];
  for (let i = 0; i < max_iter; ++i) {
    const t = (x1 + x2) / 2;
    const df = deriv(t);
    if (df === 0) return t;
    else if (df < 0) x1 = t;
    else x2 = t;
    if (is_eq(x1, x2)) return (x1 + x2) / 2;
  }
  throw new ExecuteError("The search has not converged.");
}

// ---- special functions (the C++ uses libm and boost::math) ----

export function erf(x: number): number {
  if (isNaN(x)) return NaN;
  const ax = Math.abs(x);
  if (ax >= 2.5) return x > 0 ? 1 - erfc(ax) : erfc(ax) - 1;
  // Maclaurin series of exp(x^2)*erf(x): converges fast, no cancellation
  let sum = ax, term = ax;
  for (let n = 1; n < 200; n++) {
    term *= 2 * ax * ax / (2 * n + 1);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  const r = 2 / Math.sqrt(Math.PI) * Math.exp(-ax * ax) * sum;
  return x < 0 ? -r : r;
}

export function erfc(x: number): number {
  if (isNaN(x)) return NaN;
  if (x < 2.5) return 1 - erf(x);
  if (x > 27) return 0;
  // continued fraction (modified Lentz): erfc(x) = exp(-x^2)/sqrt(pi) * 1/(x+ (1/2)/(x+ 1/(x+ (3/2)/(x+ ...
  const tiny = 1e-300;
  let f = x, C = x, D = 0;
  for (let n = 1; n < 500; n++) {
    const a = n / 2;
    D = x + a * D; if (D === 0) D = tiny;
    C = x + a / C; if (C === 0) C = tiny;
    D = 1 / D;
    const delta = C * D;
    f *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return Math.exp(-x * x) / Math.sqrt(Math.PI) / f;
}

const LG = [0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];

/// log of |gamma(x)| (Lanczos approximation, g=7)
export function lgamma(x: number): number {
  if (x < 0.5) // reflection
    return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  x -= 1;
  let a = LG[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += LG[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

export function gamma(x: number): number {
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  if (x > 171.7) return Infinity;
  if (Number.isInteger(x) && x <= 23) { let r = 1; for (let i = 2; i < x; i++) r *= i; return r; }
  x -= 1;
  let a = LG[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += LG[i] / (x + i);
  return Math.sqrt(2 * Math.PI) * Math.pow(t, x + 0.5) * Math.exp(-t) * a;
}

export function digamma(x: number): number {
  if (x <= 0 && Number.isInteger(x)) return NaN;
  if (x < 0) return digamma(1 - x) - Math.PI / Math.tan(Math.PI * x);
  let r = 0;
  while (x < 10) { r -= 1 / x; x += 1; }
  const f = 1 / (x * x);
  return r + Math.log(x) - 0.5 / x
    - f * (1 / 12 - f * (1 / 120 - f * (1 / 252 - f * (1 / 240 - f * (1 / 132)))));
}

/// regularized incomplete beta function I_x(a, b) (continued fraction, Lentz)
export function incbeta(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - incbeta(b, a, 1 - x);
  const front = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x)) / a;
  const tiny = 1e-300;
  let f = 1, c = 1, d = 0;
  for (let i = 0; i <= 500; i++) {
    const m = i >> 1;
    const num = i === 0 ? 1
      : i % 2 === 0 ? (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m))
      : -((a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 + num * d; if (Math.abs(d) < tiny) d = tiny; d = 1 / d;
    c = 1 + num / c; if (Math.abs(c) < tiny) c = tiny;
    const cd = c * d;
    f *= cd;
    if (Math.abs(1 - cd) < 1e-15) break;
  }
  return front * (f - 1);
}

/// t such that P(T > t) = p for Student's t distribution with dof degrees of
/// freedom (boost::math::quantile(complement(students_t(dof), p)) in the C++)
export function students_t_quantile_complement(dof: number, p: number): number {
  if (!(dof > 0)) throw new ExecuteError("Student's t: degrees of freedom must be positive");
  if (p >= 0.5) return p === 0.5 ? 0 : -students_t_quantile_complement(dof, 1 - p);
  const tail = (t: number) => 0.5 * incbeta(dof / 2, 0.5, dof / (dof + t * t)); // P(T > t), t >= 0
  let lo = 0, hi = 1;
  while (tail(hi) > p && hi < 1e300) hi *= 2;
  for (let i = 0; i < 200 && hi - lo > 1e-15 * hi; i++) {
    const mid = (lo + hi) / 2;
    if (tail(mid) > p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
