import { describe, expect, it } from "vitest";
import { DIRTY_MARK, editorTabTitle } from "./editorTab";

describe("the editor's dock tab title", () => {
  it("is the file's name, without its folders", () => {
    expect(editorTabTitle("src/counter.sv", false)).toBe("counter.sv");
    expect(editorTabTitle("project.sbproj", false)).toBe("project.sbproj");
  });

  it("carries a dot only while the file has unsaved changes", () => {
    expect(editorTabTitle("src/counter.sv", true)).toBe(`counter.sv ${DIRTY_MARK}`);
    expect(editorTabTitle("src/counter.sv", true)).not.toBe(editorTabTitle("src/counter.sv", false));
  });

  it("keeps the file's name as the start of the title, so the tab is found by it either way", () => {
    expect(editorTabTitle("a/b/tb_top.sv", true).startsWith("tb_top.sv")).toBe(true);
  });
});
