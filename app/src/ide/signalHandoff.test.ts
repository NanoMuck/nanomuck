import { afterEach, describe, expect, it, vi } from "vitest";
import { nodeName, signalDefaults, withIncludeLine } from "./signalHandoff";

afterEach(() => vi.unstubAllGlobals());

describe("a digital signal in a circuit", () => {
  it.each([["TOP.tb.count[0]", "COUNT_0"], ["code", "CODE"], ["top.code[7:0]", "CODE"], ["top.\\odd-name ", "ODD_NAME"], ["_1x", "X"], ["top.42", ""]])("names the node of %s %s", (signal, node) => {
    expect(nodeName(signal)).toBe(node);
  });
  it("puts the line before .end, once, and keeps the line ends of the file", () => {
    const line = '.include "x.cir"';
    expect(withIncludeLine("* rc\nR1 a 0 1k\n.end\n", line)).toBe(`* rc\nR1 a 0 1k\n${line}\n.end\n`);
    expect(withIncludeLine("* rc\r\nR1 a 0 1k\r\n.END\r\n", line)).toBe(`* rc\r\nR1 a 0 1k\r\n${line}\r\n.END\r\n`);
    expect(withIncludeLine(`* rc\n${line}\n.end\n`, line)).toBe(`* rc\n${line}\n.end\n`);
    // .ends closes a part and is no end of the file.
    expect(withIncludeLine("* rc\n.ends\n", line)).toBe(`* rc\n.ends\n${line}\n`);
    expect(withIncludeLine("* rc", line)).toBe(`* rc\n${line}\n`);
  });
  it("asks for one recorded wave, and passes on what the service says", async () => {
    const fetched = vi.fn(async (_url: string) => new Response(JSON.stringify({ highVolts: 5, run: null, signals: [], more: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetched);
    expect((await signalDefaults("C:/a b/x.sbproj", { job: "sim-1", artifactPath: "runs/t.vcd" })).highVolts).toBe(5);
    const query = new URL(String(fetched.mock.calls[0]![0]), "http://127.0.0.1").searchParams;
    expect(Object.fromEntries(query)).toEqual({ descriptorPath: "C:/a b/x.sbproj", job: "sim-1", artifactPath: "runs/t.vcd" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "Not in this folder" }), { status: 400 })));
    await expect(signalDefaults("x")).rejects.toThrow("Not in this folder");
  });
});
