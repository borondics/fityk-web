// Function types (templates): built-in definitions and their registry. Ported from tplate.cpp
// Original: Copyright 2001-2013 Marcin Wojdyr. Licence: GPL-2.0-or-later.
import { ExecuteError, assert } from "./common.ts";
import { Tplate, kLinear, kPeak, kSigmoid } from "./func.ts";
import type { CreateFn, Func } from "./func.ts";
import type { Settings } from "./settings.ts";
import * as B from "./bfunc.ts";
import { FuncFCJAsymm } from "./f_fcjasym.ts";
import { CompoundFunction, CustomFunction, SplitFunction } from "./udf.ts";
import { Lexer } from "./lexer.ts";
import { ExpressionParser } from "./eparser.ts";
import type { VMData } from "./vm.ts";
import type { Parser } from "./cparser.ts";
import { linear_traits, peak_traits, sigmoid_traits } from "./guess.ts";

type Ctor = new (settings: Settings, name: string, tp: Tplate, vars: string[]) => Func;
const factory = (C: Ctor): CreateFn => (s, name, tp, vars) => new C(s, name, tp, vars);

export const create_CompoundFunction = factory(CompoundFunction);
export const create_SplitFunction = factory(SplitFunction);
export const create_CustomFunction = factory(CustomFunction);

export function get_missing_default_values(tp: Tplate): string[] {
  const gkeys: string[] = [];
  if (tp.traits & kLinear) gkeys.push(...linear_traits);
  if (tp.traits & kPeak) gkeys.push(...peak_traits);
  if (tp.traits & kSigmoid) gkeys.push(...sigmoid_traits);
  const ep = new ExpressionParser(null);
  const missing: string[] = [];
  for (let i = 0; i < tp.fargs.length; ++i) {
    const dv = tp.defvals[i] === "" ? tp.fargs[i] : tp.defvals[i];
    ep.clear_vm();
    ep.parse_expr(new Lexer(dv), 0, gkeys, missing);
  }
  return missing;
}

export function reorder_args(tp: Tplate, keys: string[], values: VMData[]): (VMData | null)[] {
  assert(keys.length === values.length);
  return tp.fargs.map(f => { const idx = keys.indexOf(f); return idx !== -1 ? values[idx] : null; });
}

export class TplateMgr {
  tpvec: Tplate[] = [];

  private add(name: string, cs_fargs: string, cs_dv: string, rhs: string, traits: number,
              create: CreateFn, parser: Parser | null = null, documented = false): void {
    const tp = new Tplate();
    tp.name = name;
    if (cs_fargs !== "") {
      tp.fargs = cs_fargs.split(",");
      tp.defvals = cs_dv.split(",");
    }
    tp.rhs = rhs;
    tp.traits = traits;
    tp.create = create;
    tp.kind = create === create_CompoundFunction ? "compound" : create === create_SplitFunction ? "split"
            : create === create_CustomFunction ? "custom" : "coded";
    tp.docs_fragment = documented ? name : null;
    assert(tp.fargs.length === tp.defvals.length);
    this.tpvec.push(tp);
    if (parser) parser.parse_define_rhs(new Lexer(rhs), tp);
  }

  add_builtin_types(p: Parser): void {
    const f = factory;
    this.add("Constant", "a", "avgy", "a", kLinear, f(B.FuncConstant));
    this.add("Linear", "a0,a1", "intercept,slope", "a0 + a1 * x", kLinear, f(B.FuncLinear));
    this.add("Quadratic", "a0,a1,a2", "intercept,slope,0", "a0 + a1*x + a2*x^2",
             kLinear, f(B.FuncQuadratic));
    this.add("Cubic", "a0,a1,a2,a3", "intercept,slope,0,0", "a0 + a1*x + a2*x^2 + a3*x^3",
             kLinear, f(B.FuncCubic));
    this.add("Polynomial4", "a0,a1,a2,a3,a4", "intercept,slope,0,0,0",
             "a0 + a1*x + a2*x^2 + a3*x^3 + a4*x^4", kLinear, f(B.FuncPolynomial4));
    this.add("Polynomial5", "a0,a1,a2,a3,a4,a5", "intercept,slope,0,0,0,0",
             "a0 + a1*x + a2*x^2 + a3*x^3 + a4*x^4 + a5*x^5",
             kLinear, f(B.FuncPolynomial5), null, true);
    this.add("Polynomial6", "a0,a1,a2,a3,a4,a5,a6", "intercept,slope,0,0,0,0,0",
             "a0 + a1*x + a2*x^2 + a3*x^3 + a4*x^4 + a5*x^5 + a6*x^6",
             kLinear, f(B.FuncPolynomial6));
    this.add("Gaussian", "height,center,hwhm", ",,", "height*exp(-ln(2)*((x-center)/hwhm)^2)",
             kPeak, f(B.FuncGaussian), null, true);
    this.add("SplitGaussian", "height,center,hwhm1,hwhm2", ",,hwhm,hwhm",
             "x<center ? Gaussian(height,center,hwhm1) : Gaussian(height,center,hwhm2)",
             kPeak, f(B.FuncSplitGaussian), null, true);
    this.add("Lorentzian", "height,center,hwhm", ",,", "height/(1+((x-center)/hwhm)^2)",
             kPeak, f(B.FuncLorentzian), null, true);
    this.add("Pearson7", "height,center,hwhm,shape", ",,,2",
             "height/(1+((x-center)/hwhm)^2*(2^(1/shape)-1))^shape",
             kPeak, f(B.FuncPearson7), null, true);
    this.add("SplitPearson7", "height,center,hwhm1,hwhm2,shape1,shape2", ",,hwhm,hwhm,2,2",
             "x < center ? Pearson7(height, center, hwhm1, shape1)"
             + " : Pearson7(height, center, hwhm2, shape2)",
             kPeak, f(B.FuncSplitPearson7), null, true);
    this.add("PseudoVoigt", "height,center,hwhm,shape", ",,,0.5[0:1]",
             "height*((1-shape)*exp(-ln(2)*((x-center)/hwhm)^2)"
             + "+shape/(1+((x-center)/hwhm)^2))",
             kPeak, f(B.FuncPseudoVoigt), null, true);
    this.add("FCJAsymm", "height,center,hwhm,shape,h_l,s_l", ",,,0.5,,",
             "Finger-Cox-Jephcoat asymmetry with PseudoVoight peakshape",
             kPeak, f(FuncFCJAsymm), null, true);
    this.add("Voigt", "height,center,gwidth,shape", ",,hwhm*0.8,0.1[0:1]",
             "convolution of Gaussian and Lorentzian #", kPeak, f(B.FuncVoigt), null, true);
    this.add("VoigtA", "area,center,gwidth,shape", ",,hwhm*0.8,0.1[0:1]",
             "convolution of Gaussian and Lorentzian #", kPeak, f(B.FuncVoigtA), null, true);
    this.add("EMG", "a,b,c,d", "height,center,hwhm*0.8,hwhm*0.08",
             "a*c*(2*pi)^0.5/(2*d) * exp((b-x)/d + c^2/(2*d^2))"
             + " * (abs(d)/d - erf((b-x)/(2^0.5*c) + c/(2^0.5*d)))",
             kPeak, f(B.FuncEMG), null, true);
    this.add("DoniachSunjic", "h,a,f,e", "height,0.1,1,center",
             "h * cos(pi*a/2 + (1-a)*atan((x-e)/f)) / (f^2+(x-e)^2)^((1-a)/2)",
             kPeak, f(B.FuncDoniachSunjic), null, true);
    this.add("PielaszekCube", "a,center,r,s", "height*0.016,,300,150", "...#",
             kPeak, f(B.FuncPielaszekCube));
    this.add("LogNormal", "height,center,width,asym", ",,2*hwhm,0.1",
             "height*exp(-ln(2)*(ln(2.0*asym*(x-center)/width+1)/asym)^2)",
             kPeak, f(B.FuncLogNormal), null, true);
    this.add("Spline", "", "", "cubic spline #", 0, f(B.FuncSpline));
    this.add("Polyline", "", "", "linear interpolation #", 0, f(B.FuncPolyline));

    this.add("ExpDecay", "a,t", "0,1", "a*exp(-x/t)", 0, create_CustomFunction, p);
    this.add("GaussianA", "area,center,hwhm", ",,",
             "Gaussian(area/hwhm/sqrt(pi/ln(2)), center, hwhm)",
             kPeak, create_CompoundFunction, p, true);
    this.add("LogNormalA", "area,center,width,asym", ",,2*hwhm,0.1",
             "LogNormal(sqrt(ln(2)/pi)*(2*area/width)*exp(-asym^2/4/ln(2)), "
             + "center, width, asym)",
             kPeak, create_CompoundFunction, p);
    this.add("LorentzianA", "area,center,hwhm", ",,", "Lorentzian(area/hwhm/pi, center, hwhm)",
             kPeak, create_CompoundFunction, p, true);
    this.add("Pearson7A", "area,center,hwhm,shape", ",,,2",
             "Pearson7(area/(hwhm*exp(lgamma(shape-0.5)-lgamma(shape))"
             + "*sqrt(pi/(2^(1/shape)-1))), "
             + "center, hwhm, shape)",
             kPeak, create_CompoundFunction, p, true);
    this.add("PseudoVoigtA", "area,center,hwhm,shape", ",,,0.5[0:1]",
             "GaussianA(area*(1-shape), center, hwhm)"
             + " + LorentzianA(area*shape, center, hwhm)",
             kPeak, create_CompoundFunction, p, true);
    this.add("Sigmoid", "lower,upper,xmid,wsig", ",,,",
             "lower + (upper-lower)/(1+exp((xmid-x)/wsig))",
             kSigmoid, create_CustomFunction, p, true);
    this.add("SplitLorentzian", "height,center,hwhm1,hwhm2", ",,hwhm,hwhm",
             "x < center ? Lorentzian(height, center, hwhm1)"
             + " : Lorentzian(height, center, hwhm2)",
             kPeak, create_SplitFunction, p, true);
    this.add("SplitPseudoVoigt", "height,center,hwhm1,hwhm2,shape1,shape2",
             ",,hwhm,hwhm,0.5[0:1],0.5[0:1]",
             "x < center ? PseudoVoigt(height, center, hwhm1, shape1)"
             + " : PseudoVoigt(height, center, hwhm2, shape2)",
             kPeak, create_SplitFunction, p, true);
    this.add("SplitVoigt", "height,center,gwidth1,gwidth2,shape1,shape2",
             ",,hwhm*0.8,hwhm*0.8,0.1[0:1],0.1[0:1]",
             "x < center ? Voigt(height, center, gwidth1, shape1)"
             + " : Voigt(height, center, gwidth2, shape2)",
             kPeak, create_SplitFunction, p, true);
  }

  define(tp: Tplate): void {
    if (this.get_tp(tp.name) !== null)
      throw new ExecuteError(tp.name + " is already defined. (undefine it first)");
    this.tpvec.push(tp);
  }

  /// use_count: how many functions (the C++ counts shared_ptr owners) use the type
  undefine(type: string, use_count: (tp: Tplate) => number): void {
    const i = this.tpvec.findIndex(t => t.name === type);
    if (i === -1) throw new ExecuteError(type + " is not defined");
    const tp = this.tpvec[i];
    const n = use_count(tp)
      + this.tpvec.reduce((s, t) => s + t.components.filter(c => c.p === tp).length, 0);
    if (n > 0) throw new ExecuteError(type + " is currently used (" + n + ").");
    this.tpvec.splice(i, 1);
  }

  get_tp(type: string): Tplate | null { return this.tpvec.find(t => t.name === type) ?? null; }
}
