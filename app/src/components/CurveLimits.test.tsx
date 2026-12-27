// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import schema from "../../../schemas/project.schema.json";
import { api } from "../api/client";
import { circuitNames } from "../ide/circuitNodes";
import type { ProjectInfo } from "../types";
import { CurveLimits, limitHint, limitProblem, otherSpread } from "./CurveLimits";
import { ProjectSettingsPanel, type SettingSchema } from "./ProjectSettingsPanel";

vi.mock("../api/client", () => ({ api: { settingsSchema: vi.fn(), openProject: vi.fn(), saveSettings: vi.fn(), readFile: vi.fn(), writeFile: vi.fn(), files: vi.fn() } }));
// @ts-ignore Node built-ins have no types here.
const { readFileSync } = await import("node:fs");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
afterEach(async () => { await act(async () => root?.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });

type Descriptor = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const example = (name: string) => JSON.parse(readFileSync(`../examples/${name}/${name}.sbproj`, "utf8") as string) as Descriptor;
const rc = () => example("rc-transient");
const field = (label: string) => document.querySelector<HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
const button = (words: string) => [...document.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === words || item.textContent === words)!;
async function write(label: string, value: string) {
  const element = field(label);
  if (!element) throw new Error(`no field ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const click = (words: string) => act(async () => { button(words).click(); });
const tick = (words: string) => act(async () => { [...document.querySelectorAll("label")].find(item => item.textContent === words)!.querySelector("input")!.click(); });
const held = () => document.querySelector('[aria-label="Fields to correct"]')?.textContent ?? "";
async function open(descriptor: Descriptor) {
  const project = { root: "demo", descriptorPath: "demo/rc.sbproj", descriptor } as unknown as ProjectInfo;
  vi.mocked(api.settingsSchema).mockResolvedValue(schema as unknown as SettingSchema);
  vi.mocked(api.openProject).mockResolvedValue(project);
  vi.mocked(api.saveSettings).mockResolvedValue(project);
  const place = document.createElement("div"); document.body.append(place);
  root = createRoot(place);
  await act(async () => root!.render(<ProjectSettingsPanel project={project} beforeSave={async () => {}} onSaved={async () => {}} onClose={() => {}} />));
}
async function saved(): Promise<Descriptor> {
  await click("Validate & apply");
  expect(vi.mocked(api.saveSettings)).toHaveBeenCalledTimes(1);
  return JSON.parse(JSON.stringify(vi.mocked(api.saveSettings).mock.calls[0][1])) as Descriptor;
}

describe("limits and Monte Carlo in the project settings", () => {
  it("a limit is made with fields, and the project file gets the form that it takes", async () => {
    const descriptor = rc(); delete descriptor.analog.checks;
    await open(descriptor);
    await tick("Set: Limits on the curves checks");
    expect(held()).toContain("analog.checks — Add a limit, or take the tick away.");
    await click("Add a limit");
    expect([field("Name, limit 1").value, field("Signal, limit 1").value]).toEqual(["Limit 1", "v(out)"]);
    expect(held()).toContain("Limit 1: Say at which point, for example 5m.");
    expect(document.querySelector(".curve-limit")!.textContent).toContain("Say at which point"); // it says so, and not in red: nothing is wrong yet
    expect(document.querySelector(".curve-limit .runtime-error")).toBeNull();
    await write("At, limit 1", "5ms");
    expect(held()).toContain("Limit 1: Fill in At least or At most. One of them is enough.");
    expect(button("Validate & apply").getAttribute("aria-disabled")).toBe("true");
    await write("At least, limit 1", "0,9");
    await write("Name, limit 1", "Charged after five time constants");
    expect(held()).toBe("");
    expect((await saved()).analog.checks).toEqual([{ name: "Charged after five time constants", signal: "v(out)", at: "5m", minimum: 0.9 }]);
  });

  it.each(["rc-transient", "pwm-analog-lab", "sine-dac", "sky130-ota"])("the limits and measurements of the sample %s stand in the fields and are not changed by looking", async name => {
    const descriptor = example(name);
    await open(descriptor);
    expect(held()).toBe("");
    expect(document.querySelectorAll('[aria-label^="Limit "][role="group"]')).toHaveLength(descriptor.analog.checks.length + (descriptor.layout?.postLayout?.checks?.length ?? 0));
    expect(document.querySelectorAll('[aria-label^="Measurement "][role="group"]')).toHaveLength(descriptor.monteCarlo?.measurements.length ?? 0);
    expect(document.body.textContent).not.toContain("Requires rerun after applying");
    expect(document.querySelectorAll(".curve-limit .settings-warning, .curve-limit .runtime-error")).toHaveLength(0);
  });

  it("a range that is typed turns red when its field is left, not after the first digit", async () => {
    const descriptor = rc();
    descriptor.analog.checks = [{ name: "Stays high", signal: "v(out)", from: "0", to: "5m", statistic: "minimum", minimum: 0.9 }];
    await open(descriptor);
    const from = field("From, limit 1") as HTMLInputElement, red = () => document.querySelector(".curve-limit .runtime-error")?.textContent ?? "";
    await act(async () => { from.focus(); }); await write("From, limit 1", "1");
    expect(held()).toContain("The range must end after its beginning.");
    expect(red()).toBe("");
    await act(async () => { from.blur(); });
    expect(red()).toBe("The range must end after its beginning.");
    await act(async () => { from.focus(); }); await write("From, limit 1", "1m"); await act(async () => { from.blur(); });
    expect([held(), red()]).toEqual(["", ""]);
  });

  it("a list takes the choice as a browser reports it: first input, then change", async () => {
    const descriptor = rc();
    descriptor.analog.checks = [{ name: "Settled", signal: "v(out)", at: "5m", minimum: 0.9 }];
    await open(descriptor);
    for (const [label, value] of [["What is read, limit 1", "minimum"], ["Analysis, limit 1", "dc"]]) {
      const list = field(label) as unknown as HTMLSelectElement;
      await act(async () => { list.focus(); });
      list.value = value;
      await act(async () => { list.dispatchEvent(new Event("input", { bubbles: true })); });
      await act(async () => { list.dispatchEvent(new Event("change", { bubbles: true })); });
      expect((field(label) as unknown as HTMLSelectElement).value).toBe(value);
    }
  });

  it("a row that is wrong when the settings open holds them back from the start", async () => {
    const descriptor = rc();
    descriptor.analog.checks = [{ name: "Settled", signal: "v(out)", from: "5m", to: "1m", statistic: "mean", minimum: 0.9 }];
    descriptor.monteCarlo.measurements[0].name = "peak output";
    await open(descriptor);
    expect(held()).toContain("analog.checks — Limit 1: The range must end after its beginning.");
    expect(held()).toContain("monteCarlo.measurements — Measurement 1: Use only letters");
    expect(button("Validate & apply").getAttribute("aria-disabled")).toBe("true");
    await write("To, limit 1", "9m");
    expect(held()).not.toContain("analog.checks");
  });

  it("a range takes the place of a point, and a field that is not shown stays in the row", async () => {
    const descriptor = rc(); descriptor.analog.checks = [{ name: "Settled", signal: "v(out)", at: "5m", minimum: 0.9, note: "mine" }];
    await open(descriptor);
    await write("What is read, limit 1", "mean");
    expect([field("From, limit 1").value, field("To, limit 1").value]).toEqual(["0", "30m"]);
    await write("From, limit 1", "40m");
    expect(held()).toContain("Limit 1: The range must end after its beginning.");
    await write("From, limit 1", "4m");
    await write("At least, limit 1", "");
    await write("At most, limit 1", "0.95");
    expect((await saved()).analog.checks).toEqual([{ name: "Settled", signal: "v(out)", from: "4m", to: "30m", statistic: "mean", maximum: 0.95, note: "mine" }]);
  });

  it("the Monte Carlo part of the sample can be made without writing JSON", async () => {
    const descriptor = rc(), wanted = descriptor.monteCarlo; delete descriptor.monteCarlo;
    await open(descriptor);
    await click("Configure Statistical variation");
    expect(held()).toContain('Tick "Set: Parts that vary" and add a part.');
    expect(held()).toContain("monteCarlo.measurements — Add a measurement: what is read from every run.");
    await write("monteCarlo.samples", "20"); await write("monteCarlo.seed", "20260930");
    await tick("Set: Kind of variation variation"); await tick("Set: Parts that vary parameters");
    await click("Add a part");
    await write("Name, part 1", "rval"); await write("Middle, part 1", "1000"); await write("Spread (sigma), part 1", "50");
    await click("Add a part");
    await write("Name, part 2", "rval");
    expect(held()).toContain("rval is there twice. Remove one.");
    await write("Name, part 2", "cval"); await write("Values, part 2", "uniform");
    await write("From, part 2", "9e-7"); await write("To, part 2", "1.1e-6");
    await click("Add a measurement");
    await write("Name, measurement 1", "peak output");
    expect(held()).toContain("Use only letters, digits and _ in the name");
    await write("Name, measurement 1", "peak_output"); await write("What is read, measurement 1", "maximum");
    await write("At least, measurement 1", "0.98"); await write("At most, measurement 1", "1.01");
    expect(held()).toBe("");
    expect((await saved()).monteCarlo).toEqual(wanted);
  });

  it("the text below the form shows what the form wrote, and the form what the text says", async () => {
    await open(rc());
    await click("Remove limit 2");
    expect([field("Name, limit 1").value, field("Name, limit 2").value]).toEqual(["Output after one time constant", "Output before the next pulse"]);
    const written = JSON.parse(field("analog.checks as text").value) as Descriptor[];
    expect(written.map(row => row.name)).toEqual(["Output after one time constant", "Output before the next pulse"]);
    await write("analog.checks as text", JSON.stringify([{ ...written[0], at: "2m" }]));
    expect(field("At, limit 1").value).toBe("2m");
    await write("analog.checks as text", "[");
    expect(held()).toContain("Invalid JSON");
    await write("analog.checks as text", JSON.stringify([written[0]]));
    // Without its last limit the project has no list of limits.
    await click("Remove limit 1");
    expect((await saved()).analog).not.toHaveProperty("checks");
  });

  it("a mistake in the text keeps the text: the fields wait until it is corrected or taken back", async () => {
    const descriptor = rc(); descriptor.analog.checks = [{ name: "A", signal: "v(out)", at: "1m", minimum: 0.5 }];
    await open(descriptor);
    const waits = () => field("Name, limit 1").closest("fieldset")!.disabled;
    expect(waits()).toBe(false);
    const long = '[ { "name": "A", "signal": "v(out)", "at": "1m", "minimum": 0.5 }, { "name": "B", "signal": "v(out)", "at": "2m" "minimum": 0.6 } ]';
    await write("analog.checks as text", long);
    expect(held()).toContain("analog.checks as text — Invalid JSON");
    expect(waits()).toBe(true);
    expect(document.body.textContent).toContain("The text below has a mistake, so these fields wait. Correct it under Edit as text, or take it back.");
    await write("Name, limit 1", "First"); // a disabled field takes no typing; an event that gets through changes nothing
    expect(field("analog.checks as text").value).toBe(long);
    expect(held()).toContain("analog.checks as text — Invalid JSON");
    // Corrected, the text goes into the fields.
    await write("analog.checks as text", long.replace('"2m" ', '"2m", '));
    expect([held(), waits(), field("Name, limit 2").value]).toEqual(["", false, "B"]);
    // Taken back, it says again what the fields hold.
    await write("analog.checks as text", "[");
    await click("Take back the text");
    expect([held(), waits(), (JSON.parse(field("analog.checks as text").value) as Descriptor[]).map(row => row.name)]).toEqual(["", false, ["A", "B"]]);
    expect(document.activeElement?.tagName).toBe("SUMMARY");
    await write("Name, limit 1", "First");
    expect((await saved()).analog.checks.map((row: Descriptor) => row.name)).toEqual(["First", "B"]);
  });

  it("a wrong value in a field is not dropped by the text: the text waits until the field is right", async () => {
    const descriptor = rc(); descriptor.analog.checks = [{ name: "A", signal: "v(out)", at: "1m", minimum: 0.5 }];
    await open(descriptor);
    const text = () => field("analog.checks as text");
    await write("At, limit 1", "5 q");
    expect([text().readOnly, document.getElementById(text().getAttribute("aria-describedby")!)?.textContent]).toEqual([true, "A field above has a mistake. Correct it first, then you can write here."]);
    await write("At, limit 1", "5m");
    expect(text().readOnly).toBe(false);
    // What was written in the text is there already, also half a number: the writing goes on.
    for (const at of ["2e-", "-", "2e-3"]) {
      await write("analog.checks as text", JSON.stringify([{ name: "A", signal: "v(out)", at, minimum: 0.5 }]));
      expect([field("At, limit 1").value, text().readOnly], at).toEqual([at, false]);
    }
    await write("At, limit 1", "2e-3 q");
    expect(text().readOnly).toBe(true);
    await write("At, limit 1", "5m");
    // A row that is only not complete stands in the text already: it can be corrected there.
    await write("At least, limit 1", "");
    expect(held()).toContain("Fill in At least or At most.");
    expect(text().readOnly).toBe(false);
    // Two parts of one name are not in the text yet.
    await click("Add a part");
    await write("Name, part 3", field("Name, part 1").value);
    expect(field("monteCarlo.parameters as text").readOnly).toBe(true);
    // A number that is still missing has nothing to lose: the text can be written on.
    await write("Name, part 3", "cload");
    expect([field("Middle, part 3").value, field("monteCarlo.parameters as text").readOnly]).toEqual(["", false]);
    await write("monteCarlo.parameters as text", '{"rval": {"distribution": "normal"}}');
    expect([field("Middle, part 1").value, field("monteCarlo.parameters as text").readOnly]).toEqual(["", false]);
    await write("Middle, part 1", "1 kx");
    expect(field("monteCarlo.parameters as text").readOnly).toBe(true);
  });

  it("a new row has a name that no other has", async () => {
    const descriptor = rc(); descriptor.analog.checks = []; descriptor.monteCarlo.measurements = [];
    await open(descriptor);
    for (const [what, one] of [["limit", "Limit"], ["measurement", "Measurement"]] as const) {
      await click(`Add a ${what}`); await click(`Add a ${what}`);
      await click(`Remove ${what} 1`);
      await click(`Add a ${what}`);
      const names = [1, 2].map(row => field(`Name, ${what} ${row}`).value);
      expect(names).toEqual(one === "Limit" ? ["Limit 2", "Limit 3"] : ["measurement_2", "measurement_3"]);
    }
    expect(held()).not.toContain("Another measurement is called");
  });

  it("a limit of an AC sweep is a size: the row says so, shows it in dB and takes no negative one", async () => {
    const descriptor = rc();
    descriptor.analog.analysis = { type: "ac", start: "10", stop: "1meg", points: 20, source: "V1", signals: ["v(out)"] };
    descriptor.analog.checks = [{ name: "Corner", signal: "v(out)", analysis: "ac", at: "1k", minimum: 0.707, maximum: 1 }];
    await open(descriptor);
    const row = (name: string) => document.querySelector(`[aria-label="${name} 1"][role="group"]`)!.textContent;
    expect(row("Limit")).toContain("At least (size, not dB)= -3.01 dB");
    expect(row("Limit")).toContain("At most (size, not dB)= 0 dB");
    expect(row("Measurement")).toContain("(size, not dB)");
    expect(held()).toBe("");
    await write("At least, limit 1", "-3");
    expect(held()).toContain("Limit 1: A size is never negative. Write -3 dB as 0.708.");
    await write("At least, limit 1", "0.708");
    await write("At least, measurement 1", "-40");
    expect(held()).toContain("Measurement 1: A size is never negative. Write -40 dB as 0.01.");
    // The difference of two sizes has no value in dB, and a curve over time keeps its volts.
    await write("What is read, limit 1", "peakToPeak");
    expect(row("Limit")).not.toContain("= -3 dB");
    await write("Analysis, limit 1", "transient");
    expect(row("Limit")).toContain("At least (V)");
  });

  it("a limit on the frequency of a curve is in hertz, over a range and only for a curve over time", async () => {
    const descriptor = rc();
    descriptor.analog.checks = [{ name: "Clock", signal: "v(out)", at: "5m", minimum: 0.9 }];
    descriptor.monteCarlo.measurements = [{ name: "clock", signal: "v(out)", statistic: "final" }];
    await open(descriptor);
    const row = (name: string) => document.querySelector(`[aria-label="${name} 1"][role="group"]`)!.textContent;
    await write("What is read, limit 1", "frequency");
    await write("What is read, measurement 1", "frequency");
    expect(row("Limit")).toContain("At least (Hz)");
    expect(row("Measurement")).toContain("At most (Hz)");
    await write("At least, limit 1", "900");
    expect([held(), document.querySelector(".curve-limit .settings-warning")]).toEqual(["", null]);
    await write("Analysis, limit 1", "ac");
    expect(held()).toContain("Limit 1: Only a curve over time has a frequency. Set Analysis to Transient.");
    await write("Analysis, limit 1", "transient");
    const kept = await saved();
    expect(kept.analog.checks).toEqual([{ name: "Clock", signal: "v(out)", from: "0", to: "30m", statistic: "frequency", minimum: 900 }]);
    expect(kept.monteCarlo.measurements).toEqual([{ name: "clock", signal: "v(out)", statistic: "frequency" }]);
    expect(limitProblem({ name: "a", signal: "v(out)", statistic: "frequency" }, [], "samples", "dc")).toBe("Only a curve over time has a frequency. Set the analysis to Transient.");
  });

  it("a limit on a signal that is not recorded offers to record it, when the circuit has it for certain", async () => {
    const place = document.createElement("div"); document.body.append(place);
    root = createRoot(place);
    const record = vi.fn(), circuit = circuitNames("* a bias\nV1 in 0 1\nR1 in bias 1k\nR2 bias out 1k\n");
    const show = (signal: string, more: object, signals = ["v(in)", "v(out)"]) => act(async () => root!.render(
      <CurveLimits use="limits" value={[{ name: "Bias", signal, at: "1m", minimum: 0.5 }]} recorded={{ type: "transient", stop: "30m", signals }} change={() => {}} onProblem={() => {}} {...more} />));
    const said = () => document.querySelector(".curve-limit .settings-warning")?.textContent, offers = () => [...document.querySelectorAll("button")].filter(item => item.textContent!.startsWith("Record"));
    await show("v(bias)", { record, circuit });
    expect(said()).toBe("The simulation does not record v(bias). Record v(bias)");
    await click("Record v(bias)");
    expect(record.mock.calls).toEqual([["v(bias)"]]);
    await show("v(bias)", { record, circuit }, ["v(in)", "v(BIAS)"]);
    expect(said()).toBeUndefined();
    await show("v(bias)", { circuit }); // the project file takes no more
    expect([said(), offers()]).toEqual(["The simulation does not record v(bias). Its list of signals is full (2): take one out first.", []]);
    // A signal that the circuit does not have would stop the run: it is never offered.
    await show("v(vout)", { record, circuit });
    expect([said(), offers()]).toEqual(["The circuit has no node vout. Did you mean v(out)?", []]);
    await show("i(vdd)", { record, circuit });
    expect([said(), offers()]).toEqual(["The circuit has no voltage source vdd.", []]);
    await show("v(x1.mid)", { record, circuit });
    expect([said(), offers()]).toEqual(["The simulation does not record v(x1.mid). If the circuit has this node, add it to the signals of the analysis.", []]);
    await show("i(v2)", { record });
    expect([said(), offers()]).toEqual(["The simulation does not record i(v2). If the circuit has this voltage source, add it to the signals of the analysis.", []]);
  });

  it("says what is wrong with a row, and what will surprise in one that can be saved", () => {
    const row = { name: "a", signal: "v(out)", at: "1m", minimum: 0.5 }, all = [row];
    expect(limitProblem(row, all, "limits")).toBeNull();
    expect(limitProblem({ ...row, signal: "out" }, all, "limits")).toContain("v(node) or i(source)");
    expect(limitProblem({ ...row, maximum: 0.4 }, all, "limits")).toBe("At most must be larger than At least.");
    expect(limitProblem({ ...row, maximum: 0.5 }, all, "limits")).toBeNull();
    expect(limitProblem({ ...row, maximum: 0.5 }, all, "samples")).toBe("At most must be larger than At least."); // the service refuses equal ones there
    expect(limitProblem({ name: "a", signal: "v(out)" }, all, "samples")).toBeNull();
    expect(limitProblem({ name: "a", signal: "v(out)", from: "1m" }, all, "samples")).toContain("leave both empty");
    expect(limitProblem({ name: "a", signal: "v(out)", minimum: 1 }, all, "limits")).toBe("Choose what is read.");
    const run = { type: "transient", stop: "30m", signals: ["v(in)", "v(out)"] };
    expect(limitHint(row, run)).toBeNull();
    expect(limitHint({ ...row, at: "31m" }, run)).toBe("The simulation ends before that, at 30 ms.");
    expect(limitHint({ ...row, signal: "v(x)" }, run)).toContain("does not record v(x)");
    expect(limitHint({ ...row, at: "-1u" }, run)).toBe("The simulation goes from 0 s to 30 ms. A point outside it has no value.");
    const ac = { type: "ac", start: "1", stop: "1meg", signals: ["v(out)"] }, wide = "The sweep goes from 1 Hz to 1 MHz. A point outside it has no value.";
    expect(["1", "1k", "1meg"].map(at => limitHint({ ...row, analysis: "ac", at }, ac))).toEqual([null, null, null]);
    expect(["0.5", "10meg"].map(at => limitHint({ ...row, analysis: "ac", at }, ac))).toEqual([wide, wide]);
    const range = { name: "a", signal: "v(out)", analysis: "ac", statistic: "mean", minimum: 0.5 };
    expect(limitHint({ ...range, from: "0.1", to: "1k" }, ac)).toBe(wide);
    expect(limitHint({ ...range, from: "10", to: "1k" }, ac)).toBeNull();
    const dc = { type: "dc", start: "0", stop: "1.8", signals: ["v(out)"] };
    expect(limitHint({ ...row, analysis: "dc", at: "5" }, dc)).toBe("The sweep goes from 0 V to 1.8 V. A point outside it has no value.");
    expect(limitHint({ ...row, analysis: "dc", at: "0.9" }, dc)).toBeNull();
    expect(limitHint({ ...row, analysis: "dc", at: "2m" }, { ...dc, source: "I1", stop: "1m" })).toBe("The sweep goes from 0 A to 1 mA. A point outside it has no value.");
    expect(limitHint({ ...row, analysis: "dc", at: "0.9" }, { ...dc, start: "1.8", stop: "0" })).toBeNull();
    expect(limitHint({ ...row, analysis: "dc", at: "0.9" }, { ...dc, start: "" })).toBeNull();
    expect(limitProblem({ ...row, analysis: "ac", minimum: 0 }, all, "limits")).toBeNull();
    expect(limitProblem({ ...row, analysis: "dc", minimum: -3 }, all, "limits")).toBeNull();
    expect(limitHint(row, { ...run, type: "ac" })).toBe("It counts only for Transient. The analysis is set to AC sweep.");
    expect(otherSpread({ distribution: "normal", mean: 1000, sigma: 50 }, "uniform")).toEqual({ distribution: "uniform", minimum: 850, maximum: 1150 });
    expect(otherSpread({ distribution: "uniform", minimum: 9e-7, maximum: 1.1e-6 }, "normal")).toEqual({ distribution: "normal", mean: 1e-6, sigma: 3.33333e-8 });
  });
});
