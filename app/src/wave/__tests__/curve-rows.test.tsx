// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { createRef } from "react";
import type { WaveHandle } from "../integration/useDigitalIntegration";
import { mountDocument, press, texts, until, type Mounted } from "./doc-support";
import { dispatch, messageOf, selectKeys } from "./digital-support";
import { paneGeometry } from "../state/selectors";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

/** An 8-bit code that goes 0, 100, 200 (-56 with sign), 40, then unknown, then 10; a clock and a last row under it. */
const VCD = `$timescale 1ns $end
$scope module top $end
$var wire 1 ! clk $end
$var wire 8 " code [7:0] $end
$var wire 1 # done $end
$upscope $end
$enddefinitions $end
#0
0!
b0 "
0#
#10
1!
b01100100 "
#20
0!
b11001000 "
#30
1!
b00101000 "
#40
0!
bx "
1#
#50
1!
b00001010 "
#60
0!
`;
const CODE = "top.code [7:0]";
const slider = () => mounted!.host.querySelector('[role="slider"]')!;
const cell = () => mounted!.host.querySelector<HTMLElement>(`.wave-value[data-row="${CODE}"]`)!;
const rowOf = (key: string) => mounted!.host.querySelector<HTMLElement>(`.wave-row[data-row="${key}"]`)!;
const place = (key: string) => [parseFloat(rowOf(key).style.top), parseFloat(rowOf(key).style.height)];
const open = async (ref = createRef<WaveHandle>()) => {
  mounted = await mountDocument({ source: VCD, sourceName: "run.vcd", ref });
  await selectKeys(mounted.store, [CODE]);
  return ref;
};

describe("a bus drawn as a curve", () => {
  it("D goes from numbers to steps to lines and back, the row is higher and the rows under it make room", async () => {
    await open();
    expect(place("top.done")).toEqual([64, 32]);
    await press(slider(), "d");
    expect(messageOf(mounted!.host)).toBe("Curve with steps");
    expect([place(CODE), place("top.done")]).toEqual([[32, 64], [96, 32]]);
    // The value column stays in line with the names.
    expect([parseFloat(cell().style.top), parseFloat(cell().style.height)]).toEqual([32, 64]);
    await press(slider(), "d");
    expect(messageOf(mounted!.host)).toBe("Curve with lines");
    await press(slider(), "d");
    expect(messageOf(mounted!.host)).toBe("Numbers");
    expect(place("top.done")).toEqual([64, 32]);
    // One step back per press.
    await dispatch(mounted!.store, { type: "history/undo" });
    expect(place("top.done")).toEqual([96, 32]);
  });

  it("D goes round without a loss: the sign and the height are there again when the curve is", async () => {
    await open();
    const row = () => mounted!.store.getState().edits.present.rows.find((entry) => entry.type === "signal" && entry.path === "top.code");
    await press(slider(), "d"); await press(slider(), "D", { shiftKey: true }); await press(slider(), "h");
    expect([row(), place(CODE)]).toMatchObject([{ curve: "steps", signed: true, height: 96 }, [32, 96]]);
    await press(slider(), "d"); await press(slider(), "d");
    // As numbers the row is as high as the others, and its value reads as it did before the curve.
    expect(messageOf(mounted!.host)).toBe("Numbers");
    expect(row()).not.toHaveProperty("curve");
    await dispatch(mounted!.store, { type: "cursor/set", time: 25 });
    expect([place(CODE), place("top.done"), cell().textContent]).toEqual([[32, 32], [64, 32], "0xC8"]);
    await press(slider(), "d");
    expect([row(), place(CODE)]).toMatchObject([{ curve: "steps", signed: true, height: 96 }, [32, 96]]);
    expect(texts(cell(), ".wave-value-max, .wave-value-min")).toEqual(["100", "-56"]);
    // A decimal radix that was chosen for the numbers decides about the sign.
    await press(slider(), "d"); await press(slider(), "d");
    await dispatch(mounted!.store, { type: "rows/radix", keys: [CODE], radix: "udec" });
    await press(slider(), "d");
    expect(texts(cell(), ".wave-value-max, .wave-value-min")).toEqual(["200", "0"]);
    expect(place(CODE)).toEqual([32, 96]);
  });

  it("the bits of an open bus keep the height of every row, and the waves stay in line with the names", async () => {
    await open();
    await press(slider(), "d");
    await press(slider(), "e");
    const rows = [...mounted!.host.querySelectorAll<HTMLElement>(".wave-row")].filter((row) => row.dataset.row?.startsWith("top.code"));
    // Only the rows in view are built: the bus and the first bits.
    expect(rows.length).toBeGreaterThan(3);
    expect(rows.map((row) => place(row.dataset.row!))).toEqual(rows.map((_, i) => (i === 0 ? [32, 64] : [64 + 32 * i, 32])));
    expect(paneGeometry(mounted!.store.getState()).rowTops).toEqual(Float64Array.from([0, 32, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384]));
  });

  it("the range stands beside the curve, with sign or without, and follows the part that is shown", async () => {
    await open();
    await press(slider(), "d");
    expect(texts(cell(), ".wave-value-max, .wave-value-min")).toEqual(["200", "0"]);
    await press(slider(), "D", { shiftKey: true });
    expect(messageOf(mounted!.host)).toBe("Curve with sign");
    expect(texts(cell(), ".wave-value-max, .wave-value-min")).toEqual(["100", "-56"]);
    await dispatch(mounted!.store, { type: "view/set", view: { from: 31, to: 39 } });
    expect(texts(cell(), ".wave-value-max, .wave-value-min")).toEqual(["40"]);
    // Lines show only a part of the way to the next change, and say so.
    await press(slider(), "d");
    await dispatch(mounted!.store, { type: "view/set", view: { from: 2, to: 8 } });
    expect(texts(cell(), ".wave-value-max, .wave-value-min")).toEqual(["80", "20"]);
    expect(cell().title).toBe("In view: 20 to 80");
    expect(rowOf(CODE).querySelector(".wave-sr-only")!.textContent).toBe("curve with lines, from 20 to 80");
    // Nothing but x in view: no number is claimed.
    await dispatch(mounted!.store, { type: "view/set", view: { from: 41, to: 49 } });
    expect(texts(cell(), ".wave-value-max, .wave-value-min")).toEqual([]);
    // The value at the cursor reads as a decimal number too, unless another radix was chosen.
    await dispatch(mounted!.store, { type: "cursor/set", time: 25 });
    expect(cell().textContent).toContain("-56");
    await dispatch(mounted!.store, { type: "rows/radix", keys: [CODE], radix: "hex" });
    expect(cell().textContent).toContain("0xC8");
  });

  it("a decimal radix and the sign of the curve never say two different things", async () => {
    await open();
    await dispatch(mounted!.store, { type: "cursor/set", time: 25 }, { type: "rows/radix", keys: [CODE], radix: "sdec" });
    await press(slider(), "d");
    expect(cell().textContent).toBe("-56100-56");
    await press(slider(), "D", { shiftKey: true });
    expect(cell().textContent).toBe("2002000");
    await dispatch(mounted!.store, { type: "rows/radix", keys: [CODE], radix: "sdec" });
    expect(cell().textContent).toBe("-56100-56");
  });

  it("H and Shift+H change the height of the row, and say so", async () => {
    await open();
    await press(slider(), "h");
    expect(place(CODE)).toEqual([32, 32]);
    await press(slider(), "d");
    await press(slider(), "h");
    expect(place(CODE)).toEqual([32, 96]);
    expect(messageOf(mounted!.host)).toBe("Row height 96 px");
    await press(slider(), "H", { shiftKey: true });
    await press(slider(), "H", { shiftKey: true });
    expect(place(CODE)).toEqual([32, 48]);
    await press(slider(), "H", { shiftKey: true });
    expect(place(CODE)).toEqual([32, 48]);
  });

  it("the row menu has the same choices", async () => {
    await open();
    const menu = async () => {
      await press(rowOf(CODE), "F10", { shiftKey: true });
      return [...document.querySelectorAll<HTMLElement>(".wave-row-menu [role^='menuitem']")];
    };
    const entry = (items: HTMLElement[], text: string) => items.find((item) => item.textContent!.replace("✓", "").startsWith(text))!;
    let items = await menu();
    expect(entry(items, "Numbers").getAttribute("aria-checked")).toBe("true");
    const { act } = await import("react");
    await act(async () => { entry(items, "Curve with lines").click(); });
    expect(place(CODE)).toEqual([32, 64]);
    items = await menu();
    expect(entry(items, "Curve with lines").getAttribute("aria-checked")).toBe("true");
    expect(entry(items, "With sign").getAttribute("aria-checked")).toBe("false");
    await act(async () => { entry(items, "With sign").click(); });
    expect(texts(cell(), ".wave-value-min")).toEqual(["-56"]);
    items = await menu();
    await act(async () => { entry(items, "Higher row").click(); });
    expect(place(CODE)).toEqual([32, 96]);
    // A single bit has nothing to draw as a curve.
    await selectKeys(mounted!.store, ["top.clk"]);
    await press(rowOf("top.clk"), "F10", { shiftKey: true });
    expect(document.querySelector(".wave-row-menu")!.textContent).not.toContain("Curve");
  });

  it("a screen reader hears the kind of the curve and its range with the name", async () => {
    await open();
    expect(rowOf(CODE).textContent).toBe("code [7:0]");
    await press(slider(), "d");
    expect(rowOf(CODE).querySelector(".wave-sr-only")!.textContent).toBe("curve with steps, from 0 to 200");
    await dispatch(mounted!.store, { type: "view/set", view: { from: 41, to: 49 } });
    expect(rowOf(CODE).querySelector(".wave-sr-only")!.textContent).toBe("curve with steps, no known value here");
  });

  it("the choice is part of the saved view", async () => {
    const ref = await open();
    await until(() => ref.current?.getState() != null);
    await press(slider(), "d"); await press(slider(), "d"); await press(slider(), "D", { shiftKey: true }); await press(slider(), "h");
    const saved = JSON.parse(JSON.stringify(ref.current!.getState()!)) as NonNullable<ReturnType<WaveHandle["getState"]>>;
    expect(saved.rows.find((row) => row.type === "signal" && row.path === "top.code")).toMatchObject({ curve: "line", signed: true, height: 96 });
    await press(slider(), "d");
    const numbers = JSON.parse(JSON.stringify(ref.current!.getState()!)) as typeof saved;
    expect(place(CODE)).toEqual([32, 32]);
    const { act } = await import("react");
    await act(async () => { ref.current!.setState(saved); });
    expect(place(CODE)).toEqual([32, 96]);
    expect(texts(cell(), ".wave-value-max, .wave-value-min")).toEqual(["100", "-56"]);
    // A view that was saved with numbers still knows the curve they were.
    await act(async () => { ref.current!.setState(numbers); });
    expect(place(CODE)).toEqual([32, 32]);
    await selectKeys(mounted!.store, [CODE]);
    await press(slider(), "d");
    expect(place(CODE)).toEqual([32, 96]);
    expect(texts(cell(), ".wave-value-max, .wave-value-min")).toEqual(["100", "-56"]);
  });
});
