// Dataset transformations (@n = ...). Ported from transform.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, Point, S, assert, is_eq } from "./common.ts";
import { OP, VMData, op2str } from "./vm.ts";
import type { Data } from "./data.ts";
import type { DataKeeper } from "./logic.ts";
import { background, kBackDecreasingWindow, kBackIncreasingWindow, kBackSmoothing3 } from "./background.ts";

interface DtStackItem { is_num: boolean; num: number; points: Point[]; title: string; }

function find_extrapolated_y(pp: Point[], x: number): number {
  if (pp.length === 0) return 0;
  else if (x <= pp[0].x) return pp[0].y;
  else if (x >= pp[pp.length - 1].x) return pp[pp.length - 1].y;
  let lo = 0, hi = pp.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (pp[m].x < x) lo = m + 1; else hi = m; }
  const i = pp[lo], im = pp[lo - 1];
  if (is_eq(x, i.x)) return i.y;
  return im.y + (i.y - im.y) * (i.x - x) / (i.x - im.x);
}

function merge_same_x(pp: Point[], avg: boolean): void {
  let count_same = 1;
  let x0 = 0;
  for (let i = pp.length - 2; i >= 0; --i) {
    if (count_same === 1) x0 = pp[i + 1].x;
    if (is_eq(pp[i].x, x0)) {
      pp[i].x += pp[i + 1].x;
      pp[i].y += pp[i + 1].y;
      pp[i].sigma += pp[i + 1].sigma;
      pp[i].is_active = pp[i].is_active || pp[i + 1].is_active;
      pp.splice(i + 1, 1);
      count_same++;
      if (i > 0) continue;
      else i = -1; // to change pp[0]
    }
    if (count_same > 1) {
      pp[i + 1].x /= count_same;
      if (avg) {
        pp[i + 1].y /= count_same;
        pp[i + 1].sigma /= count_same;
      }
      count_same = 1;
    }
  }
}

function shirley_bg(pp: Point[]): void {
  const max_iter = 50;
  const max_rdiff = 1e-6;
  const n = pp.length;
  const ya = pp[0].y;     // lowest bg
  const yb = pp[n - 1].y; // highest bg
  const dy = yb - ya;
  const B = new Array<number>(n).fill(ya);
  const PA = new Array<number>(n).fill(0);
  let old_A = 0;
  for (let iter = 0; iter < max_iter; ++iter) {
    const Y = pp.map((p, i) => p.y - B[i]);
    for (let i = 1; i < n; ++i) PA[i] = PA[i - 1] + (Y[i] + Y[i - 1]) / 2 * (pp[i].x - pp[i - 1].x);
    const rel_diff = old_A !== 0 ? Math.abs(PA[n - 1] - old_A) / old_A : 1;
    if (rel_diff < max_rdiff) break;
    old_A = PA[n - 1];
    for (let i = 0; i < n; ++i) B[i] = ya + dy / PA[n - 1] * PA[i];
  }
  for (let i = 0; i < n; ++i) pp[i].y = B[i];
}

/// replaces y of the first run of active points in [begin, end) with its
/// background; returns the end of that run
function snip_bg_slice(pp: Point[], begin: number, end: number, window_width: number,
                       direction: number, filter_order: number, smoothing: boolean,
                       smooth_window: number, estimate_compton: boolean): number {
  while (begin !== end && !pp[begin].is_active) ++begin;
  if (begin === end) return end;
  for (let it = begin + 1; it !== end; ++it)
    if (!pp[it].is_active) { end = it; break; }
  const bg_input = pp.slice(begin, end).map(p => p.y);
  const bg_output = background(bg_input, window_width, direction, filter_order, smoothing,
                               smooth_window, estimate_compton);
  if (bg_output.length === bg_input.length)
    for (let it = begin; it !== end; it++) pp[it].y = bg_output[it - begin];
  return end;
}

export function run_data_transform(dk: DataKeeper, vm: VMData, data_out: Data): void {
  const stack: DtStackItem[] = [];
  const code = vm.code;
  const top = () => stack[stack.length - 1];
  const need_dataset = (it: DtStackItem, op: number) => {
    if (it.is_num) throw new ExecuteError(op2str(op) + " is defined only for @n");
  };
  for (let i = 0; i < code.length; ++i) {
    switch (code[i]) {
      case OP.NUMBER:
        if (stack.length >= 6) throw new ExecuteError("stack overflow");
        ++i;
        stack.push({ is_num: true, num: vm.numbers[code[i]], points: [], title: "" });
        break;
      case OP.DATASET: {
        if (stack.length >= 6) throw new ExecuteError("stack overflow");
        ++i;
        const d = dk.data(code[i]);
        stack.push({ is_num: false, num: 0, points: d.points().map(p => p.clone()),
                     title: d.get_title() === "" ? "nt" : d.get_title() }); // nt = no title
        break;
      }
      case OP.NEG: {
        const t = top();
        if (t.is_num) t.num = -t.num;
        else {
          for (const j of t.points) j.y = -j.y;
          t.title = "-" + t.title;
        }
        break;
      }
      case OP.ADD: case OP.SUB: {
        const b = stack.pop()!, a = top();
        const sign = code[i] === OP.ADD ? 1 : -1;
        if (a.is_num && b.is_num) a.num += sign * b.num;
        else if (!a.is_num && !b.is_num) {
          for (const j of a.points) j.y += sign * find_extrapolated_y(b.points, j.x);
          a.title += (sign === 1 ? "+" : "-") + b.title;
        } else throw new ExecuteError(sign === 1 ? "adding number and dataset"
                                                 : "substracting number and dataset");
        break;
      }
      case OP.MUL: {
        const b = stack.pop()!, a = top();
        if (a.is_num && b.is_num) a.num *= b.num;
        else if (!a.is_num && !b.is_num) throw new ExecuteError("multiplying two datasets");
        else if (!a.is_num && b.is_num) {
          for (const j of a.points) j.y *= b.num;
          a.title += "*" + S(b.num);
        } else {
          const mult = a.num;
          a.points = b.points;
          a.is_num = false;
          for (const j of a.points) j.y *= mult;
          a.title = S(mult) + "*" + b.title;
        }
        break;
      }
      case OP.DT_SUM_SAME_X: need_dataset(top(), code[i]); merge_same_x(top().points, false); break;
      case OP.DT_AVG_SAME_X: need_dataset(top(), code[i]); merge_same_x(top().points, true); break;
      case OP.DT_SHIRLEY_BG: need_dataset(top(), code[i]); shirley_bg(top().points); break;
      case OP.DT_SNIP_BG: {
        const args = stack.splice(stack.length - 4, 4);
        const t = top();
        need_dataset(t, code[i]);
        const window_width = Math.trunc(args[0].num);
        const direction = args[1].num >= 0 ? kBackIncreasingWindow : kBackDecreasingWindow;
        const filter_order = Math.trunc(args[2].num);
        const estimate_compton = args[3].num > 0;
        let start = 0;
        while (start !== t.points.length)
          start = snip_bg_slice(t.points, start, t.points.length, window_width, direction,
                                filter_order, false, kBackSmoothing3, estimate_compton);
        break;
      }
      case OP.AND: break; // do nothing
      case OP.AFTER_AND: {
        const b = stack.pop()!, a = top();
        if (a.is_num || b.is_num) throw new ExecuteError("expected @n on both sides of `and'");
        a.points.push(...b.points);
        a.points.sort((p, q) => p.x - q.x);
        a.title += "&" + b.title;
        break;
      }
      default:
        throw new ExecuteError("op " + op2str(code[i]) + " is not allowed in dataset transformations.");
    }
  }
  assert(stack.length === 1);
  const r = stack[0];
  if (!r.is_num) {
    data_out.set_points(r.points);
    data_out.set_title(r.title);
  } else if (r.num === 0) data_out.clear();
  else throw new ExecuteError("dataset or 0 expected on RHS");
}
