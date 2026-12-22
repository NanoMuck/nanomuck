// @vitest-environment jsdom
// Review finding data-4 (PRF-05): an overlaid run and a phase file get what the shared memory budget leaves. One that does
// not fit has no page of its own to offer a choice on: the document names it, and the paused parse is ended.
import { afterEach, describe, expect, it } from "vitest";
import { measureActions } from "../state/slices/analog-measure";
import { AnalogDocument } from "../ui/analog";
import type { OverlayCandidate } from "../ui/analog/overlay/runs";
import { BUDGET, openBudget, setCurrentBudget } from "../worker/cache";
import { RC_AC, RC_PHASE, RC_TRAN, dispatch, mountAnalog, until, type Mounted } from "./analog-doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; setCurrentBudget(BUDGET.fallback); });

const chips = (m: Mounted, kind: string) => [...m.host.querySelectorAll(`[data-chip="${kind}"]`)].map((e) => e.textContent);
const runs = (m: Mounted, status: string) => m.host.querySelectorAll(`.wave-runs [data-status="${status}"]`).length;
const run = (name: string): OverlayCandidate => ({ label: name, src: { text: RC_TRAN, name, key: name } });

describe("data-4 a file over the memory the open waveforms leave", { timeout: 30_000 }, () => {
  it("data-4: an overlaid run is named as not loaded, holds nothing and loads when chosen again", async () => {
    const other = run("ss.csv");
    const m = (mounted = await mountAnalog({ source: RC_TRAN, sourceName: "tt.csv", overlayCandidates: [other] }));
    const free = openBudget();
    setCurrentBudget(1024);
    await dispatch(m, measureActions.setRuns([other.src.key]));
    await until(() => runs(m, "failed") === 1);
    expect(runs(m, "loading")).toBe(0);
    expect(chips(m, "run-refused")).toEqual([expect.stringMatching(/^ss\.csv: Not loaded: needs .+ of memory, 1 KB free\. Close other waveforms/)]);
    setCurrentBudget(BUDGET.fallback);
    expect(openBudget()).toBe(free);
    await dispatch(m, measureActions.setRuns([]));
    await dispatch(m, measureActions.setRuns([other.src.key]));
    await until(() => runs(m, "ready") === 1);
    expect(chips(m, "run-refused")).toEqual([]);
  });

  it("data-4: a phase file that does not fit is named, and holds nothing", async () => {
    const alone = await mountAnalog({ source: RC_AC, sourceName: "ac.csv" });
    const free = openBudget();
    await alone.unmount();
    // The magnitude file opens first and gets its room; the phase file after it gets none.
    let opened = 0;
    const engine = { inline: true, budgetBytes: () => (opened++ === 0 ? BUDGET.fallback : 1024) };
    const m = (mounted = await mountAnalog(
      { source: RC_AC, sourceName: "ac.csv", companions: [{ name: "phase.csv", source: RC_PHASE }] },
      { component: (props) => <AnalogDocument {...props} env={{ ...props.env, engine }} /> },
    ));
    await until(() => chips(m, "phase-limit").length === 1);
    expect(chips(m, "phase-limit")[0]).toMatch(/^Phase not shown: phase\.csv needs .+, 1 KB is free\. Close other waveforms/);
    expect(m.store.getState().analog.traces.map((t) => t.name)).toEqual(["mag(v(out))"]);
    expect(openBudget()).toBe(free);
  });

  it("data-4: a phase file that fits is joined and nothing is said", async () => {
    const m = (mounted = await mountAnalog({ source: RC_AC, sourceName: "ac.csv", companions: [{ name: "phase.csv", source: RC_PHASE }] }));
    await until(() => m.store.getState().analog.traces.length === 2);
    expect(chips(m, "phase-limit")).toEqual([]);
  });
});
