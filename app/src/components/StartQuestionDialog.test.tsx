// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { fixesOfPoint } from "../ide/problemFixes";
import { NotStarted, rememberAnswers, startQuestion, type StartPoint } from "../ide/startQuestion";
import { StartQuestionDialog } from "./StartQuestionDialog";

// The question as the window meets it: the real API client and the real dialog, with a service that asks until it hears "anyway".
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const PROJECT = "C:\\Projects\\Lab\\Lab.sbproj";
const TEST: StartPoint = { id: "test", message: "The newest simulation failed: count was 3.", hint: "Correct it first.", action: "run.open", job: "sim-1" };
const DOUBLE: StartPoint = { id: "double", message: "The module alu stands in rtl/alu.v and rtl/alu_new.v with different text.", hint: "Which one counts?", action: "settings.design",
  choose: { module: "alu", files: ["rtl/alu.v", "rtl/alu_new.v"], used: "rtl/alu.v", also: { "rtl/alu_new.v": ["adder"] } } };
const TOP: StartPoint = { id: "top", message: "The module board uses core.", hint: "Take board as the top.", action: "settings.design", useTop: { at: "design.top", names: ["board"] } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let points: StartPoint[];
let sent: { path: string; body: Record<string, unknown> }[];
let refusal: string | null, problems: unknown[];
async function service(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = new URL(String(url)).pathname;
  if (path === "/api/v1/projects/overview") return json({ problems });
  const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
  sent.push({ path, body });
  if (refusal) return json({ detail: refusal }, 400);
  return points.length && !body.anyway ? json({ detail: { code: "ask_before_start", points, message: points.map(point => point.message).join(" ") } }, 409) : json({ id: `job-${sent.length}` }, 202);
}

const dialog = () => document.querySelector<HTMLElement>('[data-testid="start-question"]');
const buttons = () => [...dialog()!.querySelectorAll("button")].map(item => item.textContent).filter(Boolean);
const button = (name: string) => [...dialog()!.querySelectorAll("button")].find(item => item.textContent === name)!;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
const click = async (name: string) => { await act(async () => { button(name).click(); }); await settle(); };
const start = async <T,>(send: () => Promise<T>) => {
  const outcome: { value?: T; error?: Error } = {};
  send().then(value => { outcome.value = value; }, (error: Error) => { outcome.error = error; });
  await settle();
  return outcome;
};

let root: Root;
const onFix = vi.fn();
beforeEach(async () => {
  points = [TEST, DOUBLE, TOP]; sent = []; refusal = null; problems = []; onFix.mockClear();
  vi.stubGlobal("fetch", vi.fn(service));
  const place = document.createElement("div"); document.body.append(place);
  root = createRoot(place);
  await act(async () => root.render(<StartQuestionDialog project={PROJECT} onFix={onFix} />));
});
afterEach(async () => {
  while (dialog()) await click("Cancel");
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const ROUTES: [string, string, string, () => Promise<unknown>, Record<string, unknown>][] = [
  ["a simulation", "/api/v1/simulations", "Start the simulation?", () => api.startSimulation(PROJECT, "iverilog"), { engine: "iverilog" }],
  ["one of several tests", "/api/v1/simulations", "Start the simulation?", () => api.startSimulation(PROJECT, undefined, "Reset"), { test: "Reset" }],
  ["the tests of a project", "/api/v1/test-lists", "Start the tests?", () => api.startTests(PROJECT, "all"), { which: "all" }],
  ["the check of the code", "/api/v1/engineering/rtl-lint", "Check the code?", () => api.startRtlLint(PROJECT), {}],
  ["the timing check", "/api/v1/flows/asic", "Check the timing?", () => api.startAsicFlow(PROJECT, { toStep: "OpenROAD.STAPrePNR" }), { toStep: "OpenROAD.STAPrePNR" }],
  ["a chip build", "/api/v1/flows/asic", "Build the chip?", () => api.startAsicFlow(PROJECT, { again: true }), { again: true }],
  ["Simulate, then build", "/api/v1/pipelines", "Simulate, then build?", () => api.startPipeline(PROJECT, { simulate: true }), { simulate: true, toStep: null }],
];

describe("the question before a start", () => {
  it.each(ROUTES)("asks before %s and sends the same request again with anyway", async (_, path, title, send, more) => {
    const run = await start(send);
    expect(run).toEqual({});
    expect(dialog()!.querySelector("h2")!.textContent).toBe(title);
    await click("Start all the same");
    expect(sent).toEqual([{ path, body: { descriptorPath: PROJECT, ...more } }, { path, body: { descriptorPath: PROJECT, ...more, anyway: true } }]);
    expect(run.value).toEqual({ id: "job-2" });
    expect(dialog()).toBeNull();
  });

  it("shows every point in the order of the service, with its hint and its way out", async () => {
    await start(() => api.startAsicFlow(PROJECT));
    expect([...dialog()!.querySelectorAll("li")].map(item => item.querySelector("p")!.textContent)).toEqual([TEST.message, DOUBLE.message, TOP.message]);
    expect([...dialog()!.querySelectorAll("li")].map(item => item.querySelectorAll("p")[1]!.textContent)).toEqual([TEST.hint, DOUBLE.hint, TOP.hint]);
    expect(buttons()).toEqual(["Open the run", "Use rtl/alu.v", "Use rtl/alu_new.v", "Use board as top", "Cancel", "Start all the same"]);
    expect(document.activeElement).toBe(button("Cancel")); // Enter on a question that just appeared starts nothing
  });

  it.each([["Cancel", () => click("Cancel")],
    ["Escape", () => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); })]])(
    "starts nothing after %s, and nothing waits", async (_, answer) => {
      const run = await start(() => api.startAsicFlow(PROJECT));
      await answer(); await settle();
      expect(dialog()).toBeNull();
      expect(startQuestion()).toBeNull();
      expect(run.error).toBeInstanceOf(NotStarted);
      expect(run.error!.name).toBe("AbortError"); // the lab ends its sequence with it, as with its own Cancel
      expect(sent).toHaveLength(1);
      expect(onFix).not.toHaveBeenCalled();
    });

  it("an offer ends the start first and is carried out after it; nothing is sent again", async () => {
    const run = await start(() => api.startAsicFlow(PROJECT));
    onFix.mockImplementation(() => { expect(run.error).toBeInstanceOf(NotStarted); });
    await click("Use board as top");
    expect(onFix).toHaveBeenCalledTimes(1);
    expect(onFix.mock.calls[0]).toEqual([expect.objectContaining({ id: "top" }), expect.objectContaining({ kind: "use-top", at: "design.top", name: "board" })]);
    expect(sent).toHaveLength(1);
    expect(dialog()).toBeNull();
  });

  it("offers nothing about a project that is not the open one", async () => {
    await start(() => api.startSimulation("C:\\Projects\\Other\\Other.sbproj"));
    expect(buttons()).toEqual(["Cancel", "Start all the same"]);
  });

  it("a chip without room for a gate has no way to start all the same, only the way to correct it", async () => {
    refusal = "The chip is too small: 10 x 10 µm. Make it larger: Size of the chip.";
    problems = [{ id: "x", message: "Another thing.", hint: "Look.", action: "settings.asic" }, { id: "y", severity: "error", message: "The chip is too small: 10 x 10 µm.", hint: "Make it larger: Size of the chip.", action: "settings.asic", useSize: [100, 100] }];
    const run = await start(() => api.startAsicFlow(PROJECT));
    expect(dialog()!.querySelector("h2")!.textContent).toBe("The chip cannot be built yet");
    expect(buttons()).toEqual(["Use 100×100 µm", "Cancel"]);
    await click("Use 100×100 µm");
    expect(onFix.mock.calls[0]![1]).toMatchObject({ kind: "size", size: [100, 100] });
    expect(run.error).toBeInstanceOf(NotStarted);
  });

  it("every other refusal stays what it is, also when the list of problems cannot be read", async () => {
    refusal = "The managed runtime is busy.";
    expect((await start(() => api.startAsicFlow(PROJECT))).error!.message).toBe(refusal);
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => String(url).includes("overview") ? json({ detail: "no" }, 500) : service(url, init)));
    expect((await start(() => api.startAsicFlow(PROJECT))).error!.message).toBe(refusal);
    expect(dialog()).toBeNull();
  });

  it("a series of runs asks once for the same points", async () => {
    points = [DOUBLE];
    const forget = rememberAnswers();
    const first = await start(() => api.startSimulation(PROJECT));
    await click("Start all the same");
    const second = await start(() => api.startSimulation(PROJECT));
    expect([first.value, second.value]).toEqual([{ id: "job-2" }, { id: "job-4" }]);
    expect(dialog()).toBeNull();
    points = [DOUBLE, TOP]; // something new is asked again
    await start(() => api.startSimulation(PROJECT));
    expect(dialog()).not.toBeNull();
    await click("Cancel");
    forget(); points = [DOUBLE];
    await start(() => api.startSimulation(PROJECT));
    expect(dialog()).not.toBeNull();
    await click("Cancel");
  });
});

describe("the ways out of a point", () => {
  const labels = (point: Partial<StartPoint>) => fixesOfPoint({ id: "x", message: "x", ...point }).map(fix => fix.label);
  it("has a button for every offer", () => {
    expect(labels({ useSize: [120, 100], action: "settings.asic" })).toEqual(["Use 120×100 µm"]);
    expect(labels({ processes: { analog: "sky130A", chip: "gf180mcuD" }, action: "settings.asic" })).toEqual(["Analog settings", "Chip settings"]);
    // The service names the inputs that clock registers first (start_checks.py). A name such as clk_en says less than that.
    expect(labels({ clockPort: { port: "clk", inputs: ["osc", "clk_i"], used: true }, action: "settings.asic" })).toEqual(["Use osc", "Use clk_i"]);
    expect(labels({ clockPort: { port: "clk", inputs: ["osc", "clk_i", "a", "b"], used: true }, action: "settings.asic" })).toEqual(["Use osc", "Use clk_i", "Use a", "Open settings"]);
    expect(labels({ clockPort: { port: "clk", inputs: [], used: true }, action: "settings.asic" })).toEqual(["Open settings"]);
    expect(labels({ newTiming: true, file: "asic/lab.sdc", action: "open.file" })).toEqual(["Create timing constraints", "Open the file"]);
    expect(labels({ action: "tools.timing" })).toEqual(["Show timing paths"]);
    expect(labels({ action: "settings.design" })).toEqual(["Open settings"]);
    expect(labels({})).toEqual([]);
  });
  it("says which other modules go with the file that is left out", () => {
    const [keep, take] = fixesOfPoint(DOUBLE);
    expect(keep).toMatchObject({ kind: "keep-file", file: "rtl/alu.v", others: ["rtl/alu_new.v"], lost: ["adder"] });
    expect(take).toMatchObject({ kind: "keep-file", file: "rtl/alu_new.v", others: ["rtl/alu.v"], lost: [] });
  });
});
