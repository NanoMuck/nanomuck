import { describe, expect, it } from "vitest";
import { hdlNameProblem, windowsNameProblem, withEnding } from "./fileNames";

describe("names", () => {
  it("refuses the names that Windows keeps for itself, and says which", () => {
    expect(windowsNameProblem("CON")).toBe("Windows keeps the name CON for itself. Choose another name.");
    expect(windowsNameProblem("nul.v")).toContain("the name nul for itself");
    for (const name of ["com1.sv", "LPT9", "aux.tar.gz"]) expect(windowsNameProblem(name)).toContain("Windows keeps");
    for (const name of ["console.v", "com10.v", "my.con", "nullable", "aux_v.v"]) expect(windowsNameProblem(name)).toBeNull();
  });
  it("refuses a point or a space at the end and signs that Windows does not allow", () => {
    for (const name of ["a.", "a "]) expect(windowsNameProblem(name)).toBe("Do not end the name with a space or a dot.");
    for (const name of ["a:b", "a?", "a|b", "a\u0007b"]) expect(windowsNameProblem(name)).toContain("does not allow");
  });
  it("knows the words of the languages", () => {
    for (const name of ["module", "begin", "logic", "wire", "always_ff"]) expect(hdlNameProblem(name)).toBe(`'${name}' is a word of the language. Choose another name.`);
    for (const name of ["Module", "adder", "signal", "entity"]) expect(hdlNameProblem(name)).toBeNull();
    for (const name of ["entity", "Signal", "PROCESS"]) expect(hdlNameProblem(name, "vhdl")).not.toBeNull();
  });
  it("replaces a known wrong ending, keeps a right one and adds to anything else", () => {
    const known = [".v", ".sv", ".txt"];
    expect(withEnding("adder.txt", [".v"], known)).toBe("adder.v");
    expect(withEnding("adder.V", [".v"], known)).toBe("adder.V");
    expect(withEnding("adder.rev2", [".v"], known)).toBe("adder.rev2.v");
    expect(withEnding("tb.v", [".sv", ".v"], known)).toBe("tb.v");
    expect(withEnding("data.bin", [""], known)).toBe("data.bin");
    expect(withEnding(".v", [".sv"], known)).toBe(".v.sv");
  });
});
