// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { click, mountDocument, pointer, press, VCD_2, type Mounted } from "./doc-support";
import { timeToX } from "../view/viewport";
import { cursorLine, dispatch, key, makeSimpleVcd, messageOf, selectKeys, setCursor } from "./digital-support";
import { typeInto } from "./tree-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const markersOf = (m: Mounted) => m.store.getState().markers;
const cell = (host: ParentNode): string[][] => [...host.querySelectorAll("table.wave-table tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent ?? ""));

describe("W4-A4 named markers (MRK-03, MRK-06, NAV-04)", () => {
  it("W4-A4 M adds a marker at the cursor, F2 renames it in the table, Delete removes it", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    expect(store.getState().cursors.a).toBe(5);
    await key(host, "m");
    expect(markersOf(mounted)).toEqual([{ name: "M1", time: 5 }]);
    expect(store.getState().digital.markerSel).toBe(0);
    expect(messageOf(host)).toBe("Added marker M1");
    // M on the same time selects the marker that is there instead of adding a second one.
    await key(host, "m");
    expect(markersOf(mounted).length).toBe(1);
    expect(messageOf(host)).toBe("Marker M1 is already here");

    await key(host, "F2");
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Marker name"]')!;
    expect(document.activeElement).toBe(field);
    field.value = "reset release";
    await press(field, "Enter");
    expect(markersOf(mounted)[0]!.name).toBe("reset release");
    expect(host.querySelector('input[aria-label="Marker name"]')).toBeNull();

    await key(host, "Delete");
    expect(markersOf(mounted)).toEqual([]);
    expect(store.getState().digital.markerSel).toBeNull();
    expect(messageOf(host)).toBe("Removed marker reset release");
  });

  it("W4-A4 rows and a marker are never selected together: Delete removes what was selected last, Esc clears the marker", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    await key(host, "m");
    await selectKeys(store, ["top.clk"]);
    expect(store.getState().digital.markerSel).toBeNull();
    await key(host, "Delete");
    expect(markersOf(mounted).length).toBe(1);
    expect(store.getState().edits.present.rows.map((r) => (r.type === "signal" ? r.path : r.type))).toEqual(["top.count"]);
    await key(host, "M", { shiftKey: true });
    await click(host.querySelector<HTMLElement>("table.wave-table tbody button")!);
    expect(store.getState().digital.markerSel).toBe(0);
    expect(store.getState().selection).toEqual([]);
    await key(host, "Escape");
    expect(store.getState().digital.markerSel).toBeNull();
    expect(markersOf(mounted).length).toBe(1);
  });

  it("W4-A4 [ and ] and , and . jump to the previous and next marker, also by the physical key on a German layout", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    for (const t of [5, 10, 15]) { await setCursor(store, t); await key(host, "m"); }
    expect(markersOf(mounted).map((m) => m.name)).toEqual(["M1", "M2", "M3"]);
    await setCursor(store, 10);
    await key(host, "]");
    expect(store.getState().cursors.a).toBe(15);
    expect(store.getState().digital.markerSel).toBe(2);
    expect(messageOf(host)).toBe("M3 at 15 ns");
    await key(host, "]");
    expect(messageOf(host)).toBe("No later marker");
    await key(host, "[");
    expect(store.getState().cursors.a).toBe(10);
    await key(host, ",");
    expect(store.getState().cursors.a).toBe(5);
    await key(host, ".");
    expect(store.getState().cursors.a).toBe(10);
    // de-DE: the key at the US bracket position types a letter, the physical code still works.
    await key(host, "ü", { code: "BracketLeft" });
    expect(store.getState().cursors.a).toBe(5);
    await key(host, "[");
    expect(messageOf(host)).toBe("No earlier marker");
    expect(store.getState().cursors.a).toBe(5);
  });

  it("W4-A4 go to time takes a time with a unit, a plain number in the view's unit or a marker name, and says what it cannot read", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    await dispatch(store, { type: "markers/set", markers: [{ name: "reset release", time: 15 }] });
    const go = async (text: string): Promise<HTMLInputElement | null> => {
      await key(host, "g");
      const input = host.querySelector<HTMLInputElement>('input[aria-label="Time"]')!;
      expect(document.activeElement).toBe(input);
      await typeInto(input, text);
      await press(input, "Enter");
      return host.querySelector<HTMLInputElement>('input[aria-label="Time"]');
    };
    expect(await go("12 ns")).toBeNull();
    expect(store.getState().cursors.a).toBe(12);
    expect(await go("0.01us")).toBeNull();
    expect(store.getState().cursors.a).toBe(10);
    expect(await go("0.016 µs")).toBeNull();
    expect(store.getState().cursors.a).toBe(16);
    expect(await go("7")).toBeNull();
    expect(store.getState().cursors.a).toBe(7);
    expect(await go("Reset Release")).toBeNull();
    expect(store.getState().cursors.a).toBe(15);
    // Anything else changes nothing and the box stays open with the message.
    const still = await go("soon");
    expect(still).not.toBeNull();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("Not a time (try 120 ns)");
    expect(still!.getAttribute("aria-invalid")).toBe("true");
    expect(store.getState().cursors.a).toBe(15);
    await press(still!, "Escape");
    expect(host.querySelector('input[aria-label="Time"]')).toBeNull();
  });

  it("a plain number counts in the unit of the ruler, which stands beside the field, and a time after the end says where the wave ends", async () => {
    mounted = await mountDocument({ source: makeSimpleVcd([{ id: "!", name: "clk" }], [[0, ["0!"]], [3_600_010, ["1!"]], [10_000_000, ["0!"]]]) });
    const { host, store } = mounted;
    const open = async (): Promise<HTMLInputElement> => { await key(host, "g"); return host.querySelector<HTMLInputElement>('input[aria-label="Time"]')!; };
    const unit = () => host.querySelector(".wave-goto-unit")!.textContent;
    let input = await open();
    expect(input.size, "the example is not cut off").toBeGreaterThanOrEqual(input.placeholder.length);
    expect(unit()).toBe("A number alone means ms.");
    await typeInto(input, "3");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(3_000_000);
    // 400 ns late in the wave: the ruler still counts in ms.
    await dispatch(store, { type: "view/set", view: { from: 3_600_000, to: 3_600_400 } });
    input = await open();
    expect(unit()).toBe("A number alone means ms.");
    await typeInto(input, "3.6002");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(3_600_200);
    expect(cursorLine(host)).toBe("Cursor 3.6002 ms");
    await setCursor(store, 3_600_013);
    expect(cursorLine(host)).toBe("Cursor 3.600013 ms");
    input = await open();
    await typeInto(input, "99 ms");
    await press(input, "Enter");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("The wave ends at 10 ms.");
    expect(host.querySelector('input[aria-label="Time"]')).not.toBeNull();
    expect(store.getState().cursors.a).toBe(3_600_013);
    await typeInto(input, "10 ms");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(10_000_000);
  });

  it("two markers and the flags of a narrow view keep their own numbers", async () => {
    mounted = await mountDocument({ source: makeSimpleVcd([{ id: "!", name: "clk" }], [[0, ["0!"]], [10_000_000, ["1!"]]]) });
    const { host, store } = mounted;
    await dispatch(store, { type: "view/set", view: { from: 4_530_500, to: 4_530_540 } }, { type: "markers/set", markers: [{ name: "M1", time: 4_530_511 }, { name: "M2", time: 4_530_512 }] });
    await setCursor(store, 4_530_513);
    await setCursor(store, 4_530_514, "b");
    expect(cursorLine(host)).toMatch(/^A 4\.530513 ms {2}B 4\.530514 ms {2}Δ 1 ns/);
    await key(host, "M", { shiftKey: true });
    expect([...host.querySelectorAll("[data-marker] .wave-link")].map((el) => el.textContent)).toEqual(["4.530511 ms", "4.530512 ms"]);
  });

  it("W4-A4 a key is matched by the character it types before the physical key: ? on a US layout opens the sheet, / opens the filter", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host } = mounted;
    await key(host, "?", { code: "Slash", shiftKey: true });
    expect(document.body.querySelector('[role="dialog"]')!.querySelector("h2")!.textContent).toBe("Keyboard and pointer");
    await press(document.body.querySelector<HTMLElement>('[role="dialog"]')!, "Escape");
    await key(host, "/", { code: "Slash" });
    expect(host.querySelector('input[aria-label="Filter signals"]')).not.toBeNull();
  });

  it("W4-A4 a marker flag on the ruler is dragged to move it and clicked to select it", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    await dispatch(store, { type: "markers/set", markers: [{ name: "a", time: 10 }] });
    const pane = host.querySelector<HTMLElement>(".wave-pane")!;
    const { view, pane: size } = store.getState();
    const at = (t: number) => timeToX(view, size.width, t);
    await pointer(pane, "pointerdown", { clientX: at(10), clientY: 12 });
    await pointer(pane, "pointermove", { clientX: at(15), clientY: 12 });
    await pointer(pane, "pointerup", { clientX: at(15), clientY: 12 });
    expect(markersOf(mounted)).toEqual([{ name: "a", time: 15 }]);
    expect(store.getState().digital.markerSel).toBe(0);
    expect(store.getState().cursors.a).toBe(5);
    await selectKeys(store, ["top.clk"]);
    await pointer(pane, "pointerdown", { clientX: at(15), clientY: 12 });
    await pointer(pane, "pointerup", { clientX: at(15), clientY: 12 });
    expect(store.getState().digital.markerSel).toBe(0);
    expect(store.getState().selection).toEqual([]);
    expect(store.getState().cursors.a).toBe(5);
  });

  it("W4-A4 there are at most 200 markers", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    await dispatch(store, { type: "markers/set", markers: Array.from({ length: 200 }, (_, i) => ({ name: `m${i}`, time: 100 + i })) });
    await setCursor(store, 5);
    await key(host, "m");
    expect(markersOf(mounted).length).toBe(200);
    expect(messageOf(host)).toBe("At most 200 markers");
  });

  it("W4-A4 the marker table lists name, time and both deltas, a click moves the cursor, and Copy as text puts tab-separated lines on the clipboard", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (text: string) => { copied.push(text); return Promise.resolve(); } } });
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    await dispatch(store, { type: "markers/set", markers: [{ name: "a", time: 5 }, { name: "b", time: 10 }, { name: "c", time: 20 }] });
    await setCursor(store, 10);
    await key(host, "M", { shiftKey: true });
    expect([...host.querySelectorAll("table.wave-table thead th")].map((th) => th.textContent)).toEqual(["Name", "Time", "Δ previous", "Δ cursor"]);
    expect(cell(host)).toEqual([["a", "5 ns", "-", "-5 ns"], ["b", "10 ns", "+5 ns", "0 ns"], ["c", "20 ns", "+10 ns", "+10 ns"]]);
    await click(host.querySelector<HTMLElement>('tr[data-marker="2"] button')!);
    expect(store.getState().cursors.a).toBe(20);
    expect(store.getState().digital.markerSel).toBe(2);
    await click(host.querySelector<HTMLElement>('[data-marker-action="copy"]')!);
    expect(copied).toEqual(["Name\tTime\tΔ previous\tΔ cursor\na\t5 ns\t-\t-15 ns\nb\t10 ns\t+5 ns\t-10 ns\nc\t20 ns\t+10 ns\t0 ns"]);
    expect(messageOf(host)).toBe("Copied 3 markers");
    await key(host, "M", { shiftKey: true });
    expect(host.querySelector("table.wave-table")).toBeNull();
  });

  it("W4-A4 the table shows 100 rows and a Show more row", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const { host, store } = mounted;
    await dispatch(store, { type: "markers/set", markers: Array.from({ length: 150 }, (_, i) => ({ name: `m${i + 1}`, time: i })) });
    await key(host, "M", { shiftKey: true });
    expect(host.querySelectorAll("table.wave-table tbody tr[data-marker]").length).toBe(100);
    const more = host.querySelector<HTMLElement>('[data-marker-action="more"]')!;
    expect(more.textContent).toBe("Show more");
    await click(more);
    expect(host.querySelectorAll("table.wave-table tbody tr[data-marker]").length).toBe(150);
    expect(host.querySelector('[data-marker-action="more"]')).toBeNull();
  });
});
