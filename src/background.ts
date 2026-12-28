// SNIP background estimation, after TSpectrum::Background of ROOT
// (Miroslav Morhac; Copyright (C) 1995-2006 Rene Brun and Fons Rademakers, LGPL),
// in the ROOT-free version by Cristiano Fontana that fityk has in root/background.cpp.
// The repeated blocks of the C++ are folded into loops here.
import { ExecuteError } from "./common.ts";

export const kBackIncreasingWindow = 1, kBackDecreasingWindow = -1, kBackSmoothing3 = 3;

// clipping filters of order 4, 6, 8: [coefficients at offsets -k*ai..-ai, ai..k*ai], divisor
const FILTERS: [number, number[], number][] = [
  [2, [-1, 4, 4, -1], 6],
  [3, [1, -6, 15, 15, -6, 1], 20],
  [4, [-1, 8, -28, 56, 56, -28, 8, -1], 70],
];

export function background(spectrum: number[], numberIterations: number, direction: number,
                           filterOrder: number, smoothing: boolean, _smoothWindow: number,
                           compton: boolean): number[] {
  const ssize = spectrum.length;
  if (ssize <= 0) throw new ExecuteError("Wrong vector size");
  if (numberIterations < 1) throw new ExecuteError("Width of Clipping Window Must Be Positive");
  if (ssize < 2 * numberIterations + 1) throw new ExecuteError("Too Large Clipping Window");
  if (![2, 4, 6, 8].includes(filterOrder))
    throw new ExecuteError("Incorrect order of clipping filter, possible values are: 2, 4, 6 or 8");
  // shortcut: fityk always calls this without smoothing, so that branch is not ported
  if (smoothing) throw new ExecuteError("snip_bg: smoothing is not supported");

  const cur = spectrum.slice();  // working_space[ssize + j]
  const next = spectrum.slice(); // working_space[j]
  const nfilters = filterOrder / 2 - 1;
  const increasing = direction === kBackIncreasingWindow;
  for (let i = increasing ? 1 : numberIterations; increasing ? i <= numberIterations : i >= 1;
       i += increasing ? 1 : -1) {
    for (let j = i; j < ssize - i; j++) {
      let a = cur[j];
      let b = (cur[j - i] + cur[j + i]) / 2.0;
      for (let f = 0; f < nfilters; f++) {
        const [k, coef, div] = FILTERS[f];
        const ai = Math.trunc(i / k); // integer division in the C++
        let c = 0;
        for (let m = 0; m < k; m++) {
          c += coef[m] * cur[j - (k - m) * ai] / div;
          c += coef[2 * k - 1 - m] * cur[j + (k - m) * ai] / div;
        }
        if (b < c) b = c;
      }
      if (b < a) a = b;
      next[j] = a;
    }
    for (let j = i; j < ssize - i; j++) cur[j] = next[j];
  }

  if (compton) {
    let b2 = 0;
    for (let i = 0; i < ssize; i++) {
      let b1 = b2;
      if (Math.abs(next[i] - spectrum[i]) >= 1) {
        b1 = Math.max(i - 1, 0);
        const yb1 = next[b1];
        let priz = 0;
        for (b2 = b1 + 1; priz === 0 && b2 < ssize; b2++)
          if (Math.abs(next[b2] - spectrum[b2]) < 1) priz = 1;
        if (b2 === ssize) b2 -= 1;
        const yb2 = next[b2];
        let c = 0;
        if (yb1 <= yb2) {
          for (let j = b1; j <= b2; j++) c += spectrum[j] - yb1;
          if (c > 1) {
            c = (yb2 - yb1) / c;
            let d = 0;
            for (let j = b1; j <= b2 && j < ssize; j++) {
              d += spectrum[j] - yb1;
              cur[j] = c * d + yb1;
            }
          }
        } else {
          for (let j = b2; j >= b1; j--) c += spectrum[j] - yb2;
          if (c > 1) {
            c = (yb1 - yb2) / c;
            let d = 0;
            for (let j = b2; j >= b1 && j >= 0; j--) {
              d += spectrum[j] - yb2;
              cur[j] = c * d + yb2;
            }
          }
        }
        i = b2;
      }
    }
  }
  return cur;
}
