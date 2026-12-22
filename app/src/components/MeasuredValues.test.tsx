// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReadingCheck, ReadingComparison, Readings } from "../api/mntClient";
import { answer, openQuestion } from "../ide/ask";
import type { ProjectInfo } from "../types";
import { click, mount, typeText } from "../ui/testing";
import type { ProcessProfileState } from "./MicrofabricationPanel";

const api = { listFiles: vi.fn() };
const mntApi = { readings: vi.fn(), checkReadings: vi.fn(), importReadings: vi.fn(), compareReadings: vi.fn(), adoptFit: vi.fn() };
vi.mock("../api/client", async importOriginal => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));
vi.mock("../api/mntClient", async importOriginal => ({ ...(await importOriginal<typeof import("../api/mntClient")>()), mntApi }));
const { MeasuredValues } = await import("./MeasuredValues");

const path = "/lab/film.nanomuck";
const project = { root: "/lab", descriptorPath: path, descriptor: { name: "Film" } } as unknown as ProjectInfo;
const profileWith = (...layers: string[]) => ({ configured: true, sha256: "p1", profile: { materials: layers.map(id => ({ id })) } }) as unknown as ProcessProfileState;
// The answers below are those of the real service to a file with one odd device (R07).
const good: ReadingCheck = { ok: true, problems: [], problemCount: 0, summary: { rowCount: 5, devices: ["R01", "R02", "R04", "R05", "R07"] }, warnings: [], skippedRows: [], duplicateOf: [] };
const bad: ReadingCheck = { ok: false, problemCount: 2, problems: [
  { code: "missing_value", message: "uncertainty is empty. State the instrument's uncertainty in the unit of the value.", line: 2, column: "uncertainty" },
  { code: "unknown_device", message: "Device(s) not in the saved coupon: R99 (line 3).", line: null, column: "device_id" }] };
const run: Readings = { id: "meas-1", importedAt: "2026-12-22T16:28:05+00:00", originalFilename: "run1.csv", rowCount: 5, summary: { devices: good.summary!.devices }, integrity: { ok: true, problems: [] } };
const device = (deviceId: string, measuredOhm: number, estimatedOhm: number | null, more = {}) => ({ deviceId, n: 1, measuredOhm, uncertaintyOhm: 10, estimatedOhm, relative: estimatedOhm && measuredOhm / estimatedOhm - 1, outlier: false, replicatesDisagree: false, farFromEstimate: false, ...more });
const comparison: ReadingComparison = { datasetId: "meas-1", estimate: { available: true, ambiguousMaterials: null, profile: null },
  devices: [device("R01", 320, 314), device("R07", 400, 80, { outlier: true, farFromEstimate: true })],
  fit: { id: "fit-1", result: { sheetResistanceOhmSq: 2.1043610726796387, standardErrorOhmSq: 0.0271, standardErrorWithScatterOhmSq: 0.4309, pointCount: 5 } },
  caveats: [{ id: "two_terminal", severity: "info", text: "Two-terminal resistance measurements include the contacts." }] };

beforeEach(() => {
  let list: Readings[] = [];
  api.listFiles.mockResolvedValue([{ path: "bench", kind: "directory" }, { path: "bench/run1.csv", kind: "file" }, { path: "README.md", kind: "file" }]);
  mntApi.readings.mockImplementation(async () => ({ datasets: list, problems: [] }));
  mntApi.checkReadings.mockImplementation(async () => ({ ...good, duplicateOf: list.map(item => item.id) }));
  mntApi.importReadings.mockImplementation(async () => { list = [{ ...run, id: `meas-${list.length + 1}` }, ...list]; return { dataset: list[0] }; });
  mntApi.compareReadings.mockResolvedValue(comparison);
  mntApi.adoptFit.mockResolvedValue({ sha256: "p2", adopted: { revision: "0.1.1" } });
});
afterEach(() => { answer("no"); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const field = <T extends HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const said = (role: "status" | "alert") => [...document.querySelectorAll(`[role=${role}]`)].map(item => item.textContent).join(" | ");
const rows = (label: string) => [...field(label).querySelectorAll("tbody tr")].map(row => [...row.children].map(cell => cell.textContent));
const choose = (label: string, value: string) => act(async () => { const select = field<HTMLSelectElement>(label); select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
async function open(process = profileWith("metal"), saved = true) {
  const changed = vi.fn(async () => undefined);
  await mount(<MeasuredValues project={project} process={process} saved={saved} onProfileChanged={changed} />);
  await act(async () => { const box = document.querySelector("details")!; box.open = true; box.dispatchEvent(new Event("toggle")); });
  return changed;
}
/** With a coupon and a profile that can become others, as after a save. `willBe` is the profile that is read again after a value was written. */
async function openWith(couponSha256: string, next = profileWith("metal")) {
  let become: (state: { couponSha256: string; process: ProcessProfileState }) => void;
  function Tab() {
    const [state, setState] = useState({ couponSha256, process: next });
    become = setState;
    return <MeasuredValues project={project} {...state} saved onProfileChanged={async () => become({ couponSha256, process: next })} />;
  }
  await mount(<Tab />);
  await act(async () => { const box = document.querySelector("details")!; box.open = true; box.dispatchEvent(new Event("toggle")); });
  return { save: (coupon: string) => act(async () => become({ couponSha256: coupon, process: next })), willBe: (process: ProcessProfileState) => { next = process; } };
}
async function readIn() { await choose("CSV file", "bench/run1.csv"); await click(button("Check")); await click(button("Read in")); }

it("asks the service for nothing before it is opened, and says why nothing can be read in without a saved coupon", async () => {
  await mount(<MeasuredValues project={project} process={profileWith("metal")} saved />);
  expect(mntApi.readings).not.toHaveBeenCalled();
  document.body.innerHTML = "";
  await open(profileWith("metal"), false);
  expect(document.body.textContent).toContain("Save the coupon first");
  expect(mntApi.readings).not.toHaveBeenCalled();
});

it("names each problem of a file with its line, and does not read the file in", async () => {
  mntApi.checkReadings.mockResolvedValue(bad);
  await open();
  expect(button("Check").disabled).toBe(true);
  await typeText(field<HTMLTextAreaElement>("Text of the CSV file"), "device_id,quantity\nR07,resistance");
  await click(button("Check"));
  expect(mntApi.checkReadings).toHaveBeenCalledWith(path, { csvText: "device_id,quantity\nR07,resistance" });
  expect(said("alert")).toContain("2 problems in this file");
  expect([...document.querySelectorAll("[role=alert] li")].map(item => item.textContent)).toEqual([
    "Line 2: uncertainty is empty. State the instrument's uncertainty in the unit of the value.", "Device(s) not in the saved coupon: R99 (line 3)."]);
  expect(button("Read in").disabled).toBe(true);
  expect(button("Read in").title).toBe("Correct the file first, then check it again");
  await typeText(field<HTMLTextAreaElement>("Text of the CSV file"), "other");
  expect(said("alert")).toBe("");
});

it("reads a CSV file of the project in and lists it", async () => {
  await open();
  expect([...field<HTMLSelectElement>("CSV file").options].map(option => option.value)).toEqual(["", "bench/run1.csv"]);
  await choose("CSV file", "bench/run1.csv");
  expect(button("Read in").disabled).toBe(true);
  await click(button("Check"));
  expect(said("status")).toBe("5 readings of 5 devices. Nothing is read in yet: press Read in.");
  await click(button("Read in"));
  expect(mntApi.importReadings).toHaveBeenCalledWith(path, { csvPath: "bench/run1.csv" });
  expect(openQuestion()).toBeNull();
  expect(said("status")).toContain("Read in: 5 readings of 5 devices.");
  expect(rows("Measured values of this project").map(row => row.slice(1, 3))).toEqual([["run1.csv", "5 readings of 5 devices"]]);
});

it("asks before the same file is read in a second time", async () => {
  await open();
  await readIn();
  await click(button("Check"));
  await click(button("Read in"));
  expect(openQuestion()!.message).toMatch(/^The same file was read in on 22 Dec \d\d:28 already/);
  await act(async () => answer("no"));
  expect(mntApi.importReadings).toHaveBeenCalledTimes(1);
  await click(button("Read in"));
  await act(async () => answer("yes"));
  expect(mntApi.importReadings).toHaveBeenCalledTimes(2);
});

it("compares with the estimate and names an outlier in words", async () => {
  await open();
  await readIn();
  await click(button("Compare with the estimate"));
  expect(mntApi.compareReadings).toHaveBeenCalledWith(path, "meas-1", undefined);
  expect(rows("Devices compared")).toEqual([
    ["R01", "320 ± 10", "314", "+1.9 %", "Fits the estimate"],
    ["R07", "400 ± 10", "80", "+400.0 %", "Outlier: does not fit the other devices. Far from the estimate"]]);
  // The error that counts the scatter of the readings, not the smaller one that leaves it out.
  expect(field("Comparison").textContent).toContain("2.104 ± 0.43 Ω/□");
  expect(field("Comparison").textContent).toContain("Two-terminal resistance measurements include the contacts.");
});

it("shows a warning of the comparison openly: readings that are compared with their own value always fit", async () => {
  mntApi.compareReadings.mockResolvedValue({ ...comparison, caveats: [...comparison.caveats, { id: "circular_estimate", severity: "warning", text: "The estimate in use was adopted from a fit to this same dataset." }] });
  await open();
  await readIn();
  await click(button("Compare with the estimate"));
  const line = [...field("Comparison").querySelectorAll("*")].filter(item => item.textContent!.includes("adopted from a fit to this same dataset")).at(-1)!;
  expect(line.closest("details")!.className).toBe("measured-values");
  expect(field("Comparison").querySelector("details")!.textContent).not.toContain("adopted from a fit");
});

it("asks which material is meant when several have a sheet resistance", async () => {
  const none = { ...comparison, estimate: { available: false, ambiguousMaterials: ["metal", "oxide"], profile: null }, devices: [device("R01", 320, null)] };
  mntApi.compareReadings.mockImplementation(async (_path: string, _id: string, material?: string) => material ? { ...comparison, estimate: { available: true, ambiguousMaterials: null, profile: { materialId: material } } } : none);
  await open(profileWith("metal", "oxide", "resist"));
  await readIn();
  await click(button("Compare with the estimate"));
  expect(rows("Devices compared")).toEqual([["R01", "320 ± 10", "—", "—", ""]]);
  await choose("Material of the estimate", "oxide");
  expect(mntApi.compareReadings).toHaveBeenLastCalledWith(path, "meas-1", "oxide");
  expect(field<HTMLSelectElement>("Material of the estimate").value).toBe("oxide");
  expect(rows("Devices compared")[0][2]).toBe("314");
});

it("writes the measured value into the profile only after a yes, for the profile that was read", async () => {
  const changed = await open(profileWith("metal", "oxide"));
  await readIn();
  await click(button("Compare with the estimate"));
  await choose("Layer for the measured value", "oxide");
  await click(button("Use this value in the process profile"));
  expect(openQuestion()!.message).toBe("The sheet resistance of oxide becomes 2.104 Ω/□ in the process profile, which gets a new revision. It is written as assumed, not as confirmed.");
  await act(async () => answer("no"));
  expect(mntApi.adoptFit).not.toHaveBeenCalled();
  await click(button("Use this value in the process profile"));
  await act(async () => answer("yes"));
  expect(mntApi.adoptFit).toHaveBeenCalledWith(path, "meas-1", "fit-1", "oxide", "p1");
  expect(changed).toHaveBeenCalledTimes(1);
  expect(said("status")).toContain("The process profile is revision 0.1.1.");
});

it("says why a value was not written, and does not use readings that were changed on disk", async () => {
  mntApi.readings.mockResolvedValue({ datasets: [run, { ...run, id: "meas-2", integrity: { ok: false, problems: ["raw.csv changed"] } }], problems: [] });
  mntApi.adoptFit.mockRejectedValue(new Error("Process profile changed on disk. Reload before adopting the fit."));
  const changed = await open();
  expect(rows("Measured values of this project")[1][3]).toContain("raw.csv changed");
  await click(button("Compare with the estimate"));
  await click(button("Use this value in the process profile"));
  await act(async () => answer("yes"));
  expect(said("alert")).toContain("Process profile changed on disk.");
  expect(changed).not.toHaveBeenCalled();
  await click(button("Read the process profile again"));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(said("alert")).toBe("");
});

const direct = (deviceId: string, measured: number, estimated: number | null, more = {}) => ({ deviceId, measured, uncertainty: 0.1, estimated, relative: estimated && measured / estimated - 1, farFromEstimate: false, note: null, ...more });
const nothing: ReadingComparison = { ...comparison, estimate: { available: false, ambiguousMaterials: null, profile: null }, devices: [], fit: null, sheetResistanceRows: [], notCompared: {} };
const openText = () => { const copy = field("Comparison").cloneNode(true) as HTMLElement; copy.querySelectorAll("details").forEach(item => item.remove()); return copy.textContent!; };

it("shows the readings of a four-point probe beside the sheet resistance they are compared with", async () => {
  mntApi.compareReadings.mockResolvedValue({ ...nothing, estimate: { available: true, ambiguousMaterials: null, profile: { materialId: "metal" } }, sheetResistanceRows: [
    direct("R01", 12.5, 0.193, { farFromEstimate: true }), direct("R02", 0.2, 0.193), direct("R09", 12.6, null, { note: "Device is not in the current coupon: not compared and not used in the fit." })] });
  await open();
  await readIn();
  await click(button("Compare with the estimate"));
  expect([...field("Sheet resistance compared").querySelectorAll("th")].map(cell => cell.textContent)).toEqual(["Device", "Measured (Ω/□)", "Expected (Ω/□)", "Difference", "Remark"]);
  expect(rows("Sheet resistance compared")).toEqual([
    ["R01", "12.5 ± 0.1", "0.193", "+6376.7 %", "Far from the estimate"],
    ["R02", "0.2 ± 0.1", "0.193", "+3.6 %", "Fits the estimate"],
    ["R09", "12.6 ± 0.1", "—", "—", "Not in the saved coupon, so not compared"]]);
  expect(openText()).not.toContain("There is no estimate");
  expect(openText()).not.toContain("The first");
});

it("says how many readings of a four-point probe there are when the table has only the first of them", async () => {
  mntApi.readings.mockResolvedValue({ datasets: [{ ...run, summary: { ...run.summary, quantities: { sheet_resistance: 340 } } }], problems: [] });
  mntApi.compareReadings.mockResolvedValue({ ...nothing, sheetResistanceRows: [direct("R01", 12.5, null), direct("R02", 12.6, null)] });
  await open();
  await click(button("Compare with the estimate"));
  expect(openText()).toContain("The first 2 of 340 readings of the sheet resistance.");
});

it("asks the service for more than one reading of a four-point probe", async () => {
  const asked = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}"));
  vi.stubGlobal("fetch", asked);
  await (await vi.importActual<typeof import("../api/mntClient")>("../api/mntClient")).mntApi.compareReadings(path, "meas-1");
  expect(JSON.parse(asked.mock.calls[0]![1].body as string)).toEqual({ descriptorPath: path, datasetId: "meas-1", rowLimit: 100 });
});

it("says openly that currents are not compared, and does not say that the profile has no sheet resistance", async () => {
  const why = "Stored but not compared in this version: 2 current row(s). Derive resistance (V / I) before import if you want them compared.";
  mntApi.compareReadings.mockResolvedValue({ ...nothing, estimate: { available: false, ambiguousMaterials: ["metal", "oxide"], profile: null }, notCompared: { current: 2 }, caveats: [...comparison.caveats, { id: "not_compared", severity: "info", text: why }] });
  await open(profileWith("metal", "oxide"));
  await readIn();
  await click(button("Compare with the estimate"));
  expect(openText()).toBe(why);
  expect(field("Comparison").textContent!.split(why)).toHaveLength(2);
  expect(said("status")).toContain("Nothing to compare: run1.csv");
});

it("says that no device of the file is in the coupon any more", async () => {
  mntApi.compareReadings.mockResolvedValue(nothing);
  await open();
  await readIn();
  await click(button("Compare with the estimate"));
  expect(openText()).toBe("None of the devices in this file is in the saved coupon.");
});

it("without any sheet resistance it names the value below only when there is one", async () => {
  const none = "There is no estimate to compare with: neither the coupon nor the process profile has a sheet resistance for these devices.";
  mntApi.compareReadings.mockResolvedValue({ ...nothing, sheetResistanceRows: [direct("R01", 12.5, null)] });
  await open();
  await readIn();
  await click(button("Compare with the estimate"));
  expect(openText()).toContain(none);
  expect(openText()).not.toContain("needs none");
  mntApi.compareReadings.mockResolvedValue({ ...nothing, devices: [device("R01", 320, null)], fit: comparison.fit });
  await click(button("Compare with the estimate"));
  expect(openText()).toContain(`${none} The value from the readings below needs none.`);
});

it("says that a comparison is old after the coupon was saved again, and compares again", async () => {
  const { save } = await openWith("c1");
  await readIn();
  await click(button("Compare with the estimate"));
  expect(button("Compare again")).toBeUndefined();
  await save("c2");
  expect(openText()).toContain("The coupon changed since this comparison, so it is old.");
  expect(button("Use this value in the process profile").disabled).toBe(true);
  expect(button("Use this value in the process profile").title).toBe("Press Compare again first");
  mntApi.compareReadings.mockResolvedValue({ ...comparison, devices: [device("R01", 320, 157)] });
  await click(button("Compare again"));
  expect(mntApi.compareReadings).toHaveBeenLastCalledWith(path, "meas-1", undefined);
  expect(rows("Devices compared")[0]![2]).toBe("157");
  expect(openText()).not.toContain("so it is old");
  expect(button("Use this value in the process profile").disabled).toBe(false);
});

it("does not repeat that there is no sheet resistance after one was written: it compares again by itself", async () => {
  const without = { ...comparison, estimate: { available: false, ambiguousMaterials: null, profile: null }, devices: [device("R01", 320, null)] };
  mntApi.compareReadings.mockResolvedValueOnce(without);
  const { willBe } = await openWith("c1");
  willBe({ ...profileWith("metal"), sha256: "p2" });
  await readIn();
  await click(button("Compare with the estimate"));
  expect(openText()).toContain("There is no estimate to compare with");
  await click(button("Use this value in the process profile"));
  await act(async () => answer("yes"));
  expect(said("status")).toContain("metal has a sheet resistance of 2.104 Ω/□ now");
  expect(openText()).not.toContain("There is no estimate to compare with");
  expect(openText()).not.toContain("so it is old");
  expect(rows("Devices compared")[0]![2]).toBe("314");
});

it("a comparison that could not be made again after the profile changed is called old, without a sentence that is no longer true", async () => {
  mntApi.compareReadings.mockResolvedValueOnce({ ...comparison, estimate: { available: false, ambiguousMaterials: null, profile: null }, devices: [device("R01", 320, null)] }).mockRejectedValueOnce(new Error("The service did not answer"));
  const { willBe } = await openWith("c1");
  willBe({ ...profileWith("metal"), sha256: "p2" });
  await readIn();
  await click(button("Compare with the estimate"));
  await click(button("Use this value in the process profile"));
  await act(async () => answer("yes"));
  expect(said("status")).toContain("metal has a sheet resistance of 2.104 Ω/□ now");
  expect(said("alert")).toBe("");
  expect(openText()).toContain("The process profile changed since this comparison, so it is old.");
  expect(openText()).not.toContain("There is no estimate to compare with");
  await click(button("Compare again"));
  expect(rows("Devices compared")[0]![2]).toBe("314");
});

it("offers Compare again when the service says that the value is of an older coupon", async () => {
  mntApi.adoptFit.mockRejectedValue(new Error("Fit fit-1 is out of date for the current coupon (the current fit is fit-2). Compare again and adopt the new fit."));
  await open();
  await readIn();
  await click(button("Compare with the estimate"));
  await click(button("Use this value in the process profile"));
  await act(async () => answer("yes"));
  expect(said("alert")).toContain("Compare again and adopt the new fit.");
  await click(button("Compare again"));
  expect(mntApi.compareReadings).toHaveBeenCalledTimes(2);
  expect(said("alert")).toBe("");
});

it("keeps the chosen material when it compares again, and lists the layer that got the value", async () => {
  mntApi.compareReadings.mockImplementation(async (_path: string, _id: string, material?: string) => material ? { ...comparison, estimate: { available: true, ambiguousMaterials: null, profile: { materialId: material } } }
    : { ...comparison, estimate: { available: false, ambiguousMaterials: ["metal", "oxide"], profile: null }, devices: [device("R01", 320, null)] });
  const { save, willBe } = await openWith("c1", profileWith("metal", "oxide", "resist"));
  willBe({ ...profileWith("metal", "oxide", "resist"), sha256: "p2" });
  await readIn();
  await click(button("Compare with the estimate"));
  await choose("Material of the estimate", "oxide");
  await choose("Layer for the measured value", "resist");
  await click(button("Use this value in the process profile"));
  await act(async () => answer("yes"));
  expect(mntApi.compareReadings).toHaveBeenLastCalledWith(path, "meas-1", "oxide");
  expect(rows("Devices compared")[0]![2]).toBe("314");
  expect([...field<HTMLSelectElement>("Material of the estimate").options].map(option => option.value)).toEqual(["metal", "oxide", "resist"]);
  await save("c2");
  await click(button("Compare again"));
  expect(mntApi.compareReadings).toHaveBeenCalledTimes(4);
  expect(mntApi.compareReadings).toHaveBeenLastCalledWith(path, "meas-1", "oxide");
  expect(field<HTMLSelectElement>("Material of the estimate").value).toBe("oxide");
  expect(openText()).not.toContain("so it is old");
});
