// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import type { RowView } from "../state/selectors";
import { RowList } from "../ui/RowList";
import { ValueColumn } from "../ui/ValueColumn";
import { geometryFor } from "../state/selectors";
import mvAccel from "../../../e2e/fixtures/wave/real/mv_accel.vcd?raw";
import { VCD_2, VCD_XZ, click, mountDocument, press, texts, type Mounted } from "./doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; });

describe("W3b1-A1 the document contract (ACC-03, MRK-01, SIG-07, FMT-01)", () => {
  it("W3b1-A1 the canvas is a named image that cannot take focus; the cursor is the one slider", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const canvas = mounted.host.querySelector('[role="img"]')!;
    expect(canvas.tagName).toBe("CANVAS");
    expect(canvas.getAttribute("aria-label")).toBe("Simulation waveform, 2 signals over 20 ns");
    expect(canvas.hasAttribute("tabindex")).toBe(false);
    const slider = mounted.host.querySelector('[role="slider"]')!;
    expect(slider.getAttribute("aria-label")).toBe("Cursor time");
    expect(slider.getAttribute("tabindex")).toBe("0");
    expect(slider.getAttribute("aria-orientation")).toBe("horizontal");
    expect(slider.getAttribute("aria-valuetext")).toBe("5 ns");
    expect(slider.getAttribute("aria-valuenow")).toBe("5");
    expect(slider.getAttribute("aria-valuemax")).toBe("20");
    expect(mounted.host.querySelectorAll('[tabindex="0"]').length).toBeGreaterThan(0);
    expect(mounted.host.querySelectorAll('canvas[tabindex]').length).toBe(0);
  });

  it("W3b1-A1 the cursor bar is one line: the time and at most four name = value pairs", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const bar = mounted.host.querySelector(".wave-cursor-bar")!;
    expect(bar.textContent).toContain("Cursor 5 ns");
    expect(texts(bar, ".wave-pair")).toEqual(["clk = 1", "count [3:0] = 0x1"]);
    // Six signals: four pairs and "+2 more".
    await mounted.unmount();
    const header = Array.from({ length: 6 }, (_, i) => `$var wire 1 ${String.fromCharCode(33 + i)} s${i} $end`).join("\n");
    const body = [0, 5, 10, 15].map((t, k) => `#${t}\n${Array.from({ length: 6 }, (_, i) => `${(k + i) & 1}${String.fromCharCode(33 + i)}`).join("\n")}`).join("\n");
    mounted = await mountDocument({ source: `$timescale 1ns $end\n$scope module top $end\n${header}\n$upscope $end\n$enddefinitions $end\n${body}\n` });
    const six = mounted.host.querySelector(".wave-cursor-bar")!;
    expect(six.querySelectorAll(".wave-pair").length).toBe(5);
    expect(texts(six, ".wave-pair")[4]).toBe("+2 more");
    // The items that fit are the cursor time and the four pairs; "+N more" stands beside them and is never clipped away.
    expect(six.querySelector(".wave-fit")!.children.length).toBe(1 + 4);
    expect(six.children.length).toBe(2);
  });

  it("W3b1-A1 values: hex, decimal, x and z in the value column; arrows step the readout", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const host = mounted.host;
    const slider = host.querySelector('[role="slider"]')!;
    expect(texts(host, ".wave-value")).toEqual(["1", "0x1"]);
    await press(slider, "ArrowRight");
    expect(slider.getAttribute("aria-valuetext")).toBe("10 ns");
    expect(texts(host, ".wave-value")).toEqual(["0", "0x2"]);
    expect(host.querySelector(".wave-cursor-bar")!.textContent).toContain("count [3:0] = 0x2");
    await press(slider, "ArrowLeft");
    expect(slider.getAttribute("aria-valuetext")).toBe("5 ns");
    expect(host.querySelector(".wave-cursor-bar")!.textContent).toContain("clk = 1");
    // R on the selected bus cycles its radix: hex, then unsigned decimal.
    await press(slider, "ArrowRight");
    const option = [...host.querySelectorAll('[role="option"]')].find((o) => o.textContent === "count [3:0]")!;
    await click(option);
    await press(option, "r");
    expect(texts(host, ".wave-value")).toEqual(["0", "2"]);
    await press(option, "R", { shiftKey: true });
    expect(texts(host, ".wave-value")).toEqual(["0", "0x2"]);
  });

  it("W3b1-A1 x and z read x and z, never 0", async () => {
    mounted = await mountDocument({ source: VCD_XZ });
    const host = mounted.host;
    const slider = host.querySelector('[role="slider"]')!;
    expect(slider.getAttribute("aria-valuetext")).toBe("5 ns");
    expect(texts(host, ".wave-value")).toEqual(["x", "0xx"]);
    expect(host.querySelectorAll(".wave-value.is-unknown").length).toBe(2);
    await press(slider, "ArrowRight");
    expect(texts(host, ".wave-value")).toEqual(["z", "0xz"]);
  });

  it("W3b1-A1 a name is a React text node: markup in a signal name stays text", async () => {
    mounted = await mountDocument({ source: VCD_2.replace("clk", "<img src=x onerror=alert(1)>").replace("$var wire 1 ! <img src=x onerror=alert(1)> $end", "$var wire 1 ! evil $end") });
    expect(mounted.host.querySelector("img")).toBeNull();
  });
});

describe("W3b1-B10 the number of DOM elements does not depend on the data", () => {
  it("W3b1-B10 the default document of a real trace stays under 600 elements", async () => {
    mounted = await mountDocument({ source: mvAccel });
    const count = mounted.host.querySelectorAll("*").length;
    expect(count).toBeLessThanOrEqual(600);
    // 24 rows are in the view; only the ones that fit the pane are in the DOM.
    expect(mounted.store.getState().edits.present.rows.length).toBe(15);
    const options = mounted.host.querySelectorAll('[role="option"]').length;
    expect(options).toBeGreaterThanOrEqual(8);
    expect(options).toBeLessThanOrEqual(12);
  });

  it("W3b1-B10 20,000 rows draw only the rows in view", async () => {
    const views: RowView[] = Array.from({ length: 20000 }, (_, i) => ({
      key: `top.s${i}`, index: i, depth: 0, kind: "signal", path: `top.s${i}`, scopePath: "top", label: `s${i}`, decl: i, store: null, width: 1, radix: undefined,
      names: null, color: (i % 8) + 1, alias: false, missing: false, collapsed: false,
    }));
    const geometry = geometryFor({ width: 400, height: 300 }, 32 * 10000, views.length);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const none = () => undefined;
    await act(async () => {
      root.render(
        <div>
          <RowList
            views={views} labels={views.map((v) => v.label)} badge="top" geometry={geometry} width={160} selected={new Set()} active={null}
            onSelect={none} onActivate={none} onRadix={none} onColor={none} onRemove={none} onCopyPath={none} onScroll={none}
          />
          <ValueColumn views={views} geometry={geometry} width={96} value={() => ({ text: "0", unknown: false })} selected={new Set()} />
        </div>,
      );
    });
    expect(host.querySelectorAll("*").length).toBeLessThanOrEqual(600);
    expect(host.querySelectorAll('[role="option"]').length).toBeLessThan(20);
    expect(host.querySelector('[role="option"] .wave-row-name')!.textContent).toBe("s10000");
    await act(async () => root.unmount());
    host.remove();
  });
});
