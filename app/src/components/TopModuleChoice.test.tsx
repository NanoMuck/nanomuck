// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { TopPlace } from "../ide/topModules";
import type { ProjectModules } from "../types";
import { TopModuleChoice } from "./TopModuleChoice";

vi.mock("../api/client", () => ({ api: { projectModules: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const answer: ProjectModules = { complete: true, included: [], modules: [
  { name: "small_cpu", file: "src/simple_cpu.v", line: 8, test: false, ports: 2, used: false },
  { name: "small_cpu_tb", file: "tb/cpu_test.sv", line: 1, test: true, ports: 0, used: false }] };
const draft = { design: { top: "small_cpu", sources: ["src/simple_cpu.v"], testbenches: ["tb/cpu_test.sv"] } };
let root: Root, host: HTMLDivElement, typed: string;
function Field({ start, at = "simulation.top" }: { start: string; at?: TopPlace }) {
  const [value, setValue] = useState(start);
  typed = value;
  return <TopModuleChoice at={at} value={value} draft={draft} descriptorPath="cpu.nanomuck" change={setValue} />;
}
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); vi.mocked(api.projectModules).mockResolvedValue(answer); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
const open = async (start: string, at?: TopPlace) => { await act(async () => root.render(<Field start={start} at={at} />)); };
const list = () => host.querySelector<HTMLSelectElement>('[aria-label="Module for simulation.top"], [aria-label="Module for this test"]')!;

describe("the choice of the top module", () => {
  it.each(["simulation.top", "simulation.moreTests.0.top"] as const)("lists the tests first, each module with its file, and shows the one that is set (%s)", async at => {
    await open("small_cpu_tb", at);
    expect([...list().querySelectorAll("optgroup")].map(group => [group.label, ...[...group.children].map(item => item.textContent)])).toEqual([
      ["Tests", "small_cpu_tb (tb/cpu_test.sv)"], ["No tests: nothing drives their inputs", "small_cpu (src/simple_cpu.v)"]]);
    expect(list().value).toBe("small_cpu_tb");
    expect(host.querySelector("p")).toBeNull();
  });
  it("says that no listed file has the name, and one press takes the test", async () => {
    await open("cpu_tb");
    expect(host.querySelector("p")!.textContent).toBe("None of the listed files has a module called cpu_tb. Use small_cpu_tb");
    expect(list().value).toBe("");
    await act(async () => host.querySelector("button")!.click());
    expect(typed).toBe("small_cpu_tb");
    expect(host.querySelector("p")).toBeNull();
  });
  it("takes the module that is chosen in the list", async () => {
    await open("small_cpu_tb");
    await act(async () => { list().value = "small_cpu"; list().dispatchEvent(new Event("change", { bubbles: true })); });
    expect(typed).toBe("small_cpu");
  });
  it("shows nothing when the modules cannot be read", async () => {
    vi.mocked(api.projectModules).mockRejectedValue(new Error("no service"));
    await open("cpu_tb");
    expect(host.textContent).toBe("");
  });
});
