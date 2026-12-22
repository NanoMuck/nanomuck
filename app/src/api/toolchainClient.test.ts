import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import realRuntime from "../ide/fixtures/toolchains-real-runtime.json";
import invalid from "../ide/fixtures/toolchain-lock-invalid.json";
import mismatch from "../ide/fixtures/toolchain-lock-mismatch.json";
import unpinned from "../ide/fixtures/toolchain-lock-unpinned.json";
import { normalizeLockStatus } from "../ide/toolchain";
import { HTTP_BASE } from "./client";
import { whenWritten } from "./written";
import {
  TOOLCHAIN_TIMEOUT_MS, ToolchainRequestError, allowCustomRun, getProjectLock, getToolchains, pinProject,
  projectLockPath, runRecovery, toolchainsPath,
} from "./toolchainClient";

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const DESCRIPTOR = "C:/chips/counter/counter.sbproj";
const PINNED = { ...unpinned, state: "pinned-matches", written: true };

/** What a request that must fail threw. */
async function failureOf(promise: Promise<unknown>): Promise<ToolchainRequestError> {
  try { await promise; } catch (error) { return error as ToolchainRequestError; }
  throw new Error("The request was expected to fail.");
}

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("the toolchain routes", () => {
  it("builds the paths the daemon serves", () => {
    expect(toolchainsPath()).toBe("/api/v1/toolchains");
    expect(toolchainsPath(true)).toBe("/api/v1/toolchains?refresh=true");
    expect(projectLockPath("C:/chips/my chip/a&b.sbproj")).toBe("/api/v1/projects/lock?descriptorPath=C%3A%2Fchips%2Fmy%20chip%2Fa%26b.sbproj");
    expect(projectLockPath(DESCRIPTOR, true)).toBe(`/api/v1/projects/lock?descriptorPath=${encodeURIComponent(DESCRIPTOR)}&refresh=true`);
  });

  it("reads the installed toolchain the way the service sent it", async () => {
    fetchMock.mockResolvedValueOnce(json(realRuntime));
    const report = await getToolchains({ refresh: true });
    expect(fetchMock.mock.calls[0][0]).toBe(`${HTTP_BASE}/api/v1/toolchains?refresh=true`);
    expect(report.matchedBundleId).toBe("lts-2026.1-candidate");
    expect(report.manifests).toHaveLength(1);
  });

  it("asks for the state of a pin with a GET, which never writes a lock", async () => {
    fetchMock.mockResolvedValueOnce(json(unpinned));
    const status = await getProjectLock(DESCRIPTOR);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/projects/lock?descriptorPath=${encodeURIComponent(DESCRIPTOR)}`);
    expect(init?.method ?? "GET").toBe("GET");
    expect(init?.body).toBeUndefined();
    expect(status.state).toBe("unpinned");
  });

  it("pins with the fields it was given and no others", async () => {
    fetchMock.mockResolvedValueOnce(json({ ...unpinned, state: "pinned-matches", written: true }));
    const status = await pinProject({ descriptorPath: DESCRIPTOR, bundleId: "lts-test", createdByApp: "NanoMuck IDE 0.4.0-alpha.5", expectedLockSha256: undefined });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/projects/lock`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      descriptorPath: DESCRIPTOR, bundleId: "lts-test", createdByApp: "NanoMuck IDE 0.4.0-alpha.5" });
    expect(status).toMatchObject({ state: "pinned-matches", written: true });
  });

  it("tells the Explorer when a lock was written, and only then", async () => {
    const heard = vi.fn(), stop = whenWritten(heard);
    try {
      fetchMock.mockResolvedValueOnce(json(PINNED)); await getProjectLock(DESCRIPTOR);
      fetchMock.mockResolvedValueOnce(json({ detail: "busy" }, 409)); await failureOf(pinProject({ descriptorPath: DESCRIPTOR }));
      expect(heard).not.toHaveBeenCalled();
      fetchMock.mockResolvedValueOnce(json(PINNED)); await pinProject({ descriptorPath: DESCRIPTOR });
      expect(heard).toHaveBeenCalledTimes(1);
    } finally { stop(); }
  });

  it("says why a pin was refused and keeps the status", async () => {
    fetchMock.mockResolvedValueOnce(json({ detail: "Wait for this project's active runs before changing its toolchain pin." }, 409));
    const failure = await pinProject({ descriptorPath: DESCRIPTOR }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ToolchainRequestError);
    expect(failure).toMatchObject({ status: 409, message: "Wait for this project's active runs before changing its toolchain pin." });
    fetchMock.mockResolvedValueOnce(json({ detail: [{ msg: "String should match pattern" }, { msg: "extra field" }] }, 422));
    await expect(pinProject({ descriptorPath: DESCRIPTOR, bundleId: "Bad Id" })).rejects.toThrow("String should match pattern; extra field");
    fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }));
    await expect(getToolchains()).rejects.toMatchObject({ status: 502, message: "502 Bad Gateway" });
  });

  it("refuses an answer that is not what it asked for", async () => {
    fetchMock.mockResolvedValueOnce(json([]));
    await expect(getProjectLock(DESCRIPTOR)).rejects.toThrow("not a toolchain state");
    fetchMock.mockResolvedValueOnce(json("fine"));
    await expect(getToolchains()).rejects.toThrow("not a list of toolchains");
  });

  it("tells a reader that cannot connect to check the service, and a writer that it may have got through", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const read = await failureOf(getToolchains());
    expect(read.message).toContain("NanoMuck's service does not answer");
    expect(read.message).not.toContain("may already have reached");
    expect(read.status).toBeNull();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const write = await failureOf(pinProject({ descriptorPath: DESCRIPTOR }));
    expect(write.message).toContain("may have been done already");
  });

  it("gives up on a service that does not answer, and leaves a caller's own cancel alone", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    const slow = failureOf(getToolchains());
    await vi.advanceTimersByTimeAsync(TOOLCHAIN_TIMEOUT_MS + 1);
    const timedOut = await slow;
    expect(timedOut).toBeInstanceOf(ToolchainRequestError);
    expect(timedOut.message).toContain("did not answer the toolchain check in time");
    const control = new AbortController();
    const cancelled = getProjectLock(DESCRIPTOR, { signal: control.signal }).catch((error: unknown) => error);
    control.abort(new DOMException("Closed.", "AbortError"));
    const error = await cancelled;
    expect(error).not.toBeInstanceOf(ToolchainRequestError);
    expect((error as DOMException).name).toBe("AbortError");
  });

  it("allows one custom run and reads the allowance", async () => {
    fetchMock.mockResolvedValueOnce(json({ allowed: true, scope: "next run", expiresInSeconds: 300 }));
    expect(await allowCustomRun(DESCRIPTOR)).toEqual({ allowed: true, scope: "next run", expiresInSeconds: 300 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/projects/lock/custom-run`);
    expect(JSON.parse(String(init?.body))).toEqual({ descriptorPath: DESCRIPTOR });
    fetchMock.mockResolvedValueOnce(json({}));
    expect(await allowCustomRun(DESCRIPTOR)).toEqual({ allowed: false, scope: "next run", expiresInSeconds: 0 });
  });
});

describe("running an option the service offered", () => {
  it("sends the pin the option describes", async () => {
    const offer = normalizeLockStatus(unpinned)!.options[0];
    fetchMock.mockResolvedValueOnce(json({ ...unpinned, state: "pinned-matches", written: true }));
    const result = await runRecovery(offer);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/projects/lock`);
    expect(JSON.parse(String(init?.body))).toEqual({ descriptorPath: DESCRIPTOR, bundleId: "lts-test" });
    expect(result).toMatchObject({ kind: "lock", status: { state: "pinned-matches", written: true } });
  });

  it("replaces an unreadable lock only because the option says so", async () => {
    const migrate = normalizeLockStatus(invalid)!.options.find(item => item.kind === "migrate")!;
    fetchMock.mockResolvedValueOnce(json({ ...invalid, state: "pinned-matches", written: true }));
    await runRecovery(migrate);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      descriptorPath: DESCRIPTOR, bundleId: "lts-test", replaceInvalid: true });
  });

  it("allows a custom run through the route made for it", async () => {
    const custom = normalizeLockStatus(mismatch)!.options.find(item => item.kind === "custom-run")!;
    fetchMock.mockResolvedValueOnce(json({ allowed: true, scope: "next run", expiresInSeconds: 300 }));
    const result = await runRecovery(custom);
    expect(fetchMock.mock.calls[0][0]).toBe(`${HTTP_BASE}/api/v1/projects/lock/custom-run`);
    expect(result).toEqual({ kind: "custom-run", allowance: { allowed: true, scope: "next run", expiresInSeconds: 300 } });
  });

  it("sends nothing for an option that cannot be run, and says why", async () => {
    const install = normalizeLockStatus(mismatch)!.options.find(item => item.kind === "install")!;
    await expect(runRecovery(install)).rejects.toThrow("cannot install or switch");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
