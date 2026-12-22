import { describe, expect, it } from "vitest";
import type { ProjectFile } from "../types";
import { UNSEEN, pathNote, splitPaths } from "./settingPaths";

const service = Object.values(import.meta.glob("../../../daemon/nanomuckd/{projects/service,earlier_name}.py", { query: "?raw", import: "default", eager: true })) as string[];
const list = (...paths: string[]): ProjectFile[] => paths.map(path => ({ path, kind: /\.\w+$/.test(path) ? "file" : "directory" }));
const files = list("src", "src/Counter.v", "src/debounce.sv", "src/a.sv", "include", "tb/counter_tb.sv", "docs/debounce.md", "asic/top.sdc");
const note = (path: string, taken: string[] = []) => pathNote(path, files, "file", taken);

describe("files that the project settings name", () => {
  it("says nothing about a file that is there, however its slashes are written, and nothing while the list is not known", () => {
    expect([note("src/debounce.sv"), note("src\\debounce.sv"), pathNote("src/gone.sv", [], "file")]).toEqual([null, null, null]);
    expect(pathNote("include", files, "directory")).toBeNull();
  });
  it("names a missing file, with the nearest one of the project when there is one", () => {
    expect(note("src/not_there.sv")).toEqual({ path: "src/not_there.sv", missing: true, text: "There is no file src/not_there.sv in the project." });
    for (const near of ["rtl/debounce.sv", "src/debounce.v", "src/debounce", "debounce.sv", "src/debonce.sv"])
      expect(note(near), near).toEqual({ path: near, missing: true, instead: "src/debounce.sv", text: `There is no file ${near} in the project. Did you mean src/debounce.sv?` });
    expect(note("src/b.sv")!.instead).toBeUndefined(); // one letter of one says nothing
    expect(note("docs/counter_tb.md")!.instead).toBeUndefined(); // another kind of file
    expect(note("rtl/debounce.sv", ["rtl/debounce.sv", "src/debounce.sv"])!.instead).toBeUndefined(); // on the list already
    expect(pathNote("includes", files, "directory")).toMatchObject({ missing: true, instead: "include", text: "There is no folder includes in the project. Did you mean include?" });
  });
  it("tells other capitals, and a folder where a file belongs, from a missing file", () => {
    expect(note("src/counter.v")).toEqual({ path: "src/counter.v", instead: "src/Counter.v", text: "In the project it is called src/Counter.v. Tools in Linux tell capitals apart." });
    expect(note("src")).toEqual({ path: "src", text: "src is a folder. Write the name of a file in it." });
    expect(pathNote("src/a.sv", files, "directory")).toEqual({ path: "src/a.sv", text: "src/a.sv is a file. Write the name of a folder." });
  });
  it("makes no claim about the folders that the list of files leaves out", () => {
    expect(note(".wafersmith/runs/asic-1/top.nl.v")).toBeNull();
    const text = service.join("\n"), ignored = /ignored = \{([^}]*)\}/.exec(text)![1]!.replace("RUN_FOLDER", /RUN_FOLDER = (".*?")/.exec(text)![1]!);
    expect([...UNSEEN].sort()).toEqual([...ignored.matchAll(/"([^"]+)"/g)].map(found => found[1]!).sort());
  });
  it("splits a comma line, but not the name of a file with a comma", () => {
    expect(splitPaths(" src/a.sv, src/debounce.sv ;src/Counter.v,", files)).toEqual(["src/a.sv", "src/debounce.sv", "src/Counter.v"]);
    expect(splitPaths("src/a,b.v", list("src/a,b.v"))).toEqual(["src/a,b.v"]);
    expect(splitPaths("a.sv, b.sv", [])).toEqual(["a.sv, b.sv"]);
    expect(splitPaths("  ", files)).toEqual([]);
  });
});
