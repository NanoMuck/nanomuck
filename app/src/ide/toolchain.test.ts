import { describe, expect, it } from "vitest";
import realRuntime from "./fixtures/toolchains-real-runtime.json";
import custom from "./fixtures/toolchain-environment-custom.json";
import unpinnedRun from "./fixtures/toolchain-environment-unpinned.json";
import invalid from "./fixtures/toolchain-lock-invalid.json";
import matches from "./fixtures/toolchain-lock-matches.json";
import mismatch from "./fixtures/toolchain-lock-mismatch.json";
import unavailable from "./fixtures/toolchain-lock-unavailable.json";
import unpinned from "./fixtures/toolchain-lock-unpinned.json";
import {
  LOCK_FILE, bundleLabel, channelLabel, closestBundle, comparisonLabel, confirmationFor, describeEnvironment,
  describeInstalled, describeLockState, differenceRows, environmentRows, evidenceClaim, isToolchainRefusal,
  normalizeEnvironment, normalizeLockStatus, normalizeToolchains, pinOffer, primaryChoice, refusalHeadline, requestFor,
  showVersion, statusLabel, strongestEvidence, toolLabel,
  type LockStatus, type ManifestSummary, type ToolchainsReport,
} from "./toolchain";

// The fixtures are what the daemon sent (a fake runtime answering with what the managed runtime
// printed; toolchains-real-runtime.json is the answer of this developer machine's own runtime).
function status(raw: unknown): LockStatus {
  const read = normalizeLockStatus(raw);
  if (!read) throw new Error("fixture is not a lock status");
  return read;
}
function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function report(raw: unknown = realRuntime): ToolchainsReport {
  const read = normalizeToolchains(raw);
  if (!read) throw new Error("fixture is not a toolchain report");
  return read;
}

describe("reading the lock state the service sends", () => {
  it("reads every state of a pin", () => {
    expect(status(unpinned).state).toBe("unpinned");
    expect(status(matches).state).toBe("pinned-matches");
    expect(status(mismatch).state).toBe("pinned-mismatch");
    expect(status(unavailable).state).toBe("pinned-unavailable");
    expect(status(invalid).state).toBe("invalid");
  });

  it("shows both sides of a comparison as short exact strings", () => {
    const read = status(mismatch);
    const byId = new Map(read.comparison.map(item => [`${item.kind}:${item.id}`, item] as const));
    expect(byId.get("tool:yosys")).toMatchObject({
      result: "differs", pinned: "0.62 (revision 7326bb7d6641)", installed: "0.61 (revision 111111111111)",
    });
    // OpenROAD prints only a commit: the version is the revision, said once and shortened
    expect(byId.get("tool:openroad")).toMatchObject({ pinned: "dcf36133a369", installed: "111111111111" });
    expect(byId.get("tool:librelane")).toMatchObject({ result: "match", checked: "version+revision" });
    expect(byId.get("tool:klayout")).toMatchObject({ result: "match", checked: "version", pinned: "0.30.7" });
    expect(byId.get("pdk:sky130A")).toMatchObject({
      result: "match", pinned: "open_pdks 8afc8346a57f", installed: "open_pdks 8afc8346a57f",
    });
    expect(byId.get("runtime:base")).toMatchObject({ pinned: "Ubuntu-24.04", installed: "Ubuntu-24.04" });
    expect(byId.get("runtime:generation")).toMatchObject({ pinned: "1", installed: "1" });
    expect(read.lockPresent).toBe(true);
    expect(read.pinnedAt).toBe("2026-11-23T12:00:00Z");
    expect(read.createdBy).toEqual({ app: null, daemon: "0.0-test" });
    expect(read.bundle).toMatchObject({ id: "lts-test", channel: "lts", status: "candidate", known: true, hasEvidence: true });
  });

  it("says what is missing rather than what is not installed by name alone", () => {
    const missing = status(unavailable).comparison.filter(item => item.result === "missing");
    expect(missing.map(item => item.id).sort()).toEqual(["magic", "sky130A"]);
    expect(missing.find(item => item.id === "magic")).toMatchObject({ pinned: "8.3.623", installed: "not installed" });
    expect(missing.find(item => item.id === "sky130A")).toMatchObject({ pinned: "open_pdks 8afc8346a57f", installed: "not installed" });
  });

  it("keeps the digest of the lock it looked at and no lock for a project without one", () => {
    expect(status(unpinned)).toMatchObject({ lockSha256: null, lockPresent: false, pinnedAt: null, bundle: null });
    expect(status(unpinned).defaultBundle?.id).toBe("lts-test");
    expect(status(matches).lockSha256).toMatch(/^[0-9a-f]{64}$/);
    // an unreadable lock has a digest (so a replacement can be checked) but no content
    expect(status(invalid)).toMatchObject({ lockPresent: false });
    expect(status(invalid).lockSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("turns what it does not recognise into unknown and refuses to guess", () => {
    expect(normalizeLockStatus(null)).toBeNull();
    expect(normalizeLockStatus("pinned")).toBeNull();
    expect(normalizeLockStatus([])).toBeNull();
    const odd = status({ ...clone(matches), state: "pinned-and-fine" });
    expect(odd.state).toBe("unknown");
    expect(describeLockState(odd)).toMatchObject({ runs: "unknown", tone: "attention", chip: "Not checked" });
    const sparse = status({ state: "unpinned" });
    expect(sparse).toMatchObject({ comparison: [], options: [], problems: [], bundle: null, lockFile: LOCK_FILE });
  });

  it("drops an option it cannot run and never sends a path the daemon did not name for the lock", () => {
    const tampered = clone(unpinned) as Record<string, unknown>;
    const options = tampered.options as Record<string, unknown>[];
    options.push({ id: "reformat-disk", label: "Reformat", available: true, request: null });
    (options[0].request as { path: string }).path = "/api/v1/runtime/wsl/reset";
    const read = status(tampered);
    expect(read.options.map(item => item.id)).toEqual(["pin"]);
    expect(read.options[0]).toMatchObject({ available: false, request: null });
    expect(read.options[0].reason).toBe("This window cannot run that action.");
    expect(pinOffer(read)).toBeNull();
    expect(requestFor(read.options[0])).toBeNull();
  });
});

describe("describing the state of a pin", () => {
  it("a project without a lock runs, and is offered the pin", () => {
    const read = status(unpinned);
    const description = describeLockState(read);
    expect(description).toMatchObject({ tone: "info", chip: "Not pinned", runs: "starts" });
    expect(description.headline).toBe("This project is not pinned to a toolchain.");
    expect(description.detail).toContain("bundle lts-test");
    expect(description.detail).toContain("Pin it to lts-test");
    expect(description.differences).toEqual([]);
    expect(pinOffer(read)).toMatchObject({ kind: "pin", bundleId: "lts-test", available: true });
  });

  it("an unpinned project on a toolchain that is no known bundle says so and has nothing to pin to", () => {
    const raw = clone(unpinned) as Record<string, unknown>;
    raw.default = null;
    raw.options = [{ id: "pin", label: "Pin this project to a bundle", available: false, request: null,
      reason: "The installed toolchain matches no known bundle exactly, so there is no bundle to pin to." }];
    const read = status(raw);
    const description = describeLockState(read);
    expect(description).toMatchObject({ tone: "attention", runs: "starts" });
    expect(description.headline).toContain("not a known bundle");
    expect(pinOffer(read)).toBeNull();
    expect(read.options[0].reason).toContain("no bundle to pin to");
  });

  it("without a runtime nothing is claimed about a run", () => {
    const raw = clone(unpinned) as Record<string, unknown>;
    raw.installed = { available: false, reason: "Managed WSL2 distribution 'NanoMuck' is not installed.", cached: false };
    const description = describeLockState(status(raw));
    expect(description.runs).toBe("unknown");
    expect(description.detail).toContain("No Linux runtime is available here");
    expect(description.detail).toContain("not installed");
  });

  it("a matching pin names the bundle, what was compared and what was checked by version only", () => {
    const description = describeLockState(status(matches));
    expect(description).toMatchObject({ chip: "Pinned: lts-test", runs: "starts", differences: [] });
    expect(description.headline).toBe("Pinned to lts-test (LTS, candidate). The installed toolchain matches.");
    expect(description.detail).toContain("LibreLane, Yosys, OpenROAD, KLayout, Magic and Netgen");
    expect(description.detail).toContain("the PDK sky130A");
    // a candidate is not a promoted bundle, so the tone is a plain "info", never a green "ok"
    expect(description.tone).toBe("info");
    expect(description.notes).toContain("Bundle lts-test is a candidate that no maintainer has promoted yet.");
    expect(description.notes).toContain("KLayout, Magic and Netgen print no revision, so they were checked by version only.");
  });

  it("a promoted, known, unedited bundle is the only green state", () => {
    const raw = clone(matches) as { bundle: Record<string, unknown>; problems: unknown[] };
    raw.bundle.status = "released";
    raw.problems = [];
    expect(describeLockState(status(raw)).tone).toBe("ok");
    raw.bundle.manifestChanged = true;
    expect(describeLockState(status(raw)).tone).toBe("info");
    raw.bundle.manifestChanged = false;
    raw.bundle.known = false;
    expect(describeLockState(status(raw)).tone).toBe("info");
    raw.bundle.known = true;
    raw.bundle.status = "withdrawn";
    expect(describeLockState(status(raw)).tone).toBe("attention");
  });

  it("a mismatch refuses, and lists the exact versions on both sides", () => {
    const description = describeLockState(status(mismatch));
    expect(description).toMatchObject({ tone: "blocked", chip: "Toolchain differs", runs: "refused" });
    expect(description.headline).toBe("Pinned to lts-test, but the installed toolchain differs.");
    expect(description.detail).toContain("2 things differ");
    expect(description.differences.map(row => [row.label, row.pinned, row.installed, row.result])).toEqual([
      ["Yosys", "0.62 (revision 7326bb7d6641)", "0.61 (revision 111111111111)", "differs"],
      ["OpenROAD", "dcf36133a369", "111111111111", "differs"],
    ]);
    expect(differenceRows(status(mismatch), true)).toHaveLength(9);  // six tools, the PDK and two runtime values
  });

  it("an unavailable pin names the missing versions", () => {
    const description = describeLockState(status(unavailable));
    expect(description).toMatchObject({ tone: "blocked", chip: "Pinned toolchain missing", runs: "refused" });
    expect(description.detail).toContain("2 pinned items are not installed");
    expect(description.differences.map(row => [row.label, row.pinned, row.installed])).toEqual([
      ["Magic", "8.3.623", "not installed"], ["PDK sky130A", "open_pdks 8afc8346a57f", "not installed"],
    ]);
  });

  it("an unreadable lock is never edited by the app, and says why", () => {
    const description = describeLockState(status(invalid));
    expect(description).toMatchObject({ tone: "blocked", chip: "Lock unreadable", runs: "refused" });
    expect(description.headline).toBe("nanomuck.lock.json cannot be used.");
    expect(description.detail).toContain("not valid JSON");
    expect(description.detail).toContain("never edits a lock it cannot read");
  });

  it("labels the rows of the versions table", () => {
    expect(comparisonLabel({ kind: "tool", id: "openroad" })).toBe("OpenROAD");
    expect(comparisonLabel({ kind: "tool", id: "xyz" })).toBe("xyz");
    expect(comparisonLabel({ kind: "pdk", id: "sky130A" })).toBe("PDK sky130A");
    expect(comparisonLabel({ kind: "runtime", id: "base" })).toBe("Base system");
    expect(toolLabel("klayout")).toBe("KLayout");
  });
});

describe("recovery options", () => {
  it("a mismatch with no known bundle to move to offers only a deliberate custom run", () => {
    const read = status(mismatch);
    expect(read.options.map(item => [item.kind, item.available])).toEqual([
      ["install", false], ["migrate", false], ["custom-run", true]]);
    expect(read.options[0].reason).toContain("cannot install or switch toolchain bundles yet");
    expect(read.options[0].reason).not.toMatch(/checklist|TC-\d/);
    expect(read.options[1].reason).toContain("matches no known bundle");
    expect(primaryChoice(read.options)).toBeNull();  // a custom run is never the suggested way out
    const custom = read.options[2];
    expect(requestFor(custom)).toEqual({ method: "POST", path: "/api/v1/projects/lock/custom-run",
      body: { descriptorPath: "C:/chips/counter/counter.sbproj" } });
    expect(confirmationFor(custom, read)).toMatchObject({ title: "Run once as a custom combination?", confirmLabel: "Run once, unverified" });
    expect(confirmationFor(custom, read)?.body).toContain("cannot be reproduced from a lock");
    expect(requestFor(read.options[0])).toBeNull();
    expect(requestFor(read.options[1])).toBeNull();
  });

  it("an unreadable lock can be replaced, only by saying so", () => {
    const read = status(invalid);
    const migrate = read.options.find(item => item.kind === "migrate");
    expect(migrate).toMatchObject({ available: true, bundleId: "lts-test" });
    expect(requestFor(migrate!)?.body).toEqual({
      descriptorPath: "C:/chips/counter/counter.sbproj", bundleId: "lts-test", replaceInvalid: true });
    expect(read.options.find(item => item.kind === "restore-lock")).toMatchObject({ available: false });
    expect(primaryChoice(read.options)?.kind).toBe("migrate");
    expect(confirmationFor(migrate!, read)?.title).toBe("Move this project to lts-test?");
    expect(confirmationFor(migrate!, read)?.body).toContain("Rewrites nanomuck.lock.json only");
  });

  it("pinning is confirmed with what it writes", () => {
    const read = status(unpinned);
    const offer = pinOffer(read)!;
    expect(primaryChoice(read.options)).toBe(offer);
    expect(requestFor(offer)).toEqual({ method: "POST", path: "/api/v1/projects/lock",
      body: { descriptorPath: "C:/chips/counter/counter.sbproj", bundleId: "lts-test" } });
    const confirm = confirmationFor(offer, read)!;
    expect(confirm.title).toBe("Pin this project to lts-test?");
    expect(confirm.body).toContain("Writes nanomuck.lock.json into the project. A chip build then refuses other tool versions.");
    expect(confirm.confirmLabel).toBe("Pin project");
  });

  it("setting up the runtime is the way out when there is none, and needs no confirmation", () => {
    const raw = clone(unavailable) as Record<string, unknown>;
    raw.installed = { available: false, reason: "not installed", cached: false };
    raw.options = [{ id: "setup-runtime", label: "Set up the managed runtime", available: true, request: null,
      action: "open-runtime-setup", effect: "Opens Runtime Setup." }];
    const read = status(raw);
    expect(read.options[0]).toMatchObject({ kind: "open-runtime-setup", available: true, request: null });
    expect(primaryChoice(read.options)?.kind).toBe("open-runtime-setup");
    expect(confirmationFor(read.options[0], read)).toBeNull();
    expect(requestFor(read.options[0])).toBeNull();
  });

  it("recognises the refusal a run is given and takes its first line for a toast", () => {
    const message = status(mismatch).message;
    expect(isToolchainRefusal(message)).toBe(true);
    expect(message).toContain("Yosys: pinned 0.62, installed 0.61");
    expect(message).toContain("(3) Run once as a custom combination");
    expect(refusalHeadline(message)).toBe(
      "This project is pinned to toolchain bundle lts-test (nanomuck.lock.json), but the installed toolchain differs, so the run was not started.");
    expect(isToolchainRefusal(status(invalid).message)).toBe(true);
    expect(isToolchainRefusal("The PDK sky130A is not installed.")).toBe(false);
    expect(isToolchainRefusal("")).toBe(false);
  });
});

describe("the installed toolchain and the bundles", () => {
  it("this machine's real runtime is exactly the candidate bundle, with source evidence only", () => {
    const read = report();
    expect(read.matchedBundleId).toBe("lts-2026.1-candidate");
    expect(read.invalid).toEqual([]);
    expect(read.installed).toMatchObject({ available: true, platform: "wsl2", base: "Ubuntu-24.04", generation: 1 });
    expect(read.installed.tools.find(item => item.id === "librelane")).toMatchObject({
      version: "3.0.14", via: "checkout", dirty: false, reportedRevision: "f24e0ea5db2260719e9a0c7d51d07db74a87fa23" });
    expect(read.installed.pdks).toEqual([{ name: "sky130A", commits: ["8afc8346a57fe1ab7934ba5a6056ea8b43078e71"] }]);
    const [manifest] = read.manifests;
    expect(manifest).toMatchObject({ id: "lts-2026.1-candidate", channel: "lts", status: "candidate", platforms: ["windows-x64"] });
    expect(manifest.tools.map(item => item.id)).toEqual(["verilator", "librelane", "yosys", "openroad", "klayout", "magic", "netgen"]);
    expect(manifest.tools.every(item => item.verified && !item.external)).toBe(true);
    expect(strongestEvidence(manifest)).toBe("S");
    expect(read.matches[0]).toMatchObject({ bundleId: "lts-2026.1-candidate", exact: true, matched: 11, total: 11, differences: [] });
    const description = describeInstalled(read);
    expect(description).toMatchObject({ tone: "info", closest: null });  // a candidate: not promoted
    expect(description.headline).toBe("The installed toolchain is bundle lts-2026.1-candidate (LTS, candidate).");
    expect(description.detail).toContain("Strongest evidence: Source tests (class S)");
    expect(description.detail).toContain("not been tested on a clean machine or by an independent tester");
  });

  it("an exact match is only believed when the manifest and the match report both say so", () => {
    const raw = clone(realRuntime) as Record<string, unknown>;
    raw.matches = [];
    expect(report(raw).matchedBundleId).toBeNull();
    const second = clone(realRuntime) as Record<string, unknown>;
    second.manifests = [];
    expect(report(second).matchedBundleId).toBeNull();
    const none = clone(realRuntime) as Record<string, unknown>;
    none.match = { bundleId: null, exact: false };
    expect(report(none).matchedBundleId).toBeNull();
    expect(normalizeToolchains(undefined)).toBeNull();
  });

  it("a toolchain that is no known bundle names the closest one and its differences", () => {
    const raw = clone(realRuntime) as { matches: Record<string, unknown>[]; match: unknown };
    raw.match = { bundleId: null, exact: false };
    raw.matches[0] = { bundleId: "lts-2026.1-candidate", exact: false, matched: 10, total: 11, differences: [{
      kind: "tool", id: "klayout", result: "differs", checked: null, message: "KLayout: pinned 0.30.7, installed 0.31.0.",
      pinned: { version: "0.30.7" }, installed: { version: "0.31.0" } }] };
    const read = report(raw);
    expect(read.matchedBundleId).toBeNull();
    expect(closestBundle(read)).toMatchObject({ bundleId: "lts-2026.1-candidate", matched: 10 });
    const description = describeInstalled(read);
    expect(description.tone).toBe("attention");
    expect(description.headline).toBe("The installed toolchain is not a known bundle.");
    expect(description.detail).toContain("Closest is lts-2026.1-candidate (10 of 11 checks equal)");
    expect(description.detail).toContain("KLayout: pinned 0.30.7, installed 0.31.0.");
    expect(description.detail).toContain("each run records the versions it used");
  });

  it("without a runtime the installed tools are not read and not guessed", () => {
    const raw = clone(realRuntime) as Record<string, unknown>;
    raw.installed = { available: false, reason: "Managed WSL2 distribution 'NanoMuck' is not installed.", tools: {}, pdks: {} };
    raw.match = { bundleId: null, exact: false };
    const description = describeInstalled(report(raw));
    expect(description.tone).toBe("attention");
    expect(description.headline).toBe("The installed tools cannot be read.");
    expect(description.detail).toContain("not installed");
  });

  it("claims no more than the evidence proves", () => {
    const base = { evidence: [] as ManifestSummary["evidence"] };
    expect(evidenceClaim(base)).toContain("nothing is claimed");
    const entry = (evidenceClass: "S" | "H" | "C" | "I") => ({
      id: evidenceClass, kind: "verification-run", evidenceClass, description: "", path: null, url: null, sha256: "" });
    expect(evidenceClaim({ evidence: [entry("S")] })).toContain("not been tested on a clean machine");
    expect(evidenceClaim({ evidence: [entry("H"), entry("S")] })).toContain("Hosted CI (class H)");
    expect(evidenceClaim({ evidence: [entry("C"), entry("S")] })).toContain("not been tested by an independent tester");
    expect(evidenceClaim({ evidence: [entry("S"), entry("I")] })).toBe(
      "Strongest evidence: Independent tester (class I). An independent tester on their own machine.");
  });

  it("names a bundle with its channel and how far it was promoted", () => {
    expect(bundleLabel({ id: "lts-2026.1", channel: "lts", status: "released" })).toBe("lts-2026.1 (LTS, released)");
    expect(bundleLabel({ id: "x", channel: "custom", status: null })).toBe("x (Custom, unknown status)");
    expect(channelLabel("preview")).toBe("Preview");
    expect(channelLabel(null)).toBe("Unknown channel");
    expect(statusLabel("withdrawn")).toBe("Withdrawn");
    expect(showVersion("dcf36133a369abc8f3c5e5738cd4d82e4903c0e0")).toBe("dcf36133a369");
    expect(showVersion("3.0.14")).toBe("3.0.14");
    expect(showVersion(null)).toBe("unknown");
  });
});

describe("what a run recorded", () => {
  it("a custom run is labelled custom and unverified, with what differed", () => {
    const environment = normalizeEnvironment(custom)!;
    expect(environment).toMatchObject({ state: "custom", source: "custom", verified: false, pinned: true });
    expect(environment.custom?.overrides).toBe("pinned-mismatch");
    expect(environment.custom?.differences).toHaveLength(2);
    const description = describeEnvironment(environment);
    expect(description).toMatchObject({ tone: "attention", chip: "Custom (unverified)", verified: false });
    expect(description.detail).toContain("Yosys: pinned 0.62, installed 0.61");
    expect(environmentRows(environment).map(row => [row.label, row.installed, row.pinned, row.result])).toEqual([
      ["LibreLane", "3.0.14", "3.0.14", "Matches"], ["Yosys", "0.61", "0.62", "Differs"],
      ["OpenROAD", "111111111111", "dcf36133a369", "Differs"], ["KLayout", "0.30.7", "0.30.7", "Matches"],
      ["Magic", "8.3.623", "8.3.623", "Matches"], ["Netgen", "1.5.316", "1.5.316", "Matches"],
      ["PDK sky130A", "open_pdks 8afc8346a57f", "open_pdks 8afc8346a57f", "Matches"],
    ]);
  });

  it("an unpinned run says the toolchain was not pinned, and which bundle it happened to be", () => {
    const environment = normalizeEnvironment(unpinnedRun)!;
    expect(environment).toMatchObject({ state: "unpinned", source: "default", pinned: false, path: null });
    expect(environment.summary).toBe("unpinned: default bundle lts-test");
    const description = describeEnvironment(environment);
    expect(description).toMatchObject({ tone: "info", chip: "Not pinned" });
    expect(description.headline).toBe("Not pinned: ran with the installed toolchain, which is bundle lts-test.");
    expect(description.detail).toContain("a different toolchain would have been used without any warning");
  });

  it("a process with its own LibreLane is never shown as the installed bundle", () => {
    const own = { librelane: "3.1.0rc1", commit: "ad205bb27222391ad14740d71046f26e6fab5535", pdk: "ihp-sg13cmos5l", pdkRevision: "e73adb4045731ddec21634146d536380057f6a26" };
    const run = describeEnvironment(normalizeEnvironment({ ...clone(unpinnedRun) as object, ownToolchain: own })!);
    expect(run).toMatchObject({ tone: "info", chip: "Own toolchain", verified: false, headline: "Ran with the process's own LibreLane 3.1.0rc1, not the installed bundle." });
    expect(run.detail).toBe("NanoMuck pins it by commit (ad205bb27222) together with ihp-sg13cmos5l (e73adb404573).");
    expect(environmentRows(normalizeEnvironment({ ...clone(unpinnedRun) as object, ownToolchain: own })!).map(row => [row.label, row.result])).toEqual([
      ["LibreLane", "Pinned by NanoMuck"], ["PDK ihp-sg13cmos5l", "Pinned by NanoMuck"],
    ]);
    const before = describeLockState(status({ ...clone(unpinned) as object, ownToolchain: own }));
    expect(before).toMatchObject({ tone: "info", chip: "Own toolchain", runs: "starts", headline: "ihp-sg13cmos5l builds with its own LibreLane 3.1.0rc1." });
    // half an answer is no answer
    expect(normalizeEnvironment({ ...clone(unpinnedRun) as object, ownToolchain: { librelane: "3.1.0rc1" } })!.ownToolchain).toBeNull();
    expect(status(unpinned).ownToolchain).toBeNull();
  });

  it("a pinned run is verified only when the daemon says so and nothing else makes it custom", () => {
    const raw = clone(custom) as Record<string, unknown>;
    raw.state = "pinned-matches";
    raw.source = "lock";
    raw.custom = null;
    raw.verified = true;
    // verified is "equals a known, unedited bundle with evidence": a candidate is still not promoted
    const verified = describeEnvironment(normalizeEnvironment(raw)!);
    expect(verified).toMatchObject({ tone: "info", verified: true, chip: "Pinned: lts-test" });
    expect(verified.detail).toContain("The bundle is candidate: no maintainer has promoted it.");
    (raw.bundle as Record<string, unknown>).status = "released";
    const promoted = describeEnvironment(normalizeEnvironment(raw)!);
    expect(promoted).toMatchObject({ tone: "ok", verified: true });
    expect(promoted.detail).not.toContain("promoted");
    raw.verified = false;
    const unproven = describeEnvironment(normalizeEnvironment(raw)!);
    expect(unproven).toMatchObject({ tone: "info", verified: false, chip: "Pinned: lts-test (not verified)" });
    // a custom record can never be turned into a verified one, whatever it claims
    const lying = normalizeEnvironment({ ...clone(custom) as object, verified: true })!;
    expect(lying.verified).toBe(false);
    expect(describeEnvironment(lying).verified).toBe(false);
  });

  it("a run that predates locks, or whose record is unreadable, is unknown and not the current toolchain", () => {
    const unrecorded = normalizeEnvironment({
      state: "unrecorded", summary: "No toolchain environment was recorded for this run (it predates toolchain locks).",
      verified: false, path: null, sha256: null })!;
    expect(describeEnvironment(unrecorded)).toMatchObject({ chip: "Not recorded", verified: false, tone: "info" });
    expect(describeEnvironment(unrecorded).detail).toContain("not assumed to be the current toolchain");
    const unreadable = normalizeEnvironment({ state: "unreadable", summary: "The recorded toolchain environment could not be read." })!;
    expect(describeEnvironment(unreadable)).toMatchObject({ chip: "Unreadable", tone: "attention", verified: false });
    expect(normalizeEnvironment(null)).toBeNull();
    expect(describeEnvironment(normalizeEnvironment({ state: "from-the-future", summary: "?" })!).chip).toBe("Unknown");
  });
});
