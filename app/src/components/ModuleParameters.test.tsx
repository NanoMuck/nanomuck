// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ModuleParameter, type ModuleParameters as Seen, moduleParameters } from "../api/moduleParametersClient";
import { ModuleParameters, useModuleParameters } from "./ModuleParameters";

vi.mock("../api/moduleParametersClient", () => ({ moduleParameters: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const parameter = (extra: Partial<ModuleParameter> = {}): ModuleParameter => ({ name: "WIDTH", type: "int", source: "8", number: 8, line: 4, why: null, ...extra });
const plain: Seen = { module: "counter", unread: null, blocked: null, parameters: [parameter()], gone: [], tests: [] };
const SAID = "counter_tb tests counter with WIDTH 8, not with 16.";
const needs = { test: "counter_tb", said: SAID, missing: ["WIDTH"], fixed: [] as string[], moved: [] as string[], listed: false, lines: ["parameter int WIDTH = 8;"], old: "", hand: "#(.WIDTH(WIDTH))" };
let root: Root, host: HTMLElement, held: unknown, problem: string | null;

/** The form as Project settings holds it: the draft goes to the service, and its answer comes back. */
function Window({ start }: { start: unknown }) {
  const [value, setValue] = useState(start), [draft, setDraft] = useState<Record<string, unknown>>({ design: { parameters: start } });
  const known = useModuleParameters("demo/counter.nanomuck", draft);
  held = value;
  return <ModuleParameters {...known} value={value} change={next => { setValue(next); setDraft({ design: { parameters: next } }); }} onProblem={said => { problem = said; }} />;
}
const later = (ms = 300) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function show(start: unknown, answer: Seen | Error | ((draft: { design: { parameters?: Record<string, number> } }) => Seen)) {
  vi.mocked(moduleParameters).mockImplementation(async (_path, draft) => { if (answer instanceof Error) throw answer; return typeof answer === "function" ? answer(draft as never) : answer; });
  await act(async () => root.render(<Window start={start} />));
  await later();
}
const field = (name = "WIDTH") => host.querySelector<HTMLInputElement>(`[aria-label="Value of ${name}"]`)!;
const button = (text: string) => [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === text);
const press = (text: string) => act(async () => { button(text)!.focus(); button(text)!.click(); });
async function type(text: string, leave = true) {
  await act(async () => { field().focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), text); field().dispatchEvent(new Event("input", { bubbles: true })); });
  if (leave) await act(async () => field().blur());
}
beforeEach(() => { vi.useFakeTimers(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); problem = null; });
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); vi.clearAllMocks(); document.body.innerHTML = ""; });

describe("the parameters of the top module", () => {
  it("shows what the source has, and an empty field while nothing else is set", async () => {
    await act(async () => root.render(<Window start={undefined} />));
    expect(host.textContent).toBe("Reading the parameters of the design…");
    await show(undefined, plain);
    expect(host.querySelector("li")!.textContent).toBe("WIDTH8 in the source");
    expect([field().value, field().placeholder, held, problem]).toEqual(["", "8", undefined, null]);
    expect(host.textContent).not.toContain("Use 8 of the source");
  });

  it("writes another value, and none that the source has already", async () => {
    await show(undefined, plain);
    await type("16");
    expect(held).toEqual({ WIDTH: 16 });
    await type("8", false);
    expect(field().value).toBe("8"); // 80 can still be typed
    await type("80");
    expect(held).toEqual({ WIDTH: 80 });
    await type("8");
    expect([held, field().value]).toEqual([undefined, ""]);
  });

  it("takes the setting away with its last value, from the field and with the button", async () => {
    await show({ WIDTH: 16, DEPTH: 4 }, { ...plain, parameters: [parameter(), parameter({ name: "DEPTH", source: "2", number: 2 })] });
    await type("");
    expect(held).toEqual({ DEPTH: 4 });
    await press("Use 2 of the source for DEPTH");
    expect(held).toBeUndefined();
    expect(document.activeElement).toBe(field("DEPTH")); // the button is gone, and the cursor stays in its row
  });

  it("has a button of its own name for each of two parameters with the same value", async () => {
    await show({ WIDTH: 16, DEPTH: 4 }, { ...plain, parameters: [parameter(), parameter({ name: "DEPTH" })] });
    const names = [...host.querySelectorAll("li button")].map(item => [item.textContent, item.getAttribute("aria-label")]);
    expect(names).toEqual([["Use 8 of the source", "Use 8 of the source for WIDTH"], ["Use 8 of the source", "Use 8 of the source for DEPTH"]]);
  });

  it("holds the settings back while a field has no whole number", async () => {
    await show(undefined, plain);
    for (const wrong of ["abc", "-1", "1.5", "2147483648"]) {
      await type(wrong);
      expect(problem, wrong).toContain("Value of WIDTH: ");
      expect(field().getAttribute("aria-invalid"), wrong).toBe("true");
      expect(held, wrong).toBeUndefined();
    }
    await type("16");
    expect([problem, held]).toEqual([null, { WIDTH: 16 }]);
  });

  it("says what is wrong with values that were written as text", async () => {
    for (const [value, said] of [[{ WIDTH: "16" }, "WIDTH: Write a whole number from 0 to 2147483647."], [{ DEPTH: 1.5 }, "DEPTH: Write a whole number from 0 to 2147483647."], [[16], "These are no names with numbers. Correct them under Edit as text."]] as const) {
      await act(async () => root.unmount()); root = createRoot(host);
      await show(value, plain);
      expect(problem).toBe(said);
    }
  });

  it("asks the service once for what was typed, with the settings of the window", async () => {
    await show(undefined, plain);
    vi.mocked(moduleParameters).mockClear();
    await type("1", false); await type("16", false);
    await later();
    expect(vi.mocked(moduleParameters).mock.calls).toEqual([["demo/counter.nanomuck", { design: { parameters: { WIDTH: 16 } } }]]);
  });

  it("says that there is nothing to set", async () => {
    await show(undefined, { ...plain, parameters: [] });
    expect(host.textContent).toBe("counter has no parameters.");
  });

  it("puts the reason in the place of the field for a parameter that is no whole number", async () => {
    const why = "INIT of counter is a text. NanoMuck can set whole numbers only.";
    await show({ INIT: 1 }, { ...plain, parameters: [parameter({ name: "INIT", source: '"a"', number: null, why })] });
    expect(host.querySelector("li")!.textContent).toBe(`INIT"a" in the source${why}Take out INIT`);
    expect(field("INIT")).toBeNull();
    await press("Take out INIT");
    expect(held).toBeUndefined();
  });

  it("asks again by itself after the service did not answer, and stops when the window closes", async () => {
    await show({ WIDTH: 24 }, new Error("NanoMuck's service does not answer. Try again in a moment."));
    expect(host.textContent).toContain("WIDTH is 24 here.");
    await later(5100);
    expect(moduleParameters).toHaveBeenCalledTimes(2);
    vi.mocked(moduleParameters).mockResolvedValue(plain);
    await later(5100);
    expect(field().value).toBe("24");
    expect(host.textContent).not.toContain("does not answer");
    await later(20_000);
    expect(moduleParameters).toHaveBeenCalledTimes(3);
    vi.mocked(moduleParameters).mockRejectedValue(new Error("gone"));
    await type("32");
    await later();
    await act(async () => root.render(null));
    await later(20_000);
    expect(moduleParameters).toHaveBeenCalledTimes(4);
  });

  it("lets a person take a value out that the source does not know, also when nothing can be read", async () => {
    await show({ DEPTH: 4 }, draft => ({ ...plain, gone: draft.design.parameters ? [{ name: "DEPTH", said: "counter has no parameter DEPTH." }] : [] }));
    expect(host.textContent).toContain("counter has no parameter DEPTH.Remove");
    await press("Remove DEPTH");
    expect(held).toBeUndefined();
    expect(host.textContent).not.toContain("DEPTH");
    expect(host.contains(document.activeElement)).toBe(true);
    const unread = "NanoMuck could not read the parameters of counter.";
    for (const answer of [{ ...plain, parameters: [], unread, gone: [{ name: "WIDTH", said: null }] }, new Error(unread)]) {
      await act(async () => root.unmount()); root = createRoot(host);
      await show({ WIDTH: 16 }, answer);
      expect(host.textContent).toBe(`${unread}WIDTH is 16 here.Remove`);
      await press("Remove WIDTH");
      expect(held).toBeUndefined();
    }
  });

  it("says at once what stops every run, and only while there is a value", async () => {
    const blocked = "Tiny Tapeout builds from your source and does not know WIDTH 16. Write WIDTH = 16 into src/counter.sv, and take it out of Project settings, RTL inputs.";
    await show(undefined, draft => ({ ...plain, blocked: draft.design.parameters ? blocked : null }));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await type("16"); await later();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(blocked);
    await press("Use 8 of the source for WIDTH");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("what a test needs", () => {
  const shown = async (need: Partial<typeof needs> = {}) => { await show({ WIDTH: 16 }, { ...plain, tests: [{ ...needs, ...need }] }); return host.querySelector<HTMLElement>('[aria-label="What counter_tb needs"]')!; };

  it("names the two lines, what follows from them and the other way", async () => {
    const said = (await shown()).textContent!;
    for (const part of [SAID, "Add on a line of its own below module counter_tb:parameter int WIDTH = 8;", "Write behind the name counter there:", "#(.WIDTH(WIDTH))", "the signals and the expected values of the test have to follow WIDTH, too.", "Or make a new test from the pins"]) expect(said).toContain(part);
  });

  it("copies each of them", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await shown();
    await press("Copy the parameter for counter_tb"); await press("Copy what counter_tb hands on");
    expect(writeText.mock.calls).toEqual([["parameter int WIDTH = 8;"], ["#(.WIDTH(WIDTH))"]]);
    expect(button("Copy what counter_tb hands on")!.textContent).toBe("Copied");
  });

  it("says where each part goes when the test has a list in its head or behind the module", async () => {
    const writeText = vi.fn(async () => {}), old = "#(.WIDTH(8), .STEP(4))", hand = "#(.WIDTH(WIDTH), .STEP(4), .DEPTH(DEPTH))";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const said = (await shown({ listed: true, lines: ["parameter int WIDTH = 8", "parameter int DEPTH = 2"], old, hand })).textContent!;
    expect(said).toContain("Add to the list #( ... ) behind the name counter_tb, with a comma between two parameters:parameter int WIDTH = 8,\nparameter int DEPTH = 2");
    expect(said).toContain(`Write behind the name counter there, in place of ${old}:${hand}`);
    await press("Copy the parameter for counter_tb"); await press("Copy what counter_tb hands on");
    expect(writeText.mock.calls).toEqual([["parameter int WIDTH = 8,\nparameter int DEPTH = 2"], [hand]]);
    await act(async () => root.unmount()); root = createRoot(host);
    expect((await shown({ lines: ["parameter int WIDTH = 8;", "parameter int DEPTH = 2;"] })).textContent).toContain("Add each on a line of its own below module counter_tb:parameter int WIDTH = 8;\nparameter int DEPTH = 2;");
  });

  it("asks for one step when a parameter stands below the list, and for none when the reason stands there", async () => {
    const box = await shown({ listed: true, moved: ["WIDTH"], lines: [], hand: "" });
    expect(box.textContent).toContain("Move WIDTH into the list #( ... ) behind the name counter_tb, without the semicolon. Below such a list nothing outside can set it.");
    expect([box.textContent!.includes("localparam"), box.textContent!.includes("Write behind"), box.querySelectorAll("button").length]).toEqual([false, false, 0]);
    await act(async () => root.unmount()); root = createRoot(host);
    const why = "NanoMuck cannot see which WIDTH counter_tb tests. NanoMuck sees no counter in counter_tb. Put counter straight into the test.";
    const none = await shown({ said: why, lines: [], hand: "" });
    expect([none.querySelector("p")!.textContent, none.querySelectorAll("button").length, none.querySelectorAll("p").length]).toEqual([why, 0, 2]);
  });

  it("does not ask for a parameter that is there, and names a fixed one that is in the way", async () => {
    expect((await shown({ lines: [] })).textContent).not.toMatch(/\bAdd\b/);
    await act(async () => root.unmount()); root = createRoot(host);
    expect((await shown({ fixed: ["WIDTH"] })).textContent).toContain("Take the localparam WIDTH out of counter_tb.");
  });

  it("is quiet without a value", async () => {
    await show(undefined, { ...plain, tests: [needs] });
    expect(host.textContent).not.toContain(SAID);
  });
});
