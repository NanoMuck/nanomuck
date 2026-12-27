import type { FileUse, ProjectInfo } from "../types";

/** What a project uses a file for, for each place of the settings that can name one (FIELDS in daemon/nanomuckd/declared_files.py). */
export const USED_FOR: Record<string, string> = {
  "design.sources[]": "a part of the design",
  "design.testbenches[]": "the testbench of the simulation",
  "design.dependencies[]": "a file that the design needs",
  "design.includeDirs[]": "the folder with the header files",
  "simulation.files[]": "a file of the first test",
  "simulation.moreTests[].files[]": "a file of one of the other tests",
  "blocks.*.sources[]": "a part of a finished block",
  "asic.sdc": "the clock and timing rules of the chip build",
  "digitalVerification.formal.sources[]": "a part of the formal check",
  "digitalVerification.equivalence.referenceSources[]": "the design that the equivalence check compares with",
  "digitalVerification.equivalence.candidateSources[]": "the design that the equivalence check looks at",
  "digitalVerification.equivalence.cellModels[]": "the cell models of the equivalence check",
  "analog.schematic": "the schematic of the SPICE simulation",
  "analog.netlist": "the circuit of the SPICE simulation",
  "layout.source": "the drawing of the layout check",
  "layout.reference.spice": "the circuit that the layout check compares with",
  "layout.postLayout.bench": "the test of the finished layout",
  "characterization.datasheet": "the datasheet of the characterization",
  "microfabrication.profile": "the process of the microfabrication",
  "microfabrication.device": "the device of the microfabrication",
  "microfabrication.coupon": "the test coupon of the microfabrication",
  "signoff.inputs[]": "a file of the target checks",
  "target.test": "the test of the chip target",
  "target.blocks[].gds": "the layout of an own block on the chip",
  "target.blocks[].lef": "the outline of an own block on the chip",
  "target.blocks[].verilog": "the connections of an own block on the chip",
  "target.blocks[].spice": "the circuit of an own block on the chip",
};
const MOST = 4;

/** One line for each use, at most four, then how many more there are. A file of a folder is named, the asked file itself is not. */
export function useLines(uses: readonly FileUse[], path: string): string[] {
  const lines = uses.slice(0, MOST).map(use => {
    const what = USED_FOR[use.place] ?? use.why;
    return use.path.toLowerCase() === path.toLowerCase() ? `It is ${what}.` : `${use.path} is ${what}.`;
  });
  const more = uses.length - lines.length;
  return more > 0 ? [...lines, `And ${more} more ${more === 1 ? "place" : "places"}.`] : lines;
}

type Json = unknown;
const isObject = (value: Json): value is Record<string, Json> => typeof value === "object" && value !== null && !Array.isArray(value);
const same = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);
const texts = (value: Json): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");

/** The entries of a list whose entries have names, for example the tests of a project; null for another list. */
function byName(value: Json): Map<string, Record<string, Json>> | null {
  if (!Array.isArray(value) || !value.every(item => isObject(item) && typeof item.name === "string")) return null;
  return new Map(value.map(item => [item.name as string, item]));
}

function merge(now: Json, before: Json, after: Json): Json {
  if (same(before, after)) return now;
  if (texts(before) && texts(after) && texts(now)) {
    const kept = before.filter(item => now.includes(item) || !after.includes(item)); // the order that the list had: it matters for a design
    return [...kept, ...now.filter(item => !before.includes(item))];
  }
  if (isObject(before) && isObject(after) && isObject(now)) {
    const next = { ...now };
    for (const key of Object.keys(before)) {
      if (key in after ? key in now : !(key in now)) next[key] = key in after ? merge(now[key], before[key], after[key]) : before[key];
    }
    return next;
  }
  const [present, had, left] = [now, before, after].map(byName);
  if (present && had && left) return [...present].map(([name, item]) => had.has(name) && left.has(name) ? merge(item, had.get(name), left.get(name)) : item);
  return now;
}

/** The settings of now, with everything put back that the way from `before` to `after` took out. What a person has changed since then stays. */
export const putBack = (now: ProjectInfo["descriptor"], before: ProjectInfo["descriptor"], after: ProjectInfo["descriptor"]): ProjectInfo["descriptor"] =>
  merge(now, before, after) as ProjectInfo["descriptor"];
