// The web page: every action is turned into a fityk command, which is shown in
// the console, so a session made with the mouse can be saved and replayed.
import { ExitRequested, S } from "./common.ts";
import { Full } from "./logic.ts";
import { Plot } from "./plot.ts";
import { save_state } from "./info.ts";
import { kNormal, kQuoted, kStatusOk, kWarning } from "./ui.ts";
import { command_list, info_args } from "./cparser.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const EXAMPLES: [string, string[]][] = [
  ["NaCl peak", ["nacl01.fit", "nacl01.dat"]],
  ["SiC + Zn powder pattern", ["SiC_Zn.fit", "SiC_Zn.dat"]],
  ["Southern Oscillation (ENSO)", ["enso.fit", "enso.dat"]],
  ["Read-Shockley function", ["read-shockley.fit"]],
];

const F = new Full();
const plot = new Plot(F, $<HTMLCanvasElement>("plot"));
const out = $("out"), cmd = $<HTMLInputElement>("cmd"), editor = $<HTMLTextAreaElement>("editor");

// ---- console ----
function print(text: string, cls = ""): void {
  const d = document.createElement("div");
  d.textContent = text; // never HTML: scripts and file names are untrusted
  if (cls) d.className = cls;
  out.append(d);
  while (out.childElementCount > 2000) out.firstElementChild!.remove();
  out.scrollTop = out.scrollHeight;
}
F.ui.show_message_callback = (style, s) =>
  print(s, style === kWarning ? "warn" : style === kQuoted ? "quoted" : style === kNormal ? "" : "in");

/// runs f and refreshes the page; `quit' only ends the running script
// shortcut: fits run on the page's own thread, so the page waits for a long one;
// move the engine to a Web Worker when that becomes a nuisance.
function guarded(f: () => void): void {
  try { f(); }
  catch (e) {
    if (e instanceof ExitRequested) print("(quit: script ended)", "quoted");
    else print("Error: " + (e as Error).message, "warn");
  }
  refresh();
}
function exec(command: string): boolean {
  let ok = false;
  guarded(() => {
    print("=-> " + command, "in");
    ok = F.ui.exec_and_log(command) === kStatusOk;
  });
  return ok;
}

// ---- files ----
const quote = (name: string) => "'" + name + "'";
const is_script = (n: string) => /\.(fit|fityk|lua)$/i.test(n);

function show_script(name: string): void {
  editor.value = F.files.get(name) ?? "";
  $<HTMLSelectElement>("lang").value = name.toLowerCase().endsWith(".lua") ? "lua" : "fit";
}
/// adds files; then runs the scripts among them or, if there are none, loads the data
function open_files(files: [string, string][]): void {
  for (const [name, text] of files) F.files.set(name, text);
  const scripts = files.filter(([n]) => is_script(n));
  if (scripts.length) show_script(scripts[0][0]);
  for (const [name] of scripts.length ? scripts : files)
    exec(is_script(name) ? "exec " + quote(name) : "@+ < " + quote(name));
}
async function read_files(list: FileList): Promise<void> {
  // a quote cannot be escaped in the fityk language
  const files = await Promise.all([...list].map(async f =>
    [f.name.replace(/'/g, "_"), await f.text()] as [string, string]));
  open_files(files);
}
function download(name: string, text: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---- side panel ----
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
function button(text: string, title: string, f: () => void, cls = ""): HTMLButtonElement {
  const b = el("button", cls, text);
  b.title = title;
  b.setAttribute("aria-label", title);
  b.onclick = f;
  return b;
}

/// editor of one parameter; target is what stands on the left of "=" in a command
function param_row(label: string, target: string, var_nr: number, errors: number[] | null): HTMLElement {
  const v = F.mgr.get_variable(var_nr);
  const row = el("div", "par");
  const input = el("input");
  const constant = v.is_constant(), compound = !v.is_simple() && !constant;
  const shown = compound ? v.get_formula(F.mgr.parameters) : String(Number(v.value.toPrecision(8)));
  input.value = shown;
  input.setAttribute("aria-label", target);
  if (compound) input.title = "= " + S(v.value);
  input.onchange = () => {
    const t = input.value.trim();
    if (t === "" || t === shown) { input.value = shown; return; }
    const is_num = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t);
    exec(target + " = " + (is_num && v.is_simple() ? "~" + t.replace(/^\+/, "") : t));
  };
  const err = v.is_simple() && errors ? errors[v.gpos] : 0;
  const e = el("span", "err", compound ? "= " + S(v.value) : err ? "± " + S(Number(err.toPrecision(3))) : "");
  e.title = e.textContent!;
  row.append(el("span", "name", label), input, e);
  if (!compound) {
    const b = button(constant ? "fixed" : "fitted", constant ? "Fixed. Click to fit " + target : "Fitted. Click to fix " + target,
                     () => exec(target + " = " + (constant ? "~" : "") + "{" + target + "}"));
    b.setAttribute("aria-pressed", String(constant));
    row.append(b);
  }
  return row;
}

function refresh(): void {
  const ds = F.dk.default_idx, data = F.dk.data(ds);
  // datasets
  $("datasets").replaceChildren(...F.dk.datas.map((d, i) => {
    const row = el("div", "row");
    const n = button("@" + i + "  " + (d.get_title() || "(empty)"), "Show dataset @" + i, () => exec("use @" + i), "name");
    n.setAttribute("aria-pressed", String(i === ds));
    row.append(n, el("span", "muted", d.get_n() === d.points().length ? String(d.get_n()) : d.get_n() + "/" + d.points().length));
    if (!d.completely_empty()) row.append(button("×", "Delete dataset @" + i, () => exec("delete @" + i)));
    return row;
  }));
  // fit statistics; not defined without data or parameters
  let errors: number[] | null = null;
  const stats: [string, string][] = [];
  if (data.get_n() && !data.model.ff.empty() && F.mgr.parameters.length) {
    try {
      const fit = F.get_fit(), pp = F.mgr.parameters;
      const dof = fit.get_dof([data]), wssr = fit.compute_wssr(pp, [data]);
      stats.push(["WSSR", S(wssr)], ["DoF", String(dof)], ["WSSR/DoF", S(wssr / dof)],
                 ["R²", fit.compute_r_squared(pp, [data]).toFixed(6)]);
      if (dof > 0) errors = fit.get_standard_errors([data]);
    } catch { /* e.g. no parameter belongs to this dataset */ }
  }
  $("stats").replaceChildren(...(stats.length ? stats.map(([k, v]) => {
    const r = el("div", "stat"); r.append(el("span", "muted", k), el("span", "", v)); return r;
  }) : [el("div", "muted", data.is_empty() ? "Open a file to start." : "Add a function, then press Fit.")]));
  // functions of this dataset
  const list = [...data.model.ff.names.map(n => ["F", n]), ...data.model.zz.names.map(n => ["Z", n])];
  $("functions").replaceChildren(...(list.length ? list.map(([where, name]) => {
    const f = F.mgr.find_function(name);
    const box = el("div", "fn"), head = el("div", "row"), title = el("span", "name", "%" + name + " ");
    title.append(el("span", "type", f.tp.name + (where === "Z" ? " (x correction)" : "")));
    head.append(title, button("×", "Delete %" + name, () => exec("delete %" + name)));
    box.append(head);
    if (f.tp.fargs.length) f.tp.fargs.forEach((p, i) =>
      box.append(param_row(p, "%" + name + "." + p, f.used_vars.get_idx(i), errors)));
    else box.append(el("div", "muted", f.nv() / 2 + " points"));
    return box;
  }) : [el("div", "muted", "none")]));
  // named variables
  const vars = F.mgr.variables.map((v, i) => [v.name, i] as [string, number]).filter(([n]) => n[0] !== "_");
  $("varbox").hidden = vars.length === 0;
  $("variables").replaceChildren(...vars.map(([n, i]) => param_row("$" + n, "$" + n, i, errors)));
  // files
  $("filebox").hidden = F.files.size === 0;
  $("files").replaceChildren(...[...F.files.keys()].map(n => {
    const row = el("div", "row");
    row.append(el("span", "name", n));
    if (is_script(n)) row.append(button("Edit", "Open " + n + " in the script editor", () => { show_script(n); tab("script"); }));
    row.append(button("↓", "Download " + n, () => download(n.replace(/^.*[\\/]/, ""), F.files.get(n)!)));
    return row;
  }));
  // function types: keep the selection
  const sel = $<HTMLSelectElement>("ftype"), old = sel.value || "Gaussian";
  const types = F.tplate_mgr.tpvec.filter(t => t.traits !== 0).map(t => t.name).sort();
  if (types.join() !== [...sel.options].map(o => o.value).join())
    sel.replaceChildren(...types.map(t => new Option(t, t, false, t === old)));
  $<HTMLButtonElement>("undo").disabled = !F.fit_manager.can_undo();
  $<HTMLButtonElement>("redo").disabled = !F.fit_manager.has_param_history_rel_item(1);
  $<HTMLButtonElement>("fit").disabled = stats.length === 0;
  $<HTMLButtonElement>("guess").disabled = data.is_empty();
  plot.draw();
}

// ---- plot interaction ----
const canvas = plot.canvas, tip = $("tip");
const mode = () => document.querySelector<HTMLInputElement>("input[name=mode]:checked")!.value;
const num = (x: number) => String(Number(x.toPrecision(7)));
const redraw = () => requestAnimationFrame(() => plot.draw());
const show_all = () => exec("plot [] []");

canvas.onpointerdown = e => {
  if (e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  plot.drag = [e.offsetX, e.offsetX];
  tip.hidden = true;
};
canvas.onpointermove = e => {
  if (plot.drag) plot.drag[1] = e.offsetX;
  else {
    plot.hover = e.offsetX;
    const text = plot.describe(e.offsetX);
    tip.hidden = text === null;
    if (text !== null) {
      tip.textContent = text;
      const flip = e.offsetX + 24 + tip.offsetWidth > canvas.clientWidth;
      tip.style.left = (flip ? e.offsetX - tip.offsetWidth - 12 : e.offsetX + 12) + "px";
      tip.style.top = Math.min(e.offsetY + 12, canvas.clientHeight - tip.offsetHeight) + "px";
    }
  }
  redraw();
};
canvas.onpointerleave = () => { plot.hover = null; tip.hidden = true; redraw(); };
canvas.onpointercancel = () => { plot.drag = null; redraw(); };
canvas.onpointerup = () => {
  const d = plot.drag;
  plot.drag = null;
  if (!d || Math.abs(d[1] - d[0]) < 5) { redraw(); return; }
  const a = num(plot.x_at(Math.min(...d))), b = num(plot.x_at(Math.max(...d)));
  const m = mode();
  if (m === "zoom") exec("plot [" + a + ":" + b + "] []");
  else if (m === "peak") exec("guess " + $<HTMLSelectElement>("ftype").value + " [" + a + ":" + b + "]");
  else if (m === "on") exec("A = a or (x > " + a + " and x < " + b + ")");
  else exec("A = a and not (x > " + a + " and x < " + b + ")");
};
canvas.ondblclick = show_all;
canvas.addEventListener("wheel", e => { // zoom around the pointer; not worth logging as commands
  e.preventDefault();
  const v = F.view, x = plot.x_at(e.offsetX), k = Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.004);
  v.hor.lo = x + (v.hor.lo - x) * k;
  v.hor.hi = x + (v.hor.hi - x) * k;
  redraw();
}, { passive: false });
new ResizeObserver(() => plot.draw()).observe($("plotbox"));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => plot.draw());

// ---- buttons ----
$("open").onclick = () => $("file").click();
$<HTMLInputElement>("file").onchange = async e => {
  const input = e.target as HTMLInputElement;
  await read_files(input.files!);
  input.value = ""; // so that the same file can be opened again
};
$("save").onclick = () => download("session.fit", save_state(F) + "\n");
$("guess").onclick = () => exec("guess " + $<HTMLSelectElement>("ftype").value);
$("fit").onclick = () => exec("fit");
$("undo").onclick = () => exec("fit undo");
$("redo").onclick = () => exec("fit redo");
$("all").onclick = show_all;
$<HTMLInputElement>("logy").onchange = e => {
  F.view.set_log_scale(false, (e.target as HTMLInputElement).checked);
  show_all();
};

const example = $<HTMLSelectElement>("example");
EXAMPLES.forEach(([label], i) => example.add(new Option(label, String(i))));
example.onchange = async () => {
  if (example.value === "") return;
  const names = EXAMPLES[Number(example.value)][1];
  example.value = "";
  try {
    const files = await Promise.all(names.map(async n => {
      const r = await fetch("./samples/" + n);
      if (!r.ok) throw new Error(n + ": HTTP " + r.status);
      return [n, await r.text()] as [string, string];
    }));
    if (F.dk.datas.some(d => !d.completely_empty()) && !confirm("Loading an example clears the current session. Continue?")) return;
    exec("reset");
    open_files(files);
  } catch (e) { print("Cannot load the example: " + (e as Error).message, "warn"); }
};

document.ondragover = e => { e.preventDefault(); document.body.classList.add("drop"); };
document.ondragleave = e => { if (!e.relatedTarget) document.body.classList.remove("drop"); };
document.ondrop = e => {
  e.preventDefault();
  document.body.classList.remove("drop");
  if (e.dataTransfer?.files.length) void read_files(e.dataTransfer.files);
};

// ---- command line: history with arrows, completion with Tab ----
let hist_pos = 0;
$<HTMLFormElement>("cmdform").onsubmit = e => {
  e.preventDefault();
  const c = cmd.value.trim();
  if (c === "") return;
  cmd.value = "";
  exec(c);
  hist_pos = F.ui.cmds.length;
};
cmd.onkeydown = e => {
  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    e.preventDefault();
    const n = F.ui.cmds.length;
    hist_pos = Math.max(0, Math.min(n, hist_pos + (e.key === "ArrowUp" ? -1 : 1)));
    cmd.value = hist_pos < n ? F.ui.cmds[hist_pos].cmd : "";
  } else if (e.key === "Tab" && !e.shiftKey && cmd.value !== "") {
    const m = /^(.*?)([%$]?\w*)$/.exec(cmd.value)!;
    const words = m[2][0] === "%" ? F.mgr.functions.map(f => "%" + f.name)
      : m[2][0] === "$" ? F.mgr.variables.map(v => "$" + v.name)
      : /^i\w*\s/.test(m[1]) ? info_args
      : m[1].trim() === "" ? command_list : F.tplate_mgr.tpvec.map(t => t.name);
    const hits = words.filter(w => w.startsWith(m[2]));
    if (hits.length === 0) return; // let Tab move the focus
    e.preventDefault();
    let common = hits[0];
    for (const h of hits) while (!h.startsWith(common)) common = common.slice(0, -1);
    cmd.value = m[1] + common + (hits.length === 1 ? " " : "");
    if (hits.length > 1) print(hits.join("  "), "quoted");
  }
};

// ---- script editor ----
function tab(name: "console" | "script"): void {
  for (const t of ["console", "script"]) {
    $(t).hidden = t !== name;
    $("tab-" + t).setAttribute("aria-selected", String(t === name));
  }
}
$("tab-console").onclick = () => tab("console");
$("tab-script").onclick = () => tab("script");
function run_script(): void {
  const name = "script." + $<HTMLSelectElement>("lang").value;
  F.files.set(name, editor.value);
  tab("console");
  exec("exec " + quote(name));
}
$("run").onclick = run_script;
editor.onkeydown = e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run_script(); } };
$("savescript").onclick = () => download("script." + $<HTMLSelectElement>("lang").value, editor.value);

window.addEventListener("beforeunload", e => { if (F.dk.datas.some(d => !d.is_empty())) e.preventDefault(); });

print("fityk web. Open a data file, choose an example, or type a command. Try: info version", "quoted");
refresh();
