// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { newTest } from "../api/newTestClient";
import { newFileText, withFiles, type AddedFile } from "../ide/addFiles";
import type { ProjectInfo, ProjectModule } from "../types";
import { click, mount, press, typeText } from "../ui/testing";
import { AddFilesDialog } from "./AddFilesDialog";

vi.mock("../api/client", () => ({ api: { projectModules: vi.fn() } }));
vi.mock("../api/newTestClient", () => ({ newTest: vi.fn() }));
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
  expect(onAdd.mock.calls[0]).toMatchObject([[{ path: "rtl/alu.v" }, { path: "rtl/mac.v" }], true,
    [{ name: "TOP.v", why: "The project has a file with this name." }, { name: "chip.gds", why: "It is not a text file." }]]);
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
    expect(words()).toBe("Start the design with cpuThe test cpu_tb is for cpu. Now the design starts with counter, and only that is checked and built.Run it as a test of its ownSimulate then runs counter_tb and cpu_tb, one after the other.");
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
  it("says before that the values of the parameters go away with the old module", async () => {
    const said = " The values of the parameters go away: they belong to counter.";
    await chosen([chip], undefined, [], false, { ...starter, design: { ...starter.design!, parameters: { WIDTH: 16 } } });
    expect(words()).toContain(said);
    await click(box()!);
    expect(words()).not.toContain("parameters");
  });
  it("says nothing about parameters without a value", async () => {
    await chosen([chip], undefined, [], false, starter);
    expect(box()!.checked).toBe(true);
    expect(words()).not.toContain("parameters");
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

describe("a testbench for a circuit of the project", () => {
  const module = (name: string, file: string, more: Partial<ProjectModule> = {}): ProjectModule => ({ name, file, line: 1, test: false, ports: 2, used: false, ...more });
  const counter = module("counter", "src/counter.sv"), adder = module("adder", "src/adder.sv", { used: true }), old = module("counter_tb", "tb/counter_tb.sv", { test: true, ports: 0 }), spare = module("spare", "old/spare.sv");
  const tested = { design: { top: "counter", sources: ["src/adder.sv", "src/counter.sv"], testbenches: ["tb/counter_tb.sv"] }, simulation: { engine: "verilator", top: "counter_tb", trace: true } } as unknown as ProjectInfo["descriptor"];
  const place = "C:/chips/demo.nanomuck", written = "module my_test;\n  counter dut (.clk(clk));\nendmodule\n";
  const none = "No file that the project uses has a circuit with pins yet, so the new file gets only an empty frame. Write the pins of your circuit and save it first: then NanoMuck makes the test from them.";
  const select = () => document.querySelector("select"), body = () => document.querySelector(".ui-modal-body")!.textContent!;
  const tick = () => [...document.querySelectorAll("label")].find(label => label.textContent!.startsWith("Run it as a test of its own"))?.querySelector("input") ?? null;
  const kind = (label: string) => [...document.querySelectorAll<HTMLElement>(".add-files-type")].find(item => item.textContent!.startsWith(label))!.querySelector("input")!;
  const settle = () => act(async () => { await new Promise(done => setTimeout(done, 5)); });
  const open = async (project = tested, modules: ProjectModule[] | null = [adder, counter, old, spare], name = "my_test", descriptorPath: string | undefined = place, complete = true) => {
    vi.mocked(api.projectModules).mockImplementation(async () => { if (!modules) throw new Error("no service"); return { complete, included: [], modules }; });
    const onAdd = vi.fn(async (added: { path: string }[], _list: boolean, _left: unknown) => added.map(({ path }) => ({ path }))), onClose = vi.fn();
    await mount(<AddFilesDialog descriptor={project} descriptorPath={descriptorPath} taken={[]} onAdd={onAdd as never} onClose={onClose} />);
    await click(kind("Testbench"));
    await settle();
    if (name) await typeText(document.querySelector<HTMLInputElement>('[aria-label="File name"]')!, name);
    return { onAdd, onClose };
  };
  beforeEach(() => { vi.mocked(api.projectModules).mockReset(); vi.mocked(newTest).mockReset().mockResolvedValue({ text: written, module: "counter", from: "pins", unread: null }); });

  it("gets the text that the service writes from the pins, for the circuit at the top", async () => {
    const { onAdd, onClose } = await open();
    expect([...select()!.options].map(option => [option.value, option.textContent])).toEqual([["counter", "counter (src/counter.sv)"], ["adder", "adder (src/adder.sv)"]]); // no test, and no file that the project does not use
    expect([select()!.value, select()!.getAttribute("aria-label")]).toEqual(["counter", "Circuit to test"]);
    expect(body()).toContain("The test gets the pins of counter. It fails until you write the first value that you expect.");
    await click(button("Add file")); await settle();
    expect(vi.mocked(newTest).mock.calls).toEqual([[place, "counter", "my_test"]]);
    expect(onAdd.mock.calls).toEqual([[[{ path: "tb/my_test.sv", kind: "testbench", text: written, own: true }], true, []]]);
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("tests another circuit when that is chosen, and has the name of its file", async () => {
    await open(tested, undefined, "tb/adder-test.sv");
    await act(async () => { select()!.value = "adder"; select()!.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(body()).toContain("The test gets the pins of adder.");
    await click(button("Add file")); await settle();
    expect(vi.mocked(newTest).mock.calls).toEqual([[place, "adder", "adder_test"]]);
  });
  it("becomes a test of its own beside the one that is there, or only a file when the tick is taken away", async () => {
    const { onAdd } = await open();
    expect([tick()!.checked, tick()!.closest("label")!.textContent]).toEqual([true, "Run it as a test of its own"]);
    expect(body()).toContain("Simulate then runs counter_tb and my_test, one after the other.");
    await click(tick()!);
    expect(body()).toContain("Simulate does not run my_test then. counter_tb reads the file too.");
    await click(button("Add file")); await settle();
    expect(onAdd.mock.calls[0]![0]).toEqual([{ path: "tb/my_test.sv", kind: "testbench", text: written }]);
  });
  it("offers no choice of one circuit, and a first test is the test of the project without a tick", async () => {
    const { onAdd } = await open({ design: tested.design } as unknown as ProjectInfo["descriptor"], [counter, old]);
    expect([select(), tick()]).toEqual([null, null]);
    expect(body()).toContain("The test gets the pins of counter.");
    await click(button("Add file")); await settle();
    expect(onAdd.mock.calls[0]![0]).toEqual([{ path: "tb/my_test.sv", kind: "testbench", text: written }]);
  });
  it("has no such tick for a file that the project does not use", async () => {
    const { onAdd } = await open();
    await click([...document.querySelectorAll("label")].find(label => label.textContent!.startsWith("Use it in the project"))!.querySelector("input")!);
    expect(tick()).toBeNull();
    await click(button("Add file")); await settle();
    expect(onAdd.mock.calls).toEqual([[[{ path: "tb/my_test.sv", kind: "testbench", text: written }], false, []]]);
  });
  it("stays open and says why when there is only an empty frame, and then closes without a question", async () => {
    const why = "The pin b is an interface (bus.master). NanoMuck cannot write a test for one yet.";
    vi.mocked(newTest).mockResolvedValue({ text: "module my_test;\nendmodule\n", module: "counter", from: "frame", unread: why });
    const { onAdd, onClose } = await open();
    await click(button("Add file")); await settle();
    expect(onAdd.mock.calls[0]![0]).toEqual([{ path: "tb/my_test.sv", kind: "testbench", text: "module my_test;\nendmodule\n", own: true }]);
    expect(onClose).not.toHaveBeenCalled();
    expect(body()).toBe(`Made tb/my_test.sv. ${why} The file has an empty frame. Write the test into it yourself. Simulate runs it as a test of its own. It says nothing about your circuit until then.`);
    expect(document.activeElement!.textContent).toBe(body());
    expect([...document.querySelectorAll(".ui-modal-foot button")].map(item => item.textContent)).toEqual(["Close"]);
    await click(button("Close"));
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("does not say that Simulate runs an empty frame when the tick was taken away", async () => {
    vi.mocked(newTest).mockResolvedValue({ text: "module my_test;\nendmodule\n", module: "counter", from: "frame", unread: "No pins." });
    await open();
    await click(tick()!);
    await click(button("Add file")); await settle();
    expect(body()).toBe("Made tb/my_test.sv. No pins. The file has an empty frame. Write the test into it yourself.");
  });
  it("makes no file when the service gives no text, so the same name can be tried again", async () => {
    vi.mocked(newTest).mockRejectedValueOnce(new Error("NanoMuck's service does not answer. Try again in a moment."));
    const { onAdd, onClose } = await open();
    await act(async () => { select()!.value = "adder"; select()!.dispatchEvent(new Event("change", { bubbles: true })); });
    await click(button("Add file")); await settle();
    expect(document.querySelector(".runtime-error")!.textContent).toBe("No file was made: the pins of adder were not read. NanoMuck's service does not answer. Try again in a moment.");
    expect([onAdd.mock.calls.length, onClose.mock.calls.length, select()!.value, tick()!.checked]).toEqual([0, 0, "adder", true]);
    await click(button("Add file")); await settle();
    expect(onAdd.mock.calls[0]![0]).toEqual([{ path: "tb/my_test.sv", kind: "testbench", text: written, own: true }]);
    expect(onClose).toHaveBeenCalledOnce();
  });
  describe("when Add file is pressed before the list of the circuits is there", () => {
    const early = async (first: () => Promise<{ complete: boolean; included: string[]; modules: ProjectModule[] }>, project = tested) => {
      vi.mocked(api.projectModules).mockImplementationOnce(first);
      const onAdd = vi.fn(async (added: AddedFile[], _list: boolean, _left: unknown) => added.map(({ path }) => ({ path }))), onClose = vi.fn();
      await mount(<AddFilesDialog descriptor={project} descriptorPath={place} taken={[]} onAdd={onAdd} onClose={onClose} />);
      await click(kind("Testbench"));
      await typeText(document.querySelector<HTMLInputElement>('[aria-label="File name"]')!, "my_test");
      return { onAdd, onClose };
    };
    const answer = (modules: ProjectModule[]) => ({ complete: true, included: [], modules });
    const held = () => { let give!: (modules: ProjectModule[]) => Promise<void>; const first = () => new Promise<ReturnType<typeof answer>>(done => { give = modules => act(async () => { done(answer(modules)); await new Promise(next => setTimeout(next, 5)); }); }); return { first, give: (modules: ProjectModule[]) => give(modules) }; };
    const read = "NanoMuck has just read your circuits. Look at what is new above, then press Add file again.";
    it("the tick is there from the start, so the new test is never left out without a word", async () => {
      const { first, give } = held(), { onAdd, onClose } = await early(first);
      expect(tick()!.checked).toBe(true);
      await click(button("Add file"));
      expect(onAdd).not.toHaveBeenCalled();
      await give([counter, old]); await settle();
      expect(withFiles(tested, onAdd.mock.calls[0]![0])!.simulation!.moreTests).toEqual([{ name: "my_test", top: "my_test", files: ["tb/my_test.sv"] }]);
      expect(onClose).toHaveBeenCalledOnce();
    });
    it("does the same when only the second question for the list is answered", async () => {
      vi.mocked(api.projectModules).mockResolvedValue(answer([adder, counter, old]));
      const { onAdd } = await early(async () => { throw new Error("no service"); });
      await settle();
      expect(select()).toBeNull();
      await click(button("Add file")); await settle();
      expect([onAdd.mock.calls.length, select()!.value, tick()!.checked, body().includes(read)]).toEqual([0, "counter", true, true]);
      await click(button("Add file")); await settle();
      expect(onAdd.mock.calls[0]![0]).toEqual([{ path: "tb/my_test.sv", kind: "testbench", text: written, own: true }]);
    });
    it("says so only as long as the same kind of file is chosen", async () => {
      vi.mocked(api.projectModules).mockResolvedValue(answer([adder, counter, old]));
      const { first, give } = held(), { onAdd } = await early(first);
      await click(button("Add file")); await give([adder, counter, old]);
      expect(body()).toContain(read);
      await click(kind("SystemVerilog design")); await click(kind("Testbench")); await settle();
      expect([body().includes("The test gets the pins of counter."), body().includes(read), onAdd.mock.calls.length]).toEqual([true, false, 0]);
    });
    it("goes on by itself when there is one circuit and nothing to choose", async () => {
      const { first, give } = held(), { onAdd, onClose } = await early(first, { design: tested.design } as unknown as ProjectInfo["descriptor"]);
      await click(button("Add file"));
      await give([counter]); await settle();
      expect([onAdd.mock.calls[0]![0], onClose.mock.calls.length]).toEqual([[{ path: "tb/my_test.sv", kind: "testbench", text: written }], 1]);
    });
    it("shows that there is no circuit yet", async () => {
      const { first, give } = held(), { onAdd } = await early(first);
      await click(button("Add file"));
      await give([old]);
      expect([onAdd.mock.calls.length, body().includes("so the new file gets only an empty frame."), body().includes(read)]).toEqual([0, true, true]);
    });
  });
  it("shows what the project refused, not the frame", async () => {
    vi.mocked(newTest).mockResolvedValue({ text: "module my_test;\nendmodule\n", module: "counter", from: "frame", unread: "No pins." });
    const { onAdd } = await open();
    onAdd.mockResolvedValue([{ path: "tb/my_test.sv", error: "The disk is full." }] as never);
    await click(button("Add file")); await settle();
    expect(document.querySelector(".runtime-error")!.textContent).toBe("tb/my_test.sv: The disk is full.");
    expect(body()).not.toContain("empty frame");
  });
  it("says so when the circuits cannot be read, and the empty frame is a test of its own", async () => {
    const { onAdd, onClose } = await open(tested, null);
    await click(button("Add file")); await settle();
    expect(onAdd.mock.calls[0]![0]).toEqual([{ path: "tb/my_test.sv", kind: "testbench", text: newFileText("testbench", "tb/my_test.sv", tested), own: true }]);
    expect(body()).toBe("Made tb/my_test.sv. The circuits of the project could not be read, so their pins are not known. The file has an empty frame. Write the test into it yourself. Simulate runs it as a test of its own. It says nothing about your circuit until then.");
    expect([onClose.mock.calls.length, vi.mocked(newTest).mock.calls.length]).toEqual([0, 0]);
  });
  it("says before that there is no circuit with pins, and what to do", async () => {
    await open(tested, [old, module("empty", "src/adder.sv", { ports: 0 })]);
    expect(body()).toContain(none);
  });
  const then = "then NanoMuck makes the test from the pins. Now the new file gets only an empty frame.";
  it("names the circuit that is not in Circuit files, and how it gets there", async () => {
    await open(tested, [old, spare]);
    expect(body()).toContain(`old/spare.sv has a circuit with pins (spare), but this file is not in Circuit files yet. Add it there in Project settings first: ${then}`);
    expect(body()).not.toContain("No file that the project uses");
  });
  // In both lists the circuit would count as a test. A proof needs its files too.
  it.each([["Test files", "move the file to Circuit files", { design: { ...tested.design, testbenches: ["tb/counter_tb.sv", "src/alu.sv"] } }], ["Files of the proof", "add the file there", { digitalVerification: { formal: { top: "rules", sources: ["src/alu.sv"] } } }]])("names the circuit that is only in %s", async (list, way, more) => {
    await open({ ...tested, ...more } as unknown as ProjectInfo["descriptor"], [old, module("alu", "src/alu.sv")]);
    expect(body()).toContain(`src/alu.sv has a circuit with pins (alu), but this file is in ${list}, not in Circuit files. If alu is your circuit, ${way} in Project settings first: ${then}`);
    expect(body()).not.toContain("No file that the project uses");
  });
  it("sends no test into Circuit files, also when a circuit stands in its file", async () => {
    await open(tested, [old, module("helper", "tb/counter_tb.sv")]);
    expect(body()).toContain(`tb/counter_tb.sv has a circuit with pins (helper), but a test stands in the same file. If helper is your circuit, put it into a file of its own and add that file to Circuit files in Project settings: ${then}`);
  });
  it("does not name such a circuit when there is another one", async () => {
    await open(tested, [old, module("helper", "tb/counter_tb.sv"), spare]);
    expect([body().includes("old/spare.sv has a circuit with pins (spare)"), body().includes("helper")]).toEqual([true, false]);
  });
  it.each([[2, "src/cpu.sv (cpu) and old/spare.sv (spare)"], [5, "src/cpu.sv (cpu), src/b1.sv (b1), src/b2.sv (b2) and 2 more"]])("names %i such circuits, the whole ones first", async (count, said) => {
    const more = [1, 2, 3].slice(0, count - 2).map(at => module(`b${at}`, `src/b${at}.sv`));
    await open(tested, [old, module("alu", "src/cpu.sv", { used: true }), { ...spare, used: true }, module("cpu", "src/cpu.sv"), ...more]);
    expect(body()).toContain(`These files have a circuit with pins, but they are not in Circuit files: ${said}. Add the ones you need there in Project settings first: ${then}`);
  });
  it("says of several circuits which ones must leave Test files", async () => {
    const inTests = (...files: string[]) => ({ ...tested, design: { ...tested.design, testbenches: ["tb/counter_tb.sv", ...files] } }) as unknown as ProjectInfo["descriptor"];
    await open(inTests("src/alu.sv"), [old, module("alu", "src/alu.sv"), spare]);
    expect(body()).toContain(`they are not in Circuit files: src/alu.sv (alu, in Test files) and old/spare.sv (spare). Add the ones you need there in Project settings first, and take them out of Test files: ${then}`);
  });
  it.each([[["tb/ram.sv"], "tb/ram.sv (ram, in Test files), src/a.sv (a), src/b.sv (b) and 1 more"],
    [["src/a.sv", "src/b.sv", "src/c.sv", "tb/ram.sv"], "src/a.sv (a, in Test files), src/b.sv (b, in Test files), src/c.sv (c, in Test files), tb/ram.sv (ram, in Test files)"]])("names every circuit that must leave Test files, however many there are: %s", async (files, said) => {
    await open({ ...tested, design: { ...tested.design, testbenches: ["tb/counter_tb.sv", ...files] } } as unknown as ProjectInfo["descriptor"], [old, ...["a", "b", "c"].map(name => module(name, `src/${name}.sv`)), module("ram", "tb/ram.sv")]);
    expect(body()).toContain(`they are not in Circuit files: ${said}. Add the ones you need there in Project settings first, and take them out of Test files: ${then}`);
  });
  it("claims nothing about circuits that it cannot know", async () => {
    await open(tested, [old], "my_test", place, false);
    expect(body()).toContain("NanoMuck found no circuit with pins in the files that the project uses. There can be one that it did not see: a file is too large or cannot be read, there are too many files, or a macro writes the circuit. The new file gets only an empty frame, so write the pins into it yourself.");
    expect(body()).not.toContain(none);
  });
  describe("while the open file is not saved", () => {
    const Page = ({ path, onSave, onAdd = async () => [], project = tested }: { path: string; onSave: () => Promise<void>; onAdd?: () => Promise<[]>; project?: ProjectInfo["descriptor"] }) => {
      const [open, setOpen] = useState<string | undefined>(path);
      return <AddFilesDialog descriptor={project} descriptorPath={place} unsaved={open} onSave={async () => { await onSave(); setOpen(undefined); }} taken={[]} onAdd={onAdd} onClose={() => undefined} />;
    };
    const unsaved = async (path: string, modules: ProjectModule[], saved: ProjectModule[] = modules, fails = "") => {
      vi.mocked(api.projectModules).mockResolvedValueOnce({ complete: true, included: [], modules }).mockResolvedValue({ complete: true, included: [], modules: saved });
      const onSave = vi.fn(async () => { if (fails) throw new Error(fails); });
      await mount(<Page path={path} onSave={onSave} />);
      await click(kind("Testbench")); await settle();
      return { onSave };
    };
    const words = (file: string) => `${file} is not saved, and the pins come from the saved file. Save ${file.split("/").at(-1)}`;
    it("says that the pins come from the saved file, and saves it", async () => {
      const { onSave } = await unsaved("src/counter.sv", [old], [counter, old]);
      expect(body()).toContain(words("src/counter.sv"));
      expect(body()).toContain("so the new file gets only an empty frame.");
      await click(button("Save counter.sv")); await settle();
      expect(onSave).toHaveBeenCalledOnce();
      expect([body().includes("is not saved"), body().includes("The test gets the pins of counter."), vi.mocked(api.projectModules).mock.calls.length]).toEqual([false, true, 2]);
      expect(document.activeElement).toBe(document.querySelector('[aria-label="File name"]'));
    });
    describe("does not take the list from before the save", () => {
      const list = (modules: ProjectModule[]) => ({ complete: true, included: [], modules });
      const start = async () => {
        let give!: (modules: ProjectModule[]) => Promise<void>;
        const late = new Promise<ReturnType<typeof list>>(done => { give = async modules => { done(list(modules)); await settle(); }; }), onAdd = vi.fn(async (): Promise<[]> => []);
        const show = async (project = tested) => {
          await mount(<Page path="src/counter.sv" onSave={async () => undefined} onAdd={onAdd} project={project} />);
          await click(kind("Testbench")); await settle();
          await typeText(document.querySelector<HTMLInputElement>('[aria-label="File name"]')!, "my_test");
          await click(button("Save counter.sv")); await settle();
        };
        return { late, give, onAdd, show };
      };
      it("when Add file is pressed before the new one is there", async () => {
        const { late, give, onAdd, show } = await start();
        vi.mocked(api.projectModules).mockResolvedValueOnce(list([old])).mockReturnValueOnce(late);
        await show(); await click(button("Add file")); await give([counter, old]);
        expect([onAdd.mock.calls.length, vi.mocked(newTest).mock.calls.map(call => call[1])]).toEqual([1, ["counter"]]); // the list from before knew no circuit
      });
      it("when Add file is pressed while that one is still on its way", async () => {
        const { late, give, onAdd, show } = await start(), mine = module("mine", "src/adder.sv");
        vi.mocked(api.projectModules).mockReturnValueOnce(late).mockResolvedValue(list([counter, mine, old]));
        await show({ design: tested.design } as unknown as ProjectInfo["descriptor"]); await click(button("Add file"));
        expect([onAdd.mock.calls.length, vi.mocked(newTest).mock.calls.length]).toEqual([0, 0]);
        await give([counter]); await settle();
        expect([onAdd.mock.calls.length, vi.mocked(newTest).mock.calls.length, [...select()!.options].map(option => option.value)]).toEqual([0, 0, ["counter", "mine"]]);
      });
      it("when Add file is pressed while the file is being saved", async () => {
        let done!: () => void; const saving = new Promise<void>(next => { done = next; });
        vi.mocked(api.projectModules).mockResolvedValueOnce(list([counter])).mockResolvedValue(list([counter, module("mine", "src/adder.sv"), old]));
        await mount(<Page path="src/counter.sv" onSave={() => saving} />);
        await click(kind("Testbench")); await settle();
        await typeText(document.querySelector<HTMLInputElement>('[aria-label="File name"]')!, "my_test");
        await click(button("Save counter.sv")); await act(async () => document.querySelector("form")!.requestSubmit()); await settle();
        expect(vi.mocked(newTest).mock.calls).toEqual([]);
        await act(async () => { done(); }); await settle();
        expect([...select()!.options].map(option => option.value)).toEqual(["counter", "mine"]);
      });
      it("when that one was still on its way", async () => {
        const { late, give, show } = await start();
        vi.mocked(api.projectModules).mockReturnValueOnce(late).mockResolvedValueOnce(list([counter, old]));
        await show(); await give([old]);
        expect(body()).toContain("The test gets the pins of counter.");
      });
    });
    it("shows why the file could not be saved", async () => {
      await unsaved("src/counter.sv", [counter], undefined, "The disk is full.");
      await click(button("Save counter.sv")); await settle();
      expect([document.querySelector(".runtime-error")!.textContent, body().includes(words("src/counter.sv"))]).toEqual(["The disk is full.", true]);
    });
    it.each(["README.md", "tb/counter_tb.sv"])("says nothing about %s, which has no pins of a circuit", async path => {
      await unsaved(path, [counter]);
      expect(body()).not.toContain("is not saved");
    });
    it("says nothing for another kind of file", async () => {
      await unsaved("src/counter.sv", [counter]);
      await click(kind("SystemVerilog design"));
      expect(body()).not.toContain("is not saved");
    });
  });
  it.each([["without the place of the project", "", [counter], 0], ["for a project without a circuit", place, [old, spare], 1]] as const)("makes the frame of before %s", async (_when, where, modules, asked) => {
    const { onAdd, onClose } = await open(tested, [...modules], "my_test", where);
    expect([select(), tick()!.checked, body().includes("The test gets"), vi.mocked(api.projectModules).mock.calls.length]).toEqual([null, true, false, asked]);
    await click(button("Add file")); await settle();
    expect(onAdd.mock.calls[0]![0]).toEqual([{ path: "tb/my_test.sv", kind: "testbench", text: newFileText("testbench", "tb/my_test.sv", tested), own: true }]);
    expect([onClose.mock.calls.length, vi.mocked(newTest).mock.calls.length]).toEqual([1, 0]);
  });
  it("offers a chosen test file as a test of its own, and a model with ports not", async () => {
    const bench = (name: string, inside: string, ports = "") => text(`${name}.sv`, `module ${name}${ports};\n  ${inside} dut (.a(a));\nendmodule\n`);
    const own = (add: ReturnType<typeof vi.fn>) => (add.mock.calls[0]![0] as AddedFile[]).map(file => file.own);
    const { onAdd } = await chosen([bench("reset_tb", "counter"), bench("bus_tb", "counter", " (input a)")], undefined, [], false, tested);
    expect([tick()!.checked, body().includes("Simulate then runs counter_tb and reset_tb, one after the other.")]).toEqual([true, true]);
    await click(button("Add 2 files"));
    expect(own(onAdd)).toEqual([true, undefined]);
  });
  it("has no such tick beside a test that takes the first place, and has it when the design stays as it is", async () => {
    const bench = (name: string, inside: string) => text(`${name}.sv`, `module ${name};\n  ${inside} dut (.a(a));\nendmodule\n`), cpu = text("cpu.v", "module cpu (input a);\nendmodule\n");
    const own = (add: ReturnType<typeof vi.fn>) => (add.mock.calls[0]![0] as AddedFile[]).map(file => file.own);
    const starter = { ...tested, design: { ...tested.design!, sources: ["src/counter.sv"] } }, box = () => [...document.querySelectorAll("label")].find(label => label.textContent!.startsWith("Start the design with cpu"))!.querySelector("input")!;
    const second = await chosen([cpu, bench("cpu_tb", "cpu")], undefined, [], false, starter);
    expect([box().checked, tick(), body().includes("The simulation then starts with cpu_tb.")]).toEqual([true, null, true]);
    await click(box()); // the design stays as it is, so the new test is one beside the old one
    expect([tick()!.checked, body().includes("The simulation then starts with")]).toEqual([true, false]);
    await click(button("Add 2 files"));
    expect(own(second.onAdd)).toEqual([undefined, true]);
  });
  it("leaves the first test of a project with several tests alone when the design gets another top", async () => {
    const several = { ...tested, simulation: { ...tested.simulation!, moreTests: [{ name: "Reset", top: "reset_tb", files: ["tb/reset_tb.sv"] }] } }, wide = [text("chip.v", "module chip (input a);\n  counter u (.a(a));\nendmodule\n"), text("chip_tb.sv", "module chip_tb;\n  chip dut (.a(a));\nendmodule\n")];
    await chosen(wide, undefined, [], false, several);
    expect([tick()!.checked, body().includes("chip has counter inside."), body().includes("The simulation then starts with"), body().includes("Simulate then runs the 2 tests of the project and chip_tb, one after the other.")]).toEqual([true, true, false, true]);
  });
  it("does not make a second module with a name that another test has in its file", async () => {
    const several = { ...tested, design: { ...tested.design!, testbenches: ["tb/counter_tb.sv", "tb/reset_tb.sv"] }, simulation: { ...tested.simulation!, moreTests: [{ name: "Reset", top: "reset_tb", files: ["tb/reset_tb.sv"] }] } };
    const { onAdd } = await open(several, [counter, old, module("reset_tb", "tb/reset_tb.sv", { test: true, ports: 0 })], "tb/new/reset_tb.sv");
    await click(button("Add file")); await settle();
    expect(document.querySelector(".runtime-error")!.textContent).toBe("tb/new/reset_tb.sv: tb/reset_tb.sv has a module with the name reset_tb already. Give the file another name.");
    expect(onAdd).not.toHaveBeenCalled();
  });
  it("does not make a second module with a name that the project has", async () => {
    const { onAdd } = await open(tested, undefined, "tb/counter.sv");
    await click(button("Add file")); await settle();
    expect(document.querySelector(".runtime-error")!.textContent).toBe("tb/counter.sv: src/counter.sv has a module with the name counter already. Give the file another name.");
    expect([onAdd, vi.mocked(newTest)].map(ask => ask.mock.calls)).toEqual([[], []]);
  });
  it("takes the choice and the tick away with another kind of file", async () => {
    const { onAdd } = await open();
    await click(kind("SystemVerilog design"));
    expect([select(), tick(), body().includes("The test gets")]).toEqual([null, null, false]);
    await click(button("Add file")); await settle();
    expect([newTest, onAdd].map(ask => vi.mocked(ask as typeof newTest).mock.calls.length)).toEqual([0, 1]);
    expect(onAdd.mock.calls[0]![0]).toMatchObject([{ kind: "rtl" }]);
  });
  it("makes nothing when it is closed while the text is written", async () => {
    let answer!: (made: { text: string; module: string; from: "pins"; unread: null }) => void;
    vi.mocked(newTest).mockReturnValue(new Promise(done => { answer = done; }));
    const onAdd = vi.fn(async () => []);
    vi.mocked(api.projectModules).mockResolvedValue({ complete: true, included: [], modules: [counter] });
    const { rerender } = await mount(<AddFilesDialog descriptor={tested} descriptorPath={place} taken={[]} onAdd={onAdd} onClose={() => undefined} />);
    await click(kind("Testbench")); await settle();
    await typeText(document.querySelector<HTMLInputElement>('[aria-label="File name"]')!, "my_test");
    await click(button("Add file"));
    await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(newTest).toHaveBeenCalledOnce(); // Enter in the name does not ask a second time
    await rerender(null);
    await act(async () => { answer({ text: written, module: "counter", from: "pins", unread: null }); await new Promise(done => setTimeout(done, 5)); });
    expect(onAdd).not.toHaveBeenCalled();
  });
  it("is reached with the keyboard, from the name on", async () => {
    await open();
    const stops = [...document.querySelectorAll<HTMLElement>(".ui-modal-body :is(input, select, button)")].filter(item => item.tabIndex >= 0 && !item.hidden);
    const at = (target: Element) => stops.indexOf(target as HTMLElement);
    expect([at(document.querySelector('[aria-label="File name"]')!) < at(select()!), at(select()!) < at(tick()!), at(tick()!) > 0]).toEqual([true, true, true]);
    tick()!.focus();
    expect(document.activeElement).toBe(tick());
    expect(await press(select()!, "ArrowDown")).toBe(false); // the list keeps its keys
  });
});
