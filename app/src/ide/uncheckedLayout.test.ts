import { describe, expect, it, vi } from "vitest";
import * as part from "./newLayoutPart";
import { uncheckedLayout } from "./uncheckedLayout";

const FILES = ["layout/nfet_06v0_8DZ7QJ.mag", "layout/schmitt.mag", ".wafersmith/runs/layout-1/schmitt.mag", "schematic/schmitt.sch", "schematic/schmitt.sym", "schematic/test.sch"];
const found = (paths: string[], descriptor: object = {}) => uncheckedLayout(descriptor, paths.map(path => ({ path, kind: "file" as const })));

describe("a layout that nothing checks", () => {
  it("names the drawing that the new settings would take, and never the file of one transistor", () => {
    expect(found(FILES)).toEqual({ uncheckedLayout: "layout/schmitt.mag" });
    expect(found(["layout/a.mag"])).toEqual({ uncheckedLayout: "layout/a.mag" });
  });
  it("names none when several could be meant", () => {
    expect(found(["layout/a.mag", "layout/b.mag"])).toEqual({ uncheckedLayout: "" });
  });
  it("says nothing without a layout, with only that of a run, and when the check is set up", () => {
    expect(found(FILES.slice(2))).toEqual({});
    expect(found([])).toEqual({});
    expect(found(FILES, { layout: { source: "layout/schmitt.mag" } })).toEqual({});
  });
  it("looks once at a list of files, however often the window is drawn", () => {
    const files = FILES.map(path => ({ path, kind: "file" as const })), looked = vi.spyOn(part, "newLayoutPart");
    try {
      for (let drawn = 0; drawn < 5; drawn++) expect(uncheckedLayout({}, files)).toEqual({ uncheckedLayout: "layout/schmitt.mag" });
      expect(looked).toHaveBeenCalledTimes(1);
      // The settings can come and go while the files stay the same, and another list is looked at anew.
      expect(uncheckedLayout({ layout: { source: "layout/schmitt.mag" } } as object, files)).toEqual({});
      expect(uncheckedLayout({}, files)).toEqual({ uncheckedLayout: "layout/schmitt.mag" });
      expect(uncheckedLayout({}, files.slice(0, 1))).toEqual({ uncheckedLayout: "layout/nfet_06v0_8DZ7QJ.mag" });
      expect(looked).toHaveBeenCalledTimes(2);
    } finally { looked.mockRestore(); }
  });
});
