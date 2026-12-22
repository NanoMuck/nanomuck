import { describe, expect, it } from "vitest";
// @ts-ignore Node built-ins have no types in this app's tsconfig (see ui/ui.tokens.test.ts); the tests run in Node.
import { readFileSync, readdirSync, statSync } from "node:fs";
// @ts-ignore
import { fileURLToPath } from "node:url";
import { COMMANDS, commandById } from "../state/commands";
import { ACTION_LABELS, M3_SIGNALS_LINE, STATES, S, fill, plural } from "../ui/strings";

const WAVE_DIR: string = fileURLToPath(new URL("../", import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir) as string[]) {
    const full = `${dir}${name}`;
    if (name === "__tests__" || name === "__fixtures__") continue;
    if ((statSync(full) as { isDirectory(): boolean }).isDirectory()) walk(`${full}/`, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

function leaves(value: unknown, path: string[] = []): { path: string[]; text: string }[] {
  if (typeof value === "string") return [{ path, text: value }];
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, inner]) => leaves(inner, [...path, key]));
  return [];
}

const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
const words = (text: string): number => text.replace(/\{\w+\|[^|}]*\|([^}]*)\}/g, "$1").replace(/\{\w+\}/g, "x").split(/\s+/).filter(Boolean).length;

describe("W3b1 strings: one file, short sentences, every string used", () => {
  it("fill replaces values and leaves an unknown one visible", () => {
    expect(fill("Reading {name}", { name: "run.vcd" })).toBe("Reading run.vcd");
    expect(fill("{a} of {b}", { a: 1 })).toBe("1 of {b}");
    expect(plural(1, "signal", "signals")).toBe("1 signal");
    expect(plural(2, "signal", "signals")).toBe("2 signals");
  });

  it("a counted sentence is right for one and for more", () => {
    expect(fill("{n} {n|row is|rows are} here", { n: 1 })).toBe("1 row is here");
    expect(fill("{n} {n|row is|rows are} here", { n: "1,200" })).toBe("1,200 rows are here");
    expect(fill("{n|row|rows}")).toBe("{n|row|rows}");
    const both = (text: string, more: Record<string, string | number> = {}) => [fill(text, { n: 1, ...more }), fill(text, { n: 2, ...more })];
    expect(fill(S.statusDefault, { shown: 2, total: 3, hidden: 1 })).toBe("2 of 3 signals shown (1 that never changes is hidden)");
    expect(fill(S.statusDefault, { shown: 2, total: 4, hidden: 2 })).toBe("2 of 4 signals shown (2 that never change are hidden)");
    expect(fill(S.statusShown, { shown: 1, total: 1 })).toBe("1 of 1 signal shown");
    expect(both(S.removed)).toEqual(["Removed 1 row from the view", "Removed 2 rows from the view"]);
    expect(both(S.hoverDensity)).toEqual(["1 change here", "2 changes here"]);
    expect(both(S.chips.skipped.label)).toEqual(["1 line skipped", "2 lines skipped"]);
    expect(both(S.chips.skipped.text, { k: 7 })).toEqual(["1 line was not valid VCD. First: line 7.", "2 lines were not valid VCD. First: line 7."]);
    expect(both(S.chips.timeOrder.text)).toEqual(["1 timestamp went backwards and was clamped.", "2 timestamps went backwards and were clamped."]);
    expect(both(S.tree.added)).toEqual(["Added 1 signal", "Added 2 signals"]);
    expect(both(S.tree.loadMore)).toEqual(["Load 1 more signal", "Load 2 more signals"]);
    expect(fill(S.tree.scopeCounts, { direct: 1, total: 5 })).toBe("1 signal here, 5 in total");
    expect(both(S.digital.say.grouped, { name: "G" })).toEqual(["Grouped 1 row as G", "Grouped 2 rows as G"]);
    expect(both(S.digital.say.ungrouped)).toEqual(["Ungrouped 1 row", "Ungrouped 2 rows"]);
    expect(both(S.digital.marker.copied)).toEqual(["Copied 1 marker", "Copied 2 markers"]);
    expect(both(S.digital.names.applied, { name: "a" })).toEqual(["Applied 1 name to a", "Applied 2 names to a"]);
    expect(both(S.digital.names.imported)).toEqual(["Imported 1 name. Review it, then apply.", "Imported 2 names. Review them, then apply."]);
    expect(both(S.analog.logHidden)).toEqual(["1 point is not shown on a log axis", "2 points are not shown on a log axis"]);
    expect(both(S.measure.crossingsCount)).toEqual(["1 crossing in the span", "2 crossings in the span"]);
    expect(both(STATES.L7.line, { pct: 5 })).toEqual(["Adding 1 signal · 5 %", "Adding 2 signals · 5 %"]);
  });

  it("every visible sentence has at most 12 words (the help popover at most 40)", () => {
    const all = [
      ...leaves(S).filter((l) => l.path[0] !== "helpText"),
      ...Object.values(STATES).flatMap((s) => [{ path: ["state"], text: s.title }, { path: ["state"], text: s.line }]),
      { path: ["m3"], text: M3_SIGNALS_LINE },
    ];
    for (const { path, text } of all) for (const sentence of sentences(text)) expect(words(sentence), `${path.join(".")}: ${sentence}`).toBeLessThanOrEqual(12);
    expect(words(S.helpText)).toBeLessThanOrEqual(40);
  });

  it("every state offers only actions that have a label, and every label is used by a state", () => {
    const used = new Set(Object.values(STATES).flatMap((s) => s.actions));
    for (const id of used) expect(ACTION_LABELS[id], id).toBeTruthy();
    expect(new Set(Object.keys(ACTION_LABELS))).toEqual(used);
    expect(Object.keys(STATES).length).toBe(28);
  });

  it("the key list says where a command without a key stands, by names that are on the screen", () => {
    const where = (id: string) => commandById(id)!.noKeyReason!;
    for (const command of COMMANDS) expect(command.noKeyReason ?? "", command.id).not.toMatch(/\bView\b/); // there is no View menu
    for (const command of COMMANDS.filter((c) => c.id.startsWith("export."))) expect(command.noKeyReason, command.id).toBe(`In the ${S.export.menu} menu`);
    expect(where("view.save")).toMatch(/^A button above the waves/);
    // Revert view is always in Export, and a button only while there is something to take back.
    expect(where("view.revert")).toMatch(new RegExp(`the ${S.export.menu} menu.*button after a change`));
  });

  it("every string of S is used somewhere under app/src/wave/ outside this file", () => {
    const sources = walk(WAVE_DIR).filter((file) => !file.endsWith("ui/strings.ts")).map((file) => readFileSync(file, "utf8") as string).join("\n");
    const unused: string[] = [];
    for (const { path } of leaves(S)) {
      const leaf = path[path.length - 1]!;
      if (!new RegExp(`\\b${leaf}\\b`).test(sources)) unused.push(path.join("."));
    }
    expect(unused).toEqual([]);
  });
});
