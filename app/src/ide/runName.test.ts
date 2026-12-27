import { describe, expect, it } from "vitest";
import { formatWhen, whenTitle } from "./dates";
import { cornerWords, folderWords, runAnalysis, runChoices, runHeadings, runName, runWhat, shortRunName, CHECK_NAMES } from "./runName";
import { filterProblems } from "../components/ProblemsDock";

it("uses saved names and readable legacy labels rather than opaque IDs", () => {
  expect(runName({ runName: "CPU timing test", kind: "asic_flow" })).toBe("CPU timing test");
  expect(runName({ projectName: "Tiny8", kind: "asic_flow", createdAt: "invalid" })).toBe("Tiny8 · ASIC build · Undated run");
  expect(runName({ kind: "analog_simulation", createdAt: "2026-10-12T07:30:00Z" })).toContain("SPICE simulation");
});

it("says what a circuit run was, as far as it is recorded", () => {
  const old = { kind: "analog_simulation", benchId: "analog/ota.cir", artifacts: [{ name: "waveforms.csv" }] };
  expect([runWhat(old), runAnalysis(old)]).toEqual(["SPICE simulation, ota.cir", null]);
  expect(runWhat({ ...old, artifacts: [...old.artifacts, { name: "phase.csv" }] })).toBe("AC, ota.cir");
  expect(runWhat({ ...old, runOptions: { analysis: "transient", circuit: "ota.sch", corner: "ss" } })).toBe("Transient, ota.sch, ss");
  expect(runWhat({ ...old, runOptions: { analysis: 3, corner: null } })).toBe("SPICE simulation, ota.cir"); // a record is a file: it can hold anything
  expect(runWhat({ kind: "asic_flow" })).toBe("ASIC build");
});

it("a run that has a random number and no name of a test is called as before", () => {
  const run = { kind: "simulation", benchId: "counter_tb", projectName: "Count", createdAt: "2026-10-12T07:30:00Z" };
  for (const test of [{ seed: 5 }, { plusargs: ["+LEN=20"] }]) expect([runWhat({ ...run, test }), runName({ ...run, test })]).toEqual([runWhat(run), runName(run)]);
  expect(runWhat({ ...run, test: { name: "Reset", seed: 5 } })).toBe("RTL simulation / Reset");
});

it("finds problems by readable test name and still accepts internal run IDs", () => {
  const problem = { id: "problem-1", source: "build" as const, severity: "warning" as const, message: "Slew limit", job: "asic-dgee46cb", runName: "Tiny8 timing test" };
  const all = new Set(["warning" as const]);
  expect(filterProblems([problem], all, "all", "tiny8 timing")).toEqual([problem]);
  expect(filterProblems([problem], all, "all", "dgee46cb")).toEqual([problem]);
  expect(filterProblems([problem], all, "all", "other test")).toEqual([]);
});

describe("the short form of a run's name", () => {
  it("replaces the service's long UTC stamp with the one date form and leaves other names alone", () => {
    expect(shortRunName("Counter · ASIC build / alu · 11 Oct 2026, 07:30:00 UTC")).toBe(`Counter · ASIC build / alu · ${formatWhen("2026-10-11T07:30:00Z")}`);
    expect(shortRunName(`AC, ota.cir, ${whenTitle("2026-10-05T07:30:00Z")}`)).toBe(`AC, ota.cir, ${formatWhen("2026-10-05T07:30:00Z")}`);
    for (const name of ["Toolchain install · sky130", "Counter · ASIC build · Undated run", "11 Oct report"]) expect(shortRunName(name)).toBe(name);
  });
});

it("keeps the seconds of runs that would otherwise read alike in a list, and only of those", () => {
  const named = (clock: string) => `Counter · ASIC build · 11 Oct 2026, ${clock} UTC`;
  const runs = [{ name: named("07:30:07"), status: "failed" }, { name: named("07:30:52"), status: "failed" }, { name: named("07:30:55"), status: "succeeded" }];
  const minute = formatWhen("2026-10-11T07:30:00Z");
  expect(runChoices(runs, run => run.name, run => ` · ${run.status}`)).toEqual([
    `Counter · ASIC build · ${minute}:07 · failed`,
    `Counter · ASIC build · ${minute}:52 · failed`,
    `Counter · ASIC build · ${minute} · succeeded`,
  ]);
});

it("heads the runs of a project by what they were, and keeps a name that a person gave", () => {
  const made = (label: string, clock = "07:30:07") => ({ runName: `Check Filter · ${label} · 11 Oct 2026, ${clock} UTC` });
  const spice = { kind: "analog_simulation", runOptions: { analysis: "ac", circuit: "circuit.cir", corner: "tt" } };
  const minute = formatWhen("2026-10-11T07:30:00Z");
  expect(runHeadings([{ ...spice, ...made("SPICE simulation") }, { ...spice, ...made("SPICE simulation", "07:30:52") }, { kind: "analog_simulation", ...made("SPICE simulation") },
    { kind: "asic_flow", ...made("ASIC build / alu") }, { kind: "asic_flow", runName: "CPU first routed test", createdAt: "2026-10-11T07:30:07Z" }, { kind: "simulation" }])).toEqual([
    { title: "AC, circuit.cir, tt", when: `${minute}:07` }, { title: "AC, circuit.cir, tt", when: `${minute}:52` }, { title: "SPICE simulation", when: minute },
    { title: "ASIC build / alu", when: minute }, { title: "CPU first routed test", when: minute }, { title: "RTL simulation", when: "" }]);
});

it("says a timing case in words, and nothing for a folder of another form", () => {
  expect([["max_ss_125C_4v50"], ["min_ff_n40C_5v50"], ["nom_tt_025C_1v80"], ["nom_fast_1p32V_m40C"]].map(([folder]) => cornerWords(folder!))).toEqual([
    "hot and slow, 125 °C, 4.5 V, slow wires", "cold and fast, -40 °C, 5.5 V, fast wires", "typical, 25 °C, 1.8 V, typical wires", "cold and fast, -40 °C, 1.32 V, typical wires"]);
  for (const other of ["", "ss", "final", "max_ss", "max_ss_100C", "06-yosys-synthesis"]) expect(cornerWords(other), other).toBeNull();
  expect(folderWords("54-openroad-stapostpnr/max_ss_125C_4v50")).toBe("Timing after layout: hot and slow, 125 °C, 4.5 V, slow wires");
  expect(folderWords("12-openroad-staprepnr/nom_tt_025C_5v00")).toBe("Timing before layout: typical, 25 °C, 5 V, typical wires");
  expect(folderWords("pvt/ss")).toBeNull();
});

it("gives the four digital checks four names, by the start of their id", () => {
  for (const [mode, name] of Object.entries(CHECK_NAMES)) expect(runWhat({ id: `${mode}-1a2b`, kind: "digital_verification" })).toBe(name);
  expect(runWhat({ id: "script-1", kind: "digital_verification" })).toBe("Digital verification");
});

it("names a run of one of several tests with the test, as the service does", () => {
  const run = { id: "sim-1", kind: "simulation", benchId: "reset_tb", createdAt: "2026-12-26T10:00:00Z", test: { name: "Reset" } };
  expect(runWhat(run)).toBe("RTL simulation / Reset");
  expect(runName({ ...run, projectName: "Counter" })).toMatch(/^Counter · RTL simulation \/ Reset · /);
  expect(runHeadings([run, { ...run, runName: "Counter · RTL simulation / Reset · 26 Dec 2026, 10:00:00 UTC" }]).map(({ title }) => title)).toEqual(["RTL simulation / Reset", "RTL simulation / Reset"]);
  for (const test of [null, undefined]) expect(runWhat({ ...run, test })).toBe("RTL simulation, reset_tb");
});
