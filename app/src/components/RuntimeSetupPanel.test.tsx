// @vitest-environment jsdom
// The Runtime setup dialog: what it says before, during and after a setup, and that a blocked check
// never forbids one.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckState, Preflight } from "../ide/readiness";
import type { RuntimeSetupState } from "../types";
import { elapsed, RuntimeSetupPanel } from "./RuntimeSetupPanel";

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

  it("shows the step, the time and the last line of the log while setup works, and no percentage", async () => {
    await show({ state: state({ status: "installing_toolchain", progress: 0.6, detail: "Downloading LibreLane 3.0.14", logs: ["first", "Cloning into 'librelane'...", " "], startedAt: new Date(Date.now() - 12.5 * 60_000).toISOString() }) });
    expect(document.querySelector(".runtime-state")!.textContent).toContain("Downloading LibreLane 3.0.14Running for 12 min. Last line of the log: Cloning into 'librelane'...");
    expect(text()).not.toContain("60");
    expect(document.querySelector(".runtime-progress")).toBeNull();
    expect(text()).not.toContain("Setup downloads");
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
    for (const error of ["This WSL is too old. Run wsl --update in a terminal, then choose Resume setup", "Windows approved setup with another account."]) {
      await show({ state: state({ status: "failed", detail: "Runtime setup failed.", error }) });
      expect(shown()).toBe(error.replace(/\.?$/, "."));
    }
  });

  it("names a restart only while it is still to come", async () => {
    const headline = () => document.querySelector(".runtime-state strong")!.textContent;
    await show({ state: state({ status: "reboot_required" }) });
    expect(headline()).toBe("restart required");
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
