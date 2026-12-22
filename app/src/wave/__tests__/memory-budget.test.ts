// Review finding data-4 (PRF-05): the open documents and overlay runs share one memory budget; a parse gets what is left.
import { afterEach, describe, expect, it } from "vitest";
import { BUDGET, PARSE_FLOOR, releaseBytes, holdBytes, setCurrentBudget } from "../worker/cache";
import { WaveEngine } from "../worker/engine";
import type { Request, WaveSession } from "../worker/protocol";
import { channelWorker, fakeFetch, type ChannelWorker } from "./engine-support";
import { generateShape } from "./support";

const GIB = 1024 ** 3;
const bytes = new TextEncoder().encode(generateShape("dense-scalar", 4000, 7).text);
const sessions: WaveSession[] = [];
const engines: WaveEngine[] = [];

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  for (const engine of engines.splice(0)) engine.close();
  setCurrentBudget(BUDGET.fallback);
});

function setup(status = 200) {
  const workers: ChannelWorker[] = [];
  const engine = new WaveEngine({
    createWorker: () => { const worker = channelWorker(); workers.push(worker); return worker; },
    fetch: status === 200 ? fakeFetch(bytes, { pieceBytes: 8192 }).fetch : async () => new Response("no", { status }),
  });
  engines.push(engine);
  /** The budget each parse was started with, in the order the parses started. */
  const budgets: number[] = [];
  const seen = new Set<Request>();
  const given = (): number[] => {
    for (const worker of workers) for (const request of worker.posted) if (request.type === "open" && !seen.has(request)) { seen.add(request); budgets.push(request.options.maxModelBytes); }
    return budgets;
  };
  const open = async (name: string, options: Parameters<WaveEngine["open"]>[1] = {}) => {
    const session = engine.open({ url: `/files/${name}`, name, key: name }, options);
    sessions.push(session);
    const model = await session.done();
    return { session, model, budget: given().at(-1)! };
  };
  return { engine, open, given };
}

describe("data-4 one memory budget for every waveform document", () => {
  it("data-4: each further parse gets the budget less what the open models hold; closing one gives its share back", async () => {
    setCurrentBudget(GIB);
    const { open } = setup();
    const a = await open("a.vcd");
    expect(a.budget).toBe(GIB);
    const held = a.model.stats.modelBytes;
    expect(held).toBeGreaterThan(10_000);
    const b = await open("b.vcd");
    expect(b.budget).toBe(GIB - held);
    const c = await open("c.vcd");
    expect(c.budget).toBe(GIB - held - b.model.stats.modelBytes);
    b.session.dispose();
    expect((await open("d.vcd")).budget).toBe(GIB - held - c.model.stats.modelBytes);
  });

  it("data-4: another pass over a document does not count the model it replaces", async () => {
    setCurrentBudget(GIB);
    const { open, given } = setup();
    const other = await open("other.vcd");
    const first = await open("more.vcd");
    const second = first.session.loadMore([]);
    sessions.push(second);
    await second.done();
    expect(given().at(-1)).toBe(GIB - other.model.stats.modelBytes);
    const again = await open("more.vcd", { replaces: second.id });
    expect(again.budget).toBe(GIB - other.model.stats.modelBytes - first.model.stats.modelBytes);
  });

  it("data-4: a small trace always opens, a stated budget stands, and a failed load holds nothing", async () => {
    setCurrentBudget(GIB);
    holdBytes(-1, 3 * GIB);
    try {
      expect((await setup().open("floor.vcd")).budget).toBe(PARSE_FLOOR);
      expect((await setup().open("stated.vcd", { maxModelBytes: 5 * GIB })).budget).toBe(5 * GIB);
    } finally { releaseBytes(-1); }
    for (const session of sessions.splice(0)) session.dispose();
    await expect(setup(404).open("missing.vcd")).rejects.toMatchObject({ code: "http" });
    expect((await setup().open("after.vcd")).budget).toBe(GIB);
  });
});
