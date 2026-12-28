// Run with: npm test. Expected numbers come from the original fityk 1.3.2 run on the
// same scripts, except where a test says otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Full } from "../src/logic.ts";
import { save_state } from "../src/info.ts";
import { ExpressionParser } from "../src/eparser.ts";
import { Lexer } from "../src/lexer.ts";

interface Session { F: Full; run(...cmds: string[]): string; val(expr: string): number; }

function session(): Session {
  const F = new Full();
  const dir = new URL("../samples/", import.meta.url);
  for (const f of fs.readdirSync(dir)) F.files.set(f, fs.readFileSync(new URL(f, dir), "utf8"));
  let out = "";
  F.ui.show_message_callback = (_, s) => { out += s + "\n"; };
  return {
    F,
    run(...cmds) { out = ""; for (const c of cmds) F.ui.exec_and_log(c); return out; },
    val(expr) {
      const ep = new ExpressionParser(F);
      ep.parse_expr(new Lexer(expr), 0);
      return ep.calculate(0, F.dk.data(0).points());
    },
  };
}
const close = (a: number, b: number, rel: number, what = "") =>
  assert.ok(Math.abs(a - b) <= rel * Math.abs(b) + 1e-300, `${what} ${a} != ${b}`);

test("NaCl peak: fit and errors", () => {
  const { run, val } = session();
  run("exec 'nacl01.fit'");
  close(val("%p.height"), 65314.864678, 1e-9);
  close(val("%p.center"), 24.7223594553, 1e-10);
  close(val("%p.Area"), 19558.7, 1e-5);
  assert.match(run("info fit"), /WSSR=9377\.66 {2}DoF=75/);
  assert.match(run("info errors"), /\$_1 = 65314\.9 \+- 1279\.3\n/);
});

test("ENSO: certified values of NIST StRD", () => {
  const { F, run } = session();
  run("exec 'enso.fit'");
  const certified = [1.0510749193e1, 3.0762128085, 5.3280138227e-1, 4.4311088700e1, -1.6231428586,
                     5.2554493756e-1, 2.6887614440e1, 2.1232288488e-1, 1.4966870418];
  const errors = [1.7488832467e-1, 2.4310052139e-1, 2.4354686618e-1, 9.4408025976e-1, 2.8078369611e-1,
                  4.8073701119e-1, 4.1612939130e-1, 5.1460022911e-1, 2.5434468893e-1];
  const err = F.get_fit().get_standard_errors([F.dk.data(0)]);
  certified.forEach((c, i) => { close(F.mgr.parameters[i], c, 1e-6); close(err[i], errors[i], 1e-6); });
});

test("powder pattern with equality constraints", () => {
  const { run, val } = session();
  run("exec 'SiC_Zn.fit'");
  ([["%sic220.height", 42.7065], ["$sic_a", 4.35789], ["$zn_a", 2.66934], ["$zn_c", 4.92421]] as [string, number][])
    .forEach(([e, v]) => close(val(e), v, 1e-5, e));
  assert.match(run("info fit"), /WSSR=35976\.1 {2}DoF=2911/);
});

test("every built-in type: symbolic and numeric derivatives agree", () => {
  const { F, run } = session();
  run("@0 < 'nacl01.dat'", "A = 24.2 < x and x < 25.3");
  for (const tp of F.tplate_mgr.tpvec) {
    if (tp.fargs.length === 0) continue;
    const args = tp.name === "FCJAsymm" ? "%f = FCJAsymm(~60000,~24.7,~0.2,~0.5,~0.02,~0.015)"
      : tp.name === "ExpDecay" ? "%f = ExpDecay(~3,~8)" : "guess %f = " + tp.name;
    run("F = 0", "delete %*");
    const msg = run(args, "F = %f");
    assert.doesNotMatch(msg, /rror/, tp.name);
    // steps of numeric derivatives are relative, so no parameter can be 0
    F.mgr.put_new_parameters(F.mgr.parameters.map(p => p || 0.01));
    const x = 24.61;
    const model = F.dk.get_model(0);
    const [symb, y] = model.get_symbolic_derivatives(x);
    const num = model.get_numeric_derivatives(x, 1e-6);
    close(y, model.value(x), 1e-3, tp.name); // FCJAsymm derivative code returns y / height
    symb.forEach((s, i) => {
      if (tp.name === "FCJAsymm" && i !== 0) return; // approximate by design
      const scale = Math.max(...num.map(Math.abs)) * 1e-6;
      assert.ok(Math.abs(s - num[i]) <= 1e-4 * Math.abs(num[i]) + scale, `${tp.name} [${i}] ${s} ${num[i]}`);
    });
  }
});

test("all methods find the same minimum; box constraints of mpfit", () => {
  for (const m of ["levenberg_marquardt", "mpfit", "nelder_mead_simplex"]) {
    const { F, run, val } = session();
    const xx = Array.from({ length: 25 }, (_, n) => (n - 5) / 2);
    F.dk.data(0).load_arrays(xx, xx.map(x => -7 + 3 * x), xx.map(() => 1), "line");
    run("set nm_convergence=1e-14, max_wssr_evaluations=5000", "F = Linear(~-1, ~1)", "set fitting_method=" + m, "fit");
    close(val("F[0].a1"), 3, 1e-5, m);
    if (m === "mpfit") {
      run("F = Linear(~0, ~0[:2.5])", "fit");
      close(val("F[0].a1"), 2.5, 1e-9);
    }
  }
});

test("saved session restores data, model and settings", () => {
  const a = session();
  a.run("exec 'nacl01.fit'", "set numeric_format='%.9g'", "define Foo(a, b=2) = a*x^b", "@+ = @0", "$k = ~3[1:5]");
  const text = save_state(a.F);
  const b = session();
  b.F.files.set("s.fit", text);
  b.run("exec 's.fit'");
  assert.equal(b.F.dk.count(), 2);
  for (const c of ["info title", "info fit", "info $*", "info Foo", "info formula"])
    assert.equal(b.run("@0: " + c), a.run("@0: " + c), c);
});

test("undo restores parameters by name", () => {
  const { run, val } = session();
  run("exec 'nacl01.fit'");
  const center = val("%p.center");
  run("%p.height = {%p.height}", "fit undo");
  close(val("%p.hwhm"), 0.140658751003, 1e-9);
  close(val("%p.center"), center, 1e-12);
});

test("errors are reported and nothing is left half-done", () => {
  const { F, run, val } = session();
  assert.match(run("!ls"), /not available in the browser/);
  assert.match(run("exec ! ls"), /not available in the browser/);
  assert.match(run("@0 < 'nofile.dat'"), /Can't open file/);
  assert.match(run("info bogus"), /Syntax error/);
  run("exec 'nacl01.fit'");
  const names = F.dk.get_model(0).ff.names.slice();
  assert.match(run("F = %p + %nosuch"), /undefined function/);
  assert.deepEqual(F.dk.get_model(0).ff.names, names);
  run("with epsilon=0.1 print bogus(");
  assert.equal(val("0.05 == 0"), 0); // epsilon was not changed for good
});

test("text files: headers, separators, columns", () => {
  const { F, run, val } = session();
  F.files.set("a.csv", "time;val;err\n1;2;0.5\n2;4;0.6\n3;9;0.7\n4;16;0.8\n5;25;0.9\n");
  run("@0 < 'a.csv:1:2:3:'");
  assert.equal(F.dk.data(0).points().length, 5);
  assert.equal(val("s[2]"), 0.7);
  F.files.set("b.txt", "# c\n1,5 2,5\n2,5 3,5\n3,5 1\n4 1\n5 1\n");
  run("@0 < 'b.txt' text decimal_comma");
  assert.equal(val("y[1]"), 3.5);
});
