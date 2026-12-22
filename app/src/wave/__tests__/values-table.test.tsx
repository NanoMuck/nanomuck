// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { announcementText } from "../ui/ValuesTable";
import { VCD_2, click, mountDocument, press, texts, type Mounted } from "./doc-support";
import { makeVcd, names } from "./tree-support";

let mounted: Mounted | null = null;
afterEach(async () => { vi.useRealTimers(); await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const cells = (table: Element) => [...table.querySelectorAll("tbody tr")].map((tr) => [...tr.children].map((c) => c.textContent));
const slider = (host: HTMLElement) => host.querySelector('[role="slider"]')!;

describe("W3b2-A5 the values table, the change list and the live region (ACC-03)", () => {
  it("W3b2-A5 T swaps the canvas for two tables with the stated caption and columns, and swaps back", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const host = mounted.host;
    expect(host.querySelectorAll("table").length).toBe(0);
    expect(host.querySelector('canvas[role="img"]')).not.toBeNull();
    await press(slider(host), "t");
    expect(host.querySelector('canvas[role="img"]')).toBeNull();
    const values = host.querySelector('table[data-table="values"]')!;
    expect(values.querySelector("caption")!.textContent).toBe("Values at 5 ns");
    expect(texts(values, "thead th")).toEqual(["Signal", "Value", "Changed", "Next change"]);
    expect(cells(values)).toEqual([["clk", "1", "5 ns", "10 ns"], ["count [3:0]", "0x1", "5 ns", "10 ns"]]);
    const changes = host.querySelector('table[data-table="changes"]')!;
    expect(changes.querySelector("caption")!.textContent).toBe("Changes of clk in view");
    expect(texts(changes, "thead th")).toEqual(["Time", "Value"]);
    expect(cells(changes).map((row) => row[0])).toEqual(["0 ns", "5 ns", "10 ns", "15 ns", "20 ns"]);
    // The slider stays the one focusable control of the pane, and a change time moves the cursor.
    expect(host.querySelectorAll('.wave-table-pane [role="slider"]').length).toBe(1);
    await click(changes.querySelector('button[aria-label="Go to 15 ns"]')!);
    expect(slider(host).getAttribute("aria-valuetext")).toBe("15 ns");
    expect(host.querySelector('table[data-table="values"] caption')!.textContent).toBe("Values at 15 ns");
    await press(slider(host), "t");
    expect(host.querySelectorAll("table").length).toBe(0);
    expect(host.querySelector('canvas[role="img"]')).not.toBeNull();
  });

  it("W3b2-A5 each table shows at most 100 rows with Show more, and the document stays small (B10)", async () => {
    mounted = await mountDocument({ source: makeVcd({ scopes: [{ name: "top", signals: names("s", 150) }], steps: 130 }) });
    const host = mounted.host;
    mounted.store.dispatch({ type: "rows/add", rows: names("s", 150).map((name) => ({ type: "signal" as const, path: `top.${name}` })) });
    await act(async () => { mounted!.frames.flush(); });
    const closed = host.querySelectorAll("*").length;
    expect(closed).toBeLessThanOrEqual(600);
    await press(slider(host), "t");
    const rowsOf = (kind: string) => host.querySelectorAll(`table[data-table="${kind}"] tbody tr`).length;
    expect(rowsOf("values")).toBe(100);
    expect(rowsOf("changes")).toBe(100);
    console.info(`W3b2-B10 tables closed ${closed} elements; both tables open ${host.querySelectorAll("*").length} elements (100 + 100 rows)`);
    await click(host.querySelector('[data-action="more-values"]')!);
    expect(rowsOf("values")).toBe(150);
    await click(host.querySelector('[data-action="more-changes"]')!);
    expect(rowsOf("changes")).toBe(131);
    expect(host.querySelector('[data-action="more-changes"]')).toBeNull();
  });

  it("W3b2-A5 the live region says the time and the changed values once, after 300 ms of quiet", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const host = mounted.host;
    const region = host.querySelector('[data-live="true"]')!;
    expect(region.getAttribute("aria-live")).toBe("polite");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); }); // the first reading is only remembered
    expect(region.textContent).toBe("");
    vi.useFakeTimers();
    await press(slider(host), "ArrowRight");
    await press(slider(host), "ArrowRight");
    await press(slider(host), "ArrowRight");
    await act(async () => { vi.advanceTimersByTime(299); });
    expect(region.textContent).toBe("");
    await act(async () => { vi.advanceTimersByTime(2); });
    expect(region.textContent).toBe("20 ns: clk = 0, count [3:0] = 0x4");
    await press(slider(host), "ArrowLeft");
    await act(async () => { vi.advanceTimersByTime(299); });
    expect(region.textContent).toBe("20 ns: clk = 0, count [3:0] = 0x4");
    await act(async () => { vi.advanceTimersByTime(2); });
    expect(region.textContent).toBe("15 ns: clk = 1, count [3:0] = 0x3");
    expect(announcementText("1 ns", [])).toBe("1 ns");
    expect(announcementText("1 ns", names("v", 6).map((label) => ({ label, value: "1" })))).toBe("1 ns: v0 = 1, v1 = 1, v2 = 1, v3 = 1, +2 more");
  });
});
