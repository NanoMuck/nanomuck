import { describe, expect, it } from "vitest";
import {
  canRunHere, chosenBytes, consentText, defaultInclude, describeRedactions, folderProblem, formatBytes, formatWhen,
  guidedTarget, includeList, normalizePreview, normalizeRepairPlan, normalizeRepairRun, normalizeSaved, planTone,
  runnableIds, saveSummary, savedSentence, shortDigest,
} from "./diagnostics";

// The first three answers are what daemon/nanomuckd/repair.py and diagnostics.py produced for the
// fakes of tests/daemon/test_repair.py and test_diagnostics.py (the restart scenario, the reboot
// scenario and a bundle of a PC whose user, machine, address and token were planted), shortened.

const RESTART_PLAN = {
  generatedAt: "2026-11-24T03:14:09.536562Z", overall: "blocked", summary: "1 fix proposed, 1 can be run from here.",
  items: [{
    id: "restart-wsl", order: 40, title: "Restart the Linux environment",
    problem: "None of the tools answered. The Linux environment may be stuck: when one program is killed for lack of memory, WSL can keep failing every session until the environment restarts.",
    evidence: [{ label: "Tool check", value: "no tool answered" }, { label: "Setup scripts installed", value: "yes" }, { label: "Environment", value: "NanoMuck" }],
    command: ["wsl.exe", "--terminate", "NanoMuck"],
    steps: [
      "Stop the Linux environment 'NanoMuck' (wsl.exe --terminate NanoMuck). Only this one: other WSL distributions and WSL itself keep running.",
      "Do not start it: it starts by itself the next time a tool runs. Repair then asks it one question and reports whether it answers.",
    ],
    action: { kind: "run", label: "Restart the environment", target: null },
    executable: true, whyNotExecutable: null, needsElevation: false, elevationNote: "", needsRestart: "wsl",
    restartNote: "The Linux environment stops and starts again by itself.", canLoseData: false,
    dataSafety: "Your projects, your recorded runs and the environment itself are not touched; it is only stopped and starts again.",
    interrupts: "Everything running inside the Linux environment stops: terminals and tool windows (KLayout, Magic, Xschem) you have open close, and unsaved work in them is lost. Save it first. Builds must have finished.",
    blockedBy: [],
  }],
  busy: [], unchecked: [], log: [], logProblem: null,
  never: ["delete or move your projects, your recorded runs or any of your files", "send anything anywhere"],
};

const REBOOT_PLAN = {
  generatedAt: "2026-11-24T03:14:09.618915Z", overall: "blocked", summary: "1 fix proposed, 1 needs you to act.",
  items: [{
    id: "resume-setup", order: 60, title: "Restart Windows, then resume setup",
    problem: "Windows has to restart to finish enabling WSL. Nothing that already finished is repeated afterwards.",
    evidence: [{ label: "Setup record", value: "reboot required" }, { label: "Install location", value: "D:\\NanoMuck" }],
    command: null, steps: ["Open Runtime Setup, review the plan it shows, then choose Resume setup."],
    action: { kind: "open_runtime_setup", label: "Open Runtime Setup and choose Resume setup", target: null },
    executable: false,
    whyNotExecutable: "Setup can need administrator approval, a restart and a long download, so you start it in Runtime Setup, never from here.",
    needsElevation: true, elevationNote: "Windows asks for administrator approval to install WSL.", needsRestart: "windows",
    restartNote: "Restart Windows first, then reopen NanoMuck.", canLoseData: false,
    dataSafety: "Setup never deletes projects, recorded runs or your other WSL distributions; it repeats only what did not finish.",
    interrupts: null, blockedBy: [],
  }],
  busy: [], unchecked: [], log: [], logProblem: null, never: [],
};

const RUN = {
  ok: true,
  results: [{
    actionId: "restart-wsl", title: "Restart the Linux environment", outcome: "done",
    message: "Stopped 'NanoMuck'. It started again by itself and answers. Check again to see whether the problem is gone.",
    details: ["wsl.exe --terminate NanoMuck: ok (The operation completed successfully.)", "The environment answered after about 0 s"],
    startedAt: "2026-11-24T03:14:09.626989Z", finishedAt: "2026-11-24T03:14:09.627360Z", logged: true,
  }],
  log: [{
    id: "f37708f43e7c", actionId: "restart-wsl", title: "Restart the Linux environment", startedAt: "2026-11-24T03:14:09.626989Z",
    finishedAt: "2026-11-24T03:14:09.627360Z", outcome: "done", message: "Stopped 'NanoMuck'.",
    command: ["wsl.exe", "--terminate", "NanoMuck"], details: ["The environment answered after about 0 s"],
  }],
};

const PREVIEW = {
  previewId: "9e784105ad9a4d7ebdacdfde8e0135b7", generatedAt: "2026-11-24T10:00:00Z", expiresInSeconds: 900,
  entries: [
    { id: "versions", name: "versions.json", title: "Versions", source: "The app, the service, the runtime and the build", kind: "facts", available: true, reason: null, included: true,
      bytes: 422, lines: 24, sha256: "3c23db9f9c6ba096138fd00c592369bde7a1a80b4e979f6e8102b9b364cc06bf", preview: "{\n  \"app\": {", previewTruncated: false, redactions: {} },
    { id: "setup-log", name: "setup-log.txt", title: "Runtime Setup log", source: "The last lines Runtime Setup wrote", kind: "log", available: true, reason: null, included: true,
      bytes: 119, lines: 4, sha256: "fe90b120d395575638a4216973ffe7c6db3e59bb460c4d5825b937c418331ee7",
      preview: "Downloading for <user> to <wsl-location>\nAuthorization: <secret>\nmail <email> from <ip>\n~\\AppData\\Local\\x on <machine>\n", previewTruncated: false,
      redactions: { email: 1, home: 1, ip: 1, "machine-name": 1, secret: 1, "user-name": 1, "wsl-location": 1 } },
    { id: "daemon-log", name: "daemon-log.txt", title: "Service log (tail)", source: "The end of the service's log file", kind: "log", available: false,
      reason: "There is no service log file. The desktop app's service writes one; a service started from a command line writes to its console.", included: false, bytes: 0, lines: 0, sha256: null, preview: "", previewTruncated: false, redactions: {} },
  ],
  totalBytes: 541,
  alwaysIncluded: [{ name: "README.txt", title: "What this bundle is and how to check it", bytes: 1227 }, { name: "manifest.json", title: "Every file with its size and SHA-256", bytes: null }],
  redaction: { notice: "Redaction works by pattern and is not a guarantee: read the preview before you save.", rules: [{ id: "user-path", label: "User names in paths", example: "C:\\Users\\ada\\Documents  ->  C:\\Users\\<user>\\Documents" }] },
  never: ["your project source files, testbenches or constraints", "waveforms, layouts (GDS) or any other output of a run"],
  network: "Nothing is sent anywhere. This bundle is written to a folder you choose; sharing it is up to you.",
};

const SAVED = {
  path: "C:\\Users\\<user>\\Documents\\nanomuck-diagnostics-20261124T100000Z.zip", fileName: "nanomuck-diagnostics-20261124T100000Z.zip", bytes: 3295,
  sha256: "9e92781455eafc6f34dcd2c4d316336ed2d33e57c019aae8fe6c490cc4c41edc", manifestSha256: "7122ab00a4229f1e4d7665dcf929256c6b9beaff7cdc63323e9a177d2940ece6",
  createdAt: "2026-11-24T10:00:00Z",
  entries: [{ name: "nanomuck-diagnostics/README.txt", bytes: 1227, sha256: "1a0a" }, { name: "nanomuck-diagnostics/versions.json", bytes: 422, sha256: "3c23" }],
  skipped: [], fromPreview: true,
  nextStep: "Attach this file to your bug report. To see what is inside first, open the zip: manifest.json lists every file with its SHA-256.",
};

describe("the repair plan", () => {
  it("reads what the daemon answered, a fix that runs from here", () => {
    const plan = normalizeRepairPlan(RESTART_PLAN);
    expect(plan.items).toHaveLength(1);
    const [item] = plan.items;
    expect(item).toMatchObject({
      id: "restart-wsl", order: 40, executable: true, command: ["wsl.exe", "--terminate", "NanoMuck"], needsElevation: false,
      needsRestart: "wsl", canLoseData: false, blockedBy: [], whyNotExecutable: null,
    });
    expect(item.action).toEqual({ kind: "run", label: "Restart the environment", target: null });
    expect(item.evidence.map(row => row.label)).toEqual(["Tool check", "Setup scripts installed", "Environment"]);
    expect(canRunHere(item)).toBe(true);
    expect(runnableIds(plan)).toEqual(["restart-wsl"]);
    expect(planTone(plan)).toBe("attention");
  });

  it("puts everything the person agrees to in one place: steps, what stops, the restart", () => {
    const [item] = normalizeRepairPlan(RESTART_PLAN).items;
    const lines = consentText(item);
    expect(lines.slice(0, 2)).toEqual(item.steps);
    expect(lines.some(line => line.startsWith("Everything running inside the Linux environment stops"))).toBe(true);
    expect(lines).toContain("The Linux environment stops and starts again by itself.");
  });

  it("reads a fix the person starts in Runtime Setup, with what it needs, as one that never runs from here", () => {
    const plan = normalizeRepairPlan(REBOOT_PLAN);
    const [item] = plan.items;
    expect(item).toMatchObject({ executable: false, needsElevation: true, needsRestart: "windows", command: null });
    expect(guidedTarget(item)).toBe("runtime-setup");
    expect(canRunHere(item)).toBe(false);
    expect(runnableIds(plan)).toEqual([]);
    expect(consentText(item)).toContain("Windows asks for administrator approval to install WSL.");
  });

  it("is orderly: items sorted by their order, ones without an id dropped, extra fields ignored", () => {
    const plan = normalizeRepairPlan({
      items: [{ id: "b", order: 70, title: "B" }, { order: 1, title: "no id" }, { id: "a", order: 10, title: "A", unknown: 1 }, "junk", null],
    });
    expect(plan.items.map(item => item.id)).toEqual(["a", "b"]);
    expect(plan.summary).toBe("");
    expect(plan.overall).toBe("unknown");
  });

  it("never claims more than the daemon said", () => {
    const [item] = normalizeRepairPlan({
      items: [{
        id: "x", order: 1, title: "X", executable: true, action: { kind: "manual", label: "Do it" }, canLoseData: undefined,
        command: ["a", 1], blockedBy: ["a build is running"],
      }],
    }).items;
    expect(item.canLoseData).toBe(true);                       // a missing answer is not "loses nothing"
    expect(item.executable).toBe(false);                       // "executable" without a run action is not executable
    expect(item.command).toBeNull();                           // an argument list with a non-string in it is not a command
    const [odd] = normalizeRepairPlan({ items: [{ id: "y", order: 2, title: "Y", executable: true, action: { kind: "format-the-disk", label: "Go" } }] }).items;
    expect(odd.action.kind).toBe("manual");                    // an action this window does not know is a step for the person
    expect(odd.executable).toBe(false);
    const [waiting] = normalizeRepairPlan({ items: [{ id: "z", order: 3, title: "Z", executable: true, action: { kind: "run", label: "Run" }, blockedBy: ["a build is running"] }] }).items;
    expect(waiting.executable).toBe(true);
    expect(canRunHere(waiting)).toBe(false);                   // something is running: not offered now
    expect(runnableIds({ ...normalizeRepairPlan({}), items: [waiting] })).toEqual([]);
  });

  it("tones an empty plan by what was checked", () => {
    expect(planTone(normalizeRepairPlan({ overall: "ready", items: [] }))).toBe("ok");
    expect(planTone(normalizeRepairPlan({ overall: "ready", items: [], unchecked: ["Tools: not checked"] }))).toBe("idle");
    expect(planTone(normalizeRepairPlan({ overall: "attention", items: [] }))).toBe("idle");
  });

  it("refuses an answer that is not a plan", () => {
    expect(() => normalizeRepairPlan(null)).toThrow("not a repair plan");
    expect(() => normalizeRepairPlan("<html>")).toThrow("not a repair plan");
  });

  it("keeps the repair log, newest first as sent, and a damaged log's problem", () => {
    const plan = normalizeRepairPlan({ ...RESTART_PLAN, log: RUN.log, logProblem: "The repair log is damaged; a copy is kept." });
    expect(plan.log).toHaveLength(1);
    expect(plan.log[0]).toMatchObject({ actionId: "restart-wsl", outcome: "done", command: ["wsl.exe", "--terminate", "NanoMuck"] });
    expect(plan.logProblem).toBe("The repair log is damaged; a copy is kept.");
  });
});

describe("a repair result", () => {
  it("is ok only when the daemon says so and every fix ended well", () => {
    expect(normalizeRepairRun(RUN).ok).toBe(true);
    expect(normalizeRepairRun({ ...RUN, ok: true, results: [...RUN.results, { ...RUN.results[0], actionId: "b", outcome: "failed" }] }).ok).toBe(false);
    expect(normalizeRepairRun({ ...RUN, results: [{ ...RUN.results[0], outcome: "unchanged" }] }).ok).toBe(true);
    expect(normalizeRepairRun({ ...RUN, ok: false }).ok).toBe(false);
    expect(normalizeRepairRun({ ok: true, results: [], log: [] }).ok).toBe(false);
  });

  it("reads an outcome it does not know as a failure and a missing logged flag as logged", () => {
    const result = normalizeRepairRun({ ok: true, results: [{ actionId: "a", outcome: "magic" }, { actionId: "b", outcome: "done", logged: false }] });
    expect(result.results.map(row => row.outcome)).toEqual(["failed", "done"]);
    expect(result.results.map(row => row.logged)).toEqual([true, false]);
    expect(result.ok).toBe(false);
  });

  it("refuses an answer that is not a result", () => {
    expect(() => normalizeRepairRun(undefined)).toThrow("not a repair result");
  });
});

describe("the bundle preview", () => {
  it("reads every entry with its size, redacted text and what was replaced", () => {
    const preview = normalizePreview(PREVIEW);
    expect(preview.entries.map(entry => entry.id)).toEqual(["versions", "setup-log", "daemon-log"]);
    const log = preview.entries[1];
    expect(log).toMatchObject({ name: "setup-log.txt", kind: "log", available: true, bytes: 119, lines: 4 });
    expect(log.preview).toContain("<email>");
    expect(describeRedactions(log.redactions)).toBe("1 e-mail address, 1 home folder, 1 IP address, 1 computer name, 1 secret, 1 user name, 1 Linux disk folder");
    expect(preview.entries[2]).toMatchObject({ available: false, bytes: 0, sha256: null, preview: "" });
    expect(preview.entries[2].reason).toContain("console");
    expect(preview.totalBytes).toBe(541);
    expect(preview.alwaysIncluded.map(file => file.name)).toEqual(["README.txt", "manifest.json"]);
    expect(preview.alwaysIncluded[1].bytes).toBeNull();
    expect(preview.redactionRules[0].id).toBe("user-path");
    expect(preview.network).toMatch(/^Nothing is sent anywhere/);
    expect(preview.never[0]).toContain("source files");
  });

  it("ticks what has something to save and offers only that to the request", () => {
    const preview = normalizePreview(PREVIEW);
    expect(defaultInclude(preview)).toEqual(["versions", "setup-log"]);
    expect(includeList(preview, ["setup-log", "daemon-log", "not-an-entry"])).toEqual(["setup-log"]);
    expect(includeList(preview, [])).toEqual([]);
    expect(chosenBytes(preview, ["versions", "setup-log", "daemon-log"])).toBe(541);
    expect(chosenBytes(preview, ["versions"])).toBe(422);
  });

  it("says what is about to be saved, in plain words", () => {
    const preview = normalizePreview(PREVIEW);
    expect(saveSummary(preview, ["versions", "setup-log"])).toBe("2 items, about 541 B before compression, plus a README and a manifest.");
    expect(saveSummary(preview, ["versions"])).toBe("1 item, about 422 B before compression, plus a README and a manifest.");
    expect(saveSummary(preview, [])).toBe("Nothing is ticked, so there is nothing to save.");
  });

  it("does not trust a size or digest of an entry that has nothing to save", () => {
    const preview = normalizePreview({ ...PREVIEW, entries: [{ ...PREVIEW.entries[2], bytes: 99999, sha256: "abc", preview: "text", available: false }] });
    expect(preview.entries[0]).toMatchObject({ bytes: 0, sha256: null, preview: "" });
    expect(preview.totalBytes).toBe(0);
  });

  it("refuses an answer that is not a preview", () => {
    expect(() => normalizePreview([])).not.toThrow();           // an array is an object, with nothing in it
    expect(normalizePreview([]).entries).toEqual([]);
    expect(() => normalizePreview(null)).toThrow("not a bundle preview");
  });
});

describe("a saved bundle", () => {
  it("reads where it is, what is in it and what to do next", () => {
    const saved = normalizeSaved(SAVED);
    expect(saved).toMatchObject({ fileName: "nanomuck-diagnostics-20261124T100000Z.zip", bytes: 3295, fromPreview: true, skipped: [] });
    expect(saved.entries.map(entry => entry.name)).toEqual(["nanomuck-diagnostics/README.txt", "nanomuck-diagnostics/versions.json"]);
    expect(saved.nextStep).toContain("Attach this file to your bug report");
    expect(savedSentence(saved)).toBe("Saved nanomuck-diagnostics-20261124T100000Z.zip (3.2 KB).");
  });

  it("always gives a next step, and refuses an answer that is not a result", () => {
    expect(normalizeSaved({ path: "x" }).nextStep).toBe("Attach this file to your bug report.");
    expect(() => normalizeSaved(3)).toThrow("not a saved bundle");
  });
});

describe("wording", () => {
  it("counts replacements by rule, in plain words, and says when nothing needed replacing", () => {
    expect(describeRedactions({ email: 2, secret: 1, "user-name": 1 })).toBe("2 e-mail addresses, 1 secret, 1 user name");
    expect(describeRedactions({ email: 0 })).toBe("nothing needed replacing");
    expect(describeRedactions({})).toBe("nothing needed replacing");
    expect(describeRedactions({ "new-rule": 3 })).toBe("3 new-rule items");
  });

  it("formats sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(20 * 1024)).toBe("20 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(-1)).toBe("unknown size");
    expect(formatBytes(Number.NaN)).toBe("unknown size");
  });

  it("formats a time in the viewer's locale and leaves anything else as it was", () => {
    expect(formatWhen("2026-11-24T10:00:00Z")).toMatch(/^24 Nov \d{2}:\d{2}$/);
    expect(formatWhen("not a date")).toBe("not a date");
  });

  it("shortens a digest for display only", () => {
    expect(shortDigest("9f2c0b7a4d1e8c3b5a6d")).toBe("9f2c0b7a4d1e");
    expect(shortDigest("abc")).toBe("abc");
  });
});

describe("the folder", () => {
  it.each([
    ["", "Choose a folder to save the bundle in."],
    ["   ", "Choose a folder to save the bundle in."],
    ["Documents", "Type the whole folder path, starting with a drive letter such as C:\\."],
    ["..\\x", "Type the whole folder path, starting with a drive letter such as C:\\."],
    ["C:\\Users\\Ada\\Documents", null],
    ["D:/Reports", null],
    ["\\\\server\\share\\reports", null],
    ["/home/ada/reports", null],
    ["C:\\x\0y", "That path is not a folder."],
  ])("%j", (folder, problem) => {
    expect(folderProblem(folder)).toBe(problem);
  });
});
