// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import { unsavedWork } from "../ide/unsaved";
import type { Job, WaferSpaceStatus } from "../types";
import { click, describedBy, mount, typeText } from "../ui/testing";
import { FlowPanel } from "./FlowPanel";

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
