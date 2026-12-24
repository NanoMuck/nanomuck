// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ProjectInfo } from "../types";
import { click, mount, typeText } from "../ui/testing";
import { AddFilesDialog } from "./AddFilesDialog";

const descriptor = { design: { top: "top", sources: ["rtl/top.v"], testbenches: [] } } as unknown as ProjectInfo["descriptor"];
const button = (name: string) => [...document.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name)!;
const row = (name: string) => button(`Remove ${name} from the list`).closest("li")!;
const text = (name: string, content: string | number[]) => {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
  return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer } as unknown as File; // the test page's own File cannot be read
};

async function chosen(files: File[], onAdd = vi.fn(async (added: { path: string }[]): Promise<{ path: string; error?: string }[]> => added.map(({ path }) => ({ path }))), taken = ["rtl/top.v"], asItIs = false, project = descriptor) {
  const onClose = vi.fn();
  await mount(<AddFilesDialog descriptor={project} taken={taken} onAdd={onAdd as never} onClose={onClose} asItIs={asItIs} />);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await new Promise(done => setTimeout(done, 30)); });
  return { onAdd, onClose };
}

it("adds the files that can go in, although one name exists and one file is no text", async () => {
  const { onAdd, onClose } = await chosen([text("alu.v", "module alu; endmodule\n"), text("TOP.v", "module top; endmodule\n"), text("mac.v", "module mac; endmodule\n"), text("chip.gds", [0, 6, 0, 2])]);
  expect(row("TOP.v").textContent).toContain("The project has a file with this name.");
  expect(row("chip.gds").querySelector('[role="alert"]')!.textContent).toContain("chip.gds is not a text file");
  await click(button("Add 2 files"));
  expect(onAdd.mock.calls[0]).toMatchObject([[{ path: "rtl/alu.v" }, { path: "rtl/mac.v" }], true, 2]);
  expect(onClose).toHaveBeenCalledOnce();
});

describe("the module that the design starts with", () => {
  const starter = { design: { top: "counter", sources: ["src/counter.sv"], testbenches: ["tb/counter_tb.sv"] }, simulation: { engine: "verilator", top: "counter_tb" }, asic: { flow: "librelane", pdk: "sky130A", scl: "x", clock: { port: "clk", periodNs: 10 }, dieArea: [0, 0, 100, 100] } } as unknown as ProjectInfo["descriptor"];
  const cpu = text("cpu.v", "module cpu (input a);\nendmodule\n"), bench = text("cpu_tb.sv", "module cpu_tb;\n  cpu dut (.a(a));\nendmodule\n"), chip = text("chip.v", "module chip (input a);\n  counter u (.a(a));\nendmodule\n");
  const box = () => document.querySelector<HTMLInputElement>('.add-files-top input[type="checkbox"]'), words = () => [...document.querySelectorAll(".add-files-top :is(label, p)")].map(part => part.textContent).join("");
  const tops = (add: ReturnType<typeof vi.fn>) => (add.mock.calls[0]![0] as { top?: boolean }[]).map(file => file.top);
  it("is changed when the files say so, and the person sees it and can keep the old one", async () => {
    const { onAdd } = await chosen([cpu, bench], undefined, [], false, starter);
    expect(box()!.checked).toBe(true);
    expect(words()).toBe("Start the design with cpuThe test cpu_tb is for cpu. Now the design starts with counter, and only that is checked and built. The simulation then starts with cpu_tb. The chip size of the example goes away, and the build chooses one.");
    await click(box()!);
    expect(words()).toBe("Start the design with cpuThe test cpu_tb is for cpu. Now the design starts with counter, and only that is checked and built.");
    await click(button("Add 2 files"));
    expect(tops(onAdd)).toEqual([false, false]);
  });
  it("is asked for when the files do not say it", async () => {
    const { onAdd } = await chosen([cpu], undefined, [], false, starter);
    expect([box()!.checked, words()]).toEqual([false, "Start the design with cpuTick this if cpu is your whole design. Now the design starts with counter, and only that is checked and built."]);
    await click(box()!);
    await click(button("Add file"));
    expect(tops(onAdd)).toEqual([true]);
  });
  it("says that the new module has the old one inside", async () => {
    await chosen([chip], undefined, [], false, starter);
    expect([box()!.checked, words()!.startsWith("Start the design with chipchip has counter inside.")]).toEqual([true, true]);
  });
  it("is no question for a part that joins a design, nor for files that are only copied", async () => {
    await chosen([cpu]);
    expect(box()).toBeNull();
  });
  it("is no question for files that are only copied", async () => {
    await chosen([cpu], undefined, [], false, starter);
    await click([...document.querySelectorAll("label")].find(label => label.textContent!.startsWith("Use it in the project"))!.querySelector("input")!);
    expect(box()).toBeNull();
  });
});

it("hands a layout over as it is, beside the texts, and stays open while it is copied", async () => {
  let done!: () => void;
  const vref = text("vref.gds", [0, 6, 0, 2]);
  const { onAdd, onClose } = await chosen([vref, text("vref.lef", "VERSION 5.8 ;\n"), text("tools.zip", [0x50, 0])],
    vi.fn((added: { path: string }[]) => new Promise<{ path: string }[]>(resolve => { done = () => resolve(added.map(({ path }) => ({ path }))); })), ["rtl/top.v"], true);
  expect(row("tools.zip").querySelector('[role="alert"]')!.textContent).toContain("tools.zip is not a text file");
  await click(button("Add 2 files"));
  expect(onAdd.mock.calls[0]![0]).toEqual([{ path: "layout/vref.gds", kind: "layout", text: "", data: vref }, { path: "layout/vref.lef", kind: "layout", text: "VERSION 5.8 ;\n" }]);
  await click(document.querySelector('[aria-label="Close dialog"]')!);
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => { done(); });
  expect(onClose).toHaveBeenCalledOnce();
});

it("replaces a file only when that is chosen, or puts it under another name", async () => {
  const { onAdd } = await chosen([text("top.v", "module top; endmodule\n")]);
  expect(button("Nothing to add").getAttribute("aria-disabled") === "true" || (button("Nothing to add") as HTMLButtonElement).disabled).toBe(true);
  await click(row("top.v").querySelectorAll('input[type="radio"]')[1]!);
  expect(button("Add file")).toBeDefined();
  await typeText(row("top.v").querySelector<HTMLInputElement>("input:not([type])")!, "rtl/top_new.v");
  expect(row("top.v").textContent).not.toContain("has a file with this name");
  await click(button("Add file"));
  expect(onAdd.mock.calls[0]![0]).toMatchObject([{ path: "rtl/top_new.v" }]);
});

it("keeps what failed in the list with its reason, and the rest is done", async () => {
  const { onClose } = await chosen([text("a.v", "a"), text("b.v", "b")], vi.fn(async (added: { path: string }[]) => added.map(({ path }) => path === "rtl/b.v" ? { path, error: "The disk is full." } : { path })));
  await click(button("Add 2 files"));
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelectorAll(".add-files-picked li")).toHaveLength(1);
  expect(document.querySelector(".runtime-error")!.textContent).toBe("rtl/b.v: The disk is full.");
});

it("asks before it adds a file that is not UTF-8, and says what closing loses", async () => {
  const { onAdd, onClose } = await chosen([text("notes.txt", [0x47, 0x72, 0xfc, 0xdf, 0x65])]);
  expect(row("notes.txt").textContent).toContain("This file is not UTF-8.");
  await click(row("notes.txt").querySelector('input[type="checkbox"]')!);
  await click(button("Add file"));
  expect(onAdd.mock.calls[0]![0]).toMatchObject([{ text: "Grüße" }]);
  onClose.mockClear();
  await click(button("Cancel"));
  expect(document.body.textContent).toContain("Close without adding the file?");
});
