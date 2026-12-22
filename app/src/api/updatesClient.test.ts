// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTP_BASE } from "./client";
import {
  NOT_DESKTOP, PROGRESS_EVENT, UpdatesRequestError, activityPath, createShell, daemonUpdates, normalizeCheckAnswer,
  normalizeInstallAnswer, normalizeShellSupport, pairPath, type TauriBridge,
} from "./updatesClient";
import { UpdateController, type Activity, type StoredUpdates } from "../ide/updates";

// ------------------------------------------------------------------------------------ a fake desktop shell

interface Invocation { command: string; args?: Record<string, unknown> }

/** A bridge that answers like src-tauri/src/updates.rs (strings only) and records every command sent. */
function fakeBridge(answers: Record<string, unknown> = {}, options: { desktop?: boolean; listenFails?: boolean } = {}) {
  const invocations: Invocation[] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  const stopped: string[] = [];
  const bridge: TauriBridge = {
    isDesktop: () => options.desktop ?? true,
    invoke: async (command, args) => {
      invocations.push({ command, args });
      const answer = answers[command];
      if (answer instanceof Error) throw answer;
      if (typeof answer === "function") return (answer as () => unknown)();
      return answer;
    },
    listen: async (event, handler) => {
      if (options.listenFails) throw new Error("no events");
      listeners.set(event, handler);
      return () => { stopped.push(event); listeners.delete(event); };
    },
  };
  return { bridge, invocations, listeners, stopped, commands: () => invocations.map(item => item.command) };
}

const SUPPORT = { shellVersion: "0.4.0-alpha.5", configured: "true", reason: "", pair: "same", daemonVersion: "0.4.0-alpha.5" };

// ------------------------------------------------------------------------------------ the shell's answers

describe("reading the desktop shell's answers (strings only)", () => {
  it("reads what this build can do", () => {
    expect(normalizeShellSupport(SUPPORT)).toEqual({
      desktop: true, configured: true, reason: "", shellVersion: "0.4.0-alpha.5", daemonVersion: "0.4.0-alpha.5", pair: "same",
    });
    const placeholder = normalizeShellSupport({ ...SUPPORT, configured: "false", reason: "This build has no update signing key yet.", pair: "different", daemonVersion: "0.4.0-alpha.4" });
    expect(placeholder).toMatchObject({ configured: false, reason: "This build has no update signing key yet.", pair: "different", daemonVersion: "0.4.0-alpha.4" });
  });

  it("is configured only when the shell says exactly 'true'; anything else is not", () => {
    for (const configured of ["True", "yes", "1", "", "false"]) expect(normalizeShellSupport({ ...SUPPORT, configured }).configured, configured).toBe(false);
    expect(normalizeShellSupport({ ...SUPPORT, configured: true }).configured).toBe(false);          // not a string: not trusted
    expect(normalizeShellSupport({ ...SUPPORT, pair: "weird" }).pair).toBe("unknown");
    for (const raw of [null, undefined, "x", 3, []]) {
      expect(normalizeShellSupport(raw)).toMatchObject({ configured: false, pair: "unknown", desktop: true });
    }
  });

  it("reads a check: up to date, or an update with its notes, date, host and whether it is downloaded", () => {
    expect(normalizeCheckAnswer({ state: "up_to_date", currentVersion: "0.4.0-alpha.5" })).toEqual({ state: "up_to_date", currentVersion: "0.4.0-alpha.5" });
    expect(normalizeCheckAnswer({
      state: "available", currentVersion: "0.4.0-alpha.5", version: "0.4.1", date: "2026-11-24T08:00:00Z", notes: "Fixes", host: "downloads.example.org", downloaded: "true",
    })).toEqual({ state: "available", currentVersion: "0.4.0-alpha.5", version: "0.4.1", date: "2026-11-24T08:00:00Z", notes: "Fixes", host: "downloads.example.org", downloaded: true });
    expect(normalizeCheckAnswer({ state: "available", currentVersion: "x", version: "0.4.1", date: "", host: "", downloaded: "false" })).toMatchObject({ date: null, host: null, downloaded: false, notes: "" });
    for (const raw of [null, {}, { state: "available" }, { state: "available", version: "" }, { state: "installed" }, "available"]) {
      expect(() => normalizeCheckAnswer(raw), JSON.stringify(raw)).toThrow(/cannot read/);
    }
  });

  it("reads an install answer: installing, refused (with the service's own list), missing", () => {
    expect(normalizeInstallAnswer({ state: "installing", message: "The installer started." })).toEqual({ state: "installing", message: "The installer started." });
    const activity = JSON.stringify({ idle: false, reasons: [{ kind: "job", id: "j", summary: "Counter Lab: simulation is running" }], checkedAt: "2026-11-24T09:00:00Z" });
    const refused = normalizeInstallAnswer({ state: "refused", why: "busy", message: "Work is running, so the update was not installed.", activity });
    expect(refused).toMatchObject({ state: "refused", why: "busy", message: "Work is running, so the update was not installed." });
    expect(refused.state === "refused" && refused.activity).toMatchObject({ idle: false, reasons: [{ kind: "job", id: "j" }] });
    expect(normalizeInstallAnswer({ state: "refused", why: "unknown", message: "cannot tell" })).toMatchObject({ why: "unknown", activity: null });
    expect(normalizeInstallAnswer({ state: "refused", why: "busy", message: "m", activity: "{ not json" })).toMatchObject({ why: "busy", activity: null });
    expect(normalizeInstallAnswer({ state: "refused", why: "idle-ish" })).toMatchObject({ why: "unknown" });          // an unknown reason is not "busy" or "idle"
    expect(normalizeInstallAnswer({ state: "missing", message: "Download it again." })).toEqual({ state: "missing", message: "Download it again." });
    expect(normalizeInstallAnswer({ state: "changed" })).toEqual({ state: "changed", message: "The update is not ready." });
    for (const raw of [null, {}, { state: "done" }, "installing"]) expect(() => normalizeInstallAnswer(raw)).toThrow(/cannot read/);
  });
});

describe("the shell commands", () => {
  it("asks what this build can do, and nothing else, outside the desktop app", async () => {
    const { bridge, invocations } = fakeBridge({}, { desktop: false });
    const shell = createShell(bridge);
    expect(await shell.support()).toEqual({ desktop: false, configured: false, reason: NOT_DESKTOP, shellVersion: null, daemonVersion: null, pair: "unknown" });
    await expect(shell.check()).rejects.toThrow(NOT_DESKTOP);
    await expect(shell.download("0.4.1", () => undefined)).rejects.toThrow(NOT_DESKTOP);
    await expect(shell.install("0.4.1")).rejects.toThrow(NOT_DESKTOP);
    expect(invocations).toEqual([]);                                      // not one command was sent
  });

  it("sends the four commands with the version the person was shown", async () => {
    const { bridge, invocations } = fakeBridge({
      update_support: SUPPORT,
      update_check: { state: "up_to_date", currentVersion: "0.4.0-alpha.5" },
      update_download: { state: "downloaded", version: "0.4.1" },
      update_install: { state: "installing", message: "go" },
    });
    const shell = createShell(bridge);
    expect((await shell.support()).configured).toBe(true);
    expect(await shell.check()).toMatchObject({ state: "up_to_date" });
    await shell.download("0.4.1", () => undefined);
    expect(await shell.install("0.4.1")).toEqual({ state: "installing", message: "go" });
    expect(invocations).toEqual([
      { command: "update_support", args: undefined },
      { command: "update_check", args: undefined },
      { command: "update_download", args: { expectedVersion: "0.4.1" } },
      { command: "update_install", args: { expectedVersion: "0.4.1" } },
    ]);
  });

  it("passes the shell's plain refusals through as errors, unchanged", async () => {
    const { bridge } = fakeBridge({
      update_check: "Updates are turned off in Settings, so NanoMuck does not contact the update server.",
    });
    bridge.invoke = async () => { throw "Updates are turned off in Settings, so NanoMuck does not contact the update server."; };   // a Tauri command rejects with its string
    await expect(createShell(bridge).check()).rejects.toThrow("Updates are turned off in Settings, so NanoMuck does not contact the update server.");
    bridge.invoke = async () => { throw new Error("boom"); };
    await expect(createShell(bridge).install("0.4.1")).rejects.toThrow("boom");
  });

  it("reports the download's progress and stops listening afterwards, even when it fails", async () => {
    const seen: [number, number | null][] = [];
    const { bridge, listeners, stopped } = fakeBridge({
      update_download: () => {
        listeners.get(PROGRESS_EVENT)?.([1_048_576, 4_194_304]);
        listeners.get(PROGRESS_EVENT)?.([2_097_152, null]);
        listeners.get(PROGRESS_EVENT)?.("garbage");
        return { state: "downloaded", version: "0.4.1" };
      },
    });
    await createShell(bridge).download("0.4.1", (received, total) => seen.push([received, total]));
    expect(seen).toEqual([[1_048_576, 4_194_304], [2_097_152, null]]);
    expect(stopped).toEqual([PROGRESS_EVENT]);

    const failing = fakeBridge({ update_download: new Error("The update was not installed: its signature did not verify") });
    await expect(createShell(failing.bridge).download("0.4.1", () => undefined)).rejects.toThrow("signature did not verify");
    expect(failing.stopped).toEqual([PROGRESS_EVENT]);
  });

  it("downloads without progress when events cannot be listened to", async () => {
    const { bridge, invocations } = fakeBridge({ update_download: { state: "downloaded", version: "0.4.1" } }, { listenFails: true });
    await createShell(bridge).download("0.4.1", () => undefined);
    expect(invocations.map(item => item.command)).toEqual(["update_download"]);
  });

  it("refuses to treat anything but 'downloaded' as a download", async () => {
    for (const answer of [{ state: "missing", message: "There is no update to download." }, { state: "changed", message: "The update that was offered changed." }, {}]) {
      const { bridge } = fakeBridge({ update_download: answer });
      await expect(createShell(bridge).download("0.4.1", () => undefined)).rejects.toThrow();
    }
  });
});

// ------------------------------------------------------------------------------- the service's routes

function jsonResponse(body: unknown, status = 200, statusText = "OK"): Response {
  return new Response(JSON.stringify(body), { status, statusText, headers: { "Content-Type": "application/json" } });
}
const SETTINGS_ANSWER = {
  settings: { mode: "notify", channel: "lts", automaticChecks: true }, lastCheck: null, applying: null, problem: null, location: "C:/u/updates.json",
};

describe("the service's update routes", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
  afterEach(() => { vi.unstubAllGlobals(); });
  const call = (index = 0) => ({ url: String(fetchMock.mock.calls[index][0]), init: (fetchMock.mock.calls[index][1] ?? {}) as RequestInit });

  it("builds the two query paths", () => {
    expect(activityPath()).toBe("/api/v1/activity");
    expect(pairPath("0.4.0-alpha.5", "abc1234-dirty")).toBe("/api/v1/updates/pair?appVersion=0.4.0-alpha.5&appRevision=abc1234-dirty");
    expect(pairPath("1.0.0+build.5", "")).toBe("/api/v1/updates/pair?appVersion=1.0.0%2Bbuild.5");     // '+' must not become a space
    expect(pairPath("", "")).toBe("/api/v1/updates/pair");
  });

  it("reads and saves the settings with the documented methods and bodies", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(SETTINGS_ANSWER));
    expect((await daemonUpdates.getSettings()).settings.mode).toBe("notify");
    await daemonUpdates.saveSettings({ mode: "off" });
    expect(call(0).url).toBe(`${HTTP_BASE}/api/v1/updates/settings`);
    expect(call(0).init.method).toBeUndefined();
    expect(call(1).url).toBe(`${HTTP_BASE}/api/v1/updates/settings`);
    expect(call(1).init.method).toBe("PUT");
    expect(JSON.parse(String(call(1).init.body))).toEqual({ mode: "off" });
    expect(call(1).init.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("never sends a project path: the settings are the person's own", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(SETTINGS_ANSWER));
    await daemonUpdates.getSettings();
    await daemonUpdates.saveSettings({ mode: "install_when_idle", channel: "preview" });
    await daemonUpdates.recordCheck({ outcome: "up_to_date", trigger: "manual" });
    await daemonUpdates.recordApplying("0.4.1");
    await daemonUpdates.clearApplying();
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).not.toMatch(/descriptor|project|root/i);
      expect(String((init as RequestInit | undefined)?.body ?? "")).not.toMatch(/descriptor|project|root/i);
    }
  });

  it("records a check, the update being applied, and its clearing, as the service expects", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(SETTINGS_ANSWER));
    await daemonUpdates.recordCheck({ outcome: "failed", trigger: "automatic", version: null, message: "x".repeat(900) });
    await daemonUpdates.recordApplying("0.4.1");
    await daemonUpdates.clearApplying();
    expect(call(0).url).toBe(`${HTTP_BASE}/api/v1/updates/last-check`);
    expect(JSON.parse(String(call(0).init.body))).toEqual({ outcome: "failed", trigger: "automatic", version: null, message: "x".repeat(600) });   // the service's limit
    expect(call(1)).toMatchObject({ url: `${HTTP_BASE}/api/v1/updates/applying`, init: { method: "POST" } });
    expect(JSON.parse(String(call(1).init.body))).toEqual({ version: "0.4.1" });
    expect(call(2)).toMatchObject({ url: `${HTTP_BASE}/api/v1/updates/applying/clear`, init: { method: "POST" } });
  });

  it("reads the activity and the pair, and an unreadable answer is null, never idle", async () => {
    fetchMock.mockImplementationOnce(async () => jsonResponse({ idle: true, reasons: [], checkedAt: "2026-11-24T09:00:00Z" }));
    expect(await daemonUpdates.getActivity()).toEqual({ idle: true, reasons: [], checkedAt: "2026-11-24T09:00:00Z" } satisfies Activity);
    fetchMock.mockImplementationOnce(async () => jsonResponse({ reasons: [] }));
    expect(await daemonUpdates.getActivity()).toBeNull();
    fetchMock.mockImplementationOnce(async () => jsonResponse({ nonsense: true }));
    expect(await daemonUpdates.getPair("0.4.0-alpha.5", "abc1234")).toBeNull();
    expect(call(2).url).toBe(`${HTTP_BASE}/api/v1/updates/pair?appVersion=0.4.0-alpha.5&appRevision=abc1234`);
  });

  it("turns a refusal into the service's own sentence", async () => {
    fetchMock.mockImplementationOnce(async () => jsonResponse({ detail: "Update settings are locked." }, 409, "Conflict"));
    await expect(daemonUpdates.saveSettings({ mode: "off" })).rejects.toMatchObject({ message: "Update settings are locked.", status: 409, name: "UpdatesRequestError" });
    fetchMock.mockImplementationOnce(async () => jsonResponse({ detail: [{ msg: "Input should be 'notify'", loc: ["body", "mode"] }, { msg: "Extra inputs are not permitted" }] }, 422, "Unprocessable"));
    await expect(daemonUpdates.saveSettings({ mode: "off" })).rejects.toThrow("Input should be 'notify'; Extra inputs are not permitted");
    fetchMock.mockImplementationOnce(async () => new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }));
    await expect(daemonUpdates.getSettings()).rejects.toMatchObject({ message: "502 Bad Gateway", status: 502 });
  });

  it("says plainly that the service cannot be reached, and that a change may have reached it", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const read = await daemonUpdates.getSettings().catch((error: unknown) => error);
    expect(read).toBeInstanceOf(UpdatesRequestError);
    expect((read as UpdatesRequestError).message).toContain("Cannot reach the NanoMuck service");
    expect((read as UpdatesRequestError).message).not.toContain("may already have reached");
    const write = await daemonUpdates.saveSettings({ mode: "off" }).catch((error: unknown) => error);
    expect((write as UpdatesRequestError).message).toContain("may already have reached the service");
    expect((write as UpdatesRequestError).status).toBeNull();
  });

  it("does not accept an answer that is not update settings", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ status: "ok" }));
    await expect(daemonUpdates.getSettings()).rejects.toThrow("not update settings");
  });
});

// ---------------------------------------------------------------- off, end to end, over a fake transport

describe("off: nothing but the person's own settings is requested", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("with a fake transport that fails on any other call", async () => {
    const requests: string[] = [];
    const answers: Record<string, unknown> = {
      "GET /api/v1/updates/settings": { ...SETTINGS_ANSWER, settings: { mode: "off", channel: "lts", automaticChecks: false } },
      "GET /api/v1/updates/pair": { nonsense: true },
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).replace(HTTP_BASE, "").split("?")[0];
      const key = `${init?.method ?? "GET"} ${path}`;
      requests.push(key);
      if (!(key in answers)) throw new Error(`UNEXPECTED REQUEST WHILE UPDATES ARE OFF: ${key}`);
      return jsonResponse(answers[key]);
    }));
    const { bridge, invocations } = fakeBridge({
      update_support: SUPPORT,
      update_check: () => { throw new Error("UNEXPECTED update_check WHILE UPDATES ARE OFF"); },
      update_download: () => { throw new Error("UNEXPECTED update_download WHILE UPDATES ARE OFF"); },
      update_install: () => { throw new Error("UNEXPECTED update_install WHILE UPDATES ARE OFF"); },
    });
    const timers: unknown[] = [];
    const controller = new UpdateController({
      daemon: {
        ...daemonUpdates,
        // The one write that is allowed: "Check now" being refused is recorded as skipped.
        recordCheck: async record => { requests.push(`record:${record.outcome}`); },
      },
      shell: createShell(bridge), getUnsaved: () => ({ files: [] }), currentVersion: "0.4.0-alpha.5", appRevision: "abc1234",
      setTimer: callback => { timers.push(callback); return timers.length; }, clearTimer: () => undefined,
    });
    await controller.start();
    await controller.check("manual");
    await controller.check("automatic");
    await controller.download();
    await controller.installNow();
    await controller.apply("automatic");
    expect(timers).toEqual([]);                                                       // nothing scheduled
    expect(invocations.map(item => item.command)).toEqual(["update_support"]);        // the local question only
    expect(requests.filter(entry => !entry.startsWith("record:")).sort()).toEqual(["GET /api/v1/updates/pair", "GET /api/v1/updates/settings"]);
    expect(controller.getState().settings?.mode).toBe("off");
  });
});

describe("the types the controller needs from the service", () => {
  it("StoredUpdates from the client carries what the screen shows", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ ...SETTINGS_ANSWER, problem: "The saved update settings are not valid JSON." })));
    const stored: StoredUpdates = await daemonUpdates.getSettings();
    expect(stored.problem).toBe("The saved update settings are not valid JSON.");
    expect(stored.location).toBe("C:/u/updates.json");
    vi.unstubAllGlobals();
  });
});
