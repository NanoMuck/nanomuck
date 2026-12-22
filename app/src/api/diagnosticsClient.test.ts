import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTP_BASE } from "./client";
import {
  DiagnosticsRequestError, PLAN_TIMEOUT_MS, REPAIR_TIMEOUT_MS, getRepairPlan, previewBundle, repairPlanPath, runRepair, saveBundle,
} from "./diagnosticsClient";

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function failureOf(promise: Promise<unknown>): Promise<DiagnosticsRequestError> {
  try { await promise; } catch (error) { return error as DiagnosticsRequestError; }
  throw new Error("The request was expected to fail.");
}

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("the repair routes", () => {
  it("builds the plan path from what the window knows and leaves out the rest", () => {
    expect(repairPlanPath()).toBe("/api/v1/repair/plan");
    expect(repairPlanPath({ appVersion: "0.4.0-alpha.5", appRevision: "02aed21" })).toBe("/api/v1/repair/plan?appVersion=0.4.0-alpha.5&appRevision=02aed21");
    expect(repairPlanPath({ descriptorPath: "C:/my chips/a&b.sbproj", refresh: true })).toBe(
      "/api/v1/repair/plan?descriptorPath=C%3A%2Fmy+chips%2Fa%26b.sbproj&refresh=true");
  });

  it("reads the plan with a GET, which writes and runs nothing", async () => {
    fetchMock.mockResolvedValueOnce(json({ overall: "ready", summary: "Nothing needs repairing: every check passed just now.", items: [], never: ["send anything anywhere"] }));
    const plan = await getRepairPlan({ appVersion: "1", appRevision: "abc" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/repair/plan?appVersion=1&appRevision=abc`);
    expect(init?.method ?? "GET").toBe("GET");
    expect(init?.body).toBeUndefined();
    expect(plan.items).toEqual([]);
    expect(plan.never).toEqual(["send anything anywhere"]);
  });

  it("asks for exactly the ids it was given, with the acknowledgement and no empty fields", async () => {
    fetchMock.mockResolvedValueOnce(json({ ok: true, results: [{ actionId: "restart-wsl", outcome: "done", message: "Stopped." }], log: [] }));
    const result = await runRepair({ actionIds: ["restart-wsl"], acknowledged: true, appVersion: "1", appRevision: "", descriptorPath: undefined });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/repair/run`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ actionIds: ["restart-wsl"], acknowledged: true, appVersion: "1" });
    expect(result.ok).toBe(true);
    expect(result.results[0].outcome).toBe("done");
  });

  it("says why a repair was refused, with the status", async () => {
    fetchMock.mockResolvedValueOnce(json({ detail: "Repair is paused while something is running: Counter Lab: chip build (ASIC flow) is running" }, 409));
    const failure = await failureOf(runRepair({ actionIds: ["state-folder"], acknowledged: true }));
    expect(failure).toBeInstanceOf(DiagnosticsRequestError);
    expect(failure).toMatchObject({ status: 409 });
    expect(failure.message).toContain("Repair is paused while something is running");
    fetchMock.mockResolvedValueOnce(json({ detail: "Use this action from the NanoMuck IDE" }, 403));
    await expect(runRepair({ actionIds: ["x"], acknowledged: true })).rejects.toMatchObject({ status: 403, message: "Use this action from the NanoMuck IDE" });
  });
});

describe("the bundle routes", () => {
  it("previews with a POST of the context and nothing else", async () => {
    fetchMock.mockResolvedValueOnce(json({ previewId: "a".repeat(32), entries: [], network: "Nothing is sent anywhere." }));
    const preview = await previewBundle({ descriptorPath: "C:/p/p.sbproj", appVersion: "1", refresh: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/diagnostics/preview`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ descriptorPath: "C:/p/p.sbproj", appVersion: "1", refresh: true });
    expect(preview.previewId).toBe("a".repeat(32));
  });

  it("saves the chosen ids into the chosen folder and says which preview they came from", async () => {
    fetchMock.mockResolvedValueOnce(json({ path: "C:\\out\\x.zip", fileName: "x.zip", bytes: 10, sha256: "s", manifestSha256: "m", entries: [], skipped: [], fromPreview: true, nextStep: "Attach this file to your bug report." }));
    const saved = await saveBundle({ destination: "C:\\out", include: ["versions", "setup-log"], previewId: "b".repeat(32), appVersion: "1" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HTTP_BASE}/api/v1/diagnostics/export`);
    expect(JSON.parse(String(init?.body))).toEqual({ destination: "C:\\out", include: ["versions", "setup-log"], previewId: "b".repeat(32), appVersion: "1" });
    expect(saved).toMatchObject({ fileName: "x.zip", fromPreview: true });
  });

  it("explains a refused folder in the service's own words", async () => {
    fetchMock.mockResolvedValueOnce(json({ detail: "That folder is inside a project's .wafersmith folder, where NanoMuck keeps its run records. Choose another folder, such as Documents or the Desktop." }, 400));
    const failure = await failureOf(saveBundle({ destination: "C:\\p\\.wafersmith", include: ["versions"] }));
    expect(failure.status).toBe(400);
    expect(failure.message).toContain("Choose another folder");
    fetchMock.mockResolvedValueOnce(json({ detail: [{ msg: "List should have at least 1 item" }] }, 422));
    await expect(saveBundle({ destination: "C:\\x", include: [] })).rejects.toThrow("List should have at least 1 item");
  });
});

describe("when the service cannot be reached", () => {
  it("tells a reader to check the service, and a writer that its request may have got through", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const read = await failureOf(getRepairPlan());
    expect(read.message).toContain("Cannot reach the NanoMuck service");
    expect(read.message).not.toContain("may already have reached");
    expect(read.status).toBeNull();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const write = await failureOf(runRepair({ actionIds: ["state-folder"], acknowledged: true }));
    expect(write.message).toContain("may already have reached the service");
  });

  it("gives up on a silent service, with advice that fits what was asked, and leaves a caller's own cancel alone", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    const slowRead = failureOf(getRepairPlan());
    await vi.advanceTimersByTimeAsync(PLAN_TIMEOUT_MS + 1);
    expect((await slowRead).message).toContain("It may be busy starting the Linux runtime");
    const slowWrite = failureOf(runRepair({ actionIds: ["restart-wsl"], acknowledged: true }));
    await vi.advanceTimersByTimeAsync(REPAIR_TIMEOUT_MS + 1);
    expect((await slowWrite).message).toContain("The operation may still be running");
    const control = new AbortController();
    const cancelled = getRepairPlan({ signal: control.signal }).catch((error: unknown) => error);
    control.abort(new DOMException("Closed.", "AbortError"));
    const error = await cancelled;
    expect(error).not.toBeInstanceOf(DiagnosticsRequestError);
    expect((error as DOMException).name).toBe("AbortError");
  });

  it("refuses an answer that is not what it asked for", async () => {
    fetchMock.mockResolvedValueOnce(json("fine"));
    await expect(getRepairPlan()).rejects.toThrow("not a repair plan");
    fetchMock.mockResolvedValueOnce(json(null));
    await expect(previewBundle()).rejects.toThrow("not a bundle preview");
    fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }));
    await expect(previewBundle()).rejects.toMatchObject({ status: 502, message: "502 Bad Gateway" });
  });
});
