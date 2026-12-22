// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { timeToX } from "../view/viewport";
import { click, mountDocument, pointer, press, texts, type Mounted } from "./doc-support";
import { key, makeVcdRaw, messageOf, rowMenu, selectKeys, setCursor, waits } from "./digital-support";
import { typeInto } from "./tree-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const STATE = "top.state [2:0]";
/** `state` walks 0, 1, 2, 3, x, 1, 0; `go` toggles so both rows are default rows. */
const VCD = makeVcdRaw(["$var wire 3 ! state [2:0] $end", '$var wire 1 " go $end'], [
  [0, ["b000 !", '0"']], [10, ["b001 !", '1"']], [20, ["b010 !"]], [30, ["b011 !"]], [40, ["bxxx !", '0"']], [60, ["b001 !"]], [70, ["b000 !"]],
]);

const dialog = (): HTMLElement | null => document.body.querySelector<HTMLElement>('[role="dialog"]');
async function typeArea(area: HTMLTextAreaElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => { setter.call(area, value); area.dispatchEvent(new Event("input", { bubbles: true })); });
}
const buttonOf = (root: ParentNode, label: string): HTMLElement => [...root.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === label)!;
const values = (host: ParentNode) => texts(host, ".wave-value");

async function applyNames(m: Mounted, text: string): Promise<HTMLElement> {
  await selectKeys(m.store, [STATE]);
  await rowMenu(m.host, STATE, "Value names");
  const box = dialog()!;
  expect(box).not.toBeNull();
  await typeArea(box.querySelector("textarea")!, text);
  await click(buttonOf(box, "Apply"));
  return box;
}

describe("W4-A6 value names (FMT-05)", () => {
  it("W4-A6 a name table shows in the value column, the cursor bar, the bus labels, the tooltip and the find box; an unmapped value falls back", async () => {
    mounted = await mountDocument({ source: VCD });
    const { host, store, frames, contexts } = mounted;
    await applyNames(mounted, "0 IDLE\n1 FETCH\n2 EXEC");
    expect(dialog()).toBeNull();
    const row = store.getState().edits.present.rows[0]!;
    expect(row.type === "signal" && row.radix).toBe("names");
    expect(row.type === "signal" && row.names).toEqual({ "0": "IDLE", "1": "FETCH", "2": "EXEC" });
    expect(messageOf(host)).toBe("Applied 3 names to state [2:0]");

    // The cursor starts at the first change (10 ns): state is 1, FETCH.
    expect(values(host)).toEqual(["FETCH", "1"]);
    expect(host.querySelector(".wave-cursor-bar")!.textContent).toContain("state [2:0] = FETCH");
    await setCursor(store, 20);
    expect(values(host)[0]).toBe("EXEC");
    // An unmapped value (3) reads in the row's radix; x is never mapped.
    await setCursor(store, 30);
    expect(values(host)[0]).toBe("0x3");
    await setCursor(store, 45);
    expect(values(host)[0]).not.toMatch(/IDLE|FETCH|EXEC/);
    expect(host.querySelector(".wave-value.is-unknown")).not.toBeNull();

    // The bus labels on the canvas carry the names (a frame is drawn into the recording context).
    await act(async () => { frames.flush(); });
    const drawn = [...contexts.values()].flatMap((ctx) => ctx.ops("fillText").map((call) => String(call.args[0])));
    expect(drawn).toEqual(expect.arrayContaining(["FETCH", "EXEC", "IDLE"]));

    // The hover tooltip reads the name too.
    const pane = host.querySelector<HTMLElement>(".wave-pane")!;
    const { view, pane: size } = store.getState();
    await pointer(pane, "pointermove", { clientX: timeToX(view, size.width, 25), clientY: 28 + 16 });
    await waits(220);
    expect(host.querySelector('[role="tooltip"]')!.textContent).toContain("state [2:0] = EXEC");

    // Find: a search for FETCH matches the change into 1, the pattern follows the names.
    await selectKeys(store, [STATE]);
    await setCursor(store, 0);
    await key(host, "v");
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Value to find"]')!;
    await typeInto(input, "FETCH");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(10);
    await typeInto(input, "exec");
    await press(input, "Enter");
    expect(store.getState().cursors.a).toBe(20);
  });

  it("W4-A6 what the exports read is the same text: the shared formatter gives the name to CSV and PNG", async () => {
    mounted = await mountDocument({ source: VCD });
    await applyNames(mounted, "1 FETCH");
    // The values table (the screen-reader path) and the exports of W6 call `rowValue`, which calls `formatValue`.
    await key(mounted.host, "t");
    const table = mounted.host.querySelector("table")!;
    expect([...table.querySelectorAll("tbody tr")].map((tr) => (tr.textContent ?? "").includes("FETCH")).some(Boolean)).toBe(true);
  });

  it("says while the person types which line is wrong and why, and leaves the line alone that is being typed", async () => {
    mounted = await mountDocument({ source: VCD });
    const { host, store } = mounted;
    await selectKeys(store, [STATE]);
    await rowMenu(host, STATE, "Value names");
    const box = dialog()!, area = box.querySelector("textarea")!;
    const said = () => box.querySelector('[role="alert"]')?.textContent ?? null;
    const typed = async (text: string, caret = text.length) => { await typeArea(area, text); area.setSelectionRange(caret, caret); await act(async () => { area.dispatchEvent(new Event("input", { bubbles: true })); }); };
    await typed("0 ZERO\nab");
    expect(said(), "the second line is still being typed").toBeNull();
    await typed("0 ZERO\nabc\n");
    expect(said()).toBe("Line 2 was not understood. Write it like 0 IDLE.");
    await typed("0 ZERO\n1 ONE\n2 = TWO\n9 = NINE\nabc");
    expect(said()).toBe("Line 4: 9 does not fit into 3 bits.");
    expect(box.querySelector(".wave-names-count")!.textContent).toBe("3 names");
    await click(buttonOf(box, "Apply"));
    expect(dialog()).not.toBeNull();
    expect(said()).toBe("Line 4: 9 does not fit into 3 bits.");
    await typed("0 ZERO\n1 ONE\n2 = TWO\nabc");
    expect(said()).toBeNull();
    await click(buttonOf(box, "Apply"));
    expect(said()).toBe("Line 4 was not understood. Write it like 0 IDLE.");
    await typed("0 ZERO\n1 ONE\n2 = TWO");
    await click(buttonOf(box, "Apply"));
    expect(dialog()).toBeNull();
    const row = store.getState().edits.present.rows[0]!;
    expect(row.type === "signal" && row.names).toEqual({ "0": "ZERO", "1": "ONE", "2": "TWO" });
  });

  it("Apply names the wrong line, also when the last message was about a file", async () => {
    mounted = await mountDocument({ source: VCD });
    const { host, store } = mounted;
    await selectKeys(store, [STATE]);
    await rowMenu(host, STATE, "Value names");
    const box = dialog()!, said = () => box.querySelector('[role="alert"]')?.textContent ?? null;
    await typeArea(box.querySelector("textarea")!, "IDLE 0");
    const input = box.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File([JSON.stringify({ "top.elsewhere": { "0": "A" } })], "other.json", { type: "application/json" })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await waits(30); });
    expect(said()).toBe("No names for top.state in that file.");
    await click(buttonOf(box, "Apply"));
    expect(dialog()).not.toBeNull();
    expect(said()).toBe("Line 1 was not understood. Write it like 0 IDLE.");
  });

  it("W4-A6 x and z are never given a name, a bad line is refused with its number, and a row has at most 256 names", async () => {
    mounted = await mountDocument({ source: VCD.replace("wire 3 ! state [2:0]", "wire 9 ! state [2:0]") });
    const { host, store } = mounted;
    await selectKeys(store, [STATE]);
    await rowMenu(host, STATE, "Value names");
    const box = dialog()!;
    const area = () => box.querySelector("textarea")!;
    await typeArea(area(), "x UNKNOWN");
    await click(buttonOf(box, "Apply"));
    expect(box.querySelector('[role="alert"]')!.textContent).toBe("Line 1 was not understood. Write it like 0 IDLE.");
    expect(dialog()).not.toBeNull();
    let row = store.getState().edits.present.rows[0]!;
    expect(row.type === "signal" && row.names).toBeUndefined();

    await typeArea(area(), Array.from({ length: 257 }, (_, i) => `${i} N${i}`).join("\n"));
    await click(buttonOf(box, "Apply"));
    expect(box.querySelector('[role="alert"]')!.textContent).toBe("Line 257 is one too many: at most 256 names.");

    await typeArea(area(), Array.from({ length: 256 }, (_, i) => `${i} N${i}`).join("\n"));
    expect(box.querySelector(".wave-names-count")!.textContent).toBe("256 names");
    await click(buttonOf(box, "Apply"));
    expect(dialog()).toBeNull();
    row = store.getState().edits.present.rows[0]!;
    expect(row.type === "signal" && Object.keys(row.names ?? {}).length).toBe(256);
  });

  it("W4-A6 a small JSON file fills the table with the names of the row's path, and an empty table clears the names", async () => {
    mounted = await mountDocument({ source: VCD });
    const { host, store } = mounted;
    await selectKeys(store, [STATE]);
    await rowMenu(host, STATE, "Value names");
    const box = dialog()!;
    const file = new File([JSON.stringify({ "top.state": { "0": "OFF", "1": "ON" }, "top.other": { "0": "NO" } })], "names.json", { type: "application/json" });
    const input = box.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await waits(30); });
    expect(box.querySelector("textarea")!.value).toBe("0 OFF\n1 ON");
    expect(messageOf(host)).toBe("Imported 2 names. Review them, then apply.");
    await click(buttonOf(box, "Apply"));
    expect(values(host)[0]).toBe("ON");

    // A file without this row's path says so; clearing the text clears the names and the radix goes back to the default.
    await rowMenu(host, STATE, "Value names");
    const again = dialog()!;
    const other = new File([JSON.stringify({ "top.elsewhere": { "0": "A" } })], "other.json", { type: "application/json" });
    const input2 = again.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input2, "files", { configurable: true, value: [other] });
    await act(async () => { input2.dispatchEvent(new Event("change", { bubbles: true })); await waits(30); });
    expect(again.querySelector('[role="alert"]')!.textContent).toBe("No names for top.state in that file.");
    await click(buttonOf(again, "Clear names"));
    await click(buttonOf(again, "Apply"));
    expect(values(host)[0]).toBe("0x1");
    const row = store.getState().edits.present.rows[0]!;
    expect(row.type === "signal" && row.names).toBeUndefined();
    expect(row.type === "signal" && row.radix).toBeUndefined();
  });
});
