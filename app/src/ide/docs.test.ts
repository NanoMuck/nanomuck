import { describe, expect, it } from "vitest";
import { COMMANDS } from "./commands";
import { DOC_GO, DOC_PAGES, loadDoc, withOpenButtons, type DocPage } from "./docs";

const NAMED = /Ctrl\+Shift\+P`?\)?\s+for\s+\*\*([^*]+)\*\*/g;
/** Commands that a guide names and that start a run, a program or a question: no button, the person starts them. */
const STARTS = ["Simulate RTL", "Simulate with Icarus Verilog", "Build ASIC", "Build block", "New terminal", "Open project…"];

describe("the commands that a guide names", () => {
  it("each has a button, or starts something and is on the list of those", async () => {
    const pages = await Promise.all((Object.keys(DOC_PAGES) as DocPage[]).map(loadDoc));
    const names = new Set(pages.flatMap(text => [...text.matchAll(NAMED)].map(match => match[1])));
    expect(names.size).toBeGreaterThan(12);
    expect([...names].filter(name => !(name in DOC_GO) && !STARTS.includes(name))).toEqual([]);
    expect(Object.keys(DOC_GO).filter(name => !names.has(name))).toEqual([]);
  });
  it("each button runs the command of that name, and none starts a run, saves or starts a program", () => {
    const never = /^(run\.(primary|asic|simulate|build|block)|file\.|tools\.(sdc|xschem|magic|klayout|openroad|layout|native)|terminal\.|view\.gates|layout\.reset|panel\.(toggle|close))/;
    for (const [name, id] of Object.entries(DOC_GO)) {
      const command = COMMANDS.find(item => item.id === id);
      expect(command, id).toBeDefined();
      if (typeof command!.title === "string") expect(command!.title.startsWith(name), `${id}: ${command!.title}`).toBe(true);
      expect(id).not.toMatch(never);
    }
  });
  it("only the sentence that sends one to the search gets the button", () => {
    expect(withOpenButtons("Search\n(Ctrl+Shift+P) for **Runtime setup** and press Enter.")).toBe("Search\n(Ctrl+Shift+P) for [**Runtime setup**](command:tools.runtime) and press Enter.");
    for (const text of ["**Runtime setup** lists it.", "Search (Ctrl+Shift+P) for **Build ASIC**."]) expect(withOpenButtons(text)).toBe(text);
  });
});
