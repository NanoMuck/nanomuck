// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { TimingFile } from "../ide/clockChange";
import { fixesFor } from "../ide/problemFixes";
import type { ProjectInfo, SlowCase } from "../types";
import { advance, click, mount } from "../ui/testing";
import { ChipTimingOffer } from "./ChipTimingOffer";
import { SlowCorner } from "./SlowCorner";
import { TimingFileNote } from "./TimingFileNote";

vi.mock("../api/client", () => ({ api: { timingFile: vi.fn(), fileOperation: vi.fn(), writeFile: vi.fn() } }));
const FILE = "constraints/cpu.sdc", button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text);
/** What the service says about the file of a customer's CPU: none of the usual limits. */
const cpu: TimingFile = { file: FILE, used: true, clock: { periodNs: 10, source: "sdc", file: FILE, line: 3 }, settingsNs: 12.9, two: { settingsNs: 12.9, fileNs: 10, file: FILE, line: 3 }, which: "", change: null, why: null, lineText: null,
  limits: [{ id: "transition", words: "how slow an edge may be", usual: "0.75 ns", has: false }, { id: "derate", words: "the safety margin on every delay", usual: "5 %", has: false }, { id: "load", words: "what the outputs drive", usual: null, has: true }] };
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

const note = async (found: TimingFile, chip = false) => {
  vi.mocked(api.timingFile).mockResolvedValue(found);
  const onEqual = vi.fn(), onOpenChip = vi.fn(), { host } = await mount(<TimingFileNote descriptorPath="p" periodNs={12.9} text="create_clock" chip={chip} onEqual={onEqual} onOpenChip={onOpenChip} />);
  await advance(400);
  return { host, onEqual, onOpenChip, text: () => host.textContent! };
};

it("the page of the timing file says which clock counts, and makes the two equal", async () => {
  const { text, onEqual } = await note(cpu);
  expect(api.timingFile).toHaveBeenCalledWith("p", undefined, "create_clock"); // the text on screen, not the saved one
  expect(text()).toContain("The layout and the timing checks take the clock from this file: 10 ns (100 MHz), line 3.");
  expect(text()).toContain("The settings say 12.9 ns. That number counts only for making the gates.");
  await click(button("Make the clocks equal")!); expect(onEqual).toHaveBeenCalledOnce();
});
it("lists the usual limits that the file has and has not, as information", async () => {
  const { host, text } = await note({ ...cpu, two: null });
  expect(host.querySelector("details")!.open).toBe(false);
  expect(text()).toContain("2 of 3 usual limits are not set here");
  expect(text()).toContain("This file sets: what the outputs drive.");
  expect(text()).toContain("This file does not set: how slow an edge may be (0.75 ns), the safety margin on every delay (5 %).");
  expect(text()).toContain("a result can look better than it is. That is no error, and a limit makes no chip faster.");
  expect(button("Make the clocks equal")).toBeUndefined();
});
it("never calls a limit missing that it cannot know, and names a clock that it cannot read", async () => {
  const { text } = await note({ ...cpu, two: null, clock: { ...cpu.clock!, periodNs: null }, limits: cpu.limits.map(item => ({ ...item, has: item.has || null })) });
  expect(text()).toContain("Some usual limits may not be set here"); expect(text()).not.toContain("does not set");
  expect(text()).toContain(", line 3. NanoMuck cannot read the period there.");
});
it("says when no build uses the file", async () => {
  const { text, onOpenChip } = await note({ ...cpu, used: false }, true);
  expect(text()).toContain("The chip build does not use this file: it names the ports of the design inside");
  await click(button("Open Chip & pads")!); expect(onOpenChip).toHaveBeenCalledOnce();
  expect((await note({ ...cpu, used: false })).text()).toContain("The process or the round of this project brings its own.");
});

it("the strips above the editor keep their own height, also when the tools stand below the tabs", async () => {
  // jsdom lays nothing out. A narrow window puts the tools into a row of their own, and the rule for that gave each part of the page the same share.
  // @ts-ignore Node built-ins have no types here.
  const { readFileSync } = await import("node:fs");
  const css = (readFileSync("src/components/tile-workspace.css", "utf8") as string).replace(/\r/g, "");
  expect(css).toContain(".tile-content.with-tools > :not(.tile-tools-row, .timing-file-note, .file-gone) { flex: 1 1 0; min-height: 0; }");
});

it("a chip that is too slow offers the period that it needs at least, wherever the clock stands", async () => {
  const onClock = vi.fn(), slow = { corner: "max_ss_100C_1v60", words: "hot and slow, 100 °C, 1.6 V", slackNs: -2.9, periodNs: 10, needsNs: 12.9, needsMHz: 77, strategy: null, clock: cpu.clock } satisfies SlowCase;
  const { rerender } = await mount(<SlowCorner slow={slow} onClock={onClock} onSource={() => {}} />);
  await click(button("Use 12.9 ns")!); expect(onClock).toHaveBeenCalledWith(12.9);
  expect(button("Open the clock")).toBeDefined();
  await rerender(<SlowCorner slow={{ ...slow, needsNs: null }} onClock={onClock} onSource={() => {}} />);
  expect(document.body.textContent).not.toContain("Use null");
});
it("Problems offers one button for two clocks", () => {
  expect(fixesFor({ severity: "warning", clocks: true, message: "The clock stands in two places" }, false, FILE)).toMatchObject([{ kind: "clocks", label: "Make the clocks equal" }]);
});

const project = { root: "cpu", descriptorPath: "cpu/cpu.nanomuck", descriptor: {} } as ProjectInfo;
const made = { from: FILE, path: "constraints/chip_top.sdc", text: "create_clock -period 10 [get_ports {clk_pad}]\n", left: ["set_false_path -to [get_ports {led[7]}]"], outside: true };
it("the timing file for the pads is read first, then written as a new file and used", async () => {
  const save = vi.fn(async () => {}), beforeSave = vi.fn(async () => {});
  const { host, rerender } = await mount(<ChipTimingOffer project={project} made={made} blocked="Save the chip plan first." beforeSave={beforeSave} save={save} />);
  expect(host.querySelector("pre")!.textContent).toBe(made.text);
  expect(host.textContent).toContain("Left out, because these ports have no pad:set_false_path -to [get_ports {led[7]}]");
  expect(button(`Write ${made.path} and use it`)!.disabled).toBe(true); expect(host.textContent).toContain("Save the chip plan first.");
  expect(api.fileOperation).not.toHaveBeenCalled();
  await rerender(<ChipTimingOffer project={project} made={made} beforeSave={beforeSave} save={save} />);
  await click(button(`Write ${made.path} and use it`)!);
  expect(api.fileOperation).toHaveBeenCalledWith(project.descriptorPath, "create_file", made.path);
  expect(api.writeFile).toHaveBeenCalledWith("cpu", made.path, made.text, ""); expect(save).toHaveBeenCalledWith(made.path);
});
it("says before the press which clock the chip gets, and afterwards what happened, with the cursor on it", async () => {
  const at = (sdc: string, periodNs: number) => ({ ...project, descriptor: { asic: { sdc, clock: { port: "clk", periodNs } } } }) as unknown as ProjectInfo;
  const offer = { ...made, periodNs: 10 }, onEqual = vi.fn(async () => {}), rest = { beforeSave: async () => {}, save: async () => {}, onEqual };
  const { host, rerender } = await mount(<ChipTimingOffer project={at(FILE, 20)} made={offer} {...rest} />);
  expect(host.textContent).toContain("With this file the chip gets a clock of 10 ns. The settings say 20 ns. You can make them equal afterwards.");
  const write = button(`Write ${made.path} and use it`)!; write.focus();
  await click(write);
  // The settings name the new file at once; the plan is looked at again a moment later.
  await rerender(<ChipTimingOffer project={at(made.path, 20)} made={offer} {...rest} />);
  const said = () => host.querySelector<HTMLElement>('[role="status"]')!;
  expect(document.activeElement).toBe(said());
  expect(said().textContent).toBe("constraints/chip_top.sdc is the timing file now.");
  expect(button(`Write ${made.path} and use it`)).toBeUndefined();
  await rerender(<ChipTimingOffer project={at(made.path, 20)} made={null} clock={{ periodNs: 10, source: "sdc", file: made.path, line: 1 }} {...rest} />);
  expect(said().textContent).toBe("constraints/chip_top.sdc is the timing file now. The chip gets the clock of this file: 10 ns.");
  expect(host.textContent).toContain("The settings say 20 ns.");
  await click(button("Make the clocks equal")!); expect(onEqual).toHaveBeenCalledOnce();
  await rerender(<ChipTimingOffer project={at(made.path, 10)} made={null} clock={{ periodNs: 10, source: "sdc", file: made.path, line: 1 }} {...rest} />);
  expect(host.textContent).toBe("constraints/chip_top.sdc is the timing file now. The chip gets the clock of this file: 10 ns.");
});
it("says nothing about two clocks when they are the same or not known", async () => {
  const equal = { ...project, descriptor: { asic: { sdc: FILE, clock: { port: "clk", periodNs: 10 } } } } as unknown as ProjectInfo, rest = { beforeSave: async () => {}, save: async () => {} };
  const { host, rerender } = await mount(<ChipTimingOffer project={equal} made={{ ...made, periodNs: 10 }} {...rest} />);
  expect(host.textContent).not.toContain("The settings say");
  await rerender(<ChipTimingOffer project={{ ...equal, descriptor: { asic: { sdc: FILE, clock: { port: "clk", periodNs: 20 } } } } as unknown as ProjectInfo} made={{ ...made, periodNs: null }} {...rest} />);
  expect(host.textContent).not.toContain("The settings say");
});
it("a file that is there already is not replaced, and there is no offer without a text", async () => {
  vi.mocked(api.fileOperation).mockRejectedValueOnce(new Error("constraints/chip_top.sdc already exists"));
  const save = vi.fn(async () => {}), { host, rerender } = await mount(<ChipTimingOffer project={project} made={made} beforeSave={async () => {}} save={save} />);
  await click(button(`Write ${made.path} and use it`)!);
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("constraints/chip_top.sdc already exists");
  expect(api.writeFile).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled();
  await rerender(<ChipTimingOffer project={project} made={null} beforeSave={async () => {}} save={save} />);
  expect(host.textContent).toBe("");
});
