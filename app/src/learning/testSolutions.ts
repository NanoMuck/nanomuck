// For the tests only: the maintainer circuits and programs that solve the exercises of the course, when they are there.
//
// They are kept in ./fixtures/, and every file in that folder starts with a "do not ship" mark. The people who wrote
// the original course ask that solutions are not posted publicly, so the folder is left out of the public source
// tree. Nothing may therefore import it by name: this file looks for it, hands out what it finds, and the tests that
// need a solution are written with describeWithSolutions / itWithSolutions, which skip them when there is none.
// A test that only needs SOME working circuit or program uses hdl/testChips.ts or machine/testPrograms.ts instead.
//
// Never import this file from the application: solutions.test.ts checks that.

import { describe, it } from "vitest";
import { PROGRAM_FAMILIES, type TestProgram } from "./machine/programFamilies";

/** The folder, as seen from this file. */
export const SOLUTIONS_FOLDER = "./fixtures/";

/** Why a test is skipped; part of the title of every skipped group. */
export const NO_SOLUTIONS = "skipped: the course solutions are not part of the public source";

/** The circuits, by their names in fixtures/hdl: correct chips first, then the deliberately faulty variants. */
export const HDL_SOLUTION_NAMES = [
  "NOT", "AND", "OR", "XOR", "MUX", "DMUX", "HALF_ADDER", "FULL_ADDER", "ADD4", "BIT", "REGISTER4", "COUNTER4",
  "COMPUTER", "COMPUTER_ALL_PINS",
  "NOT_STUCK_AT_ONE", "AND_WITHOUT_INVERTER", "XOR_IS_OR", "MUX_IGNORES_SEL", "MUX_SWAPPED", "HALF_ADDER_CARRY_IS_SUM",
  "ADD4_BIT2_IGNORES_CARRY", "ADD4_SWAPPED_SUM_BITS", "BIT_ONE_CYCLE_LATE", "BIT_NEVER_LOADS",
] as const;

export type HdlSolutions = Record<(typeof HDL_SOLUTION_NAMES)[number], string> & {
  /** Chip name -> source of every correct chip, for makeLibrary({ learner }). */
  FIXTURE_LIBRARY: Record<string, string>;
  /** That library with the chips of a small datapath added (top chip Cpu), for perf.test.ts. */
  datapathLibrary: (fixtures: Record<string, string>) => Record<string, string>;
};

const hdlFiles = import.meta.glob<HdlSolutions>("./fixtures/hdl/index.ts", { eager: true, import: "HDL_SOLUTIONS" });
const asmFiles = import.meta.glob<string>("./fixtures/asm/*.asm", { eager: true, query: "?raw", import: "default" });

/** True when this source tree has the folder. solutions.test.ts checks that it is there completely or not at all. */
export const HAVE_SOLUTIONS = Object.keys(hdlFiles).length + Object.keys(asmFiles).length > 0;

/** The circuits; every source is an empty text when they are not there (a skipped group is still read by the test runner). */
export const HDL_SOLUTIONS: HdlSolutions = Object.values(hdlFiles)[0]
  ?? { ...(Object.fromEntries(HDL_SOLUTION_NAMES.map(name => [name, ""])) as Record<(typeof HDL_SOLUTION_NAMES)[number], string>), FIXTURE_LIBRARY: {}, datapathLibrary: () => ({}) };

/** The fourteen programs with their test families; a checkout may store them with CRLF, they are handed out with LF. */
export const ASM_SOLUTIONS: readonly TestProgram[] = PROGRAM_FAMILIES.map(family => ({
  ...family, source: (asmFiles[`./fixtures/asm/${family.name}.asm`] ?? "").replace(/\r\n?/g, "\n"),
}));

/** The names of the .asm files that were found. */
export const ASM_SOLUTION_FILES: readonly string[] = Object.keys(asmFiles).map(path => path.slice(path.lastIndexOf("/") + 1));

/** describe() for tests that need a solution. */
export function describeWithSolutions(title: string, body: () => void): void {
  if (HAVE_SOLUTIONS) describe(title, body);
  else describe.skip(`${title} (${NO_SOLUTIONS})`, body);
}

/** it() for a single test that needs a solution. */
export function itWithSolutions(title: string, body: () => void): void {
  if (HAVE_SOLUTIONS) it(title, body);
  else it.skip(`${title} (${NO_SOLUTIONS})`, body);
}
