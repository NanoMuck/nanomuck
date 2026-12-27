// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { AnalogWorkbench, openAnalysisSettings } from "./AnalogWorkbench";
import { api } from "../api/client";
import type { PdkNode, ProcessNode, ProjectInfo } from "../types";
import { unsavedWork } from "../ide/unsaved";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function setup(more: Partial<NonNullable<ProjectInfo["descriptor"]["analog"]>> = {}) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), apply = vi.fn();
  const project = { root: "lab", descriptorPath: "lab/design.sbproj", descriptor: { schemaVersion: 1, name: "lab", analog: { engine: "ngspice", netlist: "analog/test.cir", analysis: { type: "ac", source: "VPWM", start: "1", stop: "1meg", points: 40, signals: ["v(out)"] }, ...more } } } as ProjectInfo;
  const render = (next: ProjectInfo) => act(async () => root.render(<AnalogWorkbench project={next} busy={false} onApply={apply} onNative={() => {}} />));
  await render(project);
  const field = (name: string) => [...host.querySelectorAll("label")].find(label => label.firstChild?.textContent === name)!.querySelector<HTMLInputElement | HTMLSelectElement>("input,select")!;
  const set = async (name: string, value: string) => {
    const element = field(name);
    await act(async () => {
      const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    });
  };
  const save = host.querySelector<HTMLButtonElement>("button:not(.field-help-mark)")!;
  return { host, apply, field, set, save, project, render, close: async () => { await act(async () => root.unmount()); host.remove(); } };
}
it("blocks empty signals, normalizes spaces and never submits an empty signal name", async () => {
  const ui = await setup();
  try {
    await ui.set("Signals (space separated)", "   ");
    expect(ui.save.disabled).toBe(true); expect(ui.host.textContent).toContain("at least one signal");
    await act(async () => ui.save.click()); expect(ui.apply).not.toHaveBeenCalled();
    await ui.set("Signals (space separated)", "  v(out)   v(PWM)  ");
    await act(async () => ui.save.click());
    expect(ui.apply).toHaveBeenCalledWith(expect.objectContaining({ signals: ["v(out)", "v(PWM)"] }), "tt");
  } finally { await ui.close(); }
});
it("leads to the test in every corner only where somebody takes the way", async () => {
  const ui = await setup(), wanted = vi.fn();
  const button = () => [...ui.host.querySelectorAll("button")].find(one => one.textContent === "Test hot, cold, slow, fast…");
  try {
    expect(button()).toBeUndefined();
    const root = createRoot(ui.host.appendChild(document.createElement("div")));
    await act(async () => root.render(<AnalogWorkbench project={ui.project} busy={false} onApply={ui.apply} onNative={() => {}} onConditions={wanted} />));
    await act(async () => button()!.click());
    expect(wanted).toHaveBeenCalledOnce(); expect(ui.apply).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  } finally { await ui.close(); }
});
it("holds the test in every corner back while a setting is typed but not saved", async () => {
  const ui = await setup(), wanted = vi.fn(), own = ui.host.appendChild(document.createElement("div")), root = createRoot(own);
  const button = (name: string) => [...own.querySelectorAll("button")].find(one => one.textContent === name)!;
  const test = () => [button("Test hot, cold, slow, fast…").disabled, button("Test hot, cold, slow, fast…").title.split(" ").slice(0, 4).join(" ")];
  try {
    await act(async () => root.render(<AnalogWorkbench project={ui.project} busy={false} onApply={ui.apply} onNative={() => {}} onConditions={wanted} />));
    expect(test()).toEqual([false, "Runs this circuit with"]);
    const stop = [...own.querySelectorAll("label")].find(label => label.firstChild?.textContent === "Stop")!.querySelector("input")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(stop, "2meg"); stop.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(test()).toEqual([true, "Save these settings first."]);
    expect(own.querySelector(".aw-status")!.textContent).toBe("Run SPICE and Test hot, cold, slow, fast use the saved settings: save first.");
    await act(async () => button("Test hot, cold, slow, fast…").click());
    expect(wanted).not.toHaveBeenCalled();
    await act(async () => button("Discard changes").click());
    expect(test()[0]).toBe(false);
    await act(async () => root.unmount());
  } finally { await ui.close(); }
});
it("rejects empty or fractional AC points and missing required analysis fields", async () => {
  const ui = await setup();
  try {
    await ui.set("Points / decade", ""); expect(ui.save.disabled).toBe(true);
    await ui.set("Points / decade", "1.5"); expect(ui.save.disabled).toBe(true);
    await ui.set("Points / decade", "20"); expect(ui.save.disabled).toBe(false);
    await ui.set("Stop", ""); expect(ui.save.disabled).toBe(true);
  } finally { await ui.close(); }
});
it("a new DC sweep ends at the voltage of the project, and a value that was typed first stays", async () => {
  let answer: (body: unknown) => void = () => undefined;
  const asked = vi.fn((_url: string) => new Promise(resolve => { answer = body => resolve({ ok: true, json: async () => body }); }));
  vi.stubGlobal("fetch", asked);
  const ui = await setup();
  const answers = (highVolts: number | null) => act(async () => { answer({ highVolts, run: null, signals: [], more: 0 }); await new Promise(done => setTimeout(done, 0)); });
  try {
    expect(asked).not.toHaveBeenCalled(); // only a new sweep needs it
    await ui.set("Analysis", "dc"); await answers(5);
    expect(asked.mock.calls[0]![0]).toContain("/api/v1/mixed/defaults?descriptorPath=lab%2Fdesign.sbproj");
    expect(ui.field("Stop").value).toBe("5");
    await ui.set("Analysis", "ac"); await ui.set("Analysis", "dc");
    await ui.set("Stop", "2.5"); await answers(5);
    expect(ui.field("Stop").value).toBe("2.5");
    await ui.set("Analysis", "ac"); await ui.set("Analysis", "dc"); await answers(null);
    expect(ui.field("Stop").value).toBe("1.8");
  } finally { await ui.close(); vi.unstubAllGlobals(); }
});
it("keeps the actual source name through transient, AC and DC changes", async () => {
  const ui = await setup();
  try {
    await ui.set("Analysis", "transient");
    await ui.set("Analysis", "ac"); expect(ui.field("Source name").value).toBe("VPWM");
    await ui.set("Source name", "Vstim");
    await ui.set("Analysis", "dc"); expect(ui.field("Source name").value).toBe("Vstim");
  } finally { await ui.close(); }
});

it("checks values the way ngspice reads them and explains the problem", async () => {
  const { analysisProblem } = await import("./AnalogWorkbench");
  const transient = { type: "transient" as const, stop: "30m", step: "50u", signals: ["v(out)"] };
  expect(analysisProblem(transient, ["v(out)"])).toBe("");
  expect(analysisProblem({ ...transient, stop: "1 ms" }, ["v(out)"])).toContain("is not a SPICE number");
  expect(analysisProblem({ ...transient, step: "40m" }, ["v(out)"])).toBe("Step must be smaller than the stop time.");
  expect(analysisProblem({ ...transient, step: "0" }, ["v(out)"])).toBe("Step must be greater than 0.");
  expect(analysisProblem({ type: "dc", source: "Vin", start: "0", stop: "0", step: "0.1", signals: ["v(out)"] }, ["v(out)"])).toBe("Start and stop must differ.");
  for (const [start, stop] of [["0", "-1.8"], ["1.8", "0"]]) // a run refuses a falling sweep, so the form does too
    expect(analysisProblem({ type: "dc", source: "Vin", start, stop, step: "0.01", signals: ["v(out)"] }, ["v(out)"])).toBe(`Stop must be larger than start. Write Start ${stop} and Stop ${start}.`);
  expect(analysisProblem({ type: "ac", source: "Vin", start: "1k", stop: "10", points: 20, signals: ["v(out)"] }, ["v(out)"])).toContain("higher than the start");
  expect(analysisProblem({ type: "ac", source: "Vin", start: "0", stop: "1meg", points: 20, signals: ["v(out)"] }, ["v(out)"])).toContain("greater than 0");
});

it("shows units and interpreted values, marks unsaved changes and can discard them", async () => {
  const ui = await setup();
  try {
    const summary = ui.host.querySelector("summary")!.textContent!;
    expect(summary).toContain("AC response · VPWM 1 Hz – 1 MHz, 40 points/decade · plots v(out)");
    expect(ui.save.disabled).toBe(true);                                          // nothing to save yet
    expect(ui.host.textContent).toContain("Saved. Run SPICE uses these settings for test.cir.");
    await ui.set("Stop", "100k");
    expect(ui.field("Stop").closest("label")!.textContent).toContain("= 100 kHz");
    expect(ui.host.querySelector(".aw-dirty")).not.toBeNull();
    expect(ui.save.disabled).toBe(false);
    expect(ui.host.textContent).toContain("save first");
    await ui.set("Stop", "abc");
    expect(ui.field("Stop").getAttribute("aria-invalid")).toBe("true");
    expect(ui.save.disabled).toBe(true);
    const discard = [...ui.host.querySelectorAll("button")].find(button => button.textContent === "Discard changes")!;
    await act(async () => discard.click());
    expect(ui.field("Stop").value).toBe("1meg");
    expect(ui.host.querySelector(".aw-dirty")).toBeNull();
  } finally { await ui.close(); }
});

it("saves the form that the project file takes, and shows what the text means", async () => {
  const ui = await setup();
  try {
    await ui.set("Stop", "1e5");
    expect(ui.field("Stop").closest("label")!.textContent).toContain("= 100 kHz");
    await act(async () => ui.save.click());
    expect(ui.apply).toHaveBeenLastCalledWith(expect.objectContaining({ start: "1", stop: "100000" }), "tt");
    await ui.set("Stop", "20,5kHz");
    await act(async () => ui.save.click());
    expect(ui.apply).toHaveBeenLastCalledWith(expect.objectContaining({ stop: "20.5k" }), "tt");
    await ui.set("Stop", "1e6"); // the saved 1meg in another form
    expect(ui.host.querySelector(".aw-dirty")).toBeNull();
    expect(ui.save.disabled).toBe(true);
  } finally { await ui.close(); }
});

it("says at the field and under Save which number is wrong, and Discard takes it away", async () => {
  const ui = await setup();
  try {
    await ui.set("Stop", "1,000");
    expect(ui.field("Stop").closest("label")!.textContent).toContain('"1,000" can mean 1 or 1000.');
    expect(ui.host.querySelector('[role="alert"]')!.textContent).toContain('Stop: "1,000" can mean 1 or 1000.');
    await ui.set("Stop", "1meg");
    await ui.set("Points / decade", "");
    expect(ui.field("Points / decade").value).toBe("");
    expect(ui.host.querySelector('[role="alert"]')!.textContent).toBe("Points / decade: Enter a number.");
    expect(ui.host.querySelector(".aw-dirty")).not.toBeNull();
    const discard = [...ui.host.querySelectorAll("button")].find(button => button.textContent === "Discard changes")!;
    await act(async () => discard.click());
    expect(ui.field("Points / decade").value).toBe("40");
    expect(ui.host.querySelector('[role="alert"]')).toBeNull();
  } finally { await ui.close(); }
});

it("keeps typed settings, on the list of unsaved things, until the saved ones really change", async () => {
  const ui = await setup();
  const listed = () => unsavedWork().includes("Analog analysis settings");
  try {
    expect(listed()).toBe(false);
    await ui.set("Stop", "20k");
    expect(listed()).toBe(true);
    await ui.render(structuredClone(ui.project)); // something else of the project was saved
    expect(ui.field("Stop").value).toBe("20k");
    const saved = structuredClone(ui.project);
    saved.descriptor.analog!.analysis.stop = "20k";
    await ui.render(saved);
    expect(listed()).toBe(false);
    await ui.set("Stop", "30k");
    await ui.render({ ...structuredClone(saved), descriptorPath: "other/design.sbproj" }); // another project with the same settings
    expect(ui.field("Stop").value).toBe("20k");
    await ui.set("Points / decade", ""); // a wrong text is typed work too
    expect(listed()).toBe(true);
  } finally { await ui.close(); }
  expect(listed()).toBe(false);
});

it("names the circuit that is simulated: the drawing before the circuit file", async () => {
  const ui = await setup();
  try {
    expect(ui.host.querySelector("summary")!.textContent).toContain("Simulates analog/test.cir");
    expect(ui.host.querySelector("[role=status]")!.textContent).toBe("Saved. Run SPICE uses these settings for test.cir.");
    const analog = { ...ui.project.descriptor.analog!, schematic: "schematic/test.sch" };
    await ui.render({ ...ui.project, descriptor: { ...ui.project.descriptor, analog } });
    expect(ui.host.querySelector("summary")!.textContent).toContain("Simulates schematic/test.sch");
    expect(ui.host.querySelector("[role=status]")!.textContent).toBe("Saved. Run SPICE uses these settings for test.sch.");
  } finally { await ui.close(); }
});

it("can be opened from a message, with the cursor in the first field", async () => {
  const ui = await setup();
  try {
    const panel = ui.host.querySelector("details")!;
    expect(panel.open).toBe(false);
    await act(async () => openAnalysisSettings());
    expect(panel.open).toBe(true);
    expect(document.activeElement).toBe(ui.field("Analysis"));
  } finally { await ui.close(); }
});
it("stays open while a value is typed that is for a moment the saved one, and after a save", async () => {
  const ui = await setup();
  try {
    const form = ui.host.querySelector("details")!, start = ui.field("Start").value;
    expect(form.open).toBe(false);
    await ui.set("Start", `${start}5`);
    expect(form.open).toBe(true);
    await ui.set("Start", start); // one letter taken back: the same as saved
    expect(form.open).toBe(true);
    await ui.set("Start", `${start}0`);
    await act(async () => ui.save.click());
    expect(form.open).toBe(true);
  } finally { await ui.close(); }
});
describe("the mixed corners", () => {
  const kits = [
    { id: "sky130A", fastTransistor: { sf: "n", fs: "p" } }, { id: "gf180mcuD", fastTransistor: { sf: "p", fs: "n" } },
    { id: "ihp-sg13g2" }, // an older service does not say it
  ] as unknown as ProcessNode[];
  const opened = async (pdk: string, answer: () => Promise<ProcessNode[]>) => {
    const asked = vi.spyOn(api, "processNodes").mockImplementation(answer);
    const ui = await setup({ pdk: pdk as PdkNode, corner: "sf" }), before = asked.mock.calls.length;
    await act(async () => { openAnalysisSettings(); await new Promise(done => setTimeout(done, 0)); });
    const words = () => [...(ui.field("PDK corner") as HTMLSelectElement).options].slice(3).map(option => option.textContent);
    return { ui, asked, before, words, close: async () => { await ui.close(); asked.mockRestore(); } };
  };
  it.each([
    ["sky130A", ["Fast n / slow p (sf)", "Slow n / fast p (fs)"]],
    ["gf180mcuD", ["Slow n / fast p (sf)", "Fast n / slow p (fs)"]],
    ["ihp-sg13g2", ["sf", "fs"]],
    ["a-kit-of-tomorrow", ["sf", "fs"]],
  ])("in %s they read as its models do", async (pdk, expected) => {
    const { ui, before, words, close } = await opened(pdk, async () => kits);
    try {
      expect(before).toBe(0); // a closed panel does not wake Linux
      expect(words()).toEqual(expected);
      expect((ui.field("PDK corner") as HTMLSelectElement).value).toBe("sf");
    } finally { await close(); }
  });
  it("claim nothing while the service has not answered, and ask again when the panel opens again", async () => {
    let fails = true;
    const { ui, asked, words, close } = await opened("sky130A", async () => { if (fails) throw new Error("no answer"); return kits; });
    try {
      expect(words()).toEqual(["sf", "fs"]);
      fails = false;
      const panel = ui.host.querySelector("details")!, wait = () => new Promise(done => setTimeout(done, 0));
      await act(async () => { panel.open = false; await wait(); });
      await act(async () => { panel.open = true; await wait(); });
      expect(words()).toEqual(["Fast n / slow p (sf)", "Slow n / fast p (fs)"]);
      await act(async () => { panel.open = false; await wait(); });
      await act(async () => { panel.open = true; await wait(); });
      expect(asked).toHaveBeenCalledTimes(2); // once known, it stays
    } finally { await close(); }
  });
});
it("saves the open file before it starts the layout from the drawing", async () => {
  const ui = await setup();
  const order: string[] = [];
  vi.spyOn(api, "canStartLayout").mockResolvedValue({ possible: true, reason: null });
  vi.spyOn(api, "startLayoutFromDrawing").mockImplementation(async () => { order.push("start"); return { source: "layout/a.mag", placed: 1, missing: [], ideal: [], simulation: [], kept: [] }; });
  const project = { ...ui.project, descriptor: { ...ui.project.descriptor, layout: { source: "layout/a.mag", cell: "a", pdk: "gf180mcuD", reference: { spice: "a.sch", cell: "a" } } } } as unknown as ProjectInfo;
  const host = document.body.appendChild(document.createElement("div")), root = createRoot(host);
  try {
    await act(async () => root.render(<AnalogWorkbench project={project} busy={false} onApply={() => {}} onNative={() => {}} beforeLayoutStart={async () => { order.push("save"); }} />));
    await act(async () => [...host.querySelectorAll("button")].find(item => item.textContent === "Start the layout from the drawing")!.click());
    expect(order).toEqual(["save", "start"]);
  } finally { await act(async () => root.unmount()); host.remove(); await ui.close(); vi.restoreAllMocks(); }
});

it("sets the temperature of the circuit in degrees Celsius, and an empty field leaves it to the circuit", async () => {
  const ui = await setup();
  try {
    // The range and what an empty field means stand there whatever is typed: a wrong entry is not an empty field.
    for (const typed of ["", "25", "-150", "abc", "-", "300"]) { // the last one is most often meant in kelvin
      await ui.set("Temperature", typed);
      expect(ui.field("Temperature").closest("label")!.querySelector("small")!.textContent, typed).toBe("-100 to 250; empty: that of the circuit file, or 27");
    }
    expect(ui.save.disabled).toBe(true);
    await ui.set("Temperature", "-40");
    await ui.set("Analysis", "transient"); // another kind keeps it
    await act(async () => ui.save.click());
    const saved = { type: "transient", step: "1u", stop: "10m", signals: ["v(out)"], temperature: -40 };
    expect(ui.apply).toHaveBeenLastCalledWith(saved, "tt");
    await ui.render({ ...ui.project, descriptor: { ...ui.project.descriptor, analog: { ...ui.project.descriptor.analog!, analysis: saved as never } } });
    expect(ui.host.querySelector("summary")!.textContent).toContain(" · -40 °C · plots v(out)");
    expect(ui.save.disabled).toBe(true); // nothing changed
    await ui.set("Temperature", "");
    await act(async () => ui.save.click());
    expect(JSON.parse(JSON.stringify(ui.apply.mock.lastCall![0]))).toEqual({ type: "transient", step: "1u", stop: "10m", signals: ["v(out)"] });
  } finally { await ui.close(); }
});

it("says that Monte Carlo runs with the same settings, where it is set up", async () => {
  const said = "Monte Carlo uses these settings too: every sample runs this analysis up to this stop.";
  const ui = await setup();
  try {
    expect(ui.host.textContent).not.toContain("Monte Carlo");
    await ui.render({ ...ui.project, descriptor: { ...ui.project.descriptor, monteCarlo: { samples: 20, seed: 1, measurements: [] } } } as unknown as ProjectInfo);
    expect(ui.host.textContent).toContain(said);
  } finally { await ui.close(); }
});
