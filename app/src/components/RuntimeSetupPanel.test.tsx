// @vitest-environment jsdom
// The Runtime setup dialog: what it says before, during and after a setup, and that a blocked check
// never forbids one.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckState, Preflight } from "../ide/readiness";
import type { RuntimeSetupState, ToolchainStatus } from "../types";
import { elapsed } from "../ide/setupSteps";
import { RuntimeSetupPanel } from "./RuntimeSetupPanel";

const GIB = 1024 ** 3;
const none = () => undefined;
const FOLDER = "C:\\Users\\ada\\AppData\\Local\\NanoMuck-Linux";
const state = (patch: Partial<RuntimeSetupState> = {}): RuntimeSetupState => ({ platform: "windows", supported: true, wslInstalled: false, distributionInstalled: false,
  distributionName: "NanoMuck", installLocation: null, status: "not_started", progress: 0, detail: "Choose where.", commands: [], logs: [], error: null, updatedAt: "2026-12-15T10:00:00Z", ...patch });
const pc = (states: Partial<Record<string, CheckState>> = {}, patch: Partial<Preflight> = {}): Preflight => ({ checkedAt: "", location: FOLDER, suggestedLocation: FOLDER, alternativeLocation: null,
  minimumFreeBytes: 20 * GIB, recommendedFreeBytes: 40 * GIB, minimumDerivation: "", canStart: true, summary: "",
  checks: ([["windows", "Windows version"], ["wsl", "Windows Subsystem for Linux"], ["virtualization", "Virtualization"], ["location", "Where the Linux disk goes"], ["disk", "Free disk space"], ["memory", "Memory"], ["proxy", "Network proxy"]] as const)
    .map(([id, label]) => ({ id, label, state: states[id] ?? "ok", value: `value of ${id}`, message: `About ${id}.`, nextStep: `Do ${id}.` })), ...patch });

describe("RuntimeSetupPanel", () => {
  let root: Root;
  const install = vi.fn();
  const show = (props: Partial<React.ComponentProps<typeof RuntimeSetupPanel>>) => act(async () => root.render(<RuntimeSetupPanel state={state()} toolchain={null} location={FOLDER} installToolchain installSky130 busy={false} canLaunchTools={false}
    onLocationChange={none} onChooseLocation={none} onToolchainChange={none} onSky130Change={none} onPlan={none} onInstall={install} onRefresh={none} onLaunchTool={none} onClose={none} {...props} />));
  const text = () => document.body.textContent ?? "";
  const button = (name: string) => [...document.querySelectorAll("button")].find(found => found.textContent?.trim() === name)!;
  const off = (found: HTMLButtonElement) => found.disabled || found.getAttribute("aria-disabled") === "true";
  const folder = () => document.querySelector<HTMLInputElement>(".runtime-path input")!;
  const checks = () => [...document.querySelectorAll("[aria-label='Checks of this PC'] li strong")].map(found => found.textContent);

  beforeEach(() => { install.mockClear(); const host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); });

  it("says before an installation what it downloads, and what this PC has", async () => {
    await show({ preflight: pc({ memory: "attention", virtualization: "unknown" }) });
    expect(text()).toContain("Setup downloads several gigabytes and needs at least 20 GB free on that drive (40 GB recommended). It can take a long time; use a connection without a data limit and keep the PC awake.");
    expect(checks()).toEqual(["✓ Windows version: value of windows", "? Virtualization: value of virtualization", "✓ Free disk space: value of disk", "! Memory: value of memory"]);
    expect(text()).toContain("About memory. Do memory.");
    expect(off(button("Install runtime"))).toBe(false);                        // neither of the two forbids anything
    expect(text()).not.toContain("Install anyway");
    expect(text()).toContain("Windows may ask for administrator approval and may need a restart: choose Restart, not Shut down.");
  });

  it("asks for one more tick when a check is blocked, and never refuses", async () => {
    await show({ preflight: pc({ virtualization: "blocked", disk: "blocked" }) });
    expect(off(button("Install runtime"))).toBe(true);
    const tick = [...document.querySelectorAll<HTMLLabelElement>("label")].find(found => found.textContent?.includes("Install anyway"))!.querySelector("input")!;
    await act(async () => tick.click());
    expect(off(button("Install runtime"))).toBe(false);
    await act(async () => button("Install runtime").click());
    expect(install).toHaveBeenCalledTimes(1);
    // Another problem is another question.
    await show({ preflight: pc({ virtualization: "blocked" }) });
    expect(off(button("Install runtime"))).toBe(true);
  });

  it("names a full system drive, and only speaks about the folder that was checked", async () => {
    const alternativeLocation = "D:\\NanoMuck\\wsl";
    await show({ location: alternativeLocation, preflight: pc({}, { alternativeLocation, location: alternativeLocation }) });
    expect(text()).toContain("Drive C: has too little free space (less than 40 GB), so this folder is on another drive.");
    await show({ location: "E:\\linux", preflight: pc({ disk: "blocked", location: "blocked" }) });
    expect(text()).not.toContain("has too little free space");
    expect(checks().some(line => line!.includes("disk"))).toBe(false);          // that figure is about another drive
    expect(off(button("Install runtime"))).toBe(false);
  });

  it("keeps the folder of an installed environment, with no disk rule", async () => {
    await show({ location: "D:\\linux", state: state({ status: "failed", distributionInstalled: true, wslInstalled: true, installLocation: "D:\\linux" }), preflight: pc({ disk: "blocked", location: "blocked" }, { location: "D:\\linux" }) });
    expect(folder().readOnly).toBe(true);
    expect(folder().value).toBe("D:\\linux");
    expect(text()).toContain("The Linux disk is here. Setup does not move it.");
    expect(off(button("Browse"))).toBe(true);
    expect(off(button("Resume setup"))).toBe(false);
    await show({ location: "", state: state({ status: "ready", distributionInstalled: true }) });   // an unknown folder is no obstacle either
    expect(off(button("Repair / verify"))).toBe(false);
  });

  const commands = (tools = "--full", sky = "--sky130") => [["wsl.exe", "--install", "--no-distribution"], ["wsl.exe", "--update"], ["wsl.exe", "--install", "Ubuntu-24.04", "--name", "NanoMuck", "--location", FOLDER], ["bash", "provision-eda.sh", sky, tools]];
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
  const steps = () => [...document.querySelectorAll("ol[aria-label='Steps of the setup'] > li")];
  const words = () => steps().map(step => [step.querySelector("strong")!.textContent, step.querySelector(".ui-chip")!.textContent].join(": "));

  it("shows the steps with their state in words, the part that runs, the time and the last line of the log, and no percentage", async () => {
    await show({ state: state({ status: "installing_toolchain", progress: 0.6, detail: "Downloading LibreLane 3.0.14", commands: commands(), logs: ["first", "Cloning into 'librelane'...", " "], startedAt: ago(12.5 * 60), updatedAt: ago(12) }) });
    expect(words()).toEqual(["Check Windows: Done", "Turn on or update WSL: Done", "Download Ubuntu, the Linux system: Done", "Install the chip tools: Running", "Check everything: Waiting"]);
    expect(steps()[3].textContent).toContain("Part 3 of 7: LibreLane, the program that builds chips");
    expect(steps()[3].getAttribute("aria-current")).toBe("step");
    expect(text()).toContain("Running for 12 min. Last sign: 12 s ago.");
    expect(text()).toContain("Last line of the log: Cloning into 'librelane'...");
    const bar = document.querySelector("[role=progressbar]")!;
    expect([bar.getAttribute("aria-valuenow"), bar.getAttribute("aria-valuemax"), bar.getAttribute("aria-valuetext")]).toEqual(["3", "5", "3 of 5 steps done"]);
    expect(text()).toContain("3 of 5 steps done");
    expect(text()).not.toMatch(/60|%/);
    expect(text()).not.toContain("Setup downloads");
    expect(document.querySelector(".runtime-state")!.textContent).not.toMatch(/toolchain|provision|distribution/i);
  });

  it("says a new step once, and never the seconds or the log, to a screen reader", async () => {
    const working = (detail: string, seconds: number) => show({ state: state({ status: "installing_toolchain", detail, commands: commands(), logs: [`line ${seconds}`], updatedAt: ago(seconds) }) });
    await working("Installing base packages", 3);
    const said = document.querySelector(".setup-now")!, before = said.textContent;
    expect([said.getAttribute("role"), before]).toEqual(["status", "Step 4 of 5: Install the chip tools"]);
    await working("Installing Nix with the FOSSi binary cache", 40);
    expect(document.querySelector(".setup-now")).toBe(said);
    expect(said.textContent).toBe(before);
    for (const live of document.querySelectorAll("[role=status], [role=alert], [aria-live]")) expect(live.textContent).not.toMatch(/Last sign|line \d|Part/);
    // The same element says the end, so it is heard.
    for (const [patch, end] of [[{ status: "ready", distributionInstalled: true }, "ready"], [{ status: "failed" }, "stopped"], [{ status: "reboot_required" }, "Windows must restart"],
      [{ status: "ready", distributionInstalled: true, detail: "Digital design is ready. Xschem, ngspice and CACE could not be installed" }, "ready, but the tools for analog circuits are missing"]] as const) {
      await show({ state: state(patch) });
      expect(said.isConnected && said.textContent).toBe(end);
    }
  });

  it("asks for the permission that Windows waits for", async () => {
    await show({ state: state({ status: "starting", detail: "Waiting for Windows administrator approval...", commands: commands(), updatedAt: ago(200) }) });
    expect(document.querySelector("[role=alert]")!.textContent).toBe("Windows asks for your permission now: choose Yes in its window. If you do not see that window, look for it in the taskbar.");
    expect(text()).not.toContain("Big downloads");
  });

  it("says that a long silence is normal, and from when on to look, and what to do then", async () => {
    const quiet = async (seconds: number, props = {}) => { await show({ state: state({ status: "installing_toolchain", detail: "Installing base packages", commands: commands(), updatedAt: ago(seconds), startedAt: null }), ...props }); return text(); };
    expect(await quiet(60)).not.toContain("Big downloads");
    expect(await quiet(60)).not.toContain("Running for");                       // a setup that this service did not start
    const wait = await quiet(5 * 60);
    expect(wait).toContain("Last sign: 5 min ago.");
    expect(wait).toContain("Big downloads can be quiet for many minutes. Please wait.");
    expect(wait).not.toContain("restart Windows");
    const look = await quiet(31 * 60);
    expect(look).toContain("If the network does nothing there, restart Windows, open NanoMuck again and choose Resume setup.");
    expect(look).not.toContain("Please wait");
    expect(await quiet(31 * 60, { connected: false })).toContain("NanoMuck gets no answer from its background service now, so this can be old.");
    expect(text()).not.toContain("restart Windows");                           // the silence is not that of the setup
    // The last step downloads nothing: it starts each tool once.
    await show({ state: state({ status: "verifying", detail: "Verifying the managed environment", commands: commands(), updatedAt: ago(5 * 60) }) });
    expect(text()).toContain("The first start of a tool can take some minutes. Please wait.");
    expect(text()).not.toContain("Big downloads");
  });

  it("says a download that is tried again in plain words, not as the bare line", async () => {
    const line = "warning: unable to download 'https://cache.example/abc.narinfo': Timeout was reached (28) Operation timed out after 15001 milliseconds with 0 bytes received; retrying in 330 ms";
    const top = () => document.querySelector(".runtime-state")!.textContent!;
    const tries = (seconds: number, logs = ["copying path", line]) => show({ state: state({ status: "installing_toolchain", detail: "Installing Xschem, ngspice and CACE", commands: commands(), logs, updatedAt: ago(seconds) }) });
    await tries(5);
    expect(top()).toContain("The download server did not answer in time. Setup tries again by itself.");
    expect(top()).not.toMatch(/narinfo|Last line of the log|another network/i);
    expect(document.querySelector(".runtime-log pre")!.textContent).toContain(line);           // the log keeps it
    await tries(5, ["copying path"]);
    expect(top()).toContain("Last line of the log: copying path");
  });

  it("sends nobody to another network for one line and a quiet download after it", async () => {
    const line = "warning: unable to download 'https://cache.example/abc.narinfo': Timeout was reached (28) Operation timed out after 15001 milliseconds with 0 bytes received; retrying in 330 ms";
    const top = () => document.querySelector(".runtime-state")!.textContent!;
    const start = Date.now();
    /** The window at `at` seconds, with a last line that came at `came` seconds. */
    const look = async (came: number, at: number, last = line) => {
      vi.setSystemTime(start + at * 1000);
      await show({ state: state({ status: "installing_toolchain", detail: "Installing Xschem, ngspice and CACE", commands: commands(), logs: ["copying path", last], updatedAt: new Date(start + came * 1000).toISOString() }) });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      return top();
    };
    vi.useFakeTimers();
    try {
      expect(await look(0, 1)).toContain("The download server did not answer in time. Setup tries again by itself.");
      const quiet = await look(0, 4 * 60);
      expect(quiet).toContain("Last sign: 4 min ago.Big downloads can be quiet for many minutes. Please wait.");
      expect(quiet).not.toMatch(/another network|did not answer in time|tries again|retrying|Last line of the log/i);
      // Another single line, a long time after the first: that is no trying for minutes either.
      expect(await look(10 * 60, 10 * 60 + 5)).not.toContain("Another network can help.");
      // The tries go on: from the first line of them to the last one.
      for (const seconds of [660, 720, 779]) expect(await look(seconds, seconds + 2)).not.toContain("Another network can help.");
      expect(await look(781, 783)).toContain("It has tried for some minutes now: look at the internet connection. Another network can help.");
      expect(await look(800, 801, "copying path '/nix/store/x'")).toContain("Last line of the log: copying path");
      expect(await look(805, 806)).not.toContain("Another network can help.");
    } finally { vi.useRealTimers(); }
  });

  it("says what may be closed while setup works", async () => {
    const running = state({ status: "installing_distribution", detail: "Downloading Ubuntu into the selected location", commands: commands() });
    await show({ state: running });
    expect(text()).toContain("You can close this window: setup goes on, and NanoMuck tells you when it has ended. Keep the PC on and awake.");
    expect(text()).toContain("If you close NanoMuck too, setup goes on in the background, and the next start tells you how it ended.");
    await show({ state: running, endsWithNanoMuck: true });
    expect(text()).toContain("Keep NanoMuck open");
    expect(text()).not.toContain("in the background");
  });

  it("says Ready and what comes next, and does not ask for a repair then", async () => {
    const done = state({ status: "ready", distributionInstalled: true, detail: "WSL2 and the open-source EDA toolchain are ready.", commands: commands() });
    const close = vi.fn();
    await show({ state: done, onClose: close });
    expect(document.querySelector(".runtime-state strong")!.textContent).toBe("ready");
    expect(document.querySelector(".runtime-state")!.textContent).toContain("Linux and the chip tools are installed, and every tool has answered.Next: close this window and make your first project on the start page.");
    expect(document.querySelector(".ui-modal-foot [data-variant=primary]")!.textContent).toBe("Close");
    await act(async () => button("Close").click());
    expect(close).toHaveBeenCalledTimes(1);
    expect(off(button("Repair / verify"))).toBe(false);
    await show({ state: done, canLaunchTools: true });
    expect(text()).toContain("Next: close this window and go on with your project.");
    await show({ state: { ...done, logs: ["SKY130 PDK not installed (optional setup choice)"] } });
    expect(text()).toContain("SKY130 is not installed, so a chip for that process cannot be built yet.");
  });

  it("says Ready, but, and offers the repair, when something is missing", async () => {
    const label = () => document.querySelector(".runtime-state strong")!.textContent;
    const detail = "Digital design is ready. Xschem, ngspice and CACE could not be installed, so analog and mixed-signal projects will not run yet. Choose Repair / verify to try again.";
    await show({ state: state({ status: "ready", distributionInstalled: true, detail, commands: commands() }) });
    expect(label()).toBe("ready, but the tools for analog circuits are missing");
    expect(text()).toContain(detail);
    expect(document.querySelector(".ui-modal-foot [data-variant=primary]")!.textContent).toBe("Repair / verify");
    await show({ state: state({ status: "ready", distributionInstalled: true, detail: "The Linux environment is ready. The design tools were not installed; tick Digital + analog toolchain and choose Repair / verify to add them.", commands: commands("--minimal", "--no-sky130") }) });
    expect(label()).toBe("ready, but without the chip tools");
  });

  const answers = (missing: number): ToolchainStatus => ({ ready: !missing, runtime: { type: "wsl", status: "available", detail: "" }, checks: [],
    tools: ["yosys", "xschem", "ngspice"].map((id, index) => ({ id, name: id, domain: "digital", available: index >= missing, version: null, detail: "" })) } as unknown as ToolchainStatus);
  it("does not say that every tool has answered when some have not, nor that some are missing when all are there", async () => {
    const top = () => document.querySelector(".runtime-state")!.textContent!;
    const done = state({ status: "ready", distributionInstalled: true, detail: "WSL2 and the open-source EDA toolchain are ready.", commands: commands() });
    await show({ state: done, toolchain: answers(2) });
    expect(top()).toContain("ready, but 2 of 3 tools did not answer");
    expect(top()).toContain("Setup itself ended well.");
    expect(top()).not.toContain("every tool has answered");
    await show({ state: done, toolchain: answers(0) });
    expect(top()).toContain("every tool has answered.");
    // Missing after that setup, repaired since.
    const detail = "Digital design is ready. Xschem, ngspice and CACE could not be installed, so analog and mixed-signal projects will not run yet.";
    await show({ state: { ...done, detail }, toolchain: answers(0) });
    expect(top()).toContain("Every tool answers now.");
    expect(top()).not.toContain("could not be installed");
  });

  // A new PC on 26 December 2026: the program stood in D:\nanomuck, that folder was chosen, and the drive of Windows was full.
  const full = (patch: Partial<Preflight> = {}): Preflight => ({ ...pc(), location: "D:\\nanomuck", canStart: false, ...patch, checks: patch.checks ?? [
    { id: "location", label: "Where the Linux disk goes", state: "blocked", value: "D:\\nanomuck", message: "The folder D:\\nanomuck is not empty.", nextStep: "Leave it as it is, and choose a new folder, for example D:\\nanomuck-linux." },
    { id: "windows-drive", label: "Drive C: (Windows and WSL)", state: "blocked", value: "465 MB free", message: "Drive C: has 465 MB free, and setup needs at least 5 GB there.", nextStep: "Free up space on drive C:." },
    { id: "disk", label: "Drive D: (the Linux disk)", state: "ok", value: "201 GB free", message: "More than enough.", nextStep: "Nothing to do." }] });
  const stopped = state({ status: "failed", detail: "Runtime setup failed.", error: "Installing Windows Subsystem for Linux failed with exit code -1", cause: "Probably: drive C: has too little free space (465 MB). Free up space.", logs: ["There is not enough space on the disk."] });
  const list = () => [...document.querySelectorAll(".setup-todo li")].map(item => item.textContent);

  it("names each drive with its free space, and all that has to be done", async () => {
    const at = stopped.updatedAt.replace("Z", ".000Z");
    await show({ location: "D:\\nanomuck", state: stopped, preflight: full({ stop: { at, why: 'Probably: drive C: has too little free space (465 MB). The log says: "There is not enough space on the disk."', wayOut: null, again: false } }) });
    expect(checks()).toEqual(["! Where the Linux disk goes: D:\\nanomuck", "! Drive C: (Windows and WSL): 465 MB free", "✓ Drive D: (the Linux disk): 201 GB free"]);
    expect(document.querySelector(".setup-todo p")!.textContent).toBe("Do this first, then choose Resume setup:");
    expect(list()).toEqual(["The folder D:\\nanomuck is not empty. Leave it as it is, and choose a new folder, for example D:\\nanomuck-linux.", "Drive C: has 465 MB free, and setup needs at least 5 GB there. Free up space on drive C:."]);
    expect(text().match(/Free up space on drive C:/g)).toHaveLength(1);         // once, at the top
    expect(document.querySelector(".setup-next")).toBeNull();
    expect(off(button("Resume setup"))).toBe(true);
    // Another folder in the field: what is said about the old one goes at once, the full drive stays.
    await show({ location: "D:\\nanomuck-linux", state: stopped, preflight: full() });
    expect(list()).toHaveLength(1);
    expect(checks()).toEqual(["! Drive C: (Windows and WSL): 465 MB free"]);
  });

  it("says after a setup that did not start what comes first, also while the PC is still looked at", async () => {
    const never = state({ status: "failed", detail: "Setup did not start, and nothing was changed on this PC. When drive C: has enough room, choose Resume setup.", error: "Drive C: had 465 MB free, and WSL, the part of Windows that runs Linux, alone needs more than that." });
    await show({ location: "D:\\linux", state: never, preflight: null });
    expect(document.querySelector(".runtime-state")!.textContent).toContain("When drive C: has enough room, choose Resume setup.Drive C: had 465 MB free, and WSL, the part of Windows that runs Linux, alone needs more than that.");
    expect(text()).not.toContain("What is already installed stays");             // nothing is installed, and Resume setup alone does not help
  });

  it("names the way on when what stopped the setup is gone", async () => {
    // The record still names both; the window shows the reason of the check, which has nothing left to do.
    const why = "Linux reported that there is no space, although there is room now: drive C: has 30 GB free.";
    await show({ location: FOLDER, state: { ...stopped, cause: `${why} Choose Resume setup.` }, preflight: pc({}, { stop: { at: stopped.updatedAt, why, wayOut: null, again: false } }) });
    expect(document.querySelector(".runtime-state")!.textContent).toContain(`${why}Choose Resume setup to go on. What is already installed stays.`);
  });

  it("says that it stopped at the same place again, with the way out", async () => {
    const again = { at: stopped.updatedAt, why: "Probably: the download server could not be reached.", wayOut: "Check the internet connection. Another network can help.", again: true };
    await show({ location: FOLDER, state: stopped, preflight: pc({}, { stop: again }) });
    expect(document.querySelector(".setup-todo p")!.textContent).toBe("It stopped at the same place again. Resume setup will not help before this is done:");
    expect(list()).toEqual(["Check the internet connection. Another network can help."]);
    expect(text()).toContain("Probably: the download server could not be reached.");
    expect(text()).not.toContain("drive C: has too little");                    // the cause is said once
    expect(off(button("Resume setup"))).toBe(false);                            // a stop is no lock
    // What was known about an earlier stop says nothing about this one.
    await show({ location: FOLDER, state: { ...stopped, updatedAt: "2026-12-15T11:00:00Z" }, preflight: pc({}, { stop: again }) });
    expect(document.querySelector(".setup-todo")).toBeNull();
    expect(text()).toContain(stopped.cause!);
  });

  it("shows why a setup failed, or that the cause is not known, with the log open", async () => {
    const error = "Installing Nix with the FOSSi binary cache failed with exit code 6";
    for (const cause of ['Probably: the download server could not be reached. The log says: "curl: (6) Could not resolve host: x"', "The cause is not known. The log is below."]) {
      await show({ state: state({ status: "failed", detail: "Runtime setup failed. Review the setup log and retry safely.", error, cause, logs: ["the raw log"] }) });
      expect(document.querySelector(".runtime-state")!.textContent).toContain(`${error}.${cause}`);
      expect(document.querySelector<HTMLDetailsElement>(".runtime-log")!.open).toBe(true);
      expect(document.querySelector(".runtime-log pre")!.textContent).toBe("the raw log");
    }
  });

  it("ends what went wrong with one full stop", async () => {
    const shown = () => document.querySelectorAll(".runtime-state p")[1].textContent;
    const next = () => document.querySelector(".setup-next")?.textContent;
    for (const error of ["This WSL is too old. Run wsl --update in a terminal, then choose Resume setup", "Windows approved setup with another account."]) {
      await show({ state: state({ status: "failed", detail: "Runtime setup failed.", error }) });
      expect(shown()).toBe(error.replace(/\.?$/, "."));
      // The way on is named once: here the first of the two names it itself.
      expect(next()).toBe(error.includes("Resume setup") ? undefined : "Choose Resume setup to go on. What is already installed stays.");
    }
    expect(document.querySelector(".runtime-state strong")!.textContent).toBe("stopped");
  });

  it("names a restart only while it is still to come", async () => {
    const headline = () => document.querySelector(".runtime-state strong")!.textContent;
    await show({ state: state({ status: "reboot_required" }) });
    expect(headline()).toBe("Windows must restart");
    await show({ state: state({ status: "reboot_required", windowsRestarted: true, detail: "Windows has restarted. Choose Resume setup to continue." }) });
    expect(headline()).toBe("not finished");
    expect(off(button("Resume setup"))).toBe(false);
  });

  it("counts the time in words a person reads", () => {
    const now = new Date("2026-12-15T12:00:00Z");
    expect(elapsed("2026-12-15T11:59:30Z", now)).toBe("less than a minute");
    expect(elapsed("2026-12-15T10:55:00Z", now)).toBe("1 h 5 min");
    expect(elapsed(null, now)).toBeNull();
    expect(elapsed("2026-12-15T12:30:00Z", now)).toBeNull();                    // a clock that was changed
  });
});
