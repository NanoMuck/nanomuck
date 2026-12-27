// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MODE_INFO, UPDATE_MODES, UpdateController, normalizePair,
  type Activity, type CheckResult, type DaemonUpdates, type InstallResult, type PairReport, type ShellSupport, type ShellUpdates,
  releaseWords, type StoredUpdates, type UpdateMode,
} from "../ide/updates";
import { UpdateSettings, UpdateStatusChip, lastCheckLine, useUpdates } from "./UpdateSettings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// ---------------------------------------------------------------------------------------------------------
// The component is shown with a real controller and fakes of the service and the desktop shell, so what is
// asserted is what a person sees after what the controller really does.
// ---------------------------------------------------------------------------------------------------------

const NOW = Date.parse("2026-11-24T12:00:00Z");
const IDLE: Activity = { idle: true, reasons: [], checkedAt: null };
const AVAILABLE: CheckResult = {
  state: "available", version: "0.4.1", currentVersion: "0.4.0-alpha.5", date: "2026-11-24T08:00:00Z",
  notes: "Fixes the build log.\n<img src=x onerror=alert(1)> and <b>bold</b>", host: "downloads.example.org", downloaded: false,
};
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function restartPair(state: string, title: string): PairReport {
  const pair = normalizePair({
    state, title, message: `${title}: message.`, nextStep: `${title}: next step.`,
    app: { version: "0.4.0-alpha.5", revision: "abc1234", reported: true },
    daemon: { version: "0.4.0-alpha.4", revision: "abc1234", apiVersion: 1, startedAt: "2026-11-24T09:00:00Z" },
    compatibleShell: { min: "0.4.0-alpha.4", max: "0.4.0-alpha.4", policy: "exact" }, inRange: false,
  });
  if (!pair) throw new Error("pair fixture");
  return pair;
}

interface Options { mode?: UpdateMode; support?: Partial<ShellSupport>; pair?: PairReport | null; problem?: string | null }

function fakes(options: Options = {}) {
  const calls: string[] = [];
  const stored: StoredUpdates = {
    settings: { mode: options.mode ?? "notify", channel: "lts", automaticChecks: (options.mode ?? "notify") !== "off" },
    lastCheck: null, applying: null, problem: options.problem ?? null, location: "C:/Users/me/AppData/Local/NanoMuck/updates.json",
  };
  const state = {
    activity: IDLE as Activity, check: AVAILABLE as CheckResult | Error, install: { state: "installing", message: "The installer started." } as InstallResult,
    saveError: null as Error | null, unsaved: [] as string[],
  };
  const daemon: DaemonUpdates = {
    getSettings: async () => structuredClone(stored),
    saveSettings: async patch => {
      calls.push(`save:${patch.mode}`);
      if (state.saveError) throw state.saveError;
      if (patch.mode) stored.settings = { ...stored.settings, mode: patch.mode, automaticChecks: patch.mode !== "off" };
      return structuredClone(stored);
    },
    getActivity: async () => state.activity,
    getPair: async () => options.pair ?? null,
    recordCheck: async record => { calls.push(`record:${record.outcome}`); stored.lastCheck = { at: new Date(NOW).toISOString(), outcome: record.outcome, trigger: record.trigger, version: record.version ?? null, message: record.message ?? "" }; },
    recordApplying: async () => { calls.push("applying"); },
    clearApplying: async () => { calls.push("clear-applying"); },
  };
  const shell: ShellUpdates = {
    support: async () => ({ desktop: true, configured: true, reason: "", shellVersion: "0.4.0-alpha.5", daemonVersion: "0.4.0-alpha.5", pair: "same", ...options.support }),
    check: async () => { calls.push("shell.check"); if (state.check instanceof Error) throw state.check; return state.check; },
    download: async (version, onProgress) => { calls.push(`shell.download:${version}`); onProgress(2_097_152, 4_194_304); },
    install: async version => { calls.push(`shell.install:${version}`); return state.install; },
  };
  const controller = new UpdateController({
    daemon, shell, getUnsaved: () => ({ files: state.unsaved }), currentVersion: "0.4.0-alpha.5", appRevision: "abc1234",
    now: () => NOW, setTimer: () => 0, clearTimer: () => undefined,
  });
  return { controller, calls, state, stored, daemon };
}

function Harness({ controller, onOpen }: { controller: UpdateController; onOpen: () => void }) {
  const updates = useUpdates({ connection: "connected", unsaved: [], controller });
  return <><UpdateSettings updates={updates} now={NOW} /><UpdateStatusChip updates={updates} onOpen={onOpen} /></>;
}

let root: Root | null = null;
let container: HTMLElement;
beforeEach(() => { container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; container.remove(); vi.clearAllMocks();
});

async function show(options: Options = {}, onOpen: () => void = () => undefined, world = fakes(options)) {
  await act(async () => { root!.render(<Harness controller={world.controller} onOpen={onOpen} />); await flush(); });
  return world;
}
const radios = () => [...container.querySelectorAll<HTMLInputElement>("input[type=radio][name=update-mode]")];
const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.includes(text));
const click = async (element: Element | undefined) => { await act(async () => { (element as HTMLElement).click(); await flush(); }); };
const text = () => container.textContent ?? "";

describe("the Updates section of the settings", () => {
  it("offers three choices, each with a plain sentence, and selects the person's own", async () => {
    await show();
    expect(container.querySelector("fieldset legend")?.textContent).toBe("Updates");
    expect(radios().map(radio => radio.value)).toEqual([...UPDATE_MODES]);
    expect(radios().map(radio => radio.checked)).toEqual([true, false, false]);          // the default is notify
    for (const mode of UPDATE_MODES) {
      expect(text()).toContain(MODE_INFO[mode].label);
      expect(text()).toContain(MODE_INFO[mode].sentence);
    }
    expect(container.querySelector("[role=radiogroup]")?.getAttribute("aria-label")).toBe("How NanoMuck updates itself");
    // The one mode that installs by itself says that going back after a failed install was not tried with a real update yet.
    const cautions = [...container.querySelectorAll(".upd-caution")];
    expect(cautions.map(item => item.closest("label")?.querySelector("input")?.value)).toEqual(["install_when_idle"]);
    expect(cautions[0].textContent).toContain("not tried with a real update yet");
    expect(text()).toContain("These choices are yours, not a project's");
    expect(text()).toContain("updates.json");                                          // and where they are kept
  });

  it("reads each saved choice back", async () => {
    for (const [index, mode] of UPDATE_MODES.entries()) {
      await act(async () => root!.unmount());
      container.remove(); container = document.createElement("div"); document.body.append(container); root = createRoot(container);
      await show({ mode });
      expect(radios().map(radio => radio.checked), mode).toEqual(UPDATE_MODES.map((_, at) => at === index));
    }
  });

  it("saves a choice at once, through the service", async () => {
    const world = await show();
    await click(radios()[1]);
    expect(world.calls).toContain("save:install_when_idle");
    expect(world.stored.settings.mode).toBe("install_when_idle");
    expect(radios().map(radio => radio.checked)).toEqual([false, true, false]);
  });

  it("shows the choice at once, before the service has answered, and acts on it only after", async () => {
    const world = fakes();
    let finish: (stored: StoredUpdates) => void = () => undefined;
    world.daemon.saveSettings = () => new Promise<StoredUpdates>(resolve => { finish = resolve; });   // a save that is still out
    await show({}, () => undefined, world);
    await act(async () => { radios()[2].click(); await flush(); });
    expect(radios().map(radio => radio.checked)).toEqual([false, false, true]);         // shown while it is being saved
    expect(world.controller.getState().settings?.mode).toBe("notify");                 // the saved choice is still notify
    expect(button("Check now")).toBeUndefined();                                        // but turning updates off counts at once
    await act(async () => { finish({ ...world.stored, settings: { mode: "off", channel: "lts", automaticChecks: false } }); await flush(); });
    expect(radios().map(radio => radio.checked)).toEqual([false, false, true]);
    expect(button("Check now")).toBeUndefined();
  });

  it("says the choice could not be saved and keeps the old one", async () => {
    const world = await show();
    world.state.saveError = new Error("The service did not answer in time.");
    await click(radios()[2]);
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Your choice could not be saved: The service did not answer in time.");
    expect(radios()[0].checked).toBe(true);
  });

  it("shows what is wrong with the saved file when the service says so", async () => {
    await show({ problem: "The saved update mode 'always' is not one this version knows; 'notify' is used until you choose one." });
    expect(container.querySelector("[role=status].upd-warn")?.textContent).toContain("is not one this version knows");
  });

  it("says in one line which version this is, and folds the channel and the place of the file", async () => {
    await show({ mode: "off" });
    expect(container.querySelector("legend")!.nextElementSibling!.textContent).toBe(`Version ${__APP_VERSION__}. Updates are off.`);
    const more = container.querySelector<HTMLDetailsElement>("details")!;
    expect([more.open, more.querySelector("summary")!.textContent]).toEqual([false, "More"]);
    for (const words of ["Update channel", "promoted", "updates.json"]) { expect(more.textContent).toContain(words); expect(text().replace(more.textContent!, "")).not.toContain(words); }
    await click(radios()[0]);
    expect(container.querySelector("legend")!.nextElementSibling!.textContent).toBe(`Version ${__APP_VERSION__}.`);
    expect(button("Check now")!.disabled).toBe(false);
  });

  it("shows the update channel as information only, and the build in the words of its own version", async () => {
    await show();
    const words = releaseWords(__APP_VERSION__);
    expect(text()).toContain(`This is NanoMuck ${__APP_VERSION__}${words ? `, ${words}` : ""}. Update channel: LTS.`);
    expect(text()).toContain("That is the name of the channel, not of this build");
    expect(text()).not.toContain("the maintainers promoted");
    expect(text().replace(`${__APP_VERSION__}, ${words}`, "").replaceAll(__APP_VERSION__, "")).not.toMatch(/alpha|beta|candidate/i);
    expect(text()).toContain("The channel is shown for information; today every update comes from the same place.");
  });
});

describe("the last check and Check now", () => {
  it("says it has not checked yet, then asks once and shows when and how it went", async () => {
    const world = await show();
    expect(text()).toContain("Not checked yet.");
    await click(button("Check now"));
    expect(world.calls.filter(call => call === "shell.check")).toHaveLength(1);
    expect(container.querySelector(".upd-status")?.textContent).toBe("You checked just now: An update is available (version 0.4.1).");
    expect(container.querySelector(".upd-status")?.getAttribute("title")).toBe("24 Nov 2026, 12:00:00 UTC");
  });

  it("shows an up-to-date result and a failed one with the reason", async () => {
    const world = await show();
    world.state.check = { state: "up_to_date", currentVersion: "0.4.0-alpha.5" };
    await click(button("Check now"));
    expect(container.querySelector(".upd-status")?.textContent).toBe("You checked just now: Up to date. This is the newest release (0.4.0-alpha.5).");
    world.state.check = new Error("The update server did not answer.");
    await click(button("Check now"));
    expect(container.querySelector(".upd-status")?.textContent).toContain("The check failed. The update server did not answer.");
    expect(container.querySelector("[role=alert]")?.textContent).toBe("The update server did not answer.");
  });

  it("words a last check from the past", () => {
    const state = { lastCheck: { at: new Date(NOW - 3 * 3600_000).toISOString(), outcome: "up_to_date", trigger: "automatic", version: null, message: "" } } as never;
    expect(lastCheckLine(state, NOW)).toBe("Checked 3 h ago: Up to date.");
    expect(lastCheckLine({ lastCheck: null } as never, NOW)).toBe("Not checked yet.");
  });

  it("does not check, and says so, when updates are off", async () => {
    const world = await show({ mode: "off" });
    expect(button("Check now")).toBeUndefined(); // no button that does nothing
    expect(text()).not.toContain("Not checked yet.");
    expect(world.calls).toEqual([]);
    expect(text()).toContain("Updates are off.");
  });

  it("does not check, and says why, in a build that cannot verify updates", async () => {
    const reason = "This build has no update signing key yet, so it cannot verify an update and does not look for one.";
    const world = await show({ support: { configured: false, reason } });
    expect(button("Check now")?.disabled).toBe(true);
    expect(container.querySelector("[role=status].upd-warn")?.textContent).toContain(reason);
    await click(button("Check now"));
    expect(world.calls).toEqual([]);
  });

  it("does not check in a browser tab, and says so", async () => {
    await show({ support: { desktop: false, configured: false, reason: "Updates are made by the NanoMuck desktop app. This window is running in a browser." } });
    expect(button("Check now")?.disabled).toBe(true);
    expect(text()).toContain("This window is running in a browser");
  });
});

describe("an available update", () => {
  it("shows its version, date, source and release notes as plain text, and installs nothing by itself", async () => {
    const world = await show();
    await click(button("Check now"));
    const card = container.querySelector("section[aria-label='Available update']")!;
    expect(card.textContent).toContain("Version 0.4.1 is available");
    expect(card.textContent).toContain("You have 0.4.0-alpha.5.");
    expect(card.textContent).toMatch(/Published .*2026\./);                              // a date in words, not the raw timestamp
    expect(card.textContent).not.toContain("T08:00:00Z");
    expect(card.textContent).toContain("It downloads from downloads.example.org.");
    const notes = card.querySelector("pre.upd-notes")!;
    expect(notes.textContent).toBe("Fixes the build log.\n<img src=x onerror=alert(1)> and <b>bold</b>");
    expect(container.querySelector("img")).toBeNull();                                  // the notes are text, never markup
    expect(container.querySelector("pre b")).toBeNull();
    expect(card.textContent).toContain("Nothing is installed unless you choose this.");
    expect(button("Download and install")).toBeDefined();
    expect(world.calls.filter(call => call.startsWith("shell.d") || call.startsWith("shell.i"))).toEqual([]);
  });

  it("in install-when-idle mode says that it also installs by itself, and waits while work runs", async () => {
    const world = await show({ mode: "install_when_idle" });
    world.state.activity = { idle: false, checkedAt: null, reasons: [{ kind: "terminal", id: "t", summary: "Terminal 'bash' is open in C:/work" }] };
    await click(button("Check now"));
    expect(text()).toContain("It also installs by itself once nothing is running and everything is saved.");
    expect(text()).toContain("NanoMuck tries again every few seconds.");
    expect(world.calls).toContain("shell.download:0.4.1");                              // downloaded, because the person chose this mode
    expect(world.calls.some(call => call.startsWith("shell.install"))).toBe(false);     // but not installed while a terminal is open
    expect(container.querySelector("[aria-label='Why the update is waiting']")?.textContent).toContain("Open terminal: Terminal 'bash' is open");
  });

  it("says when no notes were published", async () => {
    const world = await show();
    world.state.check = { ...AVAILABLE, notes: "" };
    await click(button("Check now"));
    expect(text()).toContain("No release notes were published with this update.");
  });

  it("installs when the person chooses to, and says the installer started", async () => {
    const world = await show();
    await click(button("Check now"));
    await click(button("Download and install"));
    expect(world.calls).toContain("shell.download:0.4.1");
    expect(world.calls).toContain("shell.install:0.4.1");
    expect(world.calls.indexOf("applying")).toBeLessThan(world.calls.indexOf("shell.install:0.4.1"));
    expect(container.querySelector("[role=status].upd-note")?.textContent).toContain("The installer started.");
  });

  it("waits, and lists why, when something is running or unsaved", async () => {
    const world = await show();
    await click(button("Check now"));
    world.state.activity = { idle: false, checkedAt: null, reasons: [{ kind: "job", id: "j", summary: "Counter Lab: chip build (ASIC flow) is running (synthesis)" }] };
    world.state.unsaved = ["src/top.v"];
    await click(button("Download and install"));
    expect(world.calls.some(call => call.startsWith("shell.install"))).toBe(false);
    const waiting = container.querySelector("[aria-label='Why the update is waiting']")!;
    expect(waiting.textContent).toContain("The update is waiting");
    expect([...waiting.querySelectorAll("li")].map(item => item.textContent)).toEqual([
      "Running job: Counter Lab: chip build (ASIC flow) is running (synthesis)", "Unsaved changes in src/top.v",
    ]);
    expect(waiting.textContent).toContain("Choose Install now again when this is done.");
    expect(button("Install now")).toBeDefined();
    expect(container.querySelector(".upd-chip")?.textContent).toBe("Update 0.4.1 waiting");
  });

  it("is not shown at all once updates are turned off", async () => {
    await show();
    await click(button("Check now"));
    expect(container.querySelector("section[aria-label='Available update']")).not.toBeNull();
    await click(radios()[2]);
    expect(container.querySelector("section[aria-label='Available update']")).toBeNull();
    expect(container.querySelector(".upd-chip")).toBeNull();
  });
});

describe("the release pair", () => {
  it("says 'Restart to finish the update' with what to do, and shows it in the status bar", async () => {
    const onOpen = vi.fn();
    await show({ pair: restartPair("restart", "Restart to finish the update") }, onOpen);
    const card = container.querySelector(".upd-card[data-tone=attention]")!;
    expect(card.textContent).toContain("Restart to finish the update");
    expect(card.textContent).toContain("next step.");
    expect(container.querySelector(".upd-chip")?.textContent).toBe("Restart to finish the update");
    await click(container.querySelector(".upd-chip")!);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("says 'Repair the installation', and says nothing when the window and service match", async () => {
    await show({ pair: restartPair("repair", "Repair the installation") });
    expect(container.querySelector(".upd-chip")?.textContent).toBe("Repair the installation");
    await act(async () => root!.unmount());
    container.remove(); container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await show({ pair: restartPair("match", "The window and the background service are the same release") });
    expect(container.querySelector(".upd-card[data-tone=attention]")).toBeNull();
    expect(container.querySelector(".upd-chip")).toBeNull();
  });
});

describe("what a person who cannot see colour or use a mouse needs", () => {
  it("has real radio buttons in a labelled group, and every card has an icon and a heading", async () => {
    await show({ pair: restartPair("repair", "Repair the installation") });
    await click(button("Check now"));
    expect(radios()).toHaveLength(3);
    for (const radio of radios()) expect(radio.closest("label")?.textContent?.length).toBeGreaterThan(20);
    for (const card of container.querySelectorAll(".upd-card")) {
      expect(card.querySelector("svg")).not.toBeNull();
      expect(card.querySelector("strong")?.textContent?.length).toBeGreaterThan(0);
    }
    expect(container.querySelector("pre.upd-notes")?.getAttribute("tabindex")).toBe("0");   // scrollable by keyboard
  });
});
