// @vitest-environment jsdom
/** The run of a circuit and the runs of its drawing in one picture: which are offered, what they are called, one button for both. */
import { afterEach, describe, expect, it } from "vitest";
import { formatWhen } from "../../ide/dates";
import type { Job } from "../../types";
import { analogRunProps } from "../integration/projectStore";
import { acrossValue } from "../ui/analog/measure/compute";
import { runLabel, type OverlayCandidate } from "../ui/analog/overlay/runs";
import { NARROW, click, csv, mountAnalog, until, type Mounted } from "./analog-doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

const stamp = (minute: number) => `2026-12-22T14:${String(minute).padStart(2, "0")}:07Z`;
const at = (minute: number) => formatWhen(stamp(minute));
const run = (id: string, kind: string, minute: number, more: Partial<Job> & { files?: string[] } = {}): Job => {
  const { files = ["waveforms.csv"], ...rest } = more;
  return { id, kind, status: "succeeded", projectRoot: "/p", createdAt: stamp(minute), ...rest,
    artifacts: files.map((name) => ({ name: name.split("/").at(-1)!, path: `.wafersmith/runs/${id}/${name}`, mediaType: "text/csv; profile=waveform" })) } as unknown as Job;
};
const circuit = (id: string, minute: number, analysis = "transient", more: Parameters<typeof run>[3] = {}) =>
  run(id, "analog_simulation", minute, { benchId: "analog/ring.cir", runOptions: { analysis, circuit: "ring.cir", corner: "tt" }, ...more } as Parameters<typeof run>[3]);
const props = (job: Job, others: Job[]) => analogRunProps(job, job.artifacts[0]!.path, others);
const keys = (list: readonly OverlayCandidate[]) => list.map((c) => [c.src.key, runLabel(c)]);

describe("what is offered beside a run", () => {
  const others = [
    circuit("spice-1", 1), circuit("spice-2", 5), circuit("spice-3", 6, "ac"), circuit("spice-4", 7, "dc"),
    run("postlayout-1", "post_layout_simulation", 10), run("rc-1", "rc_transient", 15), run("mc-1", "monte_carlo", 16),
    run("rc-2", "rc_transient", 17, { status: "failed" }), run("rc-3", "rc_transient", 18, { projectRoot: "/other" }),
  ];

  it("a run of the drawing gets the runs of the circuit over time, each with its side in its name", () => {
    const main = run("postlayout-9", "post_layout_simulation", 30);
    const mine = props(main, others);
    expect(mine.runName).toBe(`Drawing with wire capacitance, ${at(30)}`);
    expect(keys(mine.overlayCandidates)).toEqual([
      ["run:rc-1/waveforms.csv", `Drawing with wire resistance and capacitance, ${at(15)}`],
      ["run:postlayout-1/waveforms.csv", `Drawing with wire capacitance, ${at(10)}`],
      ["run:spice-2/waveforms.csv", `Circuit: Transient, ring.cir, tt, ${at(5)}`],
      ["run:spice-1/waveforms.csv", `Circuit: Transient, ring.cir, tt, ${at(1)}`],
    ]);
    expect(mine.overlayCandidates.filter((c) => c.counterpart).map((c) => c.src.key)).toEqual(["run:spice-2/waveforms.csv"]);
  });

  it("a run of the circuit gets the runs of the drawing, and the newest of them is its counterpart", () => {
    const mine = props(circuit("spice-9", 30), others);
    expect(mine.runName).toBe(`Circuit: Transient, ring.cir, tt, ${at(30)}`);
    expect(mine.overlayCandidates.map((c) => c.src.key)).toEqual(["run:rc-1/waveforms.csv", "run:postlayout-1/waveforms.csv", "run:spice-2/waveforms.csv", "run:spice-1/waveforms.csv"]);
    expect(mine.overlayCandidates.filter((c) => c.counterpart).map((c) => c.src.key)).toEqual(["run:rc-1/waveforms.csv"]);
  });

  it("the cell and the corner that a drawing recorded stand in its name, and a circuit run of the same corner goes before a newer one", () => {
    const main = run("rc-9", "rc_transient", 30, { runOptions: { circuit: "ring", corner: "ss" } });
    const slow = (id: string, minute: number, corner: string) => circuit(id, minute, "transient", { runOptions: { analysis: "transient", circuit: "ring.cir", corner } });
    const mine = props(main, [slow("spice-1", 1, "ss"), slow("spice-2", 5, "ss"), slow("spice-3", 9, "tt")]);
    expect(mine.runName).toBe(`Drawing with wire resistance and capacitance, ring, ss, ${at(30)}`);
    expect(mine.overlayCandidates.filter((c) => c.counterpart).map(runLabel)).toEqual([`Circuit: Transient, ring.cir, ss, ${at(5)}`]);
    expect(props(main, [slow("spice-3", 9, "tt")]).overlayCandidates[0]!.counterpart).toBe(true); // the names say the two corners
  });

  it("a sweep is not offered a drawing, and without one the words stay short", () => {
    const sweep = props(circuit("spice-9", 30, "ac"), others);
    expect(sweep.runName).toBe(`AC, ring.cir, tt, ${at(30)}`);
    expect(keys(sweep.overlayCandidates)).toEqual([["run:spice-3/waveforms.csv", `AC, ring.cir, tt, ${at(6)}`]]);
    expect(sweep.overlayCandidates.some((c) => c.counterpart)).toBe(false);
    expect(props(run("mc-9", "monte_carlo", 30), others).overlayCandidates.map((c) => c.src.key)).toEqual(["run:mc-1/waveforms.csv"]);
  });

  it("the counterpart is the main curve of its run, and an opened corner file keeps its corner", () => {
    const corners = ["pvt/ss-125C-1.6V.csv", "waveforms.csv"];
    const mine = props(circuit("spice-9", 30, "transient", { files: corners }), [run("rc-1", "rc_transient", 15, { files: corners })]);
    expect(mine.runName).toBe(`Circuit: Transient, ring.cir, tt, ${at(30)}, ss · 125 °C · 1.6 V`);
    expect(mine.overlayCandidates.filter((c) => c.counterpart).map((c) => c.src.key)).toEqual(["run:rc-1/waveforms.csv"]);
  });
});

/** A square wave of `f` hertz over 100 ns, sampled every 0.1 ns. */
const wave = (f: number, names: readonly string[] = ["v(out)"]) =>
  csv(["time", ...names].join(","), Array.from({ length: 1001 }, (_, i) => { const t = i * 1e-10; return [t, ...names.map(() => 0.9 + 0.9 * Math.sin(2 * Math.PI * f * t))]; }));
const drawn = (text: string): OverlayCandidate => ({ label: "Drawing with wire capacitance, 14:10", src: { text, name: "waveforms.csv", key: "run:postlayout-1/waveforms.csv" }, other: true, counterpart: true });
const compare = (m: Mounted) => m.host.querySelector<HTMLButtonElement>('[data-tool="compare"]');
const table = (m: Mounted) => [...m.host.querySelectorAll(".wave-across tr")].map((r) => [...r.querySelectorAll("th, td")].map((c) => c.textContent!));
const open = async (main: string, other: string) => {
  const m = (mounted = await mountAnalog({ source: main, sourceName: "waveforms.csv", runName: "Circuit: ring.cir, 14:02", overlayCandidates: [drawn(other)] }));
  await click(compare(m)!);
  await until(() => m.host.querySelectorAll('.wave-runs [data-status="ready"]').length === 1);
  await m.frame();
  return m;
};

describe("Compare circuit and drawing", () => {
  it("one press draws both, named, with a table that says what the wires cost; the next press takes the other run away", async () => {
    const m = await open(wave(499.5e6 / 10), wave(369e6 / 10));
    expect(compare(m)!.textContent).toBe("Compare circuit and drawing");
    expect(compare(m)!.title).toContain("Drawing with wire capacitance, 14:10");
    expect([...m.host.querySelectorAll(".wave-run-chip")].map((e) => e.textContent)).toEqual(["Circuit: ring.cir, 14:02 (reference)", "Drawing with wire capacitance, 14:10"]);
    const [head, first, second] = table(m);
    const frequency = head!.indexOf("Frequency");
    expect([first![0], first![frequency]]).toEqual(["Circuit: ring.cir, 14:02", "49.95 MHz"]);
    expect([second![0], second![frequency]]).toEqual(["Drawing with wire capacitance, 14:10", "36.9 MHz"]);
    expect(compare(m)!.getAttribute("aria-pressed")).toBe("true");
    await click(compare(m)!);
    expect(m.store.getState().measure.runs).toEqual([]);
    expect(compare(m)!.getAttribute("aria-pressed")).toBe("false");
  });

  it("a curve that does not swing gets no frequency column", async () => {
    const ramp = csv("time,v(out)", Array.from({ length: 11 }, (_, i) => [i * 1e-9, i / 10]));
    const m = await open(ramp, ramp);
    expect(table(m)[0]).toEqual(["Run", "Value at A", "Minimum", "Maximum"]);
  });

  it("signals that only one of them has are said by name", async () => {
    const m = await open(wave(5e7, ["v(out)", "v(en)"]), wave(5e7, ["v(out)", "v(x1.n2)"]));
    const chips = (kind: string) => [...m.host.querySelectorAll(`[data-chip="${kind}"]`)].map((e) => e.textContent);
    expect(chips("run-missing")).toEqual(["Drawing with wire capacitance, 14:10: v(en) is missing"]);
    expect(chips("run-only")).toEqual(["Not in the open run, but in Drawing with wire capacitance, 14:10: v(x1.n2)"]);
  });

  it("names that differ only in capital letters are one signal, as in SPICE", async () => {
    const m = await open(wave(5e7, ["v(out)"]), wave(4e7, ["V(OUT)"]));
    expect(m.host.querySelectorAll('[data-chip="run-missing"], [data-chip="run-only"]')).toHaveLength(0);
    const [head, , second] = table(m);
    expect(second![head!.indexOf("Frequency")]).toBe("40 MHz");
  });

  it("two benches with other names get one sentence and not a list of what is missing", async () => {
    const m = await open(wave(5e7, ["v(a)", "v(b)"]), wave(5e7, ["v(c)", "v(d)"]));
    const chips = (kind: string) => [...m.host.querySelectorAll(`[data-chip="${kind}"]`)].map((e) => e.textContent);
    expect(chips("run-missing")).toEqual(["Drawing with wire capacitance, 14:10 has none of the signals that are shown here"]);
    expect(chips("run-only")).toEqual(["Not in the open run, but in Drawing with wire capacitance, 14:10: v(c), v(d)"]);
  });

  it("stands in the long menu of a narrow document", async () => {
    const m = (mounted = await mountAnalog({ source: wave(5e7), sourceName: "waveforms.csv", overlayCandidates: [drawn(wave(4e7))] }, { sizes: NARROW }));
    expect(compare(m)).toBeNull();
    await click(m.host.querySelector('[data-tool="more"]')!);
    const entry = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((e) => e.textContent!.includes("Compare circuit and drawing"))!;
    expect(entry.getAttribute("aria-checked")).toBe("false");
    await click(entry);
    expect(m.store.getState().measure.runs.map((r) => r.key)).toEqual(["run:postlayout-1/waveforms.csv"]);
  });

  it("is not there without a counterpart", async () => {
    const m = (mounted = await mountAnalog({ source: wave(5e7), sourceName: "waveforms.csv", overlayCandidates: [{ ...drawn(wave(4e7)), counterpart: undefined }] }));
    expect(compare(m)).toBeNull();
  });
});

it("the frequency of a run is read over time only, and a typed level counts", () => {
  const model = (unit: string) => ({ x: Float64Array.from([0, 1, 2, 3, 4, 5, 6]), xAxis: { name: "x", unit }, traces: [{ name: "v(out)", unit: "V", role: "value", y: Float64Array.from([0, 1, 0, 1, 0, 1, 0]) }] }) as unknown as Parameters<typeof acrossValue>[0];
  const read = (unit: string, level?: number | null) => acrossValue(model(unit), "v(out)", "frequency", null, { from: 0, to: 6 }, "auto", undefined, level);
  expect(read("s")).toMatchObject({ value: 0.5, unit: "Hz" });
  expect(read("s", 3).value).toBeNull();
  expect(read("Hz")).toMatchObject({ value: null, text: "Needs a curve over time" });
});
