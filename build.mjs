// Builds the static site in dist/: Node removes the types, nothing is bundled.
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";

fs.rmSync("dist", { recursive: true, force: true });
fs.cpSync("web", "dist", { recursive: true });
fs.cpSync("samples", "dist/samples", { recursive: true });
for (const f of ["LICENSE", "LICENSE-mpfit.txt"]) fs.copyFileSync(f, "dist/" + f);
fs.mkdirSync("dist/js");
for (const f of fs.readdirSync("src")) {
  const js = stripTypeScriptTypes(fs.readFileSync("src/" + f, "utf8"));
  fs.writeFileSync("dist/js/" + f.replace(/\.ts$/, ".js"),
                   js.replace(/^(\s*(?:import|export|\}).*? from "\.\/[\w-]+)\.ts"/gm, '$1.js"')
                     .replace(/^( +.*\} from "\.\/[\w-]+)\.ts"/gm, '$1.js"'));
}
const left = fs.readdirSync("dist/js").filter(f => /from "\.[^"]*\.ts"/.test(fs.readFileSync("dist/js/" + f, "utf8")));
if (left.length) throw new Error(".ts imports left in " + left);
