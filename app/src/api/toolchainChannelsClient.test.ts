import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import actionRestore from "../ide/fixtures/toolchain-action-restore.json";
import channels from "../ide/fixtures/toolchain-channels.json";
import interrupted from "../ide/fixtures/toolchain-channels-interrupted.json";
import installJob from "../ide/fixtures/toolchain-install-job.json";
import mismatch from "../ide/fixtures/toolchain-lock-mismatch.json";
import refusalBusy from "../ide/fixtures/toolchain-refusal-busy.json";
import refusalNotAvailable from "../ide/fixtures/toolchain-refusal-not-available.json";
import refusalUnsigned from "../ide/fixtures/toolchain-refusal-unsigned.json";
import verdictCustom from "../ide/fixtures/toolchain-verdict-custom.json";
import {
  INSTALL_PATH, activateChoice, installChoice, normalizeChannels, normalizeLockStatus, restoreChoice,
  type BundleChoice, type ChannelsReport,
} from "../ide/toolchain";
import { HTTP_BASE } from "./client";
import {
  ToolchainRequestError, activateBundle, channelsPath, getChannels, getCustomVerdict, installBundle, restoreBundle,
  runChoice, runRecovery,
} from "./toolchainClient";

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function failureOf(promise: Promise<unknown>): Promise<ToolchainRequestError> {
  try { await promise; } catch (error) { return error as ToolchainRequestError; }
  throw new Error("The request was expected to fail.");
}
function report(raw: unknown = channels): ChannelsReport {
  const read = normalizeChannels(raw);
  if (!read) throw new Error("fixture is not a channel report");
  return read;
}
function bundle(read: ChannelsReport, id: string) {
  const found = read.groups.flatMap(group => group.bundles).find(item => item.id === id);
  if (!found) throw new Error(`${id} is not in the report`);
  return found;
}

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("reading the channels", () => {
  it("asks for the report with a GET and the window's own version", async () => {
    expect(channelsPath()).toBe("/api/v1/toolchains/channels");
    expect(channelsPath("0.4.0-alpha.5")).toBe("/api/v1/toolchains/channels?appVersion=0.4.0-alpha.5");
    fetchMock.mockResolvedValueOnce(json(channels));
    const read = await getChannels({ appVersion: "0.4.0-alpha.5" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/toolchains/channels?appVersion=0.4.0-alpha.5`);
    expect(init?.method ?? "GET").toBe("GET");
    expect(init?.body).toBeUndefined();
    expect(read).toMatchObject({ active: "lts-b", lastKnownGood: "lts-a" });
    expect(read.groups.map(group => group.id)).toEqual(["lts", "preview", "custom"]);
  });

  it("reads an install that was interrupted before the window restarted", async () => {
    fetchMock.mockResolvedValueOnce(json(interrupted));
    const read = await getChannels();
    expect(read.install).toMatchObject({ state: "interrupted", resumable: true, bundleId: "lts-b" });
    expect(fetchMock.mock.calls[0][0]).toBe(`${HTTP_BASE}/api/v1/toolchains/channels`);
  });

  it("refuses an answer that is not a channel report", async () => {
    fetchMock.mockResolvedValueOnce(json({ manifests: [] }));
    await expect(getChannels()).rejects.toThrow("not a list of toolchain channels");
    fetchMock.mockResolvedValueOnce(json([]));
    await expect(getChannels()).rejects.toThrow("not a list of toolchain channels");
  });
});

describe("installing", () => {
  it("sends the fields it was given and no others, and answers with the job", async () => {
    fetchMock.mockResolvedValueOnce(json(installJob, 202));
    const job = await installBundle({ bundleId: "lts-b", appVersion: "0.4.0-alpha.5", activate: undefined, allowUnverified: undefined });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/toolchains/install`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ bundleId: "lts-b", appVersion: "0.4.0-alpha.5" });
    expect(job).toMatchObject({ kind: "toolchain_install", status: "queued", id: expect.stringMatching(/^toolchain-/) });
  });

  it("sends the explicit unverified opt-in only when it is asked for", async () => {
    fetchMock.mockResolvedValueOnce(json(installJob, 202));
    await installBundle({ bundleId: "custom-c", allowUnverified: true, activate: false });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ bundleId: "custom-c", allowUnverified: true, activate: false });
  });

  it("carries a refusal's sentence, stable code and reasons, and the status", async () => {
    fetchMock.mockResolvedValueOnce(json(refusalBusy, 409));
    const busy = await failureOf(installBundle({ bundleId: "lts-b" }));
    expect(busy).toBeInstanceOf(ToolchainRequestError);
    expect(busy).toMatchObject({ status: 409, code: "busy", reasons: ["A chip build (ASIC flow) is running."] });
    expect(busy.message).toContain("The toolchain is not changed while anything is running");
    fetchMock.mockResolvedValueOnce(json(refusalUnsigned, 409));
    expect(await failureOf(installBundle({ bundleId: "lts-unsigned" }))).toMatchObject({ status: 409, code: "unsigned", reasons: [] });
    fetchMock.mockResolvedValueOnce(json(refusalNotAvailable, 501));
    const unavailable = await failureOf(installBundle({ bundleId: "lts-b" }));
    expect(unavailable).toMatchObject({ status: 501, code: "not-available" });
    expect(unavailable.message).toContain("needs clean-machine verification, which has not been done yet");
  });

  it("keeps the status and no code for an error that is not a refusal", async () => {
    fetchMock.mockResolvedValueOnce(json({ detail: [{ msg: "String should match pattern" }] }, 422));
    expect(await failureOf(installBundle({ bundleId: "Bad Id" }))).toMatchObject({ status: 422, code: null, reasons: [], message: "String should match pattern" });
    fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }));
    expect(await failureOf(installBundle({ bundleId: "lts-b" }))).toMatchObject({ status: 502, code: null, message: "502 Bad Gateway" });
  });

  it("says the install may already have reached the service when the connection broke", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const failure = await failureOf(installBundle({ bundleId: "lts-b" }));
    expect(failure.message).toContain("may already have reached the service");
    expect(failure.code).toBeNull();
  });

  it("refuses an answer that is not a toolchain install", async () => {
    fetchMock.mockResolvedValueOnce(json({ id: "asic-1", kind: "asic_flow" }, 202));
    await expect(installBundle({ bundleId: "lts-b" })).rejects.toThrow("not a toolchain install");
  });
});

describe("switching and restoring", () => {
  it("activates a bundle and reads what changed with the report that came back", async () => {
    fetchMock.mockResolvedValueOnce(json(actionRestore));
    const answer = await activateBundle("lts-a", { appVersion: "0.4.0-alpha.5" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/toolchains/activate`);
    expect(JSON.parse(String(init?.body))).toEqual({ bundleId: "lts-a", appVersion: "0.4.0-alpha.5" });
    expect(answer.action).toMatchObject({ changed: true, active: "lts-a", reason: "restore" });
    expect(answer.channels?.active).toBe("lts-a");
    fetchMock.mockResolvedValueOnce(json({ action: { changed: false, active: "lts-a", reason: "already-active", message: "Bundle lts-a is already the active bundle." } }));
    await activateBundle("lts-a");
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ bundleId: "lts-a" });
  });

  it("restores with an empty body", async () => {
    fetchMock.mockResolvedValueOnce(json(actionRestore));
    const answer = await restoreBundle();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/toolchains/restore`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({});
    expect(answer.action.reason).toBe("restore");
  });

  it("says why a switch was refused while something runs", async () => {
    fetchMock.mockResolvedValueOnce(json(refusalBusy, 409));
    expect(await failureOf(activateBundle("lts-a"))).toMatchObject({ status: 409, code: "busy" });
    fetchMock.mockResolvedValueOnce(json({ detail: "There is no earlier bundle to restore: no bundle has been replaced since this app started recording.", code: "nothing-to-restore", reasons: [] }, 409));
    expect(await failureOf(restoreBundle())).toMatchObject({ code: "nothing-to-restore" });
  });

  it("refuses an answer that is not a change", async () => {
    fetchMock.mockResolvedValueOnce(json({ channels: {} }));
    await expect(activateBundle("lts-a")).rejects.toThrow("not a toolchain change");
    fetchMock.mockResolvedValueOnce(json("restored"));
    await expect(restoreBundle()).rejects.toThrow("not a toolchain change");
  });
});

describe("custom combinations", () => {
  it("asks for the verdict on a bundle with the user's own versions", async () => {
    fetchMock.mockResolvedValueOnce(json(verdictCustom));
    const verdict = await getCustomVerdict("lts-b", { openroad: "1".repeat(40) });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/toolchains/custom/verdict`);
    expect(JSON.parse(String(init?.body))).toEqual({ baseBundleId: "lts-b", overrides: { openroad: "1".repeat(40) } });
    expect(verdict).toMatchObject({ verdict: "custom-combination", verified: false });
  });

  it("refuses an answer that is not a verdict", async () => {
    fetchMock.mockResolvedValueOnce(json("fine"));
    await expect(getCustomVerdict(null, {})).rejects.toThrow("not a combination verdict");
  });
});

describe("running a button", () => {
  it("installs through the install route and answers with the job", async () => {
    const choice = installChoice(bundle(report(), "preview-b"))!;
    fetchMock.mockResolvedValueOnce(json(installJob, 202));
    const result = await runChoice(choice);
    expect(fetchMock.mock.calls[0][0]).toBe(`${HTTP_BASE}${INSTALL_PATH}`);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ bundleId: "preview-b" });
    expect(result).toMatchObject({ kind: "install", job: { kind: "toolchain_install" } });
  });

  it("sends the unverified opt-in exactly as the service described it", async () => {
    const choice = installChoice(bundle(report(), "preview-unsigned"))!;
    fetchMock.mockResolvedValueOnce(json(installJob, 202));
    await runChoice(choice);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ bundleId: "preview-unsigned", allowUnverified: true });
  });

  it("activates and restores through their own routes", async () => {
    const read = report();
    fetchMock.mockResolvedValueOnce(json(actionRestore));
    const activated = await runChoice(activateChoice(bundle(read, "lts-a"), read)!);
    expect(fetchMock.mock.calls[0][0]).toBe(`${HTTP_BASE}/api/v1/toolchains/activate`);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ bundleId: "lts-a" });
    expect(activated).toMatchObject({ kind: "change", change: { action: { changed: true } } });
    fetchMock.mockResolvedValueOnce(json(actionRestore));
    await runChoice(restoreChoice(read));
    expect(fetchMock.mock.calls[1][0]).toBe(`${HTTP_BASE}/api/v1/toolchains/restore`);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({});
  });

  it("sends nothing for a disabled choice, and says why", async () => {
    const choice = installChoice(bundle(report(), "lts-unsigned"))!;
    const failure = await failureOf(runChoice(choice));
    expect(failure.message).toContain("never accepted into the LTS");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing for a choice that names another route", async () => {
    const forged: BundleChoice = { id: "install", label: "Install", enabled: true, reason: null, confirmation: null,
      request: { method: "POST", path: "/api/v1/projects/lock", body: { descriptorPath: "C:/x.sbproj" } } };
    await expect(runChoice(forged)).rejects.toThrow("not something the window can do");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("installing the pinned bundle from a refused run", () => {
  function offer(bundleId: string) {
    const raw = JSON.parse(JSON.stringify(mismatch)) as { options: Record<string, unknown>[] };
    Object.assign(raw.options.find(item => item.id === "install-pinned")!, {
      available: true, reason: null, bundleId, effect: "Downloads the bundle aside.",
      request: { method: "POST", path: INSTALL_PATH, body: { bundleId } } });
    return normalizeLockStatus(raw)!.options.find(item => item.kind === "install")!;
  }

  it("starts the install and answers with its job", async () => {
    fetchMock.mockResolvedValueOnce(json(installJob, 202));
    const result = await runRecovery(offer("lts-a"));
    expect(fetchMock.mock.calls[0][0]).toBe(`${HTTP_BASE}${INSTALL_PATH}`);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ bundleId: "lts-a" });
    expect(result).toMatchObject({ kind: "install", job: { kind: "toolchain_install" } });
  });

  it("refuses an install answer that is not a job", async () => {
    fetchMock.mockResolvedValueOnce(json({ state: "pinned-matches" }, 202));
    await expect(runRecovery(offer("lts-a"))).rejects.toThrow("not a toolchain install");
  });
});
