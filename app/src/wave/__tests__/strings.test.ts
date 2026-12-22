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
const words = (text: string): number => text.replace(/\{\w+\}/g, "x").split(/\s+/).filter(Boolean).length;

describe("W3b1 strings: one file, short sentences, every string used", () => {
  it("fill replaces values and leaves an unknown one visible", () => {
    expect(fill("Reading {name}", { name: "run.vcd" })).toBe("Reading run.vcd");
    expect(fill("{a} of {b}", { a: 1 })).toBe("1 of {b}");
    expect(plural(1, "signal", "signals")).toBe("1 signal");
    expect(plural(2, "signal", "signals")).toBe("2 signals");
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
    expect(Object.keys(STATES).length).toBe(27);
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
