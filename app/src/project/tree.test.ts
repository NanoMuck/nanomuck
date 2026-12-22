import { describe, expect, it } from "vitest";
import { buildTree, languageForPath } from "./tree";

describe("project tree", () => {
  it("builds and orders nested directories", () => {
    const tree = buildTree([
      { path: "src/counter.sv", kind: "file" },
      { path: "src", kind: "directory" },
      { path: "counter.sbproj", kind: "file" },
    ]);
    expect(tree.map((node) => node.name)).toEqual(["src", "counter.sbproj"]);
    expect(tree[0].children[0].path).toBe("src/counter.sv");
  });

  it("maps hardware and project files to Monaco language ids", () => {
    expect(languageForPath("rtl/top.sv")).toBe("systemverilog");
    expect(languageForPath("design.sbproj")).toBe("json");
    expect(languageForPath("design.nanomuck")).toBe("json");
    expect(languageForPath("constraints/top.sdc")).toBe("tcl");
    expect(languageForPath("scripts/analyze.py")).toBe("python");
    expect(languageForPath("sw/main.c")).toBe("c");
    expect(languageForPath("host/main.cpp")).toBe("cpp");
    expect(languageForPath("sw/platform.h")).toBe("c");
  });
});
