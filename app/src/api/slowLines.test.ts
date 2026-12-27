import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./client";
import { getReadiness } from "./readinessClient";
import { SLOW_LINES, askInLine, forgetLines } from "./slowLines";
import { TOOLCHAIN_TIMEOUT_MS, getToolchains } from "./toolchainClient";

const TOOL = "/api/v1/tools/verilator", slow = ["/api/v1/tools", "/api/v1/flows/adapters?descriptorPath=a", TOOL, "/api/v1/pdks", "/api/v1/tools/ngspice?descriptorPath=C%3A%5Ca.nanomuck", "/api/v1/tools/cace"];
const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

/** Questions that have no answer until `say`, in the order in which they were sent. */
function service() {
  const sent: string[] = [], open: { path: string; say: (body: unknown) => void; fail: (reason: Error) => void }[] = [];
  const ask = (path: string) => () => { sent.push(path); return new Promise<Response>((done, failed) => { open.push({ path, say: body => done(answer(body)), fail: failed }); }); };
  return { sent, open, ask, line: (path: string, init?: RequestInit) => askInLine(path, init, ask(path)) };
}
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

beforeEach(() => { forgetLines(); vi.unstubAllGlobals(); });

describe("questions that ask Linux", () => {
  it("leave lines free for opening, saving and starting: at most three go at a time, the others wait in their order", async () => {
    const { sent, open, line } = service();
    for (const path of slow) void line(path).catch(() => undefined);
    expect(sent).toEqual(slow.slice(0, SLOW_LINES));
    // What a person does goes at once, also a tool that is started or asked about its window.
    const quick: [string, RequestInit?][] = [["/api/v1/projects/file?root=a"], ["/api/v1/jobs?root=a"], ["/api/v1/characterization/conditions?descriptorPath=a"], ["/api/v1/tools/embedded/x"], ["/api/v1/tools/launch", { method: "POST" }], [TOOL, { method: "POST" }], ["/api/v1/runtime/wsl"],
      // These read files of Windows only.
      ["/api/v1/targets/tinytapeout?descriptorPath=a"], ["/api/v1/targets/waferspace?descriptorPath=a"], ["/api/v1/experiments/catalogue?descriptorPath=a"], ["/api/v1/readiness?appVersion=1"]];
    for (const [path, init] of quick) void line(path, init);
    expect(sent.slice(SLOW_LINES)).toEqual(quick.map(([path]) => path));
    open[1]!.say({}); await settle();
    expect(sent.at(-1)).toBe(slow[3]);
    open[0]!.fail(new TypeError("no connection")); await settle();
    expect(sent.at(-1)).toBe(slow[4]);
  });
  it("one that failed gives its line back, and the person who asked hears it", async () => {
    const { sent, open, line } = service();
    const first = line(slow[0]!); for (const path of slow.slice(1)) void line(path);
    open[0]!.fail(new TypeError("no connection"));
    await expect(first).rejects.toThrow("no connection");
    expect(sent).toHaveLength(SLOW_LINES + 1);
    // A question that could not even be sent takes no line for ever.
    forgetLines();
    for (let i = 0; i < SLOW_LINES; i++) await expect(askInLine(TOOL, undefined, () => { throw new Error("not sent"); })).rejects.toThrow("not sent");
    void line("/api/v1/tools/yosys"); expect(sent.at(-1)).toBe("/api/v1/tools/yosys");
  });
  it("the same question that still waits is asked once, and both get the answer", async () => {
    const { sent, open, line } = service();
    for (const path of [slow[0]!, slow[1]!, slow[3]!]) void line(path);
    const both = [line(TOOL), line(TOOL)].map(async one => (await one).json());
    open[0]!.say({}); await settle();
    expect(sent.filter(path => path === TOOL)).toHaveLength(1);
    // It is on its way now. A third one can know something newer, for example a tool that was just installed.
    void line(TOOL);
    open.find(one => one.path === TOOL)!.say({ available: true });
    expect(await Promise.all(both)).toEqual([{ available: true }, { available: true }]);
    await settle();
    expect(sent.filter(path => path === TOOL)).toHaveLength(2);
  });
  it("one that is called off while it waits is never sent and takes no line", async () => {
    const { sent, open, line } = service(), stop = new AbortController();
    for (const path of slow.slice(0, 3)) void line(path);
    const off = line(slow[3]!, { signal: stop.signal }); void line(slow[4]!);
    stop.abort(new DOMException("gone", "AbortError"));
    await expect(off).rejects.toThrow("gone");
    open[0]!.say({}); await settle();
    expect(sent).toEqual([...slow.slice(0, 3), slow[4]]);
    await expect(line(TOOL, { signal: stop.signal })).rejects.toThrow("gone");
  });
});

it("the window itself keeps lines free: a file opens while four tools do not answer", async () => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => { const path = String(url).replace(/^https?:\/\/[^/]+/, ""); sent.push(path); return path.includes("/projects/file") ? Promise.resolve(answer({ content: "module a;" })) : new Promise(() => undefined); }));
  for (const ask of [() => api.toolchainStatus(), () => api.verilatorStatus(), () => api.ngspiceStatus(), () => api.caceStatus(), () => getReadiness({})]) void ask().catch(() => undefined);
  expect(sent).toHaveLength(SLOW_LINES + 1);
  await api.readFile("C:/a", "src/a.sv");
  expect(sent).toHaveLength(SLOW_LINES + 2);
});

it("the readiness check says after its time that Linux does not answer, also when three tool questions never end", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_done, failed) => { init?.signal?.addEventListener("abort", () => failed(init.signal!.reason)); })));
    for (const ask of [() => api.toolchainStatus(), () => api.verilatorStatus(), () => api.ngspiceStatus()]) void ask().catch(() => undefined);
    let said = ""; void getReadiness({}).catch((reason: Error) => { said = reason.message; });
    await vi.advanceTimersByTimeAsync(71_000);
    expect(said).toContain("did not answer the readiness check in time");
  } finally { vi.useRealTimers(); }
});

it("the question for the tool versions ends after its time, in the line and after it is sent", async () => {
  vi.useFakeTimers();
  try {
    let say = (_: Response) => {};
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => new Promise<Response>((done, failed) => { if (!String(url).includes("toolchains")) say = done; init?.signal?.addEventListener("abort", () => failed(init.signal!.reason)); })));
    for (const ask of [() => api.toolchainStatus(), () => api.verilatorStatus(), () => api.ngspiceStatus()]) void ask().catch(() => undefined);
    const ask = () => { const now = { said: "" }; void getToolchains().catch((reason: Error) => { now.said = reason.message; }); return now; };
    // Three tool questions never end: it does not wait for ever.
    const never = ask();
    await vi.advanceTimersByTimeAsync(TOOLCHAIN_TIMEOUT_MS - 1_000); expect(never.said).toBe("");
    await vi.advanceTimersByTimeAsync(2_000); expect(never.said).toContain("did not answer the toolchain check in time");
    // One of them ends late: the question has its whole time from then on.
    const late = ask();
    await vi.advanceTimersByTimeAsync(TOOLCHAIN_TIMEOUT_MS - 10_000); say(answer({ available: true }));
    await vi.advanceTimersByTimeAsync(TOOLCHAIN_TIMEOUT_MS - 1_000); expect(late.said).toBe("");
    await vi.advanceTimersByTimeAsync(2_000); expect(late.said).toContain("did not answer the toolchain check in time");
  } finally { vi.useRealTimers(); }
});
