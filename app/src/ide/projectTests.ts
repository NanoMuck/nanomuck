import type { ProjectInfo, ProjectTest } from "../types";

type Descriptor = ProjectInfo["descriptor"];

/** As many tests as a project can have, and as many characters as a name (schemas/project.schema.json). */
export const MOST_TESTS = 64, LONGEST_NAME = 60;
const plain = (path: string) => path.trim().replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
/** Whether a list of files has this one, also when it stands there with ./ in front or with the other slash. */
export const hasFile = (files: string[] | undefined, file: string) => (files ?? []).some(one => plain(one) === plain(file));

/** The options and the random number of a test, as far as it has them. */
const given = ({ plusargs, seed }: Pick<ProjectTest, "plusargs" | "seed">) => ({ ...(plusargs?.length && { plusargs }), ...(seed !== undefined && { seed }) });

/** The tests as the project file has them, the first one first. One without a name is called by its top module (daemon/nanomuckd/project_tests.py). */
export function testsInFile({ simulation: first }: Pick<Descriptor, "simulation">): ProjectTest[] {
  if (!first) return [];
  return [{ name: first.name || first.top, top: first.top, ...(first.files && { files: first.files }), engine: first.engine as ProjectTest["engine"], ...given(first) }, ...first.moreTests ?? []];
}

/** "a", "a and b", "a, b and c": the names of tests in a sentence. */
export const inWords = (names: string[]): string => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";

/** `wanted` as the name of a new test: cut to the length that a name can have, and with a number behind it when one of these has it. Capitals make no difference. */
export function freeName(tests: Pick<ProjectTest, "name">[], wanted: string): string {
  const used = new Set(tests.map(test => test.name.toLowerCase()));
  for (let number = 1; ; number++) {
    const behind = number > 1 ? ` ${number}` : "", name = wanted.slice(0, LONGEST_NAME - behind.length).trimEnd() + behind;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/**
 * The project settings with one more test, or with another text for the one at `number` (0 is the first). The files of a test are also test
 * files of the project. When a second test gets files of its own, the only other test file stays with the first one. With a new file that
 * one reads what it read before, and its last result stays; a file that it read until now makes that result old. `needed`: files that the new
 * test cannot do without, whether it has them ticked or not. Such a file stays with every test.
 */
export function withTest(descriptor: Descriptor, { name, top, files, engine, ...extra }: ProjectTest, number?: number, needed: string[] = []): Descriptor {
  const next = structuredClone(descriptor), first = next.simulation, design = next.design;
  if (!first || !design) return next;
  for (const file of files ?? []) if (!hasFile(design.testbenches, file)) design.testbenches = [...design.testbenches ?? [], file];
  if (number === 0) {
    const { name: _name, files: _files, plusargs: _plusargs, seed: _seed, moreTests, ...rest } = first;
    next.simulation = { ...rest, top, ...(name !== top && { name }), ...(files && { files }), ...given(extra), ...(moreTests && { moreTests }) };
    return next;
  }
  const test: ProjectTest = { name, top, ...(files && { files }), ...(engine && engine !== first.engine && { engine }), ...given(extra) };
  if (!first.moreTests && !first.files && files?.length) {
    const others = design.testbenches.filter(file => !hasFile(files, file));
    if (others.length === 1 && !hasFile(needed, others[0]!)) first.files = others;
  }
  const more = first.moreTests ??= [];
  if (number === undefined) more.push(test); else more[number - 1] = test;
  return next;
}

/**
 * The project settings without this test. Its files that no other test has leave the test files of the project too, or every other test would
 * read them from then on; they stay in the folder. With one test left the file has no word that an older version does not know, except the
 * simulator, when that test runs in Icarus Verilog, its options and its random number. The first test goes when there is a second one, which takes its place. The only test stays.
 */
export function withoutTest(descriptor: Descriptor, name: string): Descriptor {
  const next = structuredClone(descriptor), first = next.simulation, number = testsInFile(next).findIndex(test => test.name === name);
  if (!first?.moreTests?.length || number < 0) return next;
  const gone = (number ? first.moreTests[number - 1]!.files : first.files) ?? [];
  if (number) first.moreTests.splice(number - 1, 1);
  else {
    const [second, ...rest] = first.moreTests, engine = second!.engine ?? first.engine;
    first.name = second!.name; first.top = second!.top;
    if (second!.files) first.files = second!.files; else delete first.files;
    delete first.plusargs; delete first.seed; Object.assign(first, given(second!));
    first.moreTests = engine === first.engine ? rest : rest.map(test => ({ ...test, engine: test.engine ?? first.engine as ProjectTest["engine"] }));
    first.engine = engine;
  }
  if (next.design) next.design.testbenches = next.design.testbenches.filter(file => !hasFile(gone, file) || testsInFile(next).some(test => hasFile(test.files, file)));
  if (!first.moreTests.length) { delete first.moreTests; delete first.files; delete first.name; }
  return next;
}
