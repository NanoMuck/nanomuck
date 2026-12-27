// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { withoutTest, withTest } from "../ide/projectTests";
import type { ProjectInfo, ProjectModule, ProjectModules } from "../types";
import { TestDialog } from "./TestDialog";

vi.mock("../api/client", () => ({ api: { projectModules: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
type Descriptor = ProjectInfo["descriptor"];
const one: Descriptor = { schemaVersion: 1, name: "count", design: { top: "counter", sources: ["rtl/counter.sv"], testbenches: ["tb/counter_tb.sv"] }, simulation: { engine: "verilator", top: "counter_tb", trace: true } };
const reset = { name: "Reset", top: "reset_tb", files: ["tb/reset_tb.sv"] }, two = withTest(one, reset);
const module = (name: string, file: string, test = true): ProjectModule => ({ name, file, ports: test ? 0 : 3, line: 1, used: false, test });
const MODULES = [module("counter", "rtl/counter.sv", false), module("counter_tb", "tb/counter_tb.sv"), module("reset_tb", "tb/reset_tb.sv"), module("long_tb", "tb/long_tb.sv"), module("short_tb", "tb/long_tb.sv")];

let root: Root | null = null, onSave = vi.fn(async (_next: Descriptor, _said: string) => undefined), onClose = vi.fn();
async function open(descriptor: Descriptor, number?: number) {
  const node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  await act(async () => { root!.render(<TestDialog descriptor={descriptor} descriptorPath="/p/count.sbproj" number={number} onSave={onSave} onClose={onClose} />); await new Promise(done => setTimeout(done, 0)); });
}
beforeEach(() => { onSave = vi.fn(async () => undefined); onClose = vi.fn(); vi.mocked(api.projectModules).mockResolvedValue({ complete: true, included: [], modules: MODULES }); });
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });
const field = <T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)!;
const write = (label: string, value: string) => act(async () => {
  const item = field(label), select = item instanceof HTMLSelectElement;
  Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : item instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(item, value);
  item.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true }));
});
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === text)!;
const press = (text: string) => act(async () => button(text).click());
const files = () => [...document.querySelectorAll("fieldset label")].map(label => `${label.querySelector("input")!.checked ? "x" : "-"} ${label.querySelector("span")!.textContent}: ${label.querySelector("small")!.textContent}`);
const tick = (file: string) => act(async () => [...document.querySelectorAll("fieldset label")].find(label => label.querySelector("span")!.textContent === file)!.querySelector("input")!.click());
const said = () => document.querySelector('[role="alert"]')?.textContent;
const saved = () => onSave.mock.calls.at(-1)!;

describe("the window of one test", () => {
  const listed = (descriptor: Descriptor, ...more: string[]): Descriptor => ({ ...descriptor, design: { ...descriptor.design!, testbenches: [...descriptor.design!.testbenches, ...more] } });
  it("makes one more test: the name and the file follow the module that is chosen", async () => {
    await open(listed(one, "tb/reset_tb.sv"));
    expect([field<HTMLInputElement>("Name of the test").value, files()]).toEqual(["", ["- tb/counter_tb.sv: every test reads it", "- tb/reset_tb.sv: every test reads it"]]);
    await write("Module for this test", "reset_tb");
    expect([field<HTMLInputElement>("Name of the test").value, files()]).toEqual(["reset_tb", ["- tb/counter_tb.sv: every test reads it", "x tb/reset_tb.sv: only this test reads it"]]);
    await write("Name of the test", "Reset");
    await press("Add test");
    expect(saved()).toEqual([two, "Added the test Reset. Simulate runs 2 tests now, one after the other."]);
  });
  it("offers the tests of a file that another test has, too, and a second test with the same module gets a name of its own", async () => {
    await open(two);
    await write("Module for this test", "reset_tb");
    expect(files()[1]).toBe("x tb/reset_tb.sv: also in Reset");
    await write("Simulator of the test", "icarus");
    await press("Add test");
    expect(saved()[0].simulation!.moreTests).toEqual([reset, { name: "reset_tb", top: "reset_tb", files: ["tb/reset_tb.sv"], engine: "icarus" }]);
  });
  it("a file in which another test starts as well stays with every test", async () => {
    const own = { ...one, design: { ...one.design!, testbenches: ["tb/long_tb.sv"] }, simulation: { ...one.simulation!, top: "long_tb" } };
    await open(own);
    await write("Module for this test", "short_tb");
    expect(files()).toEqual(["- tb/long_tb.sv: every test reads it"]);
    await tick("tb/long_tb.sv"); await press("Add test"); // that would take it away from the first one
    expect([said(), onSave.mock.calls.length]).toEqual(["The test long_tb starts in tb/long_tb.sv and could not read it any more. Take the tick away, or give long_tb the tick first.", 0]);
    await tick("tb/long_tb.sv"); await press("Add test");
    expect(saved()[0].simulation).toEqual({ ...own.simulation, moreTests: [{ name: "short_tb", top: "short_tb" }] });
  });
  it("changes the test that is chosen, and keeps a name that somebody gave", async () => {
    await open(listed(two, "tb/long_tb.sv"), 1);
    expect([field<HTMLSelectElement>("Test").value, field<HTMLInputElement>("Name of the test").value, button("Save").getAttribute("aria-disabled")]).toEqual(["1", "Reset", "true"]);
    await write("Top module of the test", "long_tb");
    expect([field<HTMLInputElement>("Name of the test").value, field<HTMLSelectElement>("Test").disabled]).toEqual(["Reset", true]);
    await press("Save");
    expect(saved()).toEqual([withTest(listed(two, "tb/long_tb.sv"), { ...reset, top: "long_tb" }, 1), "Changed the test Reset."]);
  });
  it("shows another test, the first one with its fixed simulator", async () => {
    await open(two, 1);
    await write("Test", "0");
    expect([field<HTMLInputElement>("Name of the test").value, field("Simulator of the test"), document.querySelector("details p")!.textContent]).toEqual(["counter_tb", null, "Simulator: Verilator. Only the tests after the first one can have another simulator."]);
    await write("Name of the test", "Counts up"); await press("Save");
    expect(saved()).toEqual([{ ...two, simulation: { ...two.simulation!, name: "Counts up" } }, "Changed the test Counts up."]);
  });
  it("asks nothing about names and files in a project with one test, and writes no word that an older version does not know", async () => {
    await open(listed(one, "tb/long_tb.sv"), 0);
    expect([field("Name of the test"), field("Test"), document.querySelector("fieldset"), field("Simulator of the test"), button("Remove this test")]).toEqual([null, null, null, null, undefined]);
    await write("Module for this test", "long_tb"); await press("Save");
    expect(saved()).toEqual([{ ...listed(one, "tb/long_tb.sv"), simulation: { ...one.simulation, top: "long_tb" } }, "The simulation starts with long_tb now."]);
  });
  it("removes a test; with one left the project is as it was before", async () => {
    await open(two, 1);
    await press("Remove this test");
    expect(saved()).toEqual([one, "Removed the test Reset. tb/reset_tb.sv stays in the folder."]);
  });
  it("says what is missing before it saves, and what the service refuses", async () => {
    await open(two);
    await press("Add test");
    expect(said()).toBe("Choose the module that the test starts with.");
    for (const [top, words] of [["two words", '"two words" cannot be the name of a module: it begins with a letter and has only letters, digits and _.'], ["module", "'module' is a word of the language. Choose another name."]]) {
      await write("Top module of the test", top!); await press("Add test");
      expect(said()).toBe(words);
    }
    await write("Top module of the test", "reset_tb");
    for (const [name, words] of [["  ", "Give the test a name."], ["RESET", 'Another test has the name "RESET". Choose another one.'], ["n".repeat(61), "The name is too long. It can have 60 characters."]]) {
      await write("Name of the test", name!); await press("Add test");
      expect(said()).toBe(words);
    }
    await write("Name of the test", "Again"); await tick("tb/reset_tb.sv"); await press("Add test");
    expect([said(), onSave.mock.calls.length]).toEqual(["reset_tb is in tb/reset_tb.sv, and this test does not read that file. Give it the tick.", 0]);
    await tick("tb/reset_tb.sv");
    onSave.mockRejectedValueOnce(new Error("The project file was changed outside this form."));
    await press("Add test");
    expect([said(), onClose.mock.calls.length]).toEqual(["The project file was changed outside this form.", 0]);
  });
  const choices = () => [...document.querySelectorAll<HTMLOptGroupElement>("optgroup")].map(group => [group.label, ...[...group.children].map(item => item.textContent)]);
  const enter = () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  it("a test that was removed is chosen and added again with its file, and the project is as it was", async () => {
    await open(withoutTest(two, "Reset"));
    expect(choices()).toEqual([["Tests", "counter_tb (tb/counter_tb.sv)"], ["No tests: nothing drives their inputs", "counter (rtl/counter.sv)"],
      ["Tests in files that the project does not use yet", "reset_tb (tb/reset_tb.sv)", "long_tb (tb/long_tb.sv)", "short_tb (tb/long_tb.sv)"]]);
    await write("Module for this test", "reset_tb");
    expect([field<HTMLSelectElement>("Module for this test").value, files()]).toEqual(["reset_tb", ["- tb/counter_tb.sv: every test reads it", "x tb/reset_tb.sv: is added to the test files"]]);
    await write("Name of the test", "Reset"); await press("Add test");
    expect(saved()).toEqual([two, "Added the test Reset. Simulate runs 2 tests now, one after the other."]);
  });
  it("a typed module brings its file along, and without the tick nothing is saved", async () => {
    await open(two);
    await write("Top module of the test", "long_tb");
    expect([files().at(-1), document.querySelector(".settings-warning")]).toEqual(["x tb/long_tb.sv: is added to the test files", null]);
    await tick("tb/long_tb.sv");
    const missing = "long_tb is in tb/long_tb.sv, which the project does not use yet. Give it the tick.";
    expect([files().at(-1), document.querySelector(".settings-warning")!.textContent]).toEqual(["- tb/long_tb.sv: the project does not use it yet", missing]);
    await press("Add test");
    expect([said(), onSave.mock.calls.length]).toEqual([missing, 0]);
    await tick("tb/long_tb.sv"); await press("Add test");
    expect(saved()[0]).toEqual(withTest(two, { name: "long_tb", top: "long_tb", files: ["tb/long_tb.sv"] }));
  });
  it("a tick at a file that the window does not show any more is not saved", async () => {
    vi.mocked(api.projectModules).mockResolvedValue({ complete: true, included: [], modules: [...MODULES, module("reset_tb", "old/reset_tb.sv")] });
    await open(one);
    await write("Module for this test", "reset_tb"); await tick("old/reset_tb.sv");
    await write("Module for this test", "counter_tb");
    expect(files()).toEqual(["- tb/counter_tb.sv: every test reads it"]);
    await press("Add test");
    expect(saved()[0]).toEqual({ ...one, simulation: { ...one.simulation, moreTests: [{ name: "counter_tb 2", top: "counter_tb" }] } });
    await write("Module for this test", "reset_tb");
    expect(files().slice(1)).toEqual(["- tb/reset_tb.sv: the project does not use it yet", "x old/reset_tb.sv: is added to the test files"]);
  });
  it("a second test in the file of the first one leaves that file to both", async () => {
    await open(listed(one, "tb/bus.sv"));
    await write("Module for this test", "counter_tb"); await tick("tb/bus.sv");
    expect(files()).toEqual(["- tb/counter_tb.sv: every test reads it", "x tb/bus.sv: only this test reads it"]);
    await press("Add test");
    expect(saved()[0].simulation).toEqual({ ...one.simulation, moreTests: [{ name: "counter_tb 2", top: "counter_tb", files: ["tb/bus.sv"] }] }); // so the first one has no files of its own
  });
  it("a module of the proof is offered for no test, and typed it is refused with a way out", async () => {
    vi.mocked(api.projectModules).mockResolvedValue({ complete: true, included: [], modules: [...MODULES, module("counter_proof", "formal/counter_proof.sv")] });
    await open({ ...one, digitalVerification: { formal: { sources: ["rtl/counter.sv", "formal/counter_proof.sv"], top: "counter_proof", depth: 20 } } });
    expect(choices().at(-1)).toEqual(["Tests in files that the project does not use yet", "reset_tb (tb/reset_tb.sv)", "long_tb (tb/long_tb.sv)", "short_tb (tb/long_tb.sv)"]);
    await write("Top module of the test", "counter_proof");
    expect(document.body.textContent).not.toContain("the project does not use yet. Give it the tick");
    await press("Add test");
    expect([said(), onSave.mock.calls.length]).toEqual(["counter_proof is in formal/counter_proof.sv, which is not one of the test files. Choose another module, or add this file under Test files in the project settings first.", 0]);
  });
  it("the only test reads every test file, also when the project file names one: no word about a tick that is not there", async () => {
    await open({ ...listed(one, "tb/reset_tb.sv"), simulation: { ...one.simulation!, files: ["tb/counter_tb.sv"] } }, 0);
    await write("Top module of the test", "reset_tb");
    expect(files()).toEqual([]);
    await press("Save");
    expect(saved()[0].simulation).toEqual({ ...one.simulation, top: "reset_tb", files: ["tb/counter_tb.sv"] });
  });
  it("a warning about a file is told to a screen reader, too", async () => {
    await open(two);
    await write("Top module of the test", "long_tb"); await tick("tb/long_tb.sv");
    expect(document.querySelector(".settings-warning")!.getAttribute("role")).toBe("status");
  });
  it("a module that two such files have needs a choice", async () => {
    vi.mocked(api.projectModules).mockResolvedValue({ complete: true, included: [], modules: [...MODULES, module("reset_tb", "old/reset_tb.sv")] });
    await open(one);
    expect(choices()[2]![1]).toBe("reset_tb (tb/reset_tb.sv and old/reset_tb.sv)");
    await write("Module for this test", "reset_tb");
    expect(files()).toEqual(["- tb/counter_tb.sv: every test reads it", "- tb/reset_tb.sv: the project does not use it yet", "- old/reset_tb.sv: the project does not use it yet"]);
    const both = "2 files that the project does not use yet have a module reset_tb: tb/reset_tb.sv and old/reset_tb.sv. Give one of them the tick.";
    expect(document.querySelector(".settings-warning")!.textContent).toBe(both);
    await press("Add test");
    expect([said(), onSave.mock.calls.length]).toEqual([both, 0]);
    await tick("tb/reset_tb.sv"); await tick("old/reset_tb.sv"); await press("Add test");
    expect([said(), onSave.mock.calls.length]).toEqual([both, 0]);
    await tick("tb/reset_tb.sv"); await press("Add test");
    expect(saved()[0].simulation!.moreTests).toEqual([{ name: "reset_tb", top: "reset_tb", files: ["old/reset_tb.sv"] }]);
  });
  it("adds no test whose module is nowhere, and waits until the modules are read", async () => {
    let answer = (_found: ProjectModules) => undefined as void;
    vi.mocked(api.projectModules).mockReturnValue(new Promise(done => { answer = done; }));
    await open(two);
    await write("Top module of the test", "gone_tb");
    expect(button("Add test").getAttribute("aria-disabled")).toBe("true");
    await enter();
    expect([said(), onSave.mock.calls.length]).toEqual(["Wait until the modules of the project are read.", 0]);
    await act(async () => { answer({ complete: true, included: [], modules: MODULES }); await new Promise(done => setTimeout(done, 0)); });
    expect(said()).toBeUndefined();
    await press("Add test");
    expect([said(), onSave.mock.calls.length]).toEqual(["No Verilog file of the project has a module gone_tb. Check the name, or write the test file and save it first.", 0]);
  });
  it("the only test of a project can start in such a file, too, and the project file gets no new word", async () => {
    await open(one, 0);
    await write("Module for this test", "reset_tb");
    expect(files()).toEqual(["x tb/reset_tb.sv: is added to the test files"]);
    await press("Save");
    expect(saved()).toEqual([{ ...listed(one, "tb/reset_tb.sv"), simulation: { ...one.simulation, top: "reset_tb" } }, "The simulation starts with reset_tb now."]);
  });
  it("the only test gets no name, also when its module has more characters than a name can have", async () => {
    const long = `very_${"long_".repeat(12)}tb`;
    vi.mocked(api.projectModules).mockResolvedValue({ complete: true, included: [], modules: [...MODULES, module(long, "tb/counter_tb.sv")] });
    await open(one, 0);
    await write("Top module of the test", long); await press("Save");
    expect(saved()[0].simulation).toEqual({ ...one.simulation, top: long });
  });
  it("Enter goes past no reason that switches the button off", async () => {
    let many = one;
    for (let number = 1; number < 64; number++) many = withTest(many, { name: `T${number}`, top: "counter_tb" });
    await open(many);
    await write("Top module of the test", "counter_tb"); await enter();
    expect([button("Add test").getAttribute("aria-disabled"), said(), onSave.mock.calls.length]).toEqual(["true", "A project can have 64 tests.", 0]);
  });
  it("a name that is typed and taken back is no change", async () => {
    await open(withoutTest(withTest(two, { name: "Long run", top: "long_tb", files: ["tb/long_tb.sv"] }), "counter_tb"), 0);
    await write("Name of the test", "R");
    expect([field<HTMLSelectElement>("Test").disabled, button("Save").getAttribute("aria-disabled")]).toEqual([true, null]);
    await write("Name of the test", "Reset");
    expect([field<HTMLSelectElement>("Test").disabled, button("Save").getAttribute("aria-disabled")]).toEqual([false, "true"]);
  });
  const number = "Random number of the test";
  it("a test gets a new random number each time, or none", async () => {
    await open(two, 1);
    expect([field<HTMLSelectElement>(number).value, [...field(number).children].map(item => item.textContent), document.querySelector("details")!.open]).toEqual(["none", ["None", "The same each time", "A new one each time"], false]);
    await write(number, "new");
    expect([document.querySelector("details")!.textContent!.includes("After a failure the same number is taken again until the test passes."), document.querySelector("pre")]).toEqual([true, null]);
    await press("Save");
    const next = saved()[0];
    expect([next.simulation!.moreTests, saved()[1]]).toEqual([[{ ...reset, seed: "new" }], "Changed the test Reset."]);
    await act(async () => root!.unmount()); document.body.innerHTML = "";
    await open(next, 1);
    expect([field<HTMLSelectElement>(number).value, document.querySelector("details")!.open]).toEqual(["new", true]);
    await write(number, "none"); await press("Save");
    expect(saved()[0]).toEqual(two);
  });
  it("or the same one each time, from the whole range, that can be typed", async () => {
    await open(two, 1);
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    await write(number, "same"); random.mockRestore();
    expect(field<HTMLInputElement>("The number").value).toBe("1073741824");
    for (const wrong of ["0", "2147483648", "1.5", ""]) {
      await write("The number", wrong);
      expect([wrong, button("Save").getAttribute("aria-disabled")]).toEqual([wrong, "true"]);
      await enter();
      expect([said()!.startsWith("The number: "), onSave.mock.calls.length]).toEqual([true, 0]);
    }
    // A wrong number that is not asked for any more keeps nothing back.
    await write(number, "new");
    expect(button("Save").getAttribute("aria-disabled")).not.toBe("true");
    await write(number, "same"); await write("The number", "48213"); await press("Save");
    expect(saved()[0].simulation!.moreTests).toEqual([{ ...reset, seed: 48213 }]);
  });
  it("says in Icarus what the test has to do with the number", async () => {
    await open(two, 1);
    await write("Simulator of the test", "icarus");
    expect(document.querySelector("pre")).toBeNull();
    await write(number, "new");
    expect(document.querySelector("pre")!.textContent).toBe('integer seed;  // in the module\nif (!$value$plusargs("seed=%d", seed)) seed = 1;  // at the beginning of its initial block');
    expect(document.querySelector("details")!.textContent).toContain("In Icarus Verilog the number changes something only when the test reads it.");
  });
  it("takes options, one in a line, and says which one is wrong", async () => {
    await open(two, 1);
    const long = `+${"A".repeat(200)}`, both = "The test has a random number and the option +seed. Use one of them.";
    for (const [text, words] of [["LEN=20", '"LEN=20" cannot be an option.'], ["+OK\n+MSG=two words", '"+MSG=two words" cannot be an option.'], ["+verilator+seed+5", '"+verilator+seed+5" cannot be an option.'], [long, "An option can have 200 characters."],
      [Array.from({ length: 33 }, (_, at) => `+A${at}`).join("\n"), "A test can have 32 options."]]) {
      await write("Options of the test", text!); await press("Save");
      expect([said()!.startsWith(words!), onSave.mock.calls.length], said()).toEqual([true, 0]);
    }
    await write("Options of the test", "+seed=5"); await write(number, "new"); await press("Save");
    expect([said(), onSave.mock.calls.length]).toEqual([both, 0]);
    await write(number, "none"); await write("Options of the test", "  +LEN=20 \n\n+FILE=data/a-b_c.mem\n+T=1:2,3@4\n"); await press("Save");
    expect(saved()[0].simulation!.moreTests).toEqual([{ ...reset, plusargs: ["+LEN=20", "+FILE=data/a-b_c.mem", "+T=1:2,3@4"] }]);
  });
  it("the only test of a project can have both, and nothing else changes", async () => {
    await open(one, 0);
    await write("Options of the test", "+LEN=x y"); await press("Save");
    expect(said()).toContain('"+LEN=x y" cannot be an option.');
    await write("Options of the test", "+LEN=20"); await write(number, "new"); await press("Save");
    expect(saved()).toEqual([{ ...one, simulation: { ...one.simulation, plusargs: ["+LEN=20"], seed: "new" } }, "The settings of the test are saved."]);
  });
  it("a new name or another file keeps the options and the number of a test", async () => {
    const numbered = withTest(two, { ...reset, plusargs: ["+LEN=20"], seed: 5 }, 1);
    await open(numbered, 1);
    expect(field<HTMLTextAreaElement>("Options of the test").value).toBe("+LEN=20");
    await write("Name of the test", "Reset twice"); await press("Save");
    expect(saved()[0].simulation!.moreTests).toEqual([{ ...reset, name: "Reset twice", plusargs: ["+LEN=20"], seed: 5 }]);
  });
  it("takes a name of a module that no file shows, for example one from a macro", async () => {
    vi.mocked(api.projectModules).mockRejectedValue(new Error("no answer"));
    await open(two);
    await write("Top module of the test", "made_tb"); await press("Add test");
    expect(saved()[0].simulation!.moreTests![1]).toEqual({ name: "made_tb", top: "made_tb" });
  });
});
