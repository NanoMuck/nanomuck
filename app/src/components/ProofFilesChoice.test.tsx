// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { ProjectFile, ProjectModules } from "../types";
import { ProofFilesChoice } from "./ProofFilesChoice";

vi.mock("../api/client", () => ({ api: { projectModules: vi.fn(), searchProject: vi.fn(), readFile: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const files: ProjectFile[] = ["src", "src/counter.sv", "src/adder.v", "src/old_counter.sv", "src/ports.vh", "tb/counter_tb.sv", "formal/counter_rules.sv", "README.md"].map(path => ({ path, kind: path.includes(".") ? "file" : "directory" }));
const module = (name: string, file: string, test = false) => ({ name, file, line: 1, test, ports: test ? 0 : 3, used: false });
const found: ProjectModules = { complete: true, included: ["src/ports.vh"], modules: [module("counter", "src/old_counter.sv"), module("counter", "src/counter.sv"), module("adder", "src/adder.v"), module("counter_tb", "tb/counter_tb.sv", true), module("counter_rules", "formal/counter_rules.sv")] };
const hit = (path: string, text: string) => ({ path, line: 3, column: 1, text });
const TEXTS: Record<string, string> = {
  "formal/counter_rules.sv": "module counter_rules(input clk);\n  // adder sum(a, b);\n  counter #(.WIDTH(4)) dut (.clk(clk));\n  always @(posedge clk) assert (1);\nendmodule\n",
  "src/counter.sv": "module counter(input clk);\n  adder sum (.a(a));\nendmodule\n", "src/adder.v": "module adder(input a);\nendmodule\n",
};
let root: Root, host: HTMLDivElement, chosen: string[];
function Field({ start }: { start: string[] }) {
  const [value, setValue] = useState(start);
  chosen = value;
  return <ProofFilesChoice value={value} files={files} root="/p" descriptorPath="p.nanomuck" design={{ sources: ["src/counter.sv", "src/adder.v"], testbenches: ["tb/counter_tb.sv"] }} change={setValue} />;
}
beforeEach(() => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  vi.mocked(api.projectModules).mockResolvedValue(found);
  vi.mocked(api.searchProject).mockResolvedValue({ results: [hit("README.md", "assert (x)"), hit("src/adder.v", "// here an assert (a) would help"), hit("tb/counter_tb.sv", "assert (count == 3);"), hit("formal/counter_rules.sv", "always @(posedge clk) assert (1);")], truncated: false, filesSearched: 5 });
  vi.mocked(api.readFile).mockImplementation(async (_root, path) => TEXTS[path]!);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
const open = async (...start: string[]) => { await act(async () => root.render(<Field start={start} />)); };
const rows = () => [...host.querySelectorAll("li")].map(item => item.textContent);
const press = async (text: string) => { await act(async () => [...host.querySelectorAll("button")].find(item => item.textContent === text)!.click()); };

describe("the list of files for a proof", () => {
  it("has the Verilog files of the project, those with rules first and the tests last", async () => {
    await open();
    expect(rows()).toEqual(["formal/counter_rules.sv has rules · module counter_rules", "src/adder.v module adder", "src/counter.sv module counter", "src/old_counter.sv module counter", "tb/counter_tb.sv for the simulation · module counter_tb"]);
    expect(host.textContent).toContain("The proof reads only the files on this list: those with the rules, and those of the circuit that the rules look at.");
    const [first] = host.querySelectorAll<HTMLInputElement>("input");
    await act(async () => first!.click());
    expect(chosen).toEqual(["formal/counter_rules.sv"]);
    await act(async () => host.querySelector<HTMLInputElement>("input")!.click());
    expect(chosen).toEqual([]);
  });
  it("names the file of the circuit that is missing, one after the other", async () => {
    await open("formal/counter_rules.sv");
    expect(host.querySelector('[role="status"]')!.textContent).toBe("formal/counter_rules.sv uses the module counter. It is in src/counter.sv, which the proof does not read. Add src/counter.sv");
    await press("Add src/counter.sv");
    expect(chosen).toEqual(["formal/counter_rules.sv", "src/counter.sv"]);
    expect(host.querySelector('[role="status"]')!.textContent).toMatch(/^src\/counter\.sv uses the module adder\./);
    await press("Add src/adder.v");
    expect([chosen.length, host.querySelector('[role="status"]')!.textContent]).toEqual([3, ""]);
  });
  it("hides only what a listed file includes: the circuit stays in the list when a test bench includes it", async () => {
    vi.mocked(api.projectModules).mockResolvedValue({ ...found, included: ["src/counter.sv", "src/adder.v"] });
    vi.mocked(api.readFile).mockImplementation(async (_root, path) => path === "src/counter.sv" ? `// \`include "old_counter.sv"\n\`include "adder.v"\n${TEXTS[path]}` : TEXTS[path]!);
    await open("formal/counter_rules.sv");
    expect(rows().some(row => row!.startsWith("src/counter.sv"))).toBe(true);
    await press("Add src/counter.sv");
    expect([rows().some(row => row!.startsWith("src/adder.v")), rows().some(row => row!.startsWith("src/old_counter.sv"))]).toEqual([false, true]);
    expect(host.querySelector('[role="status"]')!.textContent).toBe(""); // the adder comes in with the counter
  });
  it("offers no second file of a module when it could not read them all, and takes any name", async () => {
    vi.mocked(api.projectModules).mockResolvedValue({ ...found, complete: false });
    await open("formal/counter_rules.sv");
    expect(host.querySelector('[role="status"]')!.textContent).toBe("");
    vi.mocked(api.projectModules).mockResolvedValue({ ...found, modules: [...found.modules, module("\\fifo(rtl", "src/old_counter.sv")] });
    await act(async () => root.render(null)); await open("formal/counter_rules.sv");
    expect(host.querySelector('[role="status"]')!.textContent).toContain("It is in src/counter.sv");
  });
  it("knows a file that is written in another way, and takes it out again", async () => {
    await open(".\\src\\adder.v");
    const adder = host.querySelector<HTMLInputElement>('input[data-file="src/adder.v"]')!;
    expect(adder.checked).toBe(true);
    await act(async () => adder.click());
    expect(chosen).toEqual([]);
  });
  it("still lists the files when nobody answers, without a word about their contents", async () => {
    for (const ask of [api.projectModules, api.searchProject, api.readFile]) vi.mocked(ask as () => Promise<never>).mockRejectedValue(new Error("no service"));
    await open("formal/counter_rules.sv");
    expect(rows()).toEqual(["formal/counter_rules.sv", "src/adder.v", "src/counter.sv", "src/old_counter.sv", "tb/counter_tb.sv for the simulation"]);
    expect(host.querySelector('[role="status"]')!.textContent).toBe("");
  });
});
