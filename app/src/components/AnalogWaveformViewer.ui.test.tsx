// @vitest-environment jsdom
// Rewritten on purpose by W5a: the SVG plot is gone (docs/WAVEFORM_V2.md 5.2, 7.3). What these tests pinned stays pinned on the
// new document: SI labels on the axes and in the cursor readout, frequency in Hz and phase in plain degrees.
import { afterEach, describe, expect, it } from "vitest";
import { cursors, labels, mountAnalog, press, type Mounted } from "../wave/__tests__/analog-doc-support";
import { AnalogWaveformViewer } from "./AnalogWaveformViewer";

let m: Mounted | null = null;
afterEach(async () => { await m?.unmount(); m = null; });
const render = (source: string) => mountAnalog({ source }, { component: (props) => <AnalogWaveformViewer {...props} source={props.source!} /> });

describe("analog plot labels", () => {
  it("labels a transient in SI units, including the cursor readout", async () => {
    const rows = ["time,v(out)", ...Array.from({ length: 11 }, (_, i) => `${i * 1e-4},${(i * 0.18).toFixed(3)}`)];
    m = await render(rows.join("\n"));
    const drawn = labels(await m.repaint());
    expect(drawn).toContain("µs");                              // one unit for the linear ruler (200 µs ...), never 5.00e-4
    expect(drawn).toContain("400");
    expect(drawn.some((text) => /e-\d/.test(text))).toBe(false);
    expect(drawn.some((text) => /^1(\.\d+)? V$/.test(text))).toBe(true);
    await cursors(m, 5e-4);
    expect(m.host.querySelector(".wave-cursor-bar")!.textContent).toContain("Cursor 500 µs");
    expect(m.host.querySelector(".wave-cursor-bar")!.textContent).toContain("v(out) = 900 mV");
    expect(m.host.querySelector("svg.wave-canvas")).toBeNull();
  });

  it("keeps phase in plain degrees and frequency in Hz", async () => {
    m = await render("frequency_hz,phase_deg(v(out))\n1,-0.5\n1000,-45\n1000000,-89.9");
    const drawn = labels(await m.repaint());
    expect(drawn).toContain("1 kHz");
    expect(drawn.some((text) => / deg$/.test(text) && !/[µm]deg/.test(text))).toBe(true);
  });
});
