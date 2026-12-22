import { describe, expect, it } from "vitest";
import actionRestore from "./fixtures/toolchain-action-restore.json";
import channels from "./fixtures/toolchain-channels.json";
import busy from "./fixtures/toolchain-channels-busy.json";
import installing from "./fixtures/toolchain-channels-installing.json";
import interrupted from "./fixtures/toolchain-channels-interrupted.json";
import readOnly from "./fixtures/toolchain-channels-readonly.json";
import installJob from "./fixtures/toolchain-install-job.json";
import refusalBusy from "./fixtures/toolchain-refusal-busy.json";
import refusalNotAvailable from "./fixtures/toolchain-refusal-not-available.json";
import mismatch from "./fixtures/toolchain-lock-mismatch.json";
import verdictCustom from "./fixtures/toolchain-verdict-custom.json";
import verdictRefused from "./fixtures/toolchain-verdict-refused.json";
import verdictVerified from "./fixtures/toolchain-verdict-verified.json";
import {
  INSTALL_PATH, activateChoice, confirmationFor, describeActive, describeBackend, describeChannelBundle,
  describeCompatibility, describeInstall, describeTrust, describeVerdict, formatBytes, installChoice,
  normalizeChange, normalizeChannels, normalizeInstallJob, normalizeLockStatus, normalizeVerdict, readRefusal,
  requestFor, requestForChoice, restoreChoice,
  type BundleChoice, type ChannelBundle, type ChannelsReport,
} from "./toolchain";

// The fixtures are what the daemon's own engine answered (tests/daemon/test_toolchain_staging.py drives the
// same lab): two bundles installed with B active and A kept, an unsigned LTS bundle, an incompatible one,
// a signed Preview bundle, two unsigned bundles that can only be installed as unverified Custom bundles.
function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function report(raw: unknown = channels): ChannelsReport {
  const read = normalizeChannels(raw);
  if (!read) throw new Error("fixture is not a channel report");
  return read;
}
function bundle(read: ChannelsReport, id: string): ChannelBundle {
  const found = read.groups.flatMap(group => group.bundles).find(item => item.id === id);
  if (!found) throw new Error(`${id} is not in the report`);
  return found;
}
/** The raw entry of a bundle in a fixture, to edit a copy of. */
function rawEntry(raw: Record<string, unknown>, id: string): Record<string, unknown> {
  const groups = raw.channels as { bundles: Record<string, unknown>[] }[];
  const found = groups.flatMap(group => group.bundles).find(item => item.id === id);
  if (!found) throw new Error(`${id} is not in the raw report`);
  return found;
}

describe("reading the channel report", () => {
  it("lists LTS, Preview and Custom with the bundle each recommends", () => {
    const read = report();
    expect(read.groups.map(group => group.id)).toEqual(["lts", "preview", "custom"]);
    expect(read.groups.map(group => group.recommended)).toEqual(["lts-b", "preview-b", null]);
    expect(read.groups[0].bundles.map(item => item.id)).toEqual(["lts-b", "lts-future", "lts-unsigned", "lts-a"]);
    expect(read.groups[1].bundles.map(item => item.id)).toEqual(["preview-unsigned", "preview-b"]);
    expect(read.groups[2].bundles.map(item => item.id)).toEqual(["custom-c"]);
    expect(read.groups[0]).toMatchObject({ label: "LTS", meaning: expect.stringContaining("Only critical fixes") });
  });

  it("says which bundle is active, previous and last known good, and which one new projects pin", () => {
    const read = report();
    expect(read).toMatchObject({ active: "lts-b", previous: "lts-a", lastKnownGood: "lts-a", newProjectDefault: "lts-b", switching: false });
    expect(read.installed.map(item => [item.bundleId, item.active, item.retained, item.source])).toEqual([
      ["lts-a", false, true, "backend"], ["lts-b", true, false, "backend"]]);
    expect(bundle(read, "lts-a")).toMatchObject({ installed: true, retained: true, active: false, previous: true, lastKnownGood: true });
    expect(bundle(read, "lts-b")).toMatchObject({ installed: true, active: true });
    expect(describeChannelBundle(bundle(read, "lts-a")).tags).toEqual(["Installed, kept", "Previous", "Last known good"]);
    expect(describeChannelBundle(bundle(read, "lts-b")).tags).toEqual(["Active"]);
  });

  it("keeps the invalid manifests, the trusted keys and the adapters of custom versions", () => {
    const read = report();
    expect(read.invalid).toHaveLength(1);
    expect(read.invalid[0].file).toBe("broken.json");
    expect(read.trust.keys.map(key => [key.id, key.status])).toEqual([["release-test", "active"]]);
    expect(read.trust.keys[0].fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(read.customAdapters.klayout).toEqual(["own-executable", "apt-version"]);
    expect(read.customAdapters.openroad).toEqual(["own-executable"]);
    expect(read.host).toMatchObject({ platform: "windows-x64", app: "0.4.0-alpha.5" });
  });

  it("returns nothing for what is not a channel report", () => {
    expect(normalizeChannels(null)).toBeNull();
    expect(normalizeChannels("channels")).toBeNull();
    expect(normalizeChannels({ manifests: [] })).toBeNull();
    expect(normalizeChannels({ channels: [] })?.groups).toEqual([]);
  });

  it("drops a group and a bundle it does not recognise instead of guessing", () => {
    const raw = clone(channels) as Record<string, unknown>;
    (raw.channels as unknown[]).push({ id: "nightly", label: "Nightly", bundles: [{ id: "x" }] });
    (raw.channels as { bundles: unknown[] }[])[0].bundles.push({ title: "no id" }, "nonsense");
    const read = report(raw);
    expect(read.groups.map(group => group.id)).toEqual(["lts", "preview", "custom"]);
    expect(read.groups[0].bundles).toHaveLength(4);
  });
});

describe("tested means signed and linked to evidence, whatever the service says", () => {
  it("shows a tested bundle with the strongest evidence class and what that does not prove", () => {
    const read = report();
    const a = bundle(read, "lts-a");
    expect(a).toMatchObject({ tested: true, trust: "tested", evidenceClasses: ["S"], signature: { state: "valid", keyId: "release-test" } });
    const trust = describeTrust(a);
    expect(trust).toMatchObject({ tone: "info", chip: "Tested (class S)" });  // the chip names the class: it is not a clean-machine result
    expect(trust.headline).toContain("Signed by key release-test");
    expect(trust.detail).toContain("Source tests (class S)");
    expect(trust.detail).toContain("has not been tested on a clean machine");
  });

  it("never shows a bare claim: no valid signature, or no evidence, is not tested", () => {
    const unsigned = clone(channels) as Record<string, unknown>;
    Object.assign(rawEntry(unsigned, "lts-unsigned"), { tested: true, trust: "tested" });
    expect(bundle(report(unsigned), "lts-unsigned")).toMatchObject({ tested: false, trust: "unknown" });
    const bare = clone(channels) as Record<string, unknown>;
    Object.assign(rawEntry(bare, "lts-a"), { evidenceClasses: [] });
    expect(bundle(report(bare), "lts-a")).toMatchObject({ tested: false, trust: "signed" });
    expect(describeTrust(bundle(report(bare), "lts-a"))).toMatchObject({ chip: "Signed, no evidence", tone: "attention" });
    const custom = clone(channels) as Record<string, unknown>;
    Object.assign(rawEntry(custom, "lts-a"), { unverified: true });
    expect(bundle(report(custom), "lts-a")).toMatchObject({ tested: false, trust: "unverified" });
  });

  it("recommends only a tested bundle that can be used here", () => {
    const raw = clone(channels) as Record<string, unknown>;
    (raw.channels as { recommended: string }[])[0].recommended = "lts-unsigned";
    (raw.channels as { recommended: string }[])[1].recommended = "preview-unsigned";
    expect(report(raw).groups.map(group => group.recommended)).toEqual([null, null, null]);
    const future = clone(channels) as Record<string, unknown>;
    (future.channels as { recommended: string }[])[0].recommended = "lts-future";
    expect(report(future).groups[0].recommended).toBeNull();  // tested, but incompatible with this machine
  });

  it("says what each trust state means in words", () => {
    const read = report();
    expect(describeTrust(bundle(read, "lts-unsigned"))).toMatchObject({ chip: "Unsigned", tone: "attention" });
    expect(describeTrust(bundle(read, "lts-unsigned")).detail).toBe("An unsigned bundle is never accepted into the LTS channel.");
    expect(describeTrust(bundle(read, "preview-unsigned")).detail).toContain("only be installed as an unverified Custom bundle");
    const invalid = clone(channels) as Record<string, unknown>;
    Object.assign(rawEntry(invalid, "lts-unsigned"), {
      trust: "invalid-signature", signature: { state: "invalid", code: "bad-signature", message: "The signature does not verify with key 'release-test'.", keyId: "release-test" } });
    expect(describeTrust(bundle(report(invalid), "lts-unsigned"))).toMatchObject({ chip: "Signature invalid", tone: "blocked" });
    expect(describeTrust(bundle(report(invalid), "lts-unsigned")).detail).toContain("The bundle is refused.");
    const untrusted = clone(channels) as Record<string, unknown>;
    Object.assign(rawEntry(untrusted, "lts-unsigned"), { trust: "untrusted-signature", signature: { state: "untrusted", code: "unknown-key", message: "The signing key 'x' is not one this app trusts.", keyId: "x" } });
    expect(describeTrust(bundle(report(untrusted), "lts-unsigned"))).toMatchObject({ chip: "Signer not trusted", tone: "blocked" });
    const strange = clone(channels) as Record<string, unknown>;
    Object.assign(rawEntry(strange, "lts-unsigned"), { trust: "gold-standard" });
    expect(describeTrust(bundle(report(strange), "lts-unsigned")).chip).toBe("Not checked");
  });

  it("never calls evidence from a developer machine a clean-machine result, and a clean machine is not an independent tester", () => {
    const raw = clone(channels) as Record<string, unknown>;
    Object.assign(rawEntry(raw, "lts-a"), { evidenceClasses: ["S", "C"] });
    const clean = describeTrust(bundle(report(raw), "lts-a"));
    expect(clean.tone).toBe("ok");
    expect(clean.detail).toContain("Clean machine (class C)");
    expect(clean.detail).toContain("has not been tested by an independent tester");
    expect(clean.detail).not.toContain("has not been tested on a clean machine");
  });
});

describe("compatibility", () => {
  it("is never better than its checks", () => {
    const read = report();
    expect(bundle(read, "lts-a").compatibility.state).toBe("compatible");
    const future = bundle(read, "lts-future");
    expect(future.compatibility.state).toBe("incompatible");
    expect(describeCompatibility(future.compatibility)).toMatchObject({
      tone: "blocked", chip: "Incompatible", headline: "This bundle needs the daemon >=9.0; this is 0.4.0-alpha.5." });
    expect(future.compatibility.requires).toEqual(["requires: daemon >=9.0"]);
    expect(future.compatibility.notes).toEqual(["Needs about 8 GB of free disk."]);
    const raw = clone(channels) as Record<string, unknown>;
    const checks = (rawEntry(raw, "lts-a").compatibility as { checks: { state: string }[] }).checks;
    checks[0].state = "blocked";
    expect(bundle(report(raw), "lts-a").compatibility.state).toBe("incompatible");  // "compatible" was claimed
    checks[0].state = "unknown";
    expect(bundle(report(raw), "lts-a").compatibility.state).toBe("unchecked");
    delete (rawEntry(raw, "lts-b") as Record<string, unknown>).compatibility;
    expect(bundle(report(raw), "lts-b").compatibility.state).toBe("unchecked");  // nothing sent is not "compatible"
    expect(describeCompatibility(bundle(report(raw), "lts-b").compatibility).chip).toBe("Not fully checked");
  });
});

describe("the buttons", () => {
  it("installs a tested bundle after the service said it may", () => {
    const read = report();
    const choice = installChoice(bundle(read, "preview-b"))!;
    expect(choice).toMatchObject({ id: "install", label: "Install and activate", enabled: true, reason: null });
    expect(requestForChoice(choice)).toEqual({ method: "POST", path: INSTALL_PATH, body: { bundleId: "preview-b" } });
    expect(choice.confirmation).toMatchObject({ title: "Install preview-b?", confirmLabel: "Install bundle" });
    expect(choice.confirmation?.body).toContain("downloaded aside");
    expect(choice.confirmation?.body).toContain("No project's lock is changed");
    expect(installChoice(bundle(read, "lts-a"))).toBeNull();  // already installed: it is activated, not installed
  });

  it("says why a bundle cannot be installed, and offers nothing to send", () => {
    const read = report();
    const unsigned = installChoice(bundle(read, "lts-unsigned"))!;
    expect(unsigned).toMatchObject({ id: "install", enabled: false, request: null, confirmation: null });
    expect(unsigned.reason).toContain("never accepted into the LTS");
    expect(requestForChoice(unsigned)).toBeNull();
    const future = installChoice(bundle(read, "lts-future"))!;
    expect(future.enabled).toBe(false);
    expect(future.reason).toContain("needs the daemon >=9.0");
  });

  it("offers an unsigned Preview or Custom bundle only as an explicit, unverified Custom install", () => {
    const read = report();
    for (const id of ["preview-unsigned", "custom-c"]) {
      const choice = installChoice(bundle(read, id))!;
      expect(choice).toMatchObject({ id: "install-unverified", label: "Install as Custom (unverified)", enabled: true });
      expect(requestForChoice(choice)).toEqual({ method: "POST", path: INSTALL_PATH, body: { bundleId: id, allowUnverified: true } });
      expect(choice.confirmation?.title).toBe("Install as an unverified Custom bundle?");
      expect(choice.confirmation?.body).toContain("labelled unverified everywhere");
      expect(choice.confirmation?.body).toContain("recorded as a custom combination");
    }
    expect(bundle(read, "preview-unsigned").install.request).toBeNull();  // the plain install is not offered
  });

  it("does not let a plain install carry the opt-in, or the opt-in pass for a plain install", () => {
    const smuggled = clone(channels) as Record<string, unknown>;
    Object.assign(rawEntry(smuggled, "preview-b").install as Record<string, unknown>, {
      request: { method: "POST", path: INSTALL_PATH, body: { bundleId: "preview-b", allowUnverified: true } } });
    const dropped = bundle(report(smuggled), "preview-b");
    expect(dropped.install).toMatchObject({ allowed: false, request: null, reason: "This window cannot run that action." });
    const plain = clone(channels) as Record<string, unknown>;
    const install = rawEntry(plain, "custom-c").install as { optIn: { request: { body: Record<string, unknown> } } };
    delete install.optIn.request.body.allowUnverified;
    expect(installChoice(bundle(report(plain), "custom-c"))).toMatchObject({ enabled: false, request: null });
  });

  it("sends only the request that names its own bundle and its own route", () => {
    const other = clone(channels) as Record<string, unknown>;
    (rawEntry(other, "preview-b").install as { request: { body: { bundleId: string } } }).request.body.bundleId = "lts-a";
    expect(bundle(report(other), "preview-b").install).toMatchObject({ allowed: false, request: null });
    const elsewhere = clone(channels) as Record<string, unknown>;
    (rawEntry(elsewhere, "preview-b").install as { request: { path: string } }).request.path = "/api/v1/projects/lock";
    expect(bundle(report(elsewhere), "preview-b").install.request).toBeNull();
    const forged: BundleChoice = { id: "install", label: "Install", enabled: true, reason: null, confirmation: null,
      request: { method: "POST", path: "/api/v1/toolchains/custom/verdict", body: {} } };
    expect(requestForChoice(forged)).toBeNull();
    expect(requestForChoice({ ...forged, enabled: false, request: { method: "POST", path: INSTALL_PATH, body: { bundleId: "x" } } })).toBeNull();
  });

  it("switches to an installed bundle and says what stays as it is", () => {
    const read = report();
    const choice = activateChoice(bundle(read, "lts-a"), read)!;
    expect(choice).toMatchObject({ id: "activate", label: "Make active", enabled: true });
    expect(requestForChoice(choice)).toEqual({ method: "POST", path: "/api/v1/toolchains/activate", body: { bundleId: "lts-a" } });
    expect(choice.confirmation?.title).toBe("Make lts-a the active bundle?");
    expect(choice.confirmation?.body).toContain("Bundle lts-b stays installed");
    expect(choice.confirmation?.body).toContain("New projects will pin lts-a");
    expect(choice.confirmation?.body).toContain("keep their pins until you move them");
    expect(activateChoice(bundle(read, "lts-b"), read)).toBeNull();      // already active
    expect(activateChoice(bundle(read, "preview-b"), read)).toBeNull();  // not installed
  });

  it("puts the last known good bundle back, with the reason when it cannot", () => {
    const read = report();
    const choice = restoreChoice(read);
    expect(choice).toMatchObject({ id: "restore", label: "Restore lts-a", enabled: true });
    expect(requestForChoice(choice)).toEqual({ method: "POST", path: "/api/v1/toolchains/restore", body: {} });
    expect(choice.confirmation?.title).toBe("Put back lts-a?");
    expect(choice.confirmation?.body).toContain("last bundle that passed its check before lts-b replaced it");
    const after = normalizeChange(actionRestore)!.channels!;
    expect(restoreChoice(after)).toMatchObject({ enabled: false, request: null });
    expect(restoreChoice(after).reason).toContain("already the active one");
  });

  it("holds every button while something runs, with what runs", () => {
    const read = report(busy);
    expect(read.busy).toEqual({ blocked: true, reasons: ["A chip build (ASIC flow) is running."] });
    const restore = restoreChoice(read);
    expect(restore).toMatchObject({ enabled: false, label: "Restore lts-a", request: null, confirmation: null });
    expect(restore.reason).toContain("A chip build (ASIC flow) is running.");
    const switchBack = activateChoice(bundle(read, "lts-a"), read)!;
    expect(switchBack).toMatchObject({ enabled: false, request: null, confirmation: null });
    expect(switchBack.reason).toContain("A chip build (ASIC flow) is running.");
    const install = installChoice(bundle(read, "preview-b"))!;
    expect(install).toMatchObject({ id: "install", enabled: false, request: null });
    expect(install.reason).toContain("A chip build (ASIC flow) is running.");
    // an unsigned bundle's opt-in is held too: nothing else may stand in its way
    expect(installChoice(bundle(read, "preview-unsigned"))).toMatchObject({ id: "install-unverified", enabled: false, request: null });
    expect(requestForChoice(restore)).toBeNull();
  });

  it("shows a bundle that is being downloaded as not installed, and its install held by what runs", () => {
    const read = report(installing);
    expect(read.busy.blocked).toBe(true);
    expect(read.install).toMatchObject({ bundleId: "lts-b" });
    expect(bundle(read, "lts-b")).toMatchObject({ installed: false, staged: false });
    expect(installChoice(bundle(read, "lts-b"))).toMatchObject({ enabled: false });
    expect(restoreChoice(read)).toMatchObject({ enabled: false });  // nothing has been replaced yet
  });
});

describe("an install in flight, and the last one", () => {
  it("shows a transfer with its progress, and says nothing is changed until the checks pass", () => {
    const read = report(installing);
    expect(read.install).toMatchObject({ bundleId: "lts-b", state: expect.stringMatching(/^(queued|fetching)$/) });
    const view = read.install!;
    const description = describeInstall({ ...view, state: "fetching", progress: { item: "klayout-0.31.0.tar.gz", done: 32768, total: 98304, fraction: 1 / 3 } });
    expect(description).toMatchObject({ tone: "info", active: true, resumable: false, chip: "Downloading" });
    expect(description.fraction).toBeCloseTo(1 / 3);
    expect(description.headline).toBe("Downloading: lts-b.");
    expect(description.detail).toContain("klayout-0.31.0.tar.gz: 32.0 KiB of 96.0 KiB.");
    expect(description.detail).toContain("not changed until every check has passed");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(98304)).toBe("96.0 KiB");
    expect(formatBytes(150 * 1024 * 1024)).toBe("150 MiB");
  });

  it("calls an interrupted install resumable when files were kept", () => {
    const view = report(interrupted).install!;
    expect(view).toMatchObject({ state: "interrupted", interruptedAt: "fetching", resumable: true });
    const description = describeInstall(view);
    expect(description).toMatchObject({ tone: "attention", chip: "Interrupted", active: false, resumable: true });
    expect(description.headline).toBe("Installing lts-b was interrupted while downloading.");
    expect(description.detail).toContain("the active bundle was not changed");
    expect(description.detail).toContain("Files that were already whole are kept.");
    expect(report(interrupted).active).toBe("lts-a");
  });

  it("reports a finished install, a failed one, a rollback and a cancel without claiming more than happened", () => {
    const done = describeInstall(report().install!);
    expect(done).toMatchObject({ tone: "ok", chip: "Installed", headline: "lts-b is installed and active." });
    expect(done.detail).toBe("The previous bundle lts-a is kept and can be restored.");
    const base = report().install!;
    const failed = describeInstall({ ...base, state: "failed", outcome: null, error: { code: "digest-mismatch", message: "KLayout 0.31.0: the staged file has SHA-256 12ab.... The download is not what was published." } });
    expect(failed).toMatchObject({ tone: "blocked", chip: "Failed", headline: "Installing lts-b failed." });
    expect(failed.detail).toContain("The download is not what was published.");
    expect(failed.detail).toContain("The active bundle was not changed.");
    const rolled = describeInstall({ ...base, state: "failed", outcome: null, rolledBack: true, previousActive: "lts-a",
      error: { code: "activation-health-failed", message: "Bundle lts-b was activated and failed its health check, so lts-a was put back." } });
    expect(rolled.detail).toContain("The previous bundle lts-a was put back and is active.");
    const stuck = describeInstall({ ...base, state: "failed", outcome: null, previousActive: null, error: { code: "health-failed-after-switch", message: "Bundle lts-b was activated and fails its health check." } });
    expect(stuck.detail).not.toContain("not changed");  // nothing could be put back: it must not say the active bundle stayed
    expect(describeInstall({ ...base, state: "cancelled", outcome: null })).toMatchObject({ chip: "Cancelled", detail: "Nothing was changed." });
    const staged = describeInstall({ ...base, state: "done", outcome: "staged", deferred: { message: "Verified and healthy, but not activated: A chip build (ASIC flow) is running.", reasons: [] } });
    expect(staged).toMatchObject({ tone: "info", chip: "Downloaded" });
    expect(staged.detail).toContain("not activated");
  });

  it("reads the artifacts the engine checked itself and the health problems", () => {
    const artifacts = report().install!.artifacts;
    expect(artifacts.map(item => item.name)).toContain("verilator_5.020-1_amd64.deb");
    expect(artifacts.filter(item => item.checked === "sha256").every(item => item.verified)).toBe(true);
    const raw = clone(channels) as Record<string, unknown>;
    (raw.install as Record<string, unknown>).health = { ok: false, backendOk: true, problems: ["yosys reports 0.99, the manifest says 0.62."] };
    expect(report(raw).install!.health).toEqual({ ok: false, problems: ["yosys reports 0.99, the manifest says 0.62."] });
  });
});

describe("what this release can do", () => {
  it("tells apart a runtime that only reads from one that can change", () => {
    const reading = report(readOnly);
    expect(reading.backend).toMatchObject({ id: "wsl2-readonly", multiBundle: false, canInstall: false });
    const backend = describeBackend(reading);
    expect(backend).toMatchObject({ tone: "info", canChange: false, headline: "This release shows which toolchain is installed. It cannot add or switch bundles." });
    expect(backend.detail).toContain("needs clean-machine verification, which has not been done yet");
    expect(reading.restore).toMatchObject({ allowed: false, request: null, target: null });
    expect(reading.installed.map(item => [item.bundleId, item.source])).toEqual([["lts-test", "detected"]]);
    const offered = bundle(reading, "lts-other");
    expect(installChoice(offered)).toMatchObject({ enabled: false, request: null });
    expect(installChoice(offered)!.reason).toBe(reading.backend.reason);
    expect(describeBackend(report())).toMatchObject({ tone: "ok", canChange: true });
    expect(describeBackend({ backend: reading.backend, runtime: { ...reading.runtime, available: false, reason: "No distribution." } })).toMatchObject({ tone: "attention", canChange: false });
  });

  it("describes the active bundle and what a new project pins", () => {
    const active = describeActive(report());
    expect(active.headline).toBe("Active bundle: lts-b (LTS, candidate).");
    expect(active.detail).toBe("New projects pin lts-b. A project keeps its pin until you move it. Last known good: lts-a.");
    const none = clone(channels) as Record<string, unknown>;
    Object.assign(none, { active: null, newProjectDefault: null });
    expect(describeActive(report(none))).toMatchObject({ tone: "attention", headline: "No known bundle is active." });
  });
});

describe("custom combinations", () => {
  it("is verified only when a tested bundle lists exactly those versions", () => {
    const verified = normalizeVerdict(verdictVerified)!;
    expect(verified).toMatchObject({ verdict: "verified-combination", verified: true, matchedBundle: "lts-b", label: "Verified combination", evidence: ["S"] });
    expect(describeVerdict(verified)).toMatchObject({ chip: "Verified combination", tone: "info" });
    expect(describeVerdict(verified).detail).toContain("class S");
    const custom = normalizeVerdict(verdictCustom)!;
    expect(custom).toMatchObject({ verdict: "custom-combination", verified: false, matchedBundle: null, overrides: { openroad: "1".repeat(40) } });
    expect(describeVerdict(custom)).toMatchObject({ chip: "Custom (unverified)", headline: "Custom combination (unverified)." });
    expect(describeVerdict(custom).detail).toContain("OpenROAD override inside a managed LibreLane bundle is always a custom combination");
    expect(custom.tools.find(tool => tool.id === "openroad")).toMatchObject({ source: "override", adapters: ["own-executable"] });
    expect(custom.tools.find(tool => tool.id === "yosys")?.source).toBe("bundle");
    const refused = normalizeVerdict(verdictRefused)!;
    expect(describeVerdict(refused)).toMatchObject({ tone: "blocked", chip: "Refused" });
    expect(describeVerdict(refused).detail).toContain("has no tool frobnicate");
  });

  it("does not trust a verified flag that no tested bundle backs", () => {
    const forged = { ...clone(verdictCustom), verified: true };
    expect(normalizeVerdict(forged)).toMatchObject({ verdict: "custom-combination", verified: false });
    const unnamed = { ...clone(verdictVerified), matchedBundle: null };
    expect(normalizeVerdict(unnamed)!.verified).toBe(false);
    expect(describeVerdict(normalizeVerdict({ verdict: "something-new" })!).chip).toBe("Not checked");
    expect(normalizeVerdict("custom")).toBeNull();
  });
});

describe("answers of changes and refusals", () => {
  it("reads what a restore did and the channel report that came back", () => {
    const answer = normalizeChange(actionRestore)!;
    expect(answer.action).toEqual({ changed: true, active: "lts-a", previous: "lts-b", lastKnownGood: "lts-a", reason: "restore", message: null });
    expect(answer.channels?.active).toBe("lts-a");
    expect(normalizeChange({ action: { changed: false, active: "lts-a", reason: "already-active", message: "Bundle lts-a is already the active bundle." } })?.action.message).toBe("Bundle lts-a is already the active bundle.");
    expect(normalizeChange({ channels: {} })).toBeNull();
    expect(normalizeChange(null)).toBeNull();
  });

  it("reads the job an install starts, and only a toolchain install", () => {
    expect(normalizeInstallJob(installJob)).toMatchObject({ kind: "toolchain_install", status: "queued", stage: "queued", runName: "Toolchain install · lts-b" });
    expect(normalizeInstallJob({ ...clone(installJob), kind: "asic_flow" })).toBeNull();
    expect(normalizeInstallJob("job")).toBeNull();
  });

  it("reads a refusal's sentence, stable code and the reasons behind a busy", () => {
    expect(readRefusal(refusalBusy)).toEqual({
      detail: "The toolchain is not changed while anything is running: A chip build (ASIC flow) is running. Wait for it to finish, then try again.",
      code: "busy", reasons: ["A chip build (ASIC flow) is running."] });
    expect(readRefusal(refusalNotAvailable)).toMatchObject({ code: "not-available", reasons: [] });
    expect(readRefusal({ detail: "Job not found" })).toBeNull();  // another route's error is not a refusal
    expect(readRefusal([])).toBeNull();
  });
});

describe("the install option of a refused run", () => {
  function offered(bundleId: string, body: Record<string, unknown>, path = INSTALL_PATH) {
    const raw = clone(mismatch) as { options: Record<string, unknown>[] };
    const option = raw.options.find(item => item.id === "install-pinned")!;
    Object.assign(option, { available: true, reason: null, bundleId, effect: "Downloads the bundle aside, checks its signature and every digest, checks that it is healthy and then makes it the active bundle. No project's lock is changed.",
      request: { method: "POST", path, body } });
    return normalizeLockStatus(raw)!.options.find(item => item.kind === "install")!;
  }

  it("is sent to the install route for the bundle it names, and confirmed", () => {
    const option = offered("lts-a", { bundleId: "lts-a" });
    expect(option).toMatchObject({ available: true, bundleId: "lts-a" });
    expect(requestFor(option)).toEqual({ method: "POST", path: INSTALL_PATH, body: { bundleId: "lts-a" } });
    expect(confirmationFor(option, { bundle: null })).toMatchObject({ title: "Install lts-a?", confirmLabel: "Install bundle" });
    expect(confirmationFor(option, { bundle: null })?.body).toContain("No project's lock is changed");
  });

  it("is dropped when it names another bundle or another route", () => {
    expect(offered("lts-a", { bundleId: "lts-b" })).toMatchObject({ available: false, request: null });
    expect(offered("lts-a", { bundleId: "lts-a" }, "/api/v1/toolchains/activate")).toMatchObject({ available: false, request: null });
  });

  it("stays unavailable, with its reason, in a release that cannot install", () => {
    const option = normalizeLockStatus(mismatch)!.options.find(item => item.kind === "install")!;
    expect(option).toMatchObject({ available: false, request: null });
    expect(option.reason).toContain("cannot install or switch");
    expect(requestFor(option)).toBeNull();
  });
});
