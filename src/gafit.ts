// Genetic algorithm fitting method ("not really maintained" upstream). Ported from GAfit.h / GAfit.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { S, assert, is_index } from "./common.ts";
import { rand_0_1 } from "./numfuncs.ts";
import { Fit } from "./fit.ts";

interface Individual {
  g: number[];
  raw_score: number; phase_2_score: number; reversed_score: number; norm_score: number;
}
const new_ind = (n: number): Individual =>
  ({ g: new Array<number>(n).fill(0), raw_score: 0, phase_2_score: 0, reversed_score: 0, norm_score: 0 });
const copy_ind = (i: Individual): Individual => ({ ...i, g: i.g.slice() });
const rand_int = (n: number) => Math.floor(rand_0_1() * n); // rand() % n in the C++

export class GAfit extends Fit {
  // these have no user-visible settings in the C++ either
  private popsize = 100;
  private elitism = 0; // = 0, 1, ... popsize
  private mutation_type = "u";
  private p_mutation = 0.1;
  private mutate_all_genes = false;
  private mutation_strength = 0.1;
  private crossover_type = "u"; // u(niform) o(ne-point) t(wo-point) a/A(rithmetic) g(uaranteed-avg)
  private p_crossover = 0.3;
  private selection_type = "r"; // r(oulette) t(ournament) s(rs) d(s)
  private rank_scoring = false;
  private tournament_size = 2;
  private window_size = -1;
  private linear_scaling_a = 1;
  private linear_scaling_c = 2;
  private linear_scaling_b = 1;
  private std_dev_stop = 0;
  private iter_with_no_progresss_stop = 0;
  private autoplot_indiv_nr = -1;
  private pop: Individual[] = [];
  private opop: Individual[] = [];
  private best_indiv: Individual = new_ind(0);
  private tmp_max = 0;
  private max_raw_history: number[] = new Array<number>(200).fill(0);
  private no_progress_iters = 0;

  protected run_method(best_a: number[]): number {
    const na = this.na;
    this.pop = [];
    this.opop = [];
    let best: Individual | null = null;
    for (let k = 0; k < this.popsize; ++k) {
      const i = new_ind(na);
      for (let j = 0; j < na; ++j) i.g[j] = this.draw_a_from_distribution(j);
      this.compute_wssr_for_ind(i);
      this.pop.push(i);
      if (best === null || i.raw_score < best.raw_score) best = i;
    }
    this.best_indiv = copy_ind(best!);
    if (this.elitism >= this.popsize) {
      this.F.ui.warn("hmm, now elitism >= popsize, setting elitism = 1");
      this.elitism = 1;
    }
    for (let iter = 0; !this.termination_criteria_and_print_info(iter); iter++) {
      this.autoplot_in_run();
      this.pre_selection();
      this.crossover();
      this.mutation();
      this.post_selection();
    }
    best_a.length = 0;
    best_a.push(...this.best_indiv.g);
    return this.best_indiv.raw_score;
  }

  private compute_wssr_for_ind(ind: Individual): void {
    ind.raw_score = this.compute_wssr(ind.g, this.fitted_datas);
  }

  private autoplot_in_run(): void {
    const indiv = is_index(this.autoplot_indiv_nr, this.pop) ? this.pop[this.autoplot_indiv_nr]
                                                              : this.best_indiv;
    this.iteration_plot(indiv.g, indiv.raw_score);
  }

  private mutation(): void {
    const na = this.na;
    for (const i of this.pop) {
      if (this.mutate_all_genes) {
        if (rand_0_1() < this.p_mutation) {
          for (let j = 0; j < na; ++j)
            i.g[j] = this.draw_a_from_distribution(j, this.mutation_type, this.mutation_strength);
          this.compute_wssr_for_ind(i);
        }
      } else
        for (let j = 0; j < na; ++j)
          if (rand_0_1() < this.p_mutation) {
            i.g[j] = this.draw_a_from_distribution(j, this.mutation_type, this.mutation_strength);
            this.compute_wssr_for_ind(i);
          }
    }
  }

  private crossover(): void {
    const na = this.na;
    const swap = (a: Individual, b: Individual, j: number) => { const t = a.g[j]; a.g[j] = b.g[j]; b.g[j] = t; };
    for (const c1 of this.pop)
      if (rand_0_1() < this.p_crossover / 2) {
        const c2 = this.pop[rand_int(this.pop.length)];
        switch (this.crossover_type) {
          case "o": { // one-point
            const p = rand_int(na);
            for (let j = 0; j < p; ++j) swap(c1, c2, j);
            break;
          }
          case "t": { // two-point
            const p1 = rand_int(na), p2 = rand_int(na);
            for (let j = Math.min(p1, p2); j < Math.max(p1, p2); ++j) swap(c1, c2, j);
            break;
          }
          case "a": case "A": { // arithmetic (one or many random weights)
            let a = rand_0_1();
            for (let j = 0; j < na; ++j) {
              if (this.crossover_type === "A" && j > 0) a = rand_0_1();
              c1.g[j] = a * c1.g[j] + (1 - a) * c2.g[j];
              c2.g[j] = (1 - a) * c1.g[j] + a * c2.g[j];
            }
            break;
          }
          case "g": // guaranteed average
            for (let j = 0; j < na; ++j) c1.g[j] = c2.g[j] = (c1.g[j] + c2.g[j]) / 2;
            break;
          default: // uniform
            for (let j = 0; j < na; ++j) if (rand_0_1() < 0.5) swap(c1, c2, j);
        }
        this.compute_wssr_for_ind(c1);
        this.compute_wssr_for_ind(c2);
      }
  }

  private pre_selection(): void {
    const next = new Array<number>(this.popsize - this.elitism).fill(0);
    switch (this.selection_type) {
      case "t": this.tournament_selection(next); break;
      case "s": this.scale_score(); this.stochastic_remainder_sampling(next); break;
      case "d": this.scale_score(); this.deterministic_sampling_selection(next); break;
      default: this.scale_score(); this.roulette_wheel_selection(next);
    }
    this.opop = next.map(i => copy_ind(this.pop[i]));
    [this.pop, this.opop] = [this.opop, this.pop];
  }

  private post_selection(): void {
    if (this.elitism === 0) return;
    this.do_rank_scoring(this.opop);
    for (const i of this.opop) if (i.phase_2_score < this.elitism) this.pop.push(i);
    assert(this.pop.length === this.popsize);
  }

  private do_rank_scoring(popp: Individual[]): void {
    popp.slice().sort((a, b) => a.raw_score - b.raw_score).forEach((ind, i) => { ind.phase_2_score = i; });
  }

  private roulette_wheel_selection(next: number[]): void {
    const pop = this.pop;
    const roulette = new Array<number>(pop.length); // cumulative probabilities
    let t = 0;
    for (let i = 0; i < pop.length - 1; ++i) {
      t += pop[i].norm_score / pop.length;
      roulette[i] = t;
    }
    roulette[pop.length - 1] = 1;
    for (let k = 0; k < next.length; ++k) {
      const r = rand_0_1();
      let i = 0;
      while (roulette[i] < r) ++i;
      next[k] = i;
    }
  }

  private tournament_selection(next: number[]): void {
    const pop = this.pop;
    for (let k = 0; k < next.length; ++k) {
      let best = rand_int(pop.length);
      for (let j = 1; j < this.tournament_size; ++j) {
        const n = rand_int(pop.length);
        if (pop[n].raw_score < pop[best].raw_score) best = n;
      }
      next[k] = best;
    }
  }

  /// fills the first part of next; returns the number of filled items
  private SRS_and_DS_common(next: number[]): number {
    let r = 0;
    const f = 1.0 * next.length / this.pop.length; // rescaling for steady-state
    for (let i = 0; i < this.pop.length; ++i) {
      const n = Math.trunc(this.pop[i].norm_score * f);
      for (let k = r; k < Math.min(r + n, next.length); ++k) next[k] = i;
      r += n;
    }
    return Math.min(r, next.length);
  }

  private stochastic_remainder_sampling(next: number[]): void {
    const r = this.SRS_and_DS_common(next);
    for (let k = r; k < next.length; ++k) next[k] = 0; // as in the C++ (it copies zeros)
  }

  private deterministic_sampling_selection(next: number[]): void {
    let r = this.SRS_and_DS_common(next);
    if (r === next.length) return;
    const rem = this.pop.map((p, ind) => ({ ind, r: p.norm_score - Math.floor(p.norm_score) }));
    rem.sort((a, b) => a.r - b.r);
    for (let i = 0; r < next.length; ++i, ++r) next[r] = rem[i].ind;
  }

  private scale_score(): void {
    const pop = this.pop;
    if (this.rank_scoring) this.do_rank_scoring(pop);
    else for (const i of pop) i.phase_2_score = i.raw_score;
    let q = this.max_in_window();
    if (q < 0) q = this.std_dev_based_q();
    q += this.linear_scaling_b;
    let sum = 0;
    for (const i of pop) {
      i.reversed_score = Math.max(q - i.phase_2_score, 0);
      sum += i.reversed_score;
    }
    if (sum === 0) return; // to avoid x/0
    const avg_rev_sc = sum / pop.length;
    for (const i of pop) i.norm_score = i.reversed_score / avg_rev_sc;
  }

  private std_dev_based_q(): number {
    let sum_p = 0, sum_p2 = 0;
    for (const i of this.pop) {
      sum_p += i.phase_2_score;
      sum_p2 += i.phase_2_score * i.phase_2_score;
    }
    const avg_p2 = sum_p2 / this.pop.length;
    const avg_p = sum_p / this.pop.length;
    const sq_sigma = avg_p2 - avg_p * avg_p;
    const sigma = sq_sigma > 0 ? Math.sqrt(sq_sigma) : 0;
    return this.linear_scaling_a * avg_p + this.linear_scaling_c * sigma;
  }

  private max_in_window(): number {
    this.max_raw_history.unshift(this.tmp_max);
    this.max_raw_history.pop();
    if (this.window_size > 0) {
      if (this.rank_scoring) return this.pop.length - 1;
      return Math.max(...this.max_raw_history.slice(0, this.window_size));
    }
    return -1;
  }

  private termination_criteria_and_print_info(iter: number): boolean {
    const pop = this.pop, F = this.F;
    let sum = 0;
    let min = pop[0].raw_score;
    this.tmp_max = min;
    let ibest = pop[0];
    for (const i of pop) {
      if (i.raw_score < min) { min = i.raw_score; ibest = i; }
      if (i.raw_score > this.tmp_max) this.tmp_max = i.raw_score;
      sum += i.raw_score;
    }
    const avg = sum / pop.length;
    let sq_sum = 0;
    for (const i of pop) { const d = i.raw_score - avg; sq_sum += d * d; }
    const std_dev = sq_sum > 0 ? Math.sqrt(sq_sum / pop.length) : 0;
    F.msg("Population #" + iter + ": best " + S(min) + ", avg " + S(avg)
          + ", worst " + S(this.tmp_max) + ", std dev. " + S(std_dev));
    if (min < this.best_indiv.raw_score) {
      this.best_indiv = copy_ind(ibest);
      this.no_progress_iters = 0;
    } else this.no_progress_iters++;

    let stop = false;
    if (this.common_termination_criteria()) stop = true;
    if (std_dev < this.std_dev_stop * avg) {
      F.msg("Standard deviation of results is small enough to stop");
      stop = true;
    }
    if (this.iter_with_no_progresss_stop > 0
        && this.no_progress_iters >= this.iter_with_no_progresss_stop) {
      F.msg("No progress in " + this.no_progress_iters + " iterations. Stop");
      stop = true;
    }
    return stop;
  }
}
