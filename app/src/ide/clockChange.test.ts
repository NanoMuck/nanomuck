import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { ProjectInfo } from "../types";
import { answer, openQuestion, type Answer } from "./ask";
import { ClockKept, clocksBeforeBuild, equalClocks, forgetPairs, saveWithClock, setClock, withPeriod, type ClockHost, type TimingFile } from "./clockChange";

vi.mock("../api/client", () => ({ api: { timingFile: vi.fn(), readFile: vi.fn(), writeFile: vi.fn() } }));

const FILE = "constraints/cpu.sdc", DISK = "create_clock -name clk -period 10.000 [get_ports clk]\n", at = (ns: number) => DISK.replace("10.000", String(ns));
const project = (periodNs: number, asic: object = {}): ProjectInfo => ({ root: "cpu", descriptorPath: "cpu/cpu.nanomuck", descriptor: { schemaVersion: 1, name: "cpu", asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs }, sdc: FILE, ...asic } } as ProjectInfo["descriptor"] });
const found = (settingsNs: number, wanted: number | undefined, more: Partial<TimingFile> = {}): TimingFile => ({ file: FILE, used: true, clock: { periodNs: 10, source: "sdc", file: FILE, line: 3 }, settingsNs,
  two: settingsNs === 10 ? null : { settingsNs, fileNs: 10, file: FILE, line: 3 }, which: "The layout and the timing checks take the file. Only making the gates takes the settings.",
  change: wanted === undefined ? null : { line: 3, text: at(wanted), rows: [{ now: DISK.trim(), new: at(wanted).trim() }], outside: false }, why: null, lineText: DISK.trim(), limits: [], ...more });

let open: { text: string; saved: string } | null, disk: string, now: ProjectInfo;
const host = { project: () => now, open: () => open, inTurn: <T,>(work: () => Promise<T>) => work(), goTo: vi.fn(), tell: vi.fn(), warn: vi.fn(),
  show: vi.fn((text: string, saved = text) => { open = { text, saved }; }),
  saveSettings: vi.fn(async (owner: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => (now = { ...owner, descriptor })), applied: vi.fn((next: ProjectInfo) => { now = next; }) } satisfies ClockHost;
const period = () => now.descriptor.asic!.clock.periodNs;
/** Answers the next question and gives back what it said. */
const say = async (value: Answer) => { const question = await vi.waitFor(() => { const asked = openQuestion(); expect(asked).not.toBeNull(); return asked!; }); answer(value); return question; };

beforeEach(() => {
  open = null; disk = DISK; now = project(10); forgetPairs();
  vi.mocked(api.readFile).mockImplementation(async () => disk);
  vi.mocked(api.writeFile).mockImplementation(async (_root, _path, text, expected) => { if (expected !== disk) throw new Error("the file was changed"); disk = text; });
  vi.mocked(api.timingFile).mockImplementation(async (_path, wanted) => found(period(), wanted));
});
afterEach(() => vi.clearAllMocks());

describe("another clock period in the settings", () => {
  it("shows the old and the new line, changes both places, and Undo takes both back", async () => {
    const saving = saveWithClock(host, now, withPeriod(now.descriptor, 12.9));
    const question = await say("yes");
    expect(question.title).toBe("Change the clock to 12.9 ns?");
    expect(question.list).toEqual(["Settings: 10 ns becomes 12.9 ns.", `${FILE}, line 3, now: ${DISK.trim()}`, `${FILE}, line 3, new: ${at(12.9).trim()}`]);
    expect((await saving).descriptor.asic!.clock.periodNs).toBe(12.9);
    expect([disk, period()]).toEqual([at(12.9), 12.9]);
    const [text, undo] = host.tell.mock.calls[0]!;
    expect(text).toContain("The clock is 12.9 ns in the settings and in constraints/cpu.sdc.");
    undo!.run();
    await vi.waitFor(() => expect(host.tell).toHaveBeenCalledTimes(2));
    expect([disk, period()]).toEqual([DISK, 10]);
  });
  it("says which comment keeps the old number, and does not change it", async () => {
    const old = (wanted: number) => found(period(), wanted, { change: { line: 3, text: at(wanted), rows: [{ now: DISK.trim(), new: at(wanted).trim() }], outside: false, comments: [{ line: 2, said: "100 MHz" }] } });
    vi.mocked(api.timingFile).mockImplementation(async (_path, wanted) => old(wanted!));
    const saving = saveWithClock(host, now, withPeriod(now.descriptor, 20));
    expect((await say("yes")).message).toMatch(/both change\. The comment in line 2 still says 100 MHz\. Change it by hand\.$/);
    await saving;
    const equal = equalClocks(host, project(20));
    const { message, list } = await say("no");
    expect(message).not.toContain("comment"); // it is right when the settings take the clock of the file
    expect(list![0]).toMatch(/^20 ns: .* The comment in line 2 still says 100 MHz\. Change it by hand\.$/);
    await equal;
  });
  it("changes nothing after Cancel", async () => {
    const saving = saveWithClock(host, now, withPeriod(now.descriptor, 12)).catch(reason => reason);
    await say("no");
    expect(await saving).toBeInstanceOf(ClockKept);
    expect([disk, period()]).toEqual([DISK, 10]);
    expect(api.writeFile).not.toHaveBeenCalled(); expect(host.saveSettings).not.toHaveBeenCalled();
  });
  it("works on the text of the open editor, and says that unsaved text is saved with it", async () => {
    open = { text: `# mine\n${DISK}`, saved: DISK };
    vi.mocked(api.timingFile).mockImplementation(async (_path, wanted, text) => found(period(), wanted, { change: { line: 4, text: text!.replace("10.000", String(wanted)), rows: [{ now: "a", new: "b" }], outside: true } }));
    const saving = saveWithClock(host, now, withPeriod(now.descriptor, 12));
    const { message } = await say("yes");
    expect(message).toContain("has text that is not saved. It is saved with this change.");
    expect(message).toContain("input and output delay). They stay as they are");
    await saving;
    expect(disk).toBe(`# mine\n${at(12)}`);
    expect(open).toEqual({ text: disk, saved: disk });
    expect(api.readFile).not.toHaveBeenCalled();
  });
  it("puts the file back when the settings cannot be saved, and the text that was not saved stays so", async () => {
    open = { text: `# mine\n${DISK}`, saved: DISK };
    host.saveSettings.mockRejectedValueOnce(new Error("The project file was changed outside this form."));
    const saving = saveWithClock(host, now, withPeriod(now.descriptor, 12)).catch(reason => reason);
    await say("yes");
    expect((await saving).message).toContain("changed outside this form");
    expect(disk).toBe(DISK); expect(open).toEqual({ text: `# mine\n${DISK}`, saved: DISK });
  });
  it("says which half is changed when the file cannot be put back either", async () => {
    host.saveSettings.mockImplementationOnce(async () => { disk = "another program"; throw new Error("No."); });
    const saving = saveWithClock(host, now, withPeriod(now.descriptor, 12)).catch(reason => reason);
    await say("yes");
    expect((await saving).message).toBe("No. The clock in constraints/cpu.sdc is changed already: the file says 12 ns, the settings do not.");
  });
  it("saves nothing when the file was changed on disk", async () => {
    vi.mocked(api.readFile).mockImplementation(async () => DISK); disk = "newer";
    const saving = saveWithClock(host, now, withPeriod(now.descriptor, 12)).catch(reason => reason);
    await say("yes");
    expect((await saving).message).toBe("the file was changed");
    expect([disk, period()]).toEqual(["newer", 10]);
  });
  it("writes nothing over a file that the window could not read", async () => {
    vi.mocked(api.readFile).mockRejectedValue(new Error("no answer")); // the service would write without comparing
    const saving = saveWithClock(host, now, withPeriod(now.descriptor, 12)).catch(reason => reason);
    await say("yes");
    expect(await saving).toBeInstanceOf(ClockKept);
    expect(api.writeFile).not.toHaveBeenCalled(); expect(period()).toBe(10);
  });
  it("leaves a line that is worked out to the person: where it is, why, and the ways on", async () => {
    const why = "The period there is not a plain number.", line = "create_clock -period $p [get_ports clk]";
    vi.mocked(api.timingFile).mockImplementation(async () => found(10, undefined, { why, lineText: line, clock: { periodNs: null, source: "sdc", file: FILE, line: 3 } }));
    const first = saveWithClock(host, now, withPeriod(now.descriptor, 12)).catch(reason => reason);
    const question = await say("yes");
    expect(question.message).toContain(`${FILE}, line 3. NanoMuck does not change it there. ${why}`);
    expect(question.list).toEqual([line]);
    expect(await first).toBeInstanceOf(ClockKept); expect(host.goTo).toHaveBeenCalledWith(FILE, 3); expect(period()).toBe(10);
    const second = saveWithClock(host, now, withPeriod(now.descriptor, 12));
    await say("other"); await second;
    expect(period()).toBe(12); expect(api.writeFile).not.toHaveBeenCalled();
  });
  it("asks nothing when the settings count, the file has the period already, or something else is saved", async () => {
    vi.mocked(api.timingFile).mockResolvedValueOnce(found(10, 12, { clock: { periodNs: 10, source: "settings", file: null, line: null } }));
    await saveWithClock(host, now, withPeriod(now.descriptor, 12));
    await saveWithClock(host, now, withPeriod(now.descriptor, 10));
    vi.mocked(api.timingFile).mockClear();
    await saveWithClock(host, now, { ...now.descriptor, name: "other" });
    await saveWithClock(host, project(10, { sdc: undefined }), project(12, { sdc: undefined }).descriptor);
    expect(api.timingFile).not.toHaveBeenCalled(); expect(host.saveSettings).toHaveBeenCalledTimes(4); expect(openQuestion()).toBeNull();
  });
  it("tells once what a press on the wanted period changed", async () => {
    const pressed = setClock(host, now, 12.9); await say("yes"); await pressed;
    expect(host.applied).toHaveBeenCalledTimes(1); expect(host.tell).toHaveBeenCalledTimes(1); expect(period()).toBe(12.9);
    host.tell.mockClear(); now = project(10, { sdc: undefined });
    await setClock(host, now, 12.9);
    expect(host.tell).toHaveBeenCalledWith("The clock in the settings is 12.9 ns now.");
  });
  it("still changes the file when the settings have the wanted period already", async () => {
    now = project(12.9);
    const saving = saveWithClock(host, now, now.descriptor, true);
    const question = await say("yes");
    expect(question.yes).toBe("Change the file"); expect(question.message).toContain("The settings say 12.9 ns already.");
    await saving;
    expect(disk).toBe(at(12.9)); expect(host.saveSettings).not.toHaveBeenCalled();
  });
});

/** What a build does: it asks when there is something to ask. */
const build = async () => { const question = await clocksBeforeBuild(host, now); return question ? question() : "no question"; };
describe("two different clocks", () => {
  beforeEach(() => { now = project(12); });
  it("are told before a build, once for each pair", async () => {
    const start = build(), question = await say("other");
    expect(question.message).toContain("The layout and the timing checks take the file.");
    expect(question.list).toEqual(["Settings: 12 ns", `${FILE}, line 3: 10 ns`]);
    expect(await start).toBe(true);
    expect(await build()).toBe("no question"); // the same pair
    now = project(14);
    const again = build(); await say("no");
    expect(await again).toBe(false);
  });
  it("become equal by the choice of one, and the build goes on", async () => {
    const start = build();
    await say("yes");
    const which = await say("yes");
    expect(which.yes).toBe("Take 12 ns"); expect(which.other).toBe("Take 10 ns");
    expect(await start).toBe(true); expect([disk, period()]).toEqual([at(12), 12]);
  });
  it("become equal from Problems, also by changing the settings", async () => {
    const done = equalClocks(host, now); await say("other"); await done;
    expect([disk, period()]).toEqual([DISK, 10]);
    await equalClocks(host, now);
    expect(host.tell).toHaveBeenLastCalledWith("The settings and the timing file have the same clock now.");
  });
  it("stop no build when they are equal, not known, or nobody answers", async () => {
    expect(await clocksBeforeBuild(host, project(12, { sdc: undefined }))).toBeNull();
    vi.mocked(api.timingFile).mockResolvedValueOnce(found(12, 12, { two: null })); expect(await clocksBeforeBuild(host, now)).toBeNull();
    vi.mocked(api.timingFile).mockRejectedValueOnce(new Error("gone")); expect(await clocksBeforeBuild(host, now)).toBeNull();
    expect(openQuestion()).toBeNull();
  });
});
