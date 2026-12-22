/** Budget B16 (docs/WAVEFORM_V2.md 6.2): a view of 5,000 rows is parsed and validated within 50 ms (gate 3 x, recorded). */
import { describe, expect, it } from "vitest";
import { VIEW_FORMAT, VIEW_VERSION, type WaveViewState } from "../model/types";
import { parseViewText, serializeView } from "../state/persist";

describe("view file budget", () => {
  it("W6-B16 parses and validates a view of 5,000 rows within the budget", () => {
    const view: WaveViewState = {
      format: VIEW_FORMAT, version: VIEW_VERSION, kind: "digital", key: "wave.vcd", timescale: "1 ps", fingerprint: "0123abcd",
      rows: Array.from({ length: 5000 }, (_, i) => ({ type: "signal", path: `TOP.tb.signal_${i}` })) as unknown as WaveViewState["rows"],
      viewport: { from: "0", to: "1000" }, cursors: { a: "5", b: null, active: "a", snap: true }, markers: [], layout: { nameWidth: 180, valueWidth: 96 },
    };
    const text = serializeView(view);
    parseViewText(text);
    const started = performance.now();
    const result = parseViewText(text);
    const ms = performance.now() - started;
    expect(result.state?.rows).toHaveLength(5000);
    console.log(`B16: 5,000 rows parsed and validated in ${ms.toFixed(1)} ms (50 ms, gate 150)`);
    expect(ms).toBeLessThan(150);
  });
});
