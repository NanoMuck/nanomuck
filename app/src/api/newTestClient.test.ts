import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HTTP_BASE } from "./client";
import { newTest } from "./newTestClient";
import { whenWritten } from "./written";

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ask = () => newTest("C:/my chips/a.nanomuck", "counter", "my_test");
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

it("asks for the text of one test, and counts as no change of the project", async () => {
  const written = vi.fn(), stop = whenWritten(written), answer = { text: "module my_test;\nendmodule\n", module: "counter", from: "pins", unread: null, clocks: ["clk"], resets: [] };
  fetchMock.mockResolvedValueOnce(json(answer));
  expect(await ask()).toEqual(answer);
  const [url, init] = fetchMock.mock.calls[0]!;
  expect([url, init!.method, JSON.parse(init!.body as string)]).toEqual([`${HTTP_BASE}/api/v1/projects/new-test`, "POST", { descriptorPath: "C:/my chips/a.nanomuck", module: "counter", test: "my_test" }]);
  expect(init!.signal).toBeInstanceOf(AbortSignal); // it does not wait for ever
  expect(written).not.toHaveBeenCalled();
  stop();
});

it("says the words of the service, and that there is no answer", async () => {
  fetchMock.mockResolvedValueOnce(json({ detail: "'class' is a word of the language. Choose another name." }, 400));
  await expect(ask()).rejects.toThrow("'class' is a word of the language. Choose another name.");
  fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(ask()).rejects.toThrow("NanoMuck's service does not answer. Try again in a moment.");
  fetchMock.mockResolvedValueOnce(json({ text: 3 }));
  await expect(ask()).rejects.toThrow("The answer of NanoMuck's service has no text.");
});
