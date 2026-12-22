// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { WaveformViewer, changeTimes, parseVcd, valueAt } from "./WaveformViewer";
import { installDom, press, texts, uninstallDom, until } from "../wave/__tests__/doc-support";

// Rewritten on purpose by W3b-1 (docs/WAVEFORM_V2.md 7.3): the SVG viewer is gone, so the assertions that pinned it (SVG text and
// title elements, the "in TOP.tb" toolbar span, "20 ns simulated", a focusable svg) now read the wave document: a canvas image with
// a name, a scope badge, name options with the full path as title, and the cursor slider that the arrow keys step.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const VCD = `$timescale 1ps $end
$scope module TOP $end
$scope module tb $end
$var wire 1 ! clk $end
$var wire 4 " count [3:0] $end
$upscope $end
$upscope $end
$enddefinitions $end
#0
0!
b0000 "
#5000
1!
#10000
0!
b0001 "
#20000
1!
`;

// SIG-13 leaves out a signal with at most one change after the initial dump, so the document test gives `count` more changes.
const VCD_UI = VCD.replace("#20000\n1!\n", '#15000\nb0010 "\n#20000\n1!\nb0011 "\n');

let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; uninstallDom(); });

describe("digital waveform viewer", () => {
  it("knows each signal's value at a time and every change time", () => {
    const data = parseVcd(VCD);
    const [clk, count] = data.signals;
    expect(valueAt(clk, 4999)).toBe("0");
    expect(valueAt(clk, 5000)).toBe("1");
    expect(valueAt(count, 15000)).toBe("0001");
    expect(changeTimes(data)).toEqual([0, 5000, 10000, 20000]);
  });

  it("shows time in real units, short names, and a cursor readout stepped with the keyboard", async () => {
    installDom();
    const host = document.createElement("div"); document.body.append(host);
    root = createRoot(host);
    await act(async () => { root!.render(<WaveformViewer source={VCD_UI} env={{ engine: { inline: true } }} />); });
    await until(() => host.querySelector('[role="slider"]') !== null);
    expect(host.querySelector('canvas[role="img"]')!.getAttribute("aria-label")).toBe("Simulation waveform, 2 signals over 20 ns");
    expect(host.querySelector(".wave-scope-badge")!.textContent).toBe("in TOP.tb");
    expect(texts(host, '[role="option"] .wave-row-name')).toEqual(["clk", "count [3:0]"]);        // common scope removed
    expect(host.querySelector('[role="option"]')!.getAttribute("title")).toBe("TOP.tb.clk");      // the full path is the tooltip
    const slider = host.querySelector('[role="slider"]')!;
    expect(slider.getAttribute("aria-valuetext")).toBe("5 ns");                                    // the first change after the initial dump
    await press(slider, "ArrowRight");
    const readout = host.querySelector(".wave-cursor-bar")!.textContent!;
    expect(readout).toContain("10 ns");
    expect(readout).toContain("clk = 0");
    expect(readout).toContain("count [3:0] = 0x1");
    await press(slider, "ArrowLeft");
    expect(host.querySelector(".wave-cursor-bar")!.textContent).toContain("clk = 1");
    expect(host.querySelector('svg[role="img"], svg text')).toBeNull();                              // the SVG waveform is gone (the (i) icon is an svg)
  });
});
