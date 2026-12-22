// Where the course solutions may be. The people who wrote the original course ask that solutions are not posted
// publicly, so ours are kept in one folder that the public source tree does not have (see testSolutions.ts). These
// tests hold in both trees: the folder is there as a whole or not at all, nothing outside it carries its mark, the
// application never loads it or the test support around it, and a built window does not contain it.

import { describe, expect, it } from "vitest";
import { PROGRAM_FAMILIES } from "./machine/programFamilies";
import { ASM_SOLUTIONS, ASM_SOLUTION_FILES, HAVE_SOLUTIONS, HDL_SOLUTIONS, HDL_SOLUTION_NAMES, SOLUTIONS_FOLDER, itWithSolutions } from "./testSolutions";

// Node built-ins have no types in this app's tsconfig (the same ts-ignore as ide/prose.test.ts); the test runs in Node.
// @ts-ignore
const { existsSync, readdirSync, readFileSync } = await import("node:fs");

// put together here, so that this file does not hold the mark it looks for
const MARK = ["SB", "FIXTURE", "DO", "NOT", "SHIP"].join("-");
const SOURCE = new URL("../", import.meta.url);                        // app/src/
const FOLDER = new URL(SOLUTIONS_FOLDER, import.meta.url);
const BUILT = new URL("../../dist/", import.meta.url);                 // app/dist/: only where the window was built

interface SourceFile { path: string; text: string }
/** Every file under `root` whose name fits, read as text. */
function filesUnder(root: URL, fits: RegExp): SourceFile[] {
  const names = readdirSync(root, { recursive: true, withFileTypes: true }) as { name: string; parentPath: string; isFile(): boolean }[];
  return names.filter(entry => entry.isFile() && fits.test(entry.name)).map(entry => {
    const path = `${entry.parentPath}/${entry.name}`.replace(/\\/g, "/");
    return { path, text: readFileSync(path, "utf8") as string };
  });
}
const inFolder = (path: string): boolean => path.includes(decodeURIComponent(FOLDER.pathname).replace(/^\/(?=[A-Za-z]:)/, ""));

/** A program text with its line breaks (real or written as \n) and all spaces gone, as it may stand in a bundle. */
const squeezed = (text: string): string => text.replace(/\\r|\\n|\s+/g, "");
/** What a solution looks like in a bundle: as it is written, or without its comments. */
const traces = (source: string): string[] => [squeezed(source), squeezed(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ""))];
/** The names of the solutions whose whole text is in `bundle`. */
function solutionsIn(bundle: string): string[] {
  const text = squeezed(bundle);
  const all: [string, string][] = [
    ...HDL_SOLUTION_NAMES.map((name): [string, string] => [name, HDL_SOLUTIONS[name]]),
    ...ASM_SOLUTIONS.map((program): [string, string] => [program.name, program.source]),
  ];
  return all.filter(([, source]) => source !== "" && traces(source).some(trace => text.includes(trace))).map(([name]) => name);
}

describe("the course solutions are in one folder, or not here at all", () => {
  it("the folder is complete, or it is not there and the loader hands out nothing", () => {
    expect(HAVE_SOLUTIONS, "the folder is there, but the loader does not see it (or the other way round)").toBe(existsSync(FOLDER));
    const wanted = HAVE_SOLUTIONS ? PROGRAM_FAMILIES.map(family => `${family.name}.asm`) : [];
    expect([...ASM_SOLUTION_FILES].sort()).toEqual(wanted.sort());
    for (const name of HDL_SOLUTION_NAMES) expect(HDL_SOLUTIONS[name] !== "", name).toBe(HAVE_SOLUTIONS);
    for (const program of ASM_SOLUTIONS) expect(program.source !== "", program.name).toBe(HAVE_SOLUTIONS);
    expect(Object.keys(HDL_SOLUTIONS.FIXTURE_LIBRARY).length > 0).toBe(HAVE_SOLUTIONS);
  });

  itWithSolutions("every file in the folder starts with the mark", () => {
    const files = filesUnder(FOLDER, /./);
    expect(files.length).toBeGreaterThanOrEqual(PROGRAM_FAMILIES.length + 1);
    for (const file of files) expect(file.text.split(/\r?\n/)[0], file.path).toBe(`// ${MARK}`);
  });

  it("no source file outside the folder carries the mark", () => {
    const files = filesUnder(SOURCE, /\.(tsx?|css|md|json|asm|html)$/).filter(file => !inFolder(file.path));
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter(file => file.text.includes(MARK)).map(file => file.path)).toEqual([]);
  });

  /** True when one chip in the text has the parts CPU, Memory and ROM32K: that is the whole Computer. */
  const wiresTheComputer = (text: string): boolean => [...text.matchAll(/\bCHIP\s+\w+\s*\{[^}]*\}/g)]
    .some(([chip]) => [/\bCPU\s*\(/, /\bMemory\s*\(/, /\bROM32K\s*\(/].every(part => part.test(chip)));

  itWithSolutions("the search for a wired Computer finds both of ours", () => {
    expect([HDL_SOLUTIONS.COMPUTER, HDL_SOLUTIONS.COMPUTER_ALL_PINS, HDL_SOLUTIONS.COUNTER4].map(wiresTheComputer)).toEqual([true, true, false]);
  });

  it("no source file outside the folder wires the Computer", () => {
    const files = filesUnder(SOURCE, /\.(tsx?|css|md|json|asm|html)$/).filter(file => !inFolder(file.path));
    expect(files.filter(file => wiresTheComputer(file.text)).map(file => file.path)).toEqual([]);
  });
});

describe("the application does not load the solutions or the test support", () => {
  const SUPPORT = /^(testSolutions|testChips|svSim|programFamilies|testPrograms|testSupport)$/;
  /** The last part of every path that the text imports, or looks for with a glob. */
  const loaded = (text: string): string[] =>
    [...text.matchAll(/\b(?:from|import|import\(|glob(?:<[^>]*>)?\()\s*(["'`])([^"'`]+)\1/g)].map(match => match[2]);
  const isSupport = (path: string): boolean => SUPPORT.test(path.slice(path.lastIndexOf("/") + 1).replace(/\.ts$/, "")) || path.includes(SOLUTIONS_FOLDER.slice(1));

  it("finds each way of loading (so an empty result below means something)", () => {
    const text = `import { a } from "./hdl/testChips";\nimport "../x/svSim.ts";\nconst b = await import('./testSolutions');\nimport.meta.glob<string>("${SOLUTIONS_FOLDER}asm/*.asm");\nimport { c } from "./library";`;
    expect(loaded(text).filter(isSupport)).toEqual(["./hdl/testChips", "../x/svSim.ts", "./testSolutions", `${SOLUTIONS_FOLDER}asm/*.asm`]);
  });

  it("no file of the application imports them", () => {
    const application = filesUnder(SOURCE, /\.tsx?$/).filter(file => !inFolder(file.path)
      && !/\.(test|fixture)\.tsx?$/.test(file.path) && !SUPPORT.test(file.path.slice(file.path.lastIndexOf("/") + 1).replace(/\.ts$/, "")));
    expect(application.length).toBeGreaterThan(100);
    expect(application.flatMap(file => loaded(file.text).filter(isSupport).map(path => `${file.path} loads ${path}`))).toEqual([]);
  });
});

describe("a built window holds no solution", () => {
  itWithSolutions("the search finds a solution in a bundle, with or without its line breaks and comments", () => {
    const wanted = ASM_SOLUTIONS.find(program => program.name === "sum_to_n")!.source;
    expect(solutionsIn(`const a=1,b=${JSON.stringify(wanted)};`)).toEqual(["sum_to_n"]);
    expect(solutionsIn(`const a=1,b=${JSON.stringify(wanted.replace(/\/\/.*/g, ""))};`)).toEqual(["sum_to_n"]);
    expect(solutionsIn(`const a=1,b=\`${HDL_SOLUTIONS.XOR}\`;`)).toEqual(["XOR"]);
    expect(solutionsIn("const a=1;")).toEqual([]);
  });

  it("if the window was built here (app/dist), neither the mark nor the text of a solution is in it", () => {
    if (!existsSync(BUILT)) return; // not built here, so there is nothing to look at
    const files = filesUnder(BUILT, /\.(js|css|html|json|map)$/);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file.text.includes(MARK), file.path).toBe(false);
      expect(solutionsIn(file.text), file.path).toEqual([]);
    }
  });
});
