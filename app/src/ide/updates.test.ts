import { describe, expect, it } from "vitest";
import {
  CHECK_INTERVAL_MS, IDLE_POLL_MS, INITIAL_STATE, MODE_INFO, NOTES_DISPLAY_LIMIT, OUTCOME_LABEL, REASON_LABEL,
  RETRY_AFTER_FAILURE_MS, STARTUP_DELAY_MS, UPDATE_MODES, UpdateController, ago, compareVersions, decideApply,
  deferMessage, displayNotes, isNewerVersion, nextCheckDelayMs, normalizeActivity, normalizePair, normalizeStored,
  pairNotice, parseVersion, publishedOn, releaseWords, versionInRange,
  type Activity, type ApplyInput, type CheckResult, type DaemonUpdates, type InstallResult, type LastCheck,
  type PairReport, type ReasonKind, type ShellSupport, type ShellUpdates, type StoredUpdates, type UpdateMode,
} from "./updates";

// ---------------------------------------------------------------------------------------------------------
// Answers the real daemon sent (captured 2026-11-24 by running daemon/nanomuckd/app.py's routes in-process
// against a temporary settings folder: the same shapes tests/daemon/test_updates.py pins on the Python side).
// ---------------------------------------------------------------------------------------------------------

const REAL_ACTIVITY_IDLE = { idle: true, reasons: [], checkedAt: "2026-11-24T03:16:19.068196Z" };
const REAL_ACTIVITY_BUSY = {
  idle: false,
  reasons: [{ kind: "job", id: "job-fixture", summary: "Counter Lab: chip build (ASIC flow) is running (detailed routing)" }],
  checkedAt: "2026-11-24T03:16:19.072284Z",
};
const REAL_SETTINGS_DEFAULT = {
  settings: { mode: "notify", channel: "lts", automaticChecks: true }, lastCheck: null, applying: null, problem: null,
  location: "C:\\Users\\me\\AppData\\Local\\NanoMuck\\updates.json",
};
const REAL_SETTINGS_AFTER_CHECK = {
  settings: { mode: "install_when_idle", channel: "lts", automaticChecks: true },
  lastCheck: { at: "2026-11-24T03:16:19.081197Z", outcome: "available", trigger: "manual", version: "0.4.1", message: "Version 0.4.1 is available." },
  applying: null, problem: null, location: "C:\\Users\\me\\AppData\\Local\\NanoMuck\\updates.json",
};
const pairAnswer = (state: string, title: string, message: string, nextStep: string, app: string | null, daemon: string,
  range: { min: string; max: string; policy: string }, inRange: boolean | null) => ({
  state, title, message, nextStep,
  app: { version: app, revision: app ? "abc1234" : null, reported: app !== null },
  daemon: { version: daemon, revision: "abc1234", apiVersion: 1, startedAt: "2026-11-24T09:00:00Z" },
  compatibleShell: range, inRange,
  readiness: { state: "ready", summary: "", detail: "" }, checkedAt: "2026-11-24T10:00:00Z",
});
const EXACT = (version: string) => ({ min: version, max: version, policy: "exact" });
const REAL_PAIRS = {
  match: pairAnswer("match", "The window and the background service are the same release",
    "This window and the background service are the same build (0.4.0-alpha.5, abc1234).", "Nothing to do.",
    "0.4.0-alpha.5", "0.4.0-alpha.5", EXACT("0.4.0-alpha.5"), true),
  repair: pairAnswer("repair", "Repair the installation",
    "This window is version 0.4.0-alpha.4 but the background service is version 0.4.0-alpha.5.",
    "Quit NanoMuck completely and start it again. If this message comes back, restart the computer, and if it still does, install the newest build again: that replaces the app and the service together and keeps your projects, results and Linux runtime.",
    "0.4.0-alpha.4", "0.4.0-alpha.5", EXACT("0.4.0-alpha.5"), false),
  restart: pairAnswer("restart", "Restart to finish the update",
    "The update to 0.4.0-alpha.5 is installed, but the background service that is running is still 0.4.0-alpha.4.",
    "Quit NanoMuck completely and start it again. The update then finishes; your projects, results and Linux runtime are not touched. If this message comes back, restart the computer once: that stops the old background service.",
    "0.4.0-alpha.5", "0.4.0-alpha.4", EXACT("0.4.0-alpha.4"), false),
  compatible: pairAnswer("compatible", "The window and the background service are compatible releases",
    "This window is 1.2.0 and the background service is 1.2.3: different releases of one compatible line (1.2.0 to 1.2.*).",
    "Nothing is needed. Restart NanoMuck when it suits you so both parts run the same release.",
    "1.2.0", "1.2.3", { min: "1.2.0", max: "1.2.*", policy: "minor" }, true),
  unknown: pairAnswer("unknown", "The window and the background service were not compared",
    "This window did not say which build it is, so it was not matched with the background service.",
    "Nothing wrong was seen, but the two were not confirmed to match. Setup readiness shows the evidence.",
    null, "0.4.0-alpha.5", EXACT("0.4.0-alpha.5"), null),
};

function pair(name: keyof typeof REAL_PAIRS): PairReport {
  const read = normalizePair(REAL_PAIRS[name]);
  if (!read) throw new Error(`fixture ${name} is not a pair report`);
  return read;
}

// ------------------------------------------------------------------------------------------------ versions

describe("versions (the same rules as daemon/nanomuckd/updates/compat.py)", () => {
  it("names a pre-release by its own label only", () => {
    expect(["0.5.0-rc.1", "0.5.0-beta.5", "0.4.0-alpha.5", "0.5.0", "0.5.0-dev", "?"].map(releaseWords))
      .toEqual(["a release candidate", "a beta version", "an alpha version", "", "", ""]);
  });

  const ORDER = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"];

  it("orders versions by Semantic Versioning 2.0.0 precedence", () => {
    ORDER.slice(1).forEach((higher, index) => {
      const lower = ORDER[index];
      expect(compareVersions(lower, higher), `${lower} < ${higher}`).toBe(-1);
      expect(compareVersions(higher, lower), `${higher} > ${lower}`).toBe(1);
      expect(compareVersions(lower, lower)).toBe(0);
    });
    expect(compareVersions("0.4.0-alpha.5", "0.4.0-alpha.4")).toBe(1);
    expect(compareVersions("0.4.0-alpha.10", "0.4.0-alpha.9")).toBe(1);   // numbers, not text
    expect(compareVersions("0.4.0", "0.4.0-alpha.5")).toBe(1);            // a release is above its pre-releases
    expect(compareVersions("1.0.0+build.5", "1.0.0+build.9")).toBe(0);    // build metadata is ignored
    expect(compareVersions("0.10.0", "0.9.0")).toBe(1);
  });

  it("does not compare what is not a version", () => {
    for (const text of ["", null, undefined, "1.2", "v1.2.3", "1.2.3.4", "01.2.3", "1.2.3-", "1.2.3-01", "latest", "1.2.3-alpha..1", "unknown", " ", "1.2.3 beta"]) {
      expect(parseVersion(text), String(text)).toBeNull();
      expect(compareVersions(text, "1.2.3")).toBeNull();
      expect(compareVersions("1.2.3", text)).toBeNull();
      expect(isNewerVersion(text, "1.2.3")).toBe(false);          // unknown is never an upgrade
      expect(isNewerVersion("9.9.9", text)).toBe(false);
    }
  });

  it("calls only a strictly higher version newer", () => {
    expect(isNewerVersion("0.4.1", "0.4.0-alpha.5")).toBe(true);
    expect(isNewerVersion("0.4.0-alpha.6", "0.4.0-alpha.5")).toBe(true);
    expect(isNewerVersion("0.4.0-alpha.5", "0.4.0-alpha.5")).toBe(false);
    expect(isNewerVersion("0.4.0-alpha.4", "0.4.0-alpha.5")).toBe(false);   // a downgrade
    expect(isNewerVersion("0.3.9", "0.4.0-alpha.5")).toBe(false);
  });

  it("decides range membership like the service", () => {
    expect(versionInRange("0.4.0-alpha.5", { min: "0.4.0-alpha.5", max: "0.4.0-alpha.5", policy: "exact" })).toBe(true);
    expect(versionInRange("0.4.0-alpha.4", { min: "0.4.0-alpha.5", max: "0.4.0-alpha.5", policy: "exact" })).toBe(false);
    expect(versionInRange("1.2.9", { min: "1.2.0", max: "1.2.*", policy: "minor" })).toBe(true);
    expect(versionInRange("1.3.0", { min: "1.2.0", max: "1.2.*", policy: "minor" })).toBe(false);
    expect(versionInRange("garbage", { min: "1.2.0", max: "1.2.*", policy: "minor" })).toBeNull();
    expect(versionInRange(null, { min: "1.2.0", max: "1.2.*", policy: "minor" })).toBeNull();
  });
});

// -------------------------------------------------------------------------------------- reading answers

describe("reading what the service sends", () => {
  it("reads the real settings answers", () => {
    const stored = normalizeStored(REAL_SETTINGS_DEFAULT)!;
    expect(stored.settings).toEqual({ mode: "notify", channel: "lts", automaticChecks: true });
    expect(stored.lastCheck).toBeNull();
    expect(stored.problem).toBeNull();
    expect(stored.location).toContain("updates.json");
    const after = normalizeStored(REAL_SETTINGS_AFTER_CHECK)!;
    expect(after.settings.mode).toBe("install_when_idle");
    expect(after.lastCheck).toEqual({ at: "2026-11-24T03:16:19.081197Z", outcome: "available", trigger: "manual", version: "0.4.1", message: "Version 0.4.1 is available." });
  });

  it("does not trust a mode it does not know, and derives automatic checks from the mode", () => {
    for (const mode of UPDATE_MODES) {
      expect(normalizeStored({ ...REAL_SETTINGS_DEFAULT, settings: { mode, channel: "lts", automaticChecks: mode === "off" } })!.settings.automaticChecks).toBe(mode !== "off");
    }
    const unknown = normalizeStored({ ...REAL_SETTINGS_DEFAULT, settings: { mode: "always_install", channel: "nightly", automaticChecks: false } })!;
    expect(unknown.settings).toEqual({ mode: "notify", channel: "lts", automaticChecks: true });
  });

  it("reads nothing from an answer that is not settings", () => {
    for (const raw of [null, undefined, "x", 7, [], {}, { settings: "off" }, { settings: [] }]) expect(normalizeStored(raw)).toBeNull();
    const odd = normalizeStored({ ...REAL_SETTINGS_DEFAULT, lastCheck: { at: 5 }, applying: { version: 1 }, problem: "" })!;
    expect(odd.lastCheck).toBeNull();
    expect(odd.applying).toBeNull();
    expect(odd.problem).toBeNull();
    const outcome = normalizeStored({ ...REAL_SETTINGS_DEFAULT, lastCheck: { at: "2026-11-24T00:00:00Z", outcome: "installed" } })!.lastCheck!;
    expect(outcome.outcome).toBe("skipped");                       // unknown stays "not checked"
  });

  it("reads idle only from an answer that says so and lists nothing", () => {
    expect(normalizeActivity(REAL_ACTIVITY_IDLE)).toEqual({ idle: true, reasons: [], checkedAt: "2026-11-24T03:16:19.068196Z" });
    const busy = normalizeActivity(REAL_ACTIVITY_BUSY)!;
    expect(busy.idle).toBe(false);
    expect(busy.reasons).toEqual([{ kind: "job", id: "job-fixture", summary: "Counter Lab: chip build (ASIC flow) is running (detailed routing)" }]);
    expect(normalizeActivity({ idle: true, reasons: REAL_ACTIVITY_BUSY.reasons })!.idle).toBe(false);   // a list wins over the flag
    for (const raw of [null, "idle", {}, { reasons: [] }, { idle: "true", reasons: [] }, { idle: 1 }, []]) expect(normalizeActivity(raw)).toBeNull();
    const odd = normalizeActivity({ idle: false, reasons: [{ kind: "cat", id: 3, summary: 4 }, "x", null, { kind: "pipeline", id: "p", summary: "run" }] })!;
    expect(odd.reasons).toEqual([
      { kind: "unknown", id: "", summary: "Something is running" },
      { kind: "pipeline", id: "p", summary: "run" },
    ]);
  });

  it("reads every real pair answer and keeps an unrecognised state unknown", () => {
    for (const name of Object.keys(REAL_PAIRS) as (keyof typeof REAL_PAIRS)[]) expect(pair(name).state).toBe(name);
    expect(pair("compatible").compatibleShell).toEqual({ min: "1.2.0", max: "1.2.*", policy: "minor" });
    expect(pair("unknown").app).toEqual({ version: null, revision: null, reported: false });
    expect(pair("restart").daemon.startedAt).toBe("2026-11-24T09:00:00Z");
    expect(normalizePair({ ...REAL_PAIRS.match, state: "healthy" })!.state).toBe("unknown");
    for (const raw of [null, {}, { state: "match" }, { state: "match", app: {}, daemon: {} }]) expect(normalizePair(raw)).toBeNull();
  });

  it("says what the pair needs from the person: restart or repair, and nothing for a match", () => {
    expect(pairNotice(pair("restart"))).toMatchObject({ tone: "attention", title: "Restart to finish the update" });
    expect(pairNotice(pair("repair"))).toMatchObject({ tone: "attention", title: "Repair the installation" });
    expect(pairNotice(pair("compatible"))?.tone).toBe("info");
    expect(pairNotice(pair("match"))).toBeNull();
    expect(pairNotice(pair("unknown"))).toBeNull();
    expect(pairNotice(pair("restart"))!.nextStep).toContain("Quit NanoMuck completely");
    expect(pairNotice(pair("repair"))!.nextStep).toContain("install the newest build again");
    // Without an answer from the service, the shell's own comparison is the fallback.
    expect(pairNotice(null, "different")).toMatchObject({ tone: "attention", title: "Repair the installation" });
    for (const shellPair of ["same", "unreachable", "unknown", null] as const) expect(pairNotice(null, shellPair)).toBeNull();
  });

  it("has a plain sentence for every mode and a label for every outcome and reason", () => {
    expect(UPDATE_MODES).toEqual(["notify", "install_when_idle", "off"]);
    for (const mode of UPDATE_MODES) {
      expect(MODE_INFO[mode].label.length).toBeGreaterThan(10);
      expect(MODE_INFO[mode].sentence.endsWith(".")).toBe(true);
    }
    expect(MODE_INFO.notify.sentence).toContain("until you choose Install");
    expect(MODE_INFO.off.sentence).toContain("no request");
    // Going back after a failed installation (checklist UPD-4) was not tried with a real update: the one mode that installs by
    // itself says so, and the others have nothing to warn about.
    expect(MODE_INFO.install_when_idle.caution).toContain("not tried with a real update yet");
    expect(MODE_INFO.notify.caution).toBeUndefined();
    expect(MODE_INFO.off.caution).toBeUndefined();
    expect(Object.keys(OUTCOME_LABEL).sort()).toEqual(["available", "failed", "skipped", "up_to_date"]);
    expect(Object.keys(REASON_LABEL).sort()).toEqual(["job", "native_tool", "pipeline", "runtime_setup", "terminal", "toolchain_install", "unknown"]);
  });
});

// ------------------------------------------------------------------------------------------------ release notes

describe("release notes", () => {
  it("are shown as plain text: control characters go, line endings are made one kind", () => {
    expect(displayNotes("  Fixes\r\nthe build\tlog\u0007.\u0000 \n")).toBe("Fixes\nthe build\tlog.");
    expect(displayNotes("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");   // text stays text
  });
  it("are cut when very long, and say so", () => {
    const long = displayNotes("x".repeat(NOTES_DISPLAY_LIMIT + 50));
    expect(long.startsWith("x".repeat(NOTES_DISPLAY_LIMIT))).toBe(true);
    expect(long).toContain("[The notes were cut short here.]");
    expect(displayNotes("x".repeat(NOTES_DISPLAY_LIMIT))).not.toContain("cut short");
  });
});

// --------------------------------------------------------------------------------- may it be applied now?

const IDLE: Activity = { idle: true, reasons: [], checkedAt: null };
const busy = (kind: ReasonKind, summary: string, id = "x-1"): Activity => ({ idle: false, reasons: [{ kind, id, summary }], checkedAt: null });
function input(over: Partial<ApplyInput> = {}): ApplyInput {
  return {
    trigger: "user", mode: "install_when_idle", shell: { desktop: true, configured: true, reason: "" },
    currentVersion: "0.4.0-alpha.5", offered: { version: "0.4.1" }, downloaded: true, activity: IDLE, unsaved: { files: [] }, ...over,
  };
}
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}

describe("decideApply: one pure function decides apply or defer", () => {
  it("applies only when everything allows it", () => {
    expect(decideApply(input())).toEqual({ action: "apply", version: "0.4.1" });
    expect(decideApply(input({ trigger: "automatic" }))).toEqual({ action: "apply", version: "0.4.1" });
    expect(decideApply(input({ mode: "notify", trigger: "user" }))).toEqual({ action: "apply", version: "0.4.1" });   // the person chose
  });

  it("never installs by itself in notify mode: it asks", () => {
    const decision = decideApply(input({ mode: "notify", trigger: "automatic" }));
    expect(decision.action).toBe("ask");
    expect(decision).toMatchObject({ action: "ask", version: "0.4.1", message: expect.stringContaining("nothing is installed until you do") });
  });

  it("does nothing when updates are off, whoever asks", () => {
    for (const trigger of ["user", "automatic"] as const) {
      const decision = decideApply(input({ mode: "off", trigger }));
      expect(decision.action).toBe("unavailable");
      expect(decision).toMatchObject({ message: expect.stringContaining("turned off") });
    }
    expect(decideApply(input({ mode: null }))).toMatchObject({ action: "unavailable", message: expect.stringContaining("not been read") });
  });

  it("does nothing in a build that cannot verify updates, or outside the desktop app", () => {
    const placeholder = "This build has no update signing key yet.";
    expect(decideApply(input({ shell: { desktop: true, configured: false, reason: placeholder } }))).toEqual({ action: "unavailable", message: placeholder });
    expect(decideApply(input({ shell: { desktop: false, configured: false, reason: "Updates are made by the desktop app." } }))).toMatchObject({ action: "unavailable" });
    expect(decideApply(input({ shell: null }))).toMatchObject({ action: "unavailable", message: "This build cannot install updates." });
  });

  it("does nothing without a newer, downloaded version", () => {
    expect(decideApply(input({ offered: null }))).toEqual({ action: "unavailable", message: "No update is available." });
    for (const version of ["0.4.0-alpha.5", "0.4.0-alpha.4", "0.3.0", "garbage", ""]) {
      expect(decideApply(input({ offered: { version } })), version).toMatchObject({ action: "unavailable", message: expect.stringContaining("not newer") });
    }
    expect(decideApply(input({ downloaded: false }))).toMatchObject({ action: "unavailable", message: expect.stringContaining("not downloaded") });
  });

  it("defers for every kind of running work and says which", () => {
    const cases: [ReasonKind, string][] = [
      ["job", "Counter Lab: chip build (ASIC flow) is running (synthesis)"],
      ["pipeline", "RTL-to-GDS run for Counter Lab (routing)"],
      ["terminal", "Terminal 'bash' is open in C:/work"],
      ["native_tool", "klayout is open on top.gds"],
      ["toolchain_install", "A tool installation is running in the Linux runtime (Counter Lab)"],
      ["runtime_setup", "The Linux runtime setup is installing the chip tools"],
      ["unknown", "Could not tell whether pipelines is busy (RuntimeError: gone)"],
    ];
    expect(cases.map(([kind]) => kind).sort()).toEqual(Object.keys(REASON_LABEL).sort());     // none forgotten
    for (const [kind, summary] of cases) {
      for (const trigger of ["user", "automatic"] as const) {
        const decision = decideApply(input({ trigger, activity: busy(kind, summary) }));
        expect(decision.action, `${kind}/${trigger}`).toBe("defer");
        if (decision.action !== "defer") continue;
        expect(decision.reasons).toEqual([{ source: "service", kind, text: `${REASON_LABEL[kind]}: ${summary}` }]);
        expect(decision.message).toContain(summary);
        expect(decision.message).toContain("waits until nothing is running and everything is saved");
      }
    }
  });

  it("defers while anything is unsaved, even when the person asks", () => {
    for (const trigger of ["user", "automatic"] as const) {
      const decision = decideApply(input({ trigger, unsaved: { files: ["src/top.v"] } }));
      expect(decision).toMatchObject({ action: "defer", reasons: [{ source: "editor", kind: "unsaved", text: "Unsaved changes in src/top.v" }] });
    }
    expect(decideApply(input({ unsaved: { files: ["a.v", "b.v", "c.v"] } }))).toMatchObject({ reasons: [{ text: "Unsaved changes in a.v, b.v, c.v" }] });
    expect(decideApply(input({ unsaved: { files: ["a.v", "b.v", "c.v", "d.v", "e.v"] } }))).toMatchObject({ reasons: [{ text: "Unsaved changes in a.v, b.v, c.v and 2 more" }] });
  });

  it("treats an answer it could not get or read as busy, never as idle", () => {
    const unreadable = decideApply(input({ activity: null }));
    expect(unreadable).toMatchObject({ action: "defer", reasons: [{ source: "service", kind: "unreadable" }] });
    expect(unreadable.action === "defer" && unreadable.message).toContain("could not ask the background service");
    // idle:false with no list is still busy; the flag alone is what the daemon decided.
    expect(decideApply(input({ activity: { idle: false, reasons: [], checkedAt: null } }))).toMatchObject({
      action: "defer", reasons: [{ kind: "unknown", text: "The background service says it is busy." }],
    });
  });

  it("lists the service's reasons first, then the editor's, and counts the rest", () => {
    const activity: Activity = { idle: false, checkedAt: null, reasons: [
      { kind: "job", id: "j", summary: "Counter Lab: RTL simulation is running" },
      { kind: "terminal", id: "t", summary: "Terminal 'bash' is open in C:/work" },
    ] };
    const decision = decideApply(input({ activity, unsaved: { files: ["top.v"] } }));
    expect(decision.action).toBe("defer");
    if (decision.action !== "defer") return;
    expect(decision.reasons.map(reason => reason.source)).toEqual(["service", "service", "editor"]);
    expect(decision.message).toBe("Not now. Running job: Counter Lab: RTL simulation is running (and 2 more). The update waits until nothing is running and everything is saved.");
    expect(deferMessage([])).toBe("");
  });

  it("names one piece of work once, however many runs it has", () => {
    const reasons: Activity["reasons"] = [{ kind: "job", id: "sim-1", summary: "Several: simulation is running (run)" },
      { kind: "pipeline", id: "pl-1", summary: "RTL-to-GDS run for Several (simulation)", includes: ["sim-1", "tl-1"] },
      { kind: "job", id: "tl-1", summary: "The tests of Several are running", includes: ["sim-1"] }];
    const decide = (list: Activity["reasons"]) => decideApply(input({ activity: { idle: false, checkedAt: null, reasons: list } }));
    expect(decide(reasons)).toMatchObject({ action: "defer", reasons: [{ kind: "pipeline" }],
      message: "Not now. RTL-to-GDS run: RTL-to-GDS run for Several (simulation). The update waits until nothing is running and everything is saved." });
    expect(decide([reasons[0]!, reasons[2]!])).toMatchObject({ message: expect.stringMatching(/^Not now\. Running job: The tests of Several are running\. The update waits/) });
    // An answer in which everything is a part of something else still says that something runs.
    expect(decide(reasons.map((item, index) => ({ ...item, includes: [reasons[(index + 1) % 3]!.id] })))).toMatchObject({ action: "defer", reasons: [{}, {}, {}] });
  });

  it("is pure: the same input gives the same answer and nothing is changed", () => {
    const frozen = deepFreeze(input({ activity: busy("job", "x"), unsaved: { files: ["a.v"] } }));
    expect(decideApply(frozen)).toEqual(decideApply(frozen));
    expect(decideApply(deepFreeze(input()))).toEqual({ action: "apply", version: "0.4.1" });
  });
});

// ------------------------------------------------------------------------------------------------- timing

describe("when the next automatic check is due", () => {
  const now = Date.parse("2026-11-24T12:00:00Z");
  const last = (minutesAgo: number, outcome: LastCheck["outcome"] = "up_to_date"): LastCheck => ({
    at: new Date(now - minutesAgo * 60_000).toISOString(), outcome, trigger: "automatic", version: null, message: "",
  });

  it("is never when updates are off", () => {
    expect(nextCheckDelayMs({ mode: "off", lastCheck: null, now })).toBeNull();
    expect(nextCheckDelayMs({ mode: "off", lastCheck: last(10_000), now, afterCheck: true })).toBeNull();
  });
  it("waits a little at the first start so it never slows the window", () => {
    for (const mode of ["notify", "install_when_idle"] as UpdateMode[]) expect(nextCheckDelayMs({ mode, lastCheck: null, now })).toBe(STARTUP_DELAY_MS);
  });
  it("does not repeat a check made recently, and does not wait past the interval", () => {
    expect(nextCheckDelayMs({ mode: "notify", lastCheck: last(60), now })).toBe(CHECK_INTERVAL_MS - 60 * 60_000);
    expect(nextCheckDelayMs({ mode: "notify", lastCheck: last(7 * 60), now })).toBe(STARTUP_DELAY_MS);
    expect(nextCheckDelayMs({ mode: "notify", lastCheck: last(CHECK_INTERVAL_MS / 60_000 - 0.1), now })).toBe(STARTUP_DELAY_MS);
  });
  it("tries again sooner after a failure, and a full interval after a check", () => {
    expect(nextCheckDelayMs({ mode: "notify", lastCheck: last(1, "failed"), now })).toBe(RETRY_AFTER_FAILURE_MS - 60_000);
    expect(nextCheckDelayMs({ mode: "notify", lastCheck: last(0, "failed"), now, afterCheck: true })).toBe(RETRY_AFTER_FAILURE_MS);
    expect(nextCheckDelayMs({ mode: "notify", lastCheck: last(0), now, afterCheck: true })).toBe(CHECK_INTERVAL_MS);
  });
  it("does not count a record that says no request was made", () => {
    expect(nextCheckDelayMs({ mode: "notify", lastCheck: last(1, "skipped"), now })).toBe(STARTUP_DELAY_MS);
    expect(nextCheckDelayMs({ mode: "notify", lastCheck: { ...last(1), at: "not a time" }, now })).toBe(STARTUP_DELAY_MS);
  });
  it("words the date an update was published, and keeps what it cannot read", () => {
    expect(publishedOn("2026-11-24T08:00:00Z", "en-US")).toBe("November 24, 2026");
    expect(publishedOn("2026-11-24T23:30:00-05:00", "en-GB")).toBe("25 November 2026");      // the same instant, in UTC
    expect(publishedOn("yesterday", "en-US")).toBe("yesterday");
    expect(publishedOn(null)).toBe("");
    expect(publishedOn("")).toBe("");
  });
  it("words the age of the last check", () => {
    const at = (seconds: number) => new Date(now - seconds * 1000).toISOString();
    expect(ago(at(5), now)).toBe("just now");
    expect(ago(at(5 * 60), now)).toBe("5 min ago");
    expect(ago(at(3 * 3600), now)).toBe("3 h ago");
    expect(ago(at(3 * 86_400), now)).toBe("3 days ago");
    expect(ago("nonsense", now)).toBe("at an unknown time");
    expect(ago(new Date(now + 60_000).toISOString(), now)).toBe("just now");
  });
});

// ------------------------------------------------------------------------------------------------ controller

const BASE = Date.parse("2026-11-24T09:00:00Z");
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/** A clock and timers the test moves by hand; callbacks run in time order. */
class Timers {
  now = 0;
  private next = 1;
  private items: { id: number; at: number; run: () => void }[] = [];
  set = (run: () => void, ms: number): unknown => { const id = this.next++; this.items.push({ id, at: this.now + ms, run }); return id; };
  clear = (handle: unknown): void => { this.items = this.items.filter(item => item.id !== handle); };
  get pending(): number { return this.items.length; }
  async advance(ms: number): Promise<void> {
    const target = this.now + ms;
    for (;;) {
      const due = this.items.filter(item => item.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.items = this.items.filter(item => item !== due);
      this.now = due.at;
      due.run();
      await flush();
    }
    this.now = target;
    await flush();
  }
}

const AVAILABLE: CheckResult = {
  state: "available", version: "0.4.1", currentVersion: "0.4.0-alpha.5", date: "2026-11-24T08:00:00Z",
  notes: "Fixes the build log.", host: "downloads.example.org", downloaded: false,
};
const UP_TO_DATE: CheckResult = { state: "up_to_date", currentVersion: "0.4.0-alpha.5" };
const INSTALLING: InstallResult = { state: "installing", message: "The installer started." };

interface Options { mode?: UpdateMode; lastCheck?: LastCheck | null; support?: Partial<ShellSupport> }

function setup(options: Options = {}) {
  const log: string[] = [];
  const timers = new Timers();
  const unsaved = { sequence: [] as string[][], files: [] as string[] };
  const stored: StoredUpdates = {
    settings: { mode: options.mode ?? "notify", channel: "lts", automaticChecks: (options.mode ?? "notify") !== "off" },
    lastCheck: options.lastCheck ?? null, applying: null, problem: null, location: "C:/Users/me/AppData/Local/NanoMuck/updates.json",
  };
  const recorded: { outcome: string; trigger: string; version?: string | null; message?: string }[] = [];
  const hooks = { onRecordApplying: null as null | (() => Promise<void>) };
  const daemon = {
    stored, recorded, hooks, activity: IDLE as Activity | Error, pair: null as PairReport | null, failSave: false,
    getSettings: async () => { log.push("daemon.getSettings"); return structuredClone(stored); },
    saveSettings: async (patch: { mode?: UpdateMode }) => {
      log.push(`daemon.saveSettings:${patch.mode}`);
      if (daemon.failSave) throw new Error("disk full");
      if (patch.mode) { stored.settings = { ...stored.settings, mode: patch.mode, automaticChecks: patch.mode !== "off" }; }
      return structuredClone(stored);
    },
    getActivity: async () => { log.push("daemon.getActivity"); if (daemon.activity instanceof Error) throw daemon.activity; return daemon.activity; },
    getPair: async () => { log.push("daemon.getPair"); return daemon.pair; },
    recordCheck: async (record: { outcome: string; trigger: string; version?: string | null; message?: string }) => { log.push(`daemon.recordCheck:${record.outcome}`); recorded.push(record); },
    recordApplying: async (version: string) => { log.push(`daemon.recordApplying:${version}`); await hooks.onRecordApplying?.(); },
    clearApplying: async () => { log.push("daemon.clearApplying"); },
  };
  // What the test scripts: the shell's answers (the last one repeats) and its failures.
  const shellState = {
    supportInfo: { desktop: true, configured: true, reason: "", shellVersion: "0.4.0-alpha.5", daemonVersion: "0.4.0-alpha.5", pair: "same", ...options.support } as ShellSupport,
    checks: [] as (CheckResult | Error)[], installs: [] as (InstallResult | Error)[], downloadError: null as Error | null,
  };
  const scripted = <T>(queue: (T | Error)[], fallback: T): T => {
    const next = queue.length > 1 ? queue.shift()! : queue[0] ?? fallback;
    if (next instanceof Error) throw next;
    return next;
  };
  const shell: ShellUpdates = {
    support: async () => { log.push("shell.support"); return shellState.supportInfo; },
    check: async () => { log.push("shell.check"); return scripted(shellState.checks, UP_TO_DATE); },
    download: async (version, onProgress) => {
      log.push(`shell.download:${version}`);
      onProgress(1024, 4096);
      if (shellState.downloadError) throw shellState.downloadError;
    },
    install: async version => { log.push(`shell.install:${version}`); return scripted(shellState.installs, INSTALLING); },
  };
  const controller = new UpdateController({
    daemon: daemon as unknown as DaemonUpdates, shell, currentVersion: "0.4.0-alpha.5", appRevision: "abc1234",
    getUnsaved: () => { log.push("editor.unsaved"); return { files: unsaved.sequence.length ? unsaved.sequence.shift()! : [...unsaved.files] }; },
    now: () => BASE + timers.now, setTimer: timers.set, clearTimer: timers.clear,
  });
  const count = (prefix: string) => log.filter(line => line === prefix || line.startsWith(`${prefix}:`)).length;
  return { controller, log, timers, daemon, shell: shellState, unsaved, count, stored: () => stored, state: () => controller.getState() };
}

describe("UpdateController: the setting decides, and nothing applies while anything runs or is unsaved", () => {
  it("starts with notify and automatic checks on: it checks once after the start delay and again after the interval", async () => {
    const t = setup();
    await t.controller.start();
    expect(t.state()).toMatchObject({ loaded: true, settings: { mode: "notify", automaticChecks: true } });
    expect(t.timers.pending).toBe(1);
    await t.timers.advance(STARTUP_DELAY_MS - 1);
    expect(t.count("shell.check")).toBe(0);
    await t.timers.advance(1);
    expect(t.count("shell.check")).toBe(1);
    expect(t.state().lastCheck).toMatchObject({ outcome: "up_to_date", trigger: "automatic" });
    expect(t.daemon.recorded).toEqual([expect.objectContaining({ outcome: "up_to_date", trigger: "automatic" })]);
    await t.timers.advance(CHECK_INTERVAL_MS - 1);
    expect(t.count("shell.check")).toBe(1);
    await t.timers.advance(1);
    expect(t.count("shell.check")).toBe(2);
  });

  it("does not repeat a check that was made a little while ago", async () => {
    const lastCheck: LastCheck = { at: new Date(BASE - 60 * 60_000).toISOString(), outcome: "up_to_date", trigger: "automatic", version: null, message: "" };
    const t = setup({ lastCheck });
    await t.controller.start();
    await t.timers.advance(CHECK_INTERVAL_MS - 60 * 60_000 - 1);
    expect(t.count("shell.check")).toBe(0);
    await t.timers.advance(1);
    expect(t.count("shell.check")).toBe(1);
  });

  it("in notify mode finds an update and tells the person, but never downloads or installs without a click", async () => {
    const t = setup();
    t.shell.checks.push(AVAILABLE);
    await t.controller.start();
    await t.timers.advance(STARTUP_DELAY_MS);
    expect(t.state().offer).toMatchObject({ version: "0.4.1", notes: "Fixes the build log.", downloaded: false });
    expect(t.state().lastCheck).toMatchObject({ outcome: "available", version: "0.4.1" });
    await t.timers.advance(3 * CHECK_INTERVAL_MS);                              // days pass; the update is still only offered
    expect(t.count("shell.download")).toBe(0);
    expect(t.count("shell.install")).toBe(0);
    expect(t.count("daemon.recordApplying")).toBe(0);
    expect(t.count("daemon.getActivity")).toBe(0);                              // not even asked: nothing is being applied
  });

  describe("off performs no request at all", () => {
    it("makes no check, download or install, however it is asked, and schedules nothing", async () => {
      const t = setup({ mode: "off" });
      t.shell.checks.push(AVAILABLE);
      await t.controller.start();
      expect(t.timers.pending).toBe(0);
      await t.timers.advance(30 * 24 * 3600 * 1000);
      await t.controller.check("manual");
      await t.controller.check("automatic");
      await t.controller.download();
      await t.controller.installNow();
      expect(await t.controller.apply("user")).toMatchObject({ action: "unavailable" });
      expect(await t.controller.apply("automatic")).toMatchObject({ action: "unavailable" });
      // The only shell command is the local question what this build can do; no server is contacted.
      expect(t.log.filter(line => line.startsWith("shell."))).toEqual(["shell.support"]);
      expect(t.count("daemon.recordApplying")).toBe(0);
      expect(t.count("daemon.getActivity")).toBe(0);                            // nobody is asked what runs: the answer is already no
      expect(t.state().lastCheck).toMatchObject({ outcome: "skipped", message: "Updates are off: no request was made." });
    });

    it("stops everything when the person turns it off: a waiting check and a waiting install", async () => {
      const t = setup({ mode: "install_when_idle" });
      t.shell.checks.push(AVAILABLE);
      t.daemon.activity = busy("job", "Counter Lab: chip build (ASIC flow) is running");
      await t.controller.start();
      await t.timers.advance(STARTUP_DELAY_MS);                                 // found, downloaded, deferred
      expect(t.count("shell.download")).toBe(1);
      expect(t.state().deferral).not.toBeNull();
      expect(t.timers.pending).toBeGreaterThan(0);
      await t.controller.setMode("off");
      expect(t.timers.pending).toBe(0);
      expect(t.state().deferral).toBeNull();
      t.daemon.activity = IDLE;
      const before = t.log.length;
      await t.timers.advance(2 * CHECK_INTERVAL_MS);
      expect(t.log.slice(before).filter(line => line.startsWith("shell."))).toEqual([]);
      expect(t.count("shell.install")).toBe(0);
      expect(t.stored().settings.mode).toBe("off");
    });

    it("starts checking again when it is turned back on", async () => {
      const t = setup({ mode: "off" });
      await t.controller.start();
      expect(t.timers.pending).toBe(0);
      await t.controller.setMode("notify");
      expect(t.timers.pending).toBe(1);
      await t.timers.advance(STARTUP_DELAY_MS);
      expect(t.count("shell.check")).toBe(1);
    });
  });

  it("does not look for updates in a build that cannot verify them, and says why", async () => {
    const reason = "This build has no update signing key yet, so it cannot verify an update and does not look for one.";
    const t = setup({ support: { configured: false, reason } });
    await t.controller.start();
    expect(t.timers.pending).toBe(0);
    await t.controller.check("manual");
    expect(t.count("shell.check")).toBe(0);
    expect(t.state().lastCheck).toMatchObject({ outcome: "skipped", message: reason });
  });

  it("does not look for updates in a browser tab", async () => {
    const t = setup({ support: { desktop: false, configured: false, reason: "Updates are made by the desktop app." } });
    await t.controller.start();
    await t.controller.check("manual");
    await t.controller.installNow();
    expect(t.log.filter(line => line.startsWith("shell.") && line !== "shell.support")).toEqual([]);
  });

  it("'Check now' asks once, records the outcome as the person's own, and shows a newer version", async () => {
    const t = setup();
    t.shell.checks.push(AVAILABLE);
    await t.controller.start();
    await t.controller.check("manual");
    expect(t.count("shell.check")).toBe(1);
    expect(t.state().lastCheck).toMatchObject({ outcome: "available", trigger: "manual", version: "0.4.1" });
    expect(t.state().phase).toBe("idle");
  });

  it("ignores an offer that is not newer than this window, and says so", async () => {
    for (const version of ["0.4.0-alpha.5", "0.4.0-alpha.4", "0.3.9"]) {
      const t = setup();
      t.shell.checks.push({ ...AVAILABLE, version });
      await t.controller.start();
      await t.controller.check("manual");
      expect(t.state().offer, version).toBeNull();
      expect(t.state().lastCheck).toMatchObject({ outcome: "failed", message: expect.stringContaining("is not newer") });
    }
  });

  it("records a failed check and tries again sooner", async () => {
    const t = setup();
    t.shell.checks.push(new Error("The update server did not answer."));
    await t.controller.start();
    await t.timers.advance(STARTUP_DELAY_MS);
    expect(t.state()).toMatchObject({ phase: "idle", error: "The update server did not answer." });
    expect(t.state().lastCheck).toMatchObject({ outcome: "failed" });
    await t.timers.advance(RETRY_AFTER_FAILURE_MS - 1);
    expect(t.count("shell.check")).toBe(1);
    await t.timers.advance(1);
    expect(t.count("shell.check")).toBe(2);
  });

  describe("install when idle", () => {
    it("downloads, waits for idle, then records the update and asks the shell, in that order", async () => {
      const t = setup({ mode: "install_when_idle" });
      t.shell.checks.push(AVAILABLE);
      t.daemon.activity = busy("job", "Counter Lab: chip build (ASIC flow) is running (synthesis)");
      await t.controller.start();
      await t.timers.advance(STARTUP_DELAY_MS);
      expect(t.count("shell.download")).toBe(1);
      expect(t.count("shell.install")).toBe(0);
      expect(t.state()).toMatchObject({ phase: "ready", offer: { downloaded: true } });
      expect(t.state().deferral?.reasons[0]).toMatchObject({ source: "service", kind: "job" });
      expect(t.state().deferral?.message).toContain("Counter Lab: chip build");
      await t.timers.advance(IDLE_POLL_MS * 3);                                 // still busy: still waiting
      expect(t.count("shell.install")).toBe(0);
      t.daemon.activity = IDLE;
      t.log.length = 0;
      await t.timers.advance(IDLE_POLL_MS);
      expect(t.log).toEqual(["daemon.getActivity", "editor.unsaved", "daemon.recordApplying:0.4.1", "editor.unsaved", "shell.install:0.4.1"]);
      expect(t.state().phase).toBe("installing");
      await t.timers.advance(IDLE_POLL_MS * 4);
      expect(t.count("shell.install")).toBe(1);                                 // the shell was asked once, not again
    });

    it("waits for unsaved work to be saved", async () => {
      const t = setup({ mode: "install_when_idle" });
      t.shell.checks.push(AVAILABLE);
      t.unsaved.files = ["src/top.v"];
      await t.controller.start();
      await t.timers.advance(STARTUP_DELAY_MS);
      expect(t.count("shell.install")).toBe(0);
      expect(t.state().deferral?.reasons).toEqual([{ source: "editor", kind: "unsaved", text: "Unsaved changes in src/top.v" }]);
      t.unsaved.files = [];
      await t.timers.advance(IDLE_POLL_MS);
      expect(t.count("shell.install")).toBe(1);
    });

    it("applies at once when nothing runs and nothing is unsaved", async () => {
      const t = setup({ mode: "install_when_idle" });
      t.shell.checks.push(AVAILABLE);
      await t.controller.start();
      await t.timers.advance(STARTUP_DELAY_MS);
      expect(t.log.filter(line => line.startsWith("shell.install"))).toEqual(["shell.install:0.4.1"]);
    });

    it("switching to it while an update waits starts the watch", async () => {
      const t = setup();
      t.shell.checks.push(AVAILABLE);
      await t.controller.start();
      await t.controller.check("manual");
      expect(t.count("shell.install")).toBe(0);
      await t.controller.setMode("install_when_idle");
      await flush();
      expect(t.count("shell.download")).toBe(1);
      expect(t.count("shell.install")).toBe(1);
    });
  });

  describe("the person chooses Install now", () => {
    it("downloads and applies it when nothing is running, even in notify mode", async () => {
      const t = setup();
      t.shell.checks.push(AVAILABLE);
      await t.controller.start();
      await t.controller.check("manual");
      await t.controller.installNow();
      expect(t.log.filter(line => line.startsWith("shell.d") || line.startsWith("shell.i"))).toEqual(["shell.download:0.4.1", "shell.install:0.4.1"]);
      expect(t.state().notice).toContain("installer");
    });

    it("waits when work is running, says why, and does not install until asked again", async () => {
      const t = setup();
      t.shell.checks.push(AVAILABLE);
      t.daemon.activity = busy("pipeline", "RTL-to-GDS run for Counter Lab (routing)");
      await t.controller.start();
      await t.controller.check("manual");
      await t.controller.installNow();
      expect(t.count("shell.install")).toBe(0);
      expect(t.state()).toMatchObject({ phase: "ready" });
      expect(t.state().deferral?.message).toContain("RTL-to-GDS run for Counter Lab (routing)");
      t.daemon.activity = IDLE;
      await t.timers.advance(10 * IDLE_POLL_MS);                               // notify mode: no watch
      expect(t.count("shell.install")).toBe(0);
      await t.controller.installNow();
      expect(t.count("shell.install")).toBe(1);
    });

    it("keeps a failed download visible and installs nothing", async () => {
      const t = setup();
      t.shell.checks.push(AVAILABLE);
      t.shell.downloadError = new Error("The update was not installed: its signature did not verify");
      await t.controller.start();
      await t.controller.check("manual");
      await t.controller.installNow();
      expect(t.state()).toMatchObject({ phase: "idle", error: expect.stringContaining("signature did not verify") });
      expect(t.state().offer?.downloaded).toBe(false);
      expect(t.count("shell.install")).toBe(0);
    });
  });

  describe("races: work starts between the check and the apply", () => {
    async function ready(mode: UpdateMode = "notify") {
      const t = setup({ mode });
      t.shell.checks.push(AVAILABLE);
      await t.controller.start();
      await t.controller.check("manual");
      if (mode === "notify") await t.controller.download();
      expect(t.state().phase).toBe("ready");
      return t;
    }

    it("the shell asks the service once more and refuses: the update waits, the marker is cleared", async () => {
      const t = await ready();
      t.shell.installs.push({ state: "refused", why: "busy", message: "Work is running, so the update was not installed.", activity: busy("job", "Counter Lab: RTL simulation is running") });
      t.log.length = 0;
      await t.controller.installNow();
      expect(t.log).toEqual(["daemon.getActivity", "editor.unsaved", "daemon.recordApplying:0.4.1", "editor.unsaved", "shell.install:0.4.1", "daemon.clearApplying"]);
      expect(t.state()).toMatchObject({ phase: "ready", offer: { downloaded: true } });
      expect(t.state().deferral?.reasons).toEqual([{ source: "service", kind: "job", text: "Running job: Counter Lab: RTL simulation is running" }]);
    });

    it("the shell cannot tell and refuses: that is a wait, never an install", async () => {
      const t = await ready();
      t.shell.installs.push({ state: "refused", why: "unknown", message: "The background service did not answer. NanoMuck cannot tell whether anything is running, so it will not update.", activity: null });
      await t.controller.installNow();
      expect(t.state().phase).toBe("ready");
      expect(t.state().deferral?.message).toContain("cannot tell whether anything is running");
    });

    it("something unsaved appears after the service was asked: the shell is never called", async () => {
      const t = await ready();
      t.unsaved.sequence = [[], ["src/new.v"]];                                // first read: clean; the re-read before the shell: dirty
      t.log.length = 0;
      await t.controller.installNow();
      expect(t.count("shell.install")).toBe(0);
      expect(t.log).toContain("daemon.clearApplying");
      expect(t.state().deferral?.reasons).toEqual([{ source: "editor", kind: "unsaved", text: "Unsaved changes in src/new.v" }]);
      expect(t.state().phase).toBe("ready");
    });

    it("the person turns updates off while the update is being recorded: the shell is never called", async () => {
      const t = await ready();
      t.daemon.hooks.onRecordApplying = () => t.controller.setMode("off");
      const decision = await t.controller.apply("user");
      expect(decision).toMatchObject({ action: "unavailable", message: expect.stringContaining("turned off") });
      expect(t.count("shell.install")).toBe(0);
      expect(t.count("daemon.clearApplying")).toBe(1);
    });

    it("the service cannot be asked: the update waits", async () => {
      const t = await ready();
      t.daemon.activity = new Error("connection refused");
      const decision = await t.controller.apply("user");
      expect(decision).toMatchObject({ action: "defer", reasons: [{ kind: "unreadable" }] });
      expect(t.count("shell.install")).toBe(0);
      expect(t.count("daemon.recordApplying")).toBe(0);
    });

    it("the installer fails to start: the verified download is kept and the error is shown", async () => {
      const t = await ready();
      t.shell.installs.push(new Error("The installer could not be started, so nothing changed (access denied)"));
      await t.controller.installNow();
      expect(t.state()).toMatchObject({ phase: "ready", error: expect.stringContaining("nothing changed"), offer: { downloaded: true } });
      expect(t.count("daemon.clearApplying")).toBe(1);
    });

    it("two attempts at once never start two installs", async () => {
      const t = await ready();
      const [first, second] = await Promise.all([t.controller.apply("user"), t.controller.apply("user")]);
      expect(first.action).toBe("apply");
      expect(second).toEqual({ action: "unavailable", message: "An update step is already running." });
      expect(t.count("shell.install")).toBe(1);
    });

    it("an update answered 'missing' by the shell is offered again from the start", async () => {
      const t = await ready();
      t.shell.installs.push({ state: "missing", message: "That update is not downloaded. Download it again." });
      await t.controller.installNow();
      expect(t.state()).toMatchObject({ phase: "idle", notice: "That update is not downloaded. Download it again.", offer: { downloaded: false } });
    });
  });

  describe("the person's choice", () => {
    it("is saved by the service and shown; a failed save keeps the old choice and says so", async () => {
      const t = setup();
      await t.controller.start();
      await t.controller.setMode("install_when_idle");
      expect(t.state().settings?.mode).toBe("install_when_idle");
      expect(t.stored().settings.mode).toBe("install_when_idle");
      t.daemon.failSave = true;
      await t.controller.setMode("off");
      expect(t.state().settings?.mode).toBe("install_when_idle");
      expect(t.state().settingsError).toBe("Your choice could not be saved: disk full");
      expect(t.timers.pending).toBeGreaterThan(0);                              // it was not turned off
    });

    it("is shown at once but acted on only once the service has kept it", async () => {
      const t = setup();
      await t.controller.start();
      let finish: (stored: StoredUpdates) => void = () => undefined;
      t.daemon.saveSettings = () => new Promise<StoredUpdates>(resolve => { finish = resolve; });
      const saving = t.controller.setMode("off");
      expect(t.state().pendingMode).toBe("off");                              // what the screen shows
      expect(t.state().settings?.mode).toBe("notify");                        // what every rule reads
      expect(t.timers.pending).toBe(1);                                       // nothing was cancelled yet
      finish({ ...t.stored(), settings: { mode: "off", channel: "lts", automaticChecks: false } });
      await saving;
      expect(t.state()).toMatchObject({ pendingMode: null, settings: { mode: "off" } });
      expect(t.timers.pending).toBe(0);
    });

    it("turning updates off counts at once; a choice that allows more waits until it is kept", async () => {
      const off = setup();
      off.shell.checks.push(AVAILABLE);
      await off.controller.start();
      let finishOff: (stored: StoredUpdates) => void = () => undefined;
      off.daemon.saveSettings = () => new Promise<StoredUpdates>(resolve => { finishOff = resolve; });
      const savingOff = off.controller.setMode("off");
      await off.controller.check("manual");                                   // while the save is still out
      await off.controller.apply("user");
      expect(off.log.filter(line => line.startsWith("shell.") && line !== "shell.support")).toEqual([]);
      finishOff({ ...off.stored(), settings: { mode: "off", channel: "lts", automaticChecks: false } });
      await savingOff;

      const on = setup();
      on.shell.checks.push(AVAILABLE);
      await on.controller.start();
      await on.controller.check("manual");                                    // an update is offered; notify never downloads it
      let finishOn: (stored: StoredUpdates) => void = () => undefined;
      on.daemon.saveSettings = () => new Promise<StoredUpdates>(resolve => { finishOn = resolve; });
      const savingOn = on.controller.setMode("install_when_idle");
      await flush();
      expect(on.count("shell.download")).toBe(0);                             // not acted on: the saved choice is still notify
      finishOn({ ...on.stored(), settings: { mode: "install_when_idle", channel: "lts", automaticChecks: true } });
      await savingOn;
      await flush();
      expect(on.count("shell.download")).toBe(1);                             // now it is
    });

    it("goes back to the saved choice on the screen when it could not be saved", async () => {
      const t = setup({ mode: "install_when_idle" });
      await t.controller.start();
      t.daemon.failSave = true;
      await t.controller.setMode("off");
      expect(t.state()).toMatchObject({ pendingMode: null, settings: { mode: "install_when_idle" } });
    });

    it("reads a pair answer at the start and shows 'restart to finish the update'", async () => {
      const t = setup();
      t.daemon.pair = pair("restart");
      await t.controller.start();
      expect(pairNotice(t.state().pair, t.state().support?.pair ?? null)).toMatchObject({ title: "Restart to finish the update" });
      await t.controller.refreshPair();
      expect(t.count("daemon.getPair")).toBe(2);
    });

    it("tells subscribers about each change, and a stopped controller holds no timer", async () => {
      const t = setup();
      let notified = 0;
      const unsubscribe = t.controller.subscribe(() => { notified += 1; });
      expect(t.state()).toBe(INITIAL_STATE);
      await t.controller.start();
      expect(notified).toBeGreaterThan(0);
      const settled = t.state();
      expect(t.controller.getState()).toBe(settled);                            // the same object until something changes
      t.controller.stop();
      expect(t.timers.pending).toBe(0);
      unsubscribe();
      const seen = notified;
      await t.controller.load();
      expect(notified).toBe(seen);
    });

    it("keeps the settings error when the service cannot be read, and does not schedule", async () => {
      const t = setup();
      t.daemon.getSettings = async () => { throw new Error("connection refused"); };
      await t.controller.start();
      expect(t.state()).toMatchObject({ loaded: true, settings: null, settingsError: "Your update settings could not be read: connection refused" });
      expect(t.timers.pending).toBe(0);
      expect(t.count("shell.check")).toBe(0);
    });
  });
});
