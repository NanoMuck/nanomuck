// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import { openForms, unsavedWork } from "../ide/unsaved";
import type { FlowAdapterStatus, Job, WaferSpaceStatus } from "../types";
import { click, describedBy, mount, typeText } from "../ui/testing";
import { BuildEvidenceList, FlowPanel } from "./FlowPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("shows saved CPU settings under the names on the screen, saves a changed one and explains GPU availability", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const save = vi.fn().mockResolvedValue(undefined);
  try {
    await act(async () => root.render(<FlowPanel tool={null} job={null}
      asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 }, resources: { threads: 12, klayoutWorkers: 1 } }}
      busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()}
      onOpenOutput={vi.fn()} onOpenNative={vi.fn()} onSaveResources={save} />));
    expect(field("Build thread limit", host).value).toBe("12");
    expect(field("Parallel timing corners", host).placeholder).toBe("Default");
    expect(field("Parallel DRC workers", host).value).toBe("1");
    expect(host.textContent).toContain("GPU: unavailable");
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent === "Save performance settings")!;
    expect(button.getAttribute("aria-disabled")).toBe("true"); // nothing to save yet
    await typeText(field("Build thread limit", host), "8");
    await act(async () => button.click());
    expect(save).toHaveBeenCalledWith({ threads: 8, klayoutWorkers: 1 });
  } finally { await act(async () => root.unmount()); }
});

it("does not call the build tools missing when the question about them had no answer", async () => {
  const panel = (unchecked: boolean) => <FlowPanel tool={null} unchecked={unchecked} job={null} asic={asic} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} />;
  const shown = await mount(panel(true)), head = () => document.querySelector(".flow-readiness")!.textContent;
  expect(head()).toBe("Runtime not checkedThe question had no answer.");
  await shown.rerender(panel(false));
  // Linux can need a minute to answer: nothing is said to be missing before that.
  expect(head()).toBe("Checking the runtime…Looking for LibreLane and the PDK.");
  expect(document.querySelector(".flow-readiness")!.className).toBe("flow-readiness checking");
});

it("says that Linux gave no answer about the build tools", async () => {
  const tool: FlowAdapterStatus = { id: "librelane", name: "LibreLane Classic", available: false, toolAvailable: false, pdkAvailable: false, state: "no_answer", version: null, detail: "LibreLane gave no answer. Linux may be busy. Try again.", pdk: "sky130A", scl: "sky130_fd_sc_hd", pdkRoot: "" };
  await mount(<FlowPanel tool={tool} job={null} asic={asic} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} />);
  expect(document.querySelector(".flow-readiness")!.textContent).toBe(`No answer from Linux${tool.detail}`);
});

it("says what was open when the build began", async () => {
  const text = "The module alu stands in rtl/alu.v and rtl/alu_new.v with different text. This run used rtl/alu.v.";
  const job = { id: "asic-1", kind: "asic_flow", status: "running", stage: "work", progress: 0.1, createdAt: "2026-12-23T10:00:00Z", startedAt: null, completedAt: null, stages: [], logs: [], artifacts: [], remarks: [{ id: "double", text }] } as unknown as Job;
  await mount(<FlowPanel tool={null} job={job} asic={asic} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} />);
  expect(document.body.textContent).toContain(text);
});

type Asic = Parameters<typeof FlowPanel>[0]["asic"];
const field = (name: string, host: ParentNode = document) => host.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const whyNotSaved = () => describedBy(button("Save performance settings"));
const asic: Asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } };
/** The panel in its window: `save` gives the resources that the project holds afterwards, or nothing when it could not be saved. */
async function open(start: Asic, save: (resources: NonNullable<Asic["resources"]>) => Asic["resources"] | void = () => undefined) {
  const applied = vi.fn();
  function Window() {
    const [held, hold] = useState(start);
    return <FlowPanel tool={null} job={null} asic={held} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()}
      onApplyConstraints={async settings => { applied(settings); }}
      onSaveResources={async resources => { const next = save(resources); if (next) hold(current => ({ ...current, resources: next })); }} />;
  }
  await mount(<Window />);
  return applied;
}

it("says why a CPU number cannot be saved, and keeps an emptied field on the default", async () => {
  const save = vi.fn();
  await open({ ...asic, resources: { threads: 12 } }, save);
  await typeText(field("Build thread limit"), "0");
  expect(document.body.textContent).toContain("Build thread limit: Between 1 and 256.");
  expect(whyNotSaved()).toEqual(["Build thread limit: Between 1 and 256."]);
  await click(button("Save performance settings"));
  expect(save).not.toHaveBeenCalled();
  expect(button("Apply constraints").disabled).toBe(false); // another form
  await typeText(field("Parallel DRC workers"), "33");
  await typeText(field("Build thread limit"), "");
  expect(document.body.textContent).toContain("Parallel DRC workers: Between 1 and 32.");
  await typeText(field("Parallel DRC workers"), "2");
  await click(button("Save performance settings"));
  expect(save).toHaveBeenCalledExactlyOnceWith({ klayoutWorkers: 2 });
});

it("says that the CPU settings are saved only when the project holds them", async () => {
  let works = false;
  await open(asic, resources => works ? { ...resources } : undefined);
  const saved = () => document.body.textContent!.includes("Saved. Used from the next build on.");
  await typeText(field("Build thread limit"), "4");
  await click(button("Save performance settings"));
  expect(saved()).toBe(false); // the window showed an error, and the panel hears nothing of it
  expect(whyNotSaved()).toEqual([]);
  works = true;
  await click(button("Save performance settings"));
  expect(saved()).toBe(true);
  expect(document.querySelector(".flow-constraints [role=status]")!.textContent).toBe("Saved. Used from the next build on.");
  expect(whyNotSaved()).toEqual(["Nothing is changed"]);
  await typeText(field("Build thread limit"), "6");
  expect(saved()).toBe(false);
  await typeText(field("Build thread limit"), "4");
  expect(saved()).toBe(false);
  await typeText(field("Build thread limit"), "5");
  await act(async () => { field("Build thread limit").focus(); field("Build thread limit").blur(); }); // as a real click on the button does
  await click(button("Save performance settings"));
  expect(saved()).toBe(true);
  await typeText(field("Build thread limit"), "x"); // no other number for the form, but a change on the screen
  expect(saved()).toBe(false);
  await typeText(field("Build thread limit"), "5");
  expect(saved()).toBe(false);
});

it("keeps what is typed when the project is read again with the same settings", async () => {
  const draw = (periodNs: number) => <FlowPanel tool={null} job={null} asic={{ ...asic, clock: { port: "clk", periodNs }, resources: { threads: 2 } }} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} onApplyConstraints={vi.fn()} onSaveResources={vi.fn()} />;
  const { rerender } = await mount(draw(10));
  await typeText(field("Build thread limit"), "4");
  await rerender(draw(12));
  expect(field("Build thread limit").value).toBe("4");
  expect(field("Clock period").value).toBe("12");
});

it("keeps the other open changes of a form when an advice changes one setting", async () => {
  const draw = (more: Partial<Asic>) => <FlowPanel tool={null} job={null} asic={{ ...asic, resources: { threads: 2 }, ...more }} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} onApplyConstraints={vi.fn()} onSaveResources={vi.fn()} />;
  const { rerender } = await mount(draw({}));
  await typeText(field("Clock period"), "12"); await typeText(field("Build thread limit"), "4");
  await rerender(draw({ dieArea: [0, 0, 120, 100], resources: { threads: 2, staWorkers: 3 } }));
  expect([field("Clock period").value, field("X max").value, field("Build thread limit").value, field("Parallel timing corners").value]).toEqual(["12", "120", "4", "3"]);
  await typeText(field("X max"), "150");
  await rerender(draw({ dieArea: [0, 0, 120, 100], resources: { threads: 2, staWorkers: 3 }, clock: { port: "clk", periodNs: 9 } }));
  expect([field("Clock period").value, field("X max").value]).toEqual(["9", "150"]);
});

it("says for the question before a build what is changed, how it is applied and where a mistake is", async () => {
  const apply = vi.fn().mockResolvedValue(true), save = vi.fn().mockResolvedValue(false);
  const draw = (job: Job | null, busy = false) => <FlowPanel tool={null} job={job} asic={{ ...asic, dieArea: [0, 0, 100, 100], resources: { threads: 2 } }} busy={busy} onRun={vi.fn()} onCancel={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} onApplyConstraints={apply} onSaveResources={save} />;
  const { rerender } = await mount(draw(null));
  expect(openForms("flow")).toEqual([]);
  await typeText(field("Clock period"), "12"); await typeText(field("X max"), "150");
  await typeText(field("Build thread limit"), ""); await typeText(field("Parallel DRC workers"), "3");
  const forms = () => openForms("flow");
  expect(forms().map(form => form.changes)).toEqual([["Clock period: 12 ns instead of 10 ns", "Fixed die area: 0, 0, 150, 100 µm instead of 0, 0, 100, 100 µm"], ["Build thread limit: the default instead of 2", "Parallel DRC workers: 3 instead of the default"]]);
  expect(forms().map(form => [form.mistake, form.wait])).toEqual([[null, null], [null, null]]);
  const worked: unknown[] = [];
  await act(async () => { for (const form of forms()) worked.push(await form.apply()); });
  expect(worked).toEqual([true, false]);
  expect(apply).toHaveBeenCalledExactlyOnceWith({ clockPeriodNs: 12, dieArea: [0, 0, 150, 100] });
  expect(save).toHaveBeenCalledExactlyOnceWith({ klayoutWorkers: 3 });
  await click(document.querySelector(".flow-sizing input")!);
  expect(forms()[0]!.changes[1]).toBe("Fixed die area: off instead of 0, 0, 100, 100 µm");
  await click(document.querySelector(".flow-sizing input")!);
  await typeText(field("X min"), "200");
  expect(forms()[0]!.mistake).toBe("X max must be larger than X min.");
  await act(async () => forms()[0]!.show());
  expect(document.activeElement).toBe(field("X max"));
  await rerender(draw(null, true)); // the window is busy with the start that asks
  expect(forms()[0]!.wait).toBeNull();
  await rerender(draw({ id: "asic-1", kind: "asic_flow", status: "running", stage: "work", progress: 0.1, createdAt: "2026-12-23T10:00:00Z", startedAt: null, completedAt: null, stages: [], logs: [], artifacts: [] } as unknown as Job));
  expect(forms().map(form => form.wait)).toEqual(["A build is running", "A build is running"]);
});

it("names no size that nobody typed: while the size is wrong only the mistake is said", async () => {
  await open(asic);
  await click(document.querySelector(".flow-sizing input")!);
  const form = () => openForms("flow")[0]!;
  expect([form().mistake, form().changes]).toEqual(["X max: Enter a number.", []]);
  await typeText(field("Clock period"), "abc"); // the mistake of the clock is said first, and the one of the size is not forgotten
  expect(form().mistake).toMatch(/^Clock period: /);
  expect(form().changes).toEqual(["X max: Enter a number."]);
  await typeText(field("Clock period"), "10"); await typeText(field("X max"), "150"); await typeText(field("Y max"), "100");
  expect([form().mistake, form().changes]).toEqual([null, ["Fixed die area: 0, 0, 150, 100 µm instead of off"]]);
});

it("says beside a build that found no room what to do, and leads to the size of the chip", async () => {
  const onOpenSettings = vi.fn(), hint = "Give the chip more area: Size of the chip, under Digital ASIC build in Project settings, width and height. Try 140 x 140 µm.";
  const job = { id: "asic-1", kind: "asic_flow", status: "failed", stage: "placement", progress: 1, createdAt: "2026-12-23T10:00:00Z", startedAt: null, completedAt: null, stages: [], logs: [], artifacts: [],
    errorDetails: { stage: "placement", tool: "librelane", message: "The design is too full for the chip area.", category: "runtime", rawLogReference: "", action: "settings.asic", hint } } as unknown as Job;
  const draw = (shown: Job) => <FlowPanel tool={null} job={shown} asic={asic} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} onOpenSettings={onOpenSettings} />;
  const { rerender } = await mount(draw(job));
  expect(document.querySelector(".flow-error")!.textContent).toContain(hint);
  await click(button("Open the size of the chip"));
  expect(onOpenSettings).toHaveBeenCalledExactlyOnceWith("asic", "asic.dieArea");
  await rerender(draw({ ...job, errorDetails: { ...job.errorDetails!, hint: "The setting CORE_AREA of this build fixes the room, so another width and height change nothing." } }));
  expect(button("Open the size of the chip")).toBeUndefined();
  await click(button("Open the build settings"));
  expect(onOpenSettings).toHaveBeenLastCalledWith("asic", "asic.overrides");
  await rerender(draw({ ...job, errorDetails: { ...job.errorDetails!, action: null, hint: "Give the block more area." } })); // a block: no page has its size
  expect(document.querySelector(".flow-error")!.textContent).toContain("Give the block more area.");
  expect(button("Open the size of the chip") ?? button("Open the build settings")).toBeUndefined();
});

it("reads a clock with a comma, and says why the constraints cannot be applied", async () => {
  const applied = await open({ ...asic, dieArea: [0, 0, 100, 200] });
  const why = () => button("Apply constraints").title;
  await typeText(field("Clock period"), "");
  expect(field("Clock period").value).toBe("");
  expect(button("Apply constraints").disabled).toBe(true);
  expect(why()).toBe("Clock period: Enter a number.");
  await typeText(field("Clock period"), "0");
  expect(why()).toBe("Clock period: More than 0 ns.");
  await typeText(field("Clock period"), "25 M"); // half typed: the frequency of the old number does not stand below it
  expect(document.querySelector(".clock-note")?.textContent ?? "").not.toContain("= 100 MHz");
  await typeText(field("Clock period"), "25 MHz");
  expect(document.querySelector(".clock-note")!.textContent).toContain("= 25 MHz");
  expect(document.querySelector(".ui-field-said")!.textContent).toBe("25 MHz = 40 ns");
  await typeText(field("Clock period"), "10,5");
  expect(field("Clock period").value).toBe("10,5");
  await typeText(field("X min"), "-1");
  expect(why()).toBe("X min: At least 0 µm.");
  await typeText(field("X min"), "150");
  expect(why()).toBe("X max must be larger than X min.");
  expect(document.querySelector(".flow-constraints .ui-problem:not(:empty)")!.textContent).toBe("X max must be larger than X min.");
  await typeText(field("X max"), "250,5");
  await typeText(field("Y max"), "0");
  expect(why()).toBe("Y max: More than 0 µm.");
  await typeText(field("Y min"), "300");
  await typeText(field("Y max"), "300");
  expect(why()).toBe("Y max must be larger than Y min.");
  await act(async () => { field("Y max").focus(); field("Y max").blur(); });
  await typeText(field("Y max"), "x");
  expect(why()).toContain("\"x\" is not a number");
  await click(document.querySelector('.flow-sizing input')!); // without a fixed area the rectangle does not count
  await click(button("Apply constraints"));
  expect(applied).toHaveBeenLastCalledWith({ clockPeriodNs: 10.5, dieArea: null });
  await click(document.querySelector('.flow-sizing input')!);
  expect(field("Y max").value).toBe("300");
  await typeText(field("Y max"), "400");
  await click(button("Apply constraints"));
  expect(applied).toHaveBeenLastCalledWith({ clockPeriodNs: 10.5, dieArea: [150, 300, 250.5, 400] });
});

it("says that a build stopped in words, opens its evidence, and lists the layout first", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const open = vi.fn();
  const job = { id: "asic-1", kind: "asic_flow", status: "failed", stage: "lint", progress: 0.1, createdAt: "2026-12-01T10:00:00Z", startedAt: null, completedAt: null, logs: [], stages: [], metrics: null, buildEvidence: null,
    artifacts: [{ name: "synthesis-counter.nl.v", path: "a", mediaType: "text/plain" }, { name: "metrics.json", path: "b", mediaType: "application/json" }, { name: "counter.gds", path: "c", mediaType: "application/octet-stream" }],
    errorDetails: { stage: "lint", tool: "librelane", message: "LibreLane exited with code 2", category: "runtime", rawLogReference: "" } } as unknown as Job;
  try {
    const draw = (shown: Job) => act(async () => root.render(<FlowPanel tool={null} job={shown} asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }}
      busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} onOpenEvidence={open} />));
    await draw(job);
    const said = host.querySelector(".flow-error")!;
    expect(said.querySelector("strong")!.textContent).toBe("Build stopped");
    expect(said.textContent).not.toContain("runtime");
    await act(async () => said.querySelector("button")!.click());
    expect(open).toHaveBeenCalledWith("asic-1");
    expect([...host.querySelectorAll(".flow-artifacts button strong")].map(item => item.textContent)).toEqual(["counter.gds", "synthesis-counter.nl.v", "metrics.json"]);
    await draw({ ...job, errorDetails: { ...job.errorDetails!, category: "timing" } });
    expect(host.querySelector(".flow-error strong")!.textContent).toBe("timing");
  } finally { await act(async () => root.unmount()); }
});

it("opens Chip & pads from a build that the plan of the chip has stopped", async () => {
  const command = vi.fn();
  const message = "Chip plan: The pads clk_pad and rst_pad would overlap at the bottom left corner: a pad reaches further into the chip than the corner cell does. 1360 by 1360 µm is large enough for these pads: type it in Chip & pads, or press Fit die to pads there.";
  const job = { id: "asic-1", kind: "asic_flow", status: "failed", stage: "lint", progress: 0, createdAt: "2026-12-01T10:00:00Z", startedAt: null, completedAt: null, logs: [], stages: [], metrics: null, buildEvidence: null, artifacts: [],
    errorDetails: { stage: "lint", tool: "librelane", message, category: "configuration", rawLogReference: "", action: "tools.chip" } } as unknown as Job;
  const draw = (shown: Job) => <FlowPanel tool={null} job={shown} asic={asic} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} onOpenEvidence={vi.fn()} onOpenChip={command} />;
  const { rerender } = await mount(draw(job));
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(".flow-error button")];
  expect(document.querySelector(".flow-error")!.textContent).toContain("1360 by 1360 µm is large enough");
  expect(buttons().map(item => item.textContent)).toEqual(["Open Chip & pads", "Open evidence"]);
  // A bare button takes the red of the box for its text and the grey of the browser below it: not to be read in the dark theme.
  expect(buttons().map(item => [item.className, item.dataset.variant, item.dataset.size])).toEqual(Array(2).fill(["ui-btn", "secondary", "28"]));
  await click(buttons()[0]!);
  expect(command).toHaveBeenCalledOnce();
  await rerender(draw({ ...job, errorDetails: { ...job.errorDetails!, action: null } }));
  expect(buttons().map(item => item.textContent)).toEqual(["Open evidence"]);
});

it("checks an old verdict again from the red box, and says why it waits", async () => {
  const again = vi.fn();
  const job = { id: "asic-1", kind: "asic_flow", status: "failed", stage: "lint", progress: 1, createdAt: "2026-12-01T10:00:00Z", startedAt: null, completedAt: null, logs: [], stages: [], metrics: null, buildEvidence: null, artifacts: [],
    errorDetails: { stage: "lint", tool: "librelane", message: "Not accepted", category: "evidence", rawLogReference: "" } } as unknown as Job;
  const draw = (checking: string | null) => <FlowPanel tool={null} job={job} asic={asic} busy={false} checking={checking} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} onRecheck={again} />;
  const { rerender } = await mount(draw(null));
  const button = () => document.querySelector<HTMLButtonElement>(".flow-error button")!;
  expect([button().textContent, button().dataset.variant]).toEqual(["Check again", "secondary"]);
  expect(button().title).toContain("Nothing is rerun");
  await click(button());
  expect(again).toHaveBeenCalledExactlyOnceWith(job);
  await rerender(draw("asic-1"));
  await click(button());
  expect(again).toHaveBeenCalledOnce();
  expect(describedBy(button())).toEqual(["The check is running."]);
});

it("folds the reports of a build by their timing case, so that no two outputs read alike", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const open = vi.fn();
  const folder = ".wafersmith/runs/asic-1/design/runs/asic-1/55-openroad-stapostpnr";
  const reports = ["max_ss_125C_4v50", "min_ff_n40C_5v50"].flatMap(corner => ["max.rpt", "min.rpt", "clock.rpt", "power.rpt"].map(name => ({ name, path: `${folder}/${corner}/${name}`, mediaType: "text/plain" })));
  const job = { id: "asic-1", kind: "asic_flow", status: "succeeded", stage: "complete", progress: 1, createdAt: "2026-12-01T10:00:00Z", startedAt: null, completedAt: null, logs: [], stages: [], metrics: null, buildEvidence: null, errorDetails: null,
    artifacts: [...reports, { name: "counter.gds", path: ".wafersmith/runs/asic-1/design/runs/asic-1/final/gds/counter.gds", mediaType: "application/octet-stream" }] } as unknown as Job;
  try {
    await act(async () => root.render(<FlowPanel tool={null} job={job} asic={{ flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } }}
      busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={open} onOpenNative={vi.fn()} />));
    const buttons = [...host.querySelectorAll<HTMLButtonElement>(".flow-artifacts button")], names = buttons.map(item => item.textContent);
    expect(names).toHaveLength(9);
    expect(new Set(names).size).toBe(9);
    expect(names[0]).toContain("counter.gds");
    expect([...host.querySelectorAll(".flow-artifacts summary strong")].map(item => item.textContent)).toEqual([
      "Timing after layout: hot and slow, 125 °C, 4.5 V, slow wires", "Timing after layout: cold and fast, -40 °C, 5.5 V, fast wires"]);
    await act(async () => buttons.find(item => item.textContent!.startsWith("max.rpt") && item.textContent!.includes("ff_n40C"))!.click());
    expect(open).toHaveBeenCalledWith(job, reports[4]);
  } finally { await act(async () => root.unmount()); }
});

it("offers no size of its own for the chip, and says that the build chooses one without it", async () => {
  const applied = await open(asic);
  const sizing = document.querySelector(".flow-sizing")!;
  expect(sizing.textContent).toContain("The build chooses the size from your circuit");
  await click(sizing.querySelector("input")!);
  expect(["X min", "Y min", "X max", "Y max"].map(name => field(name).value)).toEqual(["0", "0", "", ""]);
  expect([button("Apply constraints").disabled, button("Apply constraints").title]).toEqual([true, "X max: Enter a number."]);
  await typeText(field("X max"), "300"); await typeText(field("Y max"), "250");
  await click(button("Apply constraints"));
  expect(applied).toHaveBeenLastCalledWith({ clockPeriodNs: asic.clock.periodNs, dieArea: [0, 0, 300, 250] });
});

it("tells the window while a clock, a die or a CPU number is typed and not applied", async () => {
  await open({ ...asic, resources: { threads: 12 }, dieArea: [0, 0, 100, 100] }, resources => resources);
  const listed = () => unsavedWork("flow");
  const all = ["ASIC flow settings"];
  expect(listed()).toEqual([]);
  for (const [name, typed, saved] of [["Clock period", "12,5", "10"], ["X max", "200", "100"], ["Build thread limit", "8", "12"], ["Clock period", "1,000", "10"]] as const) {
    await typeText(field(name), typed);
    expect(listed()).toEqual(all);
    await typeText(field(name), saved);
    expect(listed()).toEqual([]);
  }
  const fixed = document.querySelector<HTMLInputElement>(".flow-sizing input")!;
  await click(fixed);
  expect(listed()).toEqual(all);
  await click(fixed);
  expect(listed()).toEqual([]);
  await typeText(field("Build thread limit"), "8");
  await click(button("Save performance settings"));
  expect(listed()).toEqual([]);
});

it("shows the error and the checks of a failed build above the settings, the open ones first", async () => {
  const check = (id: string, status: string) => ({ id, label: id, status, required: true, value: null, detail: "", step: null });
  const job = { id: "asic-1", kind: "asic_flow", status: "failed", stage: "sta", progress: 0.9, createdAt: "2026-12-01T10:00:00Z", startedAt: null, completedAt: null, logs: [], stages: [], metrics: null,
    artifacts: [{ name: "layout-preview.png", path: "p", mediaType: "image/png" }], buildEvidence: { accepted: false, policy: "p", checks: [check("lvs", "passed"), check("max_slew", "review"), check("hold", "failed")] },
    errorDetails: { stage: "sta", tool: "librelane", message: "Hold timing failed. (LibreLane exited with code 2)", category: "timing", rawLogReference: "" } } as unknown as Job;
  await mount(<FlowPanel tool={null} job={job} asic={asic} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} />);
  const before = (first: string, then: string) => Boolean(document.querySelector(first)!.compareDocumentPosition(document.querySelector(then)!) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(before(".flow-error", ".flow-constraints")).toBe(true);
  expect(before(".build-evidence", ".flow-constraints")).toBe(true);
  expect(document.querySelectorAll(".flow-error, .build-evidence").length).toBe(2);
  expect([...document.querySelectorAll(".evidence-label")].map(item => item.textContent)).toEqual(["hold", "max_slew", "lvs"]);
  expect(document.querySelector(".layout-preview figcaption span")!.textContent).toBe("Layout of a build that was not accepted");
});

it("lets the slot or the tile decide the size: no number can be typed and none is sent", async () => {
  const applied = vi.fn(async () => undefined);
  vi.spyOn(api, "waferSpaceStatus").mockImplementation(async path => { if (path === "silent") throw new Error("no answer"); return { slots: [{ name: "0p5x0p5", dieArea: [0, 0, 1936, 2531] }] } as unknown as WaferSpaceStatus; });
  const draw = (target: { [key: string]: unknown }, path = "p") => <FlowPanel key={path + JSON.stringify(target)} tool={null} job={null} asic={{ ...asic, dieArea: [0, 0, 150, 150] }} busy={false} descriptorPath={path} target={target}
    onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={applied} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} />;
  const says = () => document.querySelector(".flow-sized")!.textContent;
  const { rerender } = await mount(draw({ profile: "wafer-space-gf180-run3", slot: "0p5x0p5" }));
  await act(async () => { await Promise.resolve(); });
  expect(says()).toBe("The slot 0p5x0p5 decides the size: 1.94 × 2.53 mm.");
  expect(document.querySelector(".flow-sizing, .die-grid")).toBeNull();
  await typeText(field("Clock period"), "12");
  await click(button("Apply constraints"));
  expect(applied).toHaveBeenLastCalledWith({ clockPeriodNs: 12 });
  await rerender(draw({ profile: "wafer-space-gf180-run3", slot: "0p5x0p5" }, "silent"));
  await act(async () => { await Promise.resolve(); });
  expect(says()).toBe("The slot 0p5x0p5 decides the size.");
  await rerender(draw({ profile: "tiny-tapeout-ihp27a", tiles: "1x2" }));
  expect(says()).toBe("The tile 1x2 decides the size.");
});

/** A build as the service gives it, on the panel. */
const panelOf = (more: Partial<Job>, props: Partial<Parameters<typeof FlowPanel>[0]> = {}) => <FlowPanel tool={null} asic={asic} busy={false} onRun={vi.fn()} onCancel={vi.fn()} onApplyConstraints={vi.fn()} onOpenOutput={vi.fn()} onOpenNative={vi.fn()} {...props}
  job={{ id: "asic-1", kind: "asic_flow", status: "succeeded", stage: "completed", progress: 1, createdAt: "2026-12-01T10:00:00Z", startedAt: null, completedAt: null, stages: [], logs: [], artifacts: [], metrics: null, ...more } as unknown as Job} />;

it("keeps what is typed while the clock and the size are being saved, and takes a value from elsewhere", async () => {
  let answer!: (saved: boolean) => void, change!: (next: Partial<Asic>) => void;
  function Window() {
    const [held, hold] = useState<Asic>(asic); change = next => hold(now => ({ ...now, ...next }));
    // The window shows the saved project before it answers the form.
    return panelOf({}, { job: null, asic: held, onApplyConstraints: async next => {
      if (await new Promise<boolean>(resolve => { answer = resolve; })) { hold(now => ({ ...now, clock: { ...now.clock, periodNs: next.clockPeriodNs }, ...(next.dieArea && { dieArea: next.dieArea as Asic["dieArea"] }) })); return true; }
      return false;
    } });
  }
  await mount(<Window />);
  const said = async (saved: boolean) => { await act(async () => answer(saved)); await act(async () => { await Promise.resolve(); }); };
  await typeText(field("Clock period"), "12"); await click(document.querySelector(".flow-sizing input")!);
  await typeText(field("X max"), "150"); await typeText(field("Y max"), "150");
  await click(button("Apply constraints"));
  await typeText(field("Clock period"), "13"); await typeText(field("X max"), "160");
  await said(true);
  expect([field("Clock period").value, field("X max").value, field("Y max").value]).toEqual(["13", "160", "150"]);
  expect(openForms("flow")[0]!.changes).toEqual(["Clock period: 13 ns instead of 12 ns", "Fixed die area: 0, 0, 160, 150 µm instead of 0, 0, 150, 150 µm"]);
  await click(button("Apply constraints")); await said(false); // refused: nothing is on its way any more
  await act(async () => change({ clock: { port: "clk", periodNs: 13 }, dieArea: [0, 0, 160, 150] })); // the same values, now from somewhere else
  await typeText(field("Clock period"), "14");
  await act(async () => change({ clock: { port: "clk", periodNs: 9 }, dieArea: [0, 0, 200, 200] }));
  expect([field("Clock period").value, field("X max").value]).toEqual(["9", "200"]);
});

it("calls a timing check a timing check, and a build that was asked to stop earlier a partial run", async () => {
  const { host, rerender } = await mount(panelOf({ stage: "partial", runOptions: { toStep: "OpenROAD.STAPrePNR" } as Job["runOptions"] }));
  expect(host.querySelector(".job-status")!.textContent).toBe("timing check");
  expect(host.textContent).not.toContain("partial run"); expect(host.querySelector(".flow-error")).toBeNull();
  await rerender(panelOf({ stage: "partial", runOptions: { toStep: "OpenROAD.Floorplan" } as Job["runOptions"] }));
  expect(host.querySelector(".job-status")!.textContent).toBe("partial run");
  expect(host.querySelector(".flow-error")).not.toBeNull();
});

it("calls the picture and the numbers of a stopped build what they are", async () => {
  const picture = [{ name: "layout-preview.png", path: "p", mediaType: "image/png" }], metrics = { wns: 1, tns: 0, areaUm2: null, cellCount: null, utilizationPercent: null, wirelengthUm: null, drcCount: null };
  const more = { artifacts: picture, metrics } as unknown as Partial<Job>;
  const { host, rerender } = await mount(panelOf({ ...more, status: "cancelled" }));
  const words = () => [host.querySelector(".layout-preview figcaption span")!.textContent, host.querySelector(".flow-metrics strong")!.textContent];
  expect(words()).toEqual(["Layout of a stopped build, not checked", "Numbers of a stopped build, not checked"]);
  await rerender(panelOf(more));
  expect(words()).toEqual(["Final routed layout", "Final metrics"]);
});

it("offers to do later only the check that Stop cut off, not one that was left out", async () => {
  const check = (id: string, detail: string) => ({ id, label: id, status: "not_performed", required: true, value: null, detail, step: null });
  const checks = [check("pad_orientation", ""), check("magic_drc", "The build was stopped before this check had ended. The next build does it again."), check("pad_rails", "The project has switched this check off.")];
  const job = { id: "asic-1", status: "cancelled", buildEvidence: { accepted: false, policy: "p", checks } } as unknown as Job, onRecheck = vi.fn();
  const { host } = await mount(<BuildEvidenceList job={job} onRecheck={onRecheck} />);
  const offered = [...host.querySelectorAll<HTMLButtonElement>(".evidence-fix")];
  expect(offered.map(item => item.closest("li")!.querySelector(".evidence-label")!.textContent)).toEqual(["magic_drc"]);
  await click(offered[0]!);
  expect(onRecheck).toHaveBeenCalledExactlyOnceWith(job);
});
