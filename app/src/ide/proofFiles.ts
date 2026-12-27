import type { ProjectFile, ProjectModules } from "../types";

/** Finds the lines with a rule, in the words of the project search. */
export const RULE = String.raw`\b(assert|assume|cover)\s*(property\b|\()`;
const VERILOG = /\.s?v$/i, REMARK = /^\s*(?:\/\/|\/?\*)/;
export const plain = (path: string) => path.trim().replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");

/** The files in which the search found a rule, not only a remark about one. */
export const withRules = (hits: readonly { path: string; text: string }[]) => new Set(hits.filter(hit => !REMARK.test(hit.text)).map(hit => hit.path));

export interface ProofFile { path: string; rules: boolean; /** It drives the simulation. */ test: boolean; modules: string[] }
const INCLUDE = /`include\s+"([^"\n]+)"/g, nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).toLowerCase();
/** The files that the listed ones bring in with `include: the proof has them already. What only a test bench includes is not among them. */
function broughtIn(texts: ReadonlyMap<string, string>, found: ProjectModules | null, listed: ReadonlySet<string>): ReadonlySet<string> {
  const names = new Set([...texts].flatMap(([path, text]) => listed.has(path) ? [...text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ").matchAll(INCLUDE)].map(match => nameOf(plain(match[1]))) : []));
  return new Set(found?.included.filter(path => names.has(nameOf(path))));
}

/** The Verilog files that a proof can read: those with rules first, then the circuit, the tests last. What a listed file (`texts`) brings in with `include would be there twice. */
export function proofFiles(files: readonly ProjectFile[], found: ProjectModules | null, ruled: ReadonlySet<string>, listed: ReadonlySet<string>, testbenches: readonly string[], texts: ReadonlyMap<string, string> = new Map()): ProofFile[] {
  const tests = new Set(testbenches.map(plain)), there = broughtIn(texts, found, listed), rank = (file: ProofFile) => file.test ? 2 : file.rules ? 0 : 1;
  return files.filter(file => file.kind === "file" && VERILOG.test(file.path) && !file.path.split("/").some(part => part.startsWith(".")) && (listed.has(file.path) || !there.has(file.path)))
    .map(({ path }) => ({ path, rules: ruled.has(path), test: tests.has(path), modules: [...new Set(found?.modules.filter(module => module.file === path).map(module => module.name))] }))
    .sort((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : 1));
}

const withoutRemarks = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"/g, " ");
export interface MissingPart { /** The listed file that needs it. */ user: string; module: string; file: string }
/** The modules that the listed files use, and that only a file beside the list has: one entry for each such file. `sources`: those of the design go before a second file with the same module. */
export function missingParts(texts: ReadonlyMap<string, string>, found: ProjectModules | null, listed: ReadonlySet<string>, sources: readonly string[]): MissingPart[] {
  if (!found?.complete) return []; // a listed file may have the module, and the service could not read it
  const design = new Set(sources.map(plain)), there = broughtIn(texts, found, listed), here = new Set(found.modules.filter(module => listed.has(module.file) || there.has(module.file)).map(module => module.name));
  const homes = new Map<string, string>(), missing = new Map<string, MissingPart>();
  for (const { name, file } of found.modules) if (!here.has(name) && (!homes.has(name) || design.has(file) && !design.has(homes.get(name)!))) homes.set(name, file);
  for (const [user, text] of texts) {
    const code = listed.has(user) ? withoutRemarks(text) : "";
    for (const [module, file] of homes) {
      const name = `(?<![\\w$])${module.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`;
      if (!missing.has(file) && new RegExp(`${name}\\s*(?:#\\s*\\(|[A-Za-z_][\\w$]*\\s*(?:\\[[^\\]]*\\]\\s*)?\\()`).test(code)) missing.set(file, { user, module, file });
    }
  }
  return [...missing.values()];
}
