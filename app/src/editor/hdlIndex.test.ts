import { afterEach, describe, expect, it } from "vitest";
import { hdlDefinition, hdlHover, modelUri, pathOfUri, setHdlIndex } from "./hdlIndex";

afterEach(() => setHdlIndex({}));

describe("HDL navigation index", () => {
  it("resolves module names to their definition and describes their ports", () => {
    setHdlIndex({ ooo_rename: { file: "rtl/ooo/ooo_rename.sv", line: 34, ports: [
      { name: "clk", direction: "input", range: "" }, { name: "d_pc", direction: "input", range: "[31:0]" }, { name: "ready", direction: "output", range: "" }] } });
    expect(hdlDefinition("ooo_rename")?.line).toBe(34);
    expect(hdlDefinition("toString")).toBeUndefined();          // object keys are not modules
    const [title, body] = hdlHover("ooo_rename")!;
    expect(title).toBe("**module ooo_rename** — rtl/ooo/ooo_rename.sv:34 (F12 to open)");
    expect(body).toContain("input  [31:0] d_pc");
    expect(body).toContain("output ready");
    expect(hdlHover("clk")).toBeNull();
  });

  it("turns model URIs back into project paths", () => {
    expect(pathOfUri("/rtl/ooo/ooo_rename.sv")).toBe("rtl/ooo/ooo_rename.sv");
    // Monaco hands over the path decoded: a file named with a percent sign is not decoded a second time.
    expect(pathOfUri("/rtl/My File.sv")).toBe("rtl/My File.sv");
    expect(pathOfUri("/rtl/a%41.sv")).toBe("rtl/a%41.sv");
    expect(pathOfUri("/rtl/100%.sv")).toBe("rtl/100%.sv");
  });

  it("gives files whose names decode alike their own model addresses", () => {
    const seen = new Map<string, string>();
    for (const path of ["aA.txt", "a%41.txt", "a b.txt", "a%20b.txt", "a#1.txt", "a?x.txt", "c.txt", "c%2e.txt", "d/e.txt", "d%2fe.txt", "/rtl/top.sv", "rtl/top.sv"]) {
      const uri = modelUri(path);
      const other = seen.get(uri);
      // only the leading-slash spelling of the same file may repeat
      expect(other === undefined || other.replace(/^\//, "") === path.replace(/^\//, "")).toBe(true);
      seen.set(uri, path);
    }
    expect(modelUri("rtl/My File.sv")).toBe("file:///rtl/My%20File.sv");
  });
});
