// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import manifestText from "../__fixtures__/vcd/manifest.json?raw";
import wide from "../__fixtures__/vcd/24-wide-vectors.vcd?raw";
import ranges from "../__fixtures__/vcd/06-names-ranges.vcd?raw";
import { signalAt } from "../model/packed";
import type { ViewRow } from "../model/types";
import { bitIndexOf, bitsShown, canExpand, setExpanded } from "../ui/digital/bits";
import { buildRowViews, createDeclIndex, flatRows, rowValue } from "../state/selectors";
import { mountDocument, type Mounted } from "./doc-support";
import { dispatch, key, makeVcdRaw, messageOf, selectKeys } from "./digital-support";
import { mustModel, parseText } from "./tree-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

interface Fixture { file: string; expect: { changes: Record<string, [string, string][]> } }
const manifest = JSON.parse(manifestText) as { fixtures: Fixture[] };
const fixture = (file: string): Fixture => manifest.fixtures.find((f) => f.file === file)!;

/** Every bus of a fixture as a view row, in declaration order. */
function busRows(text: string): { model: ReturnType<typeof mustModel>; rows: ViewRow[]; keys: string[] } {
  const model = mustModel(parseText(text));
  const rows: ViewRow[] = [];
  const keys: string[] = [];
  for (let decl = 0; decl < model.header.width.length; decl++) {
    const meta = signalAt(model, decl);
    rows.push({ type: "signal", path: meta.path, key: meta.key });
    keys.push(meta.key);
  }
  return { model, rows, keys };
}

describe("W4-A2 bus expansion (SIG-09)", () => {
  it("W4-A2 24-wide-vectors: every bit row equals the manifest's bit; a bus wider than 64 bits expands its 64 low bits", () => {
    const { model, rows, keys } = busRows(wide);
    const widths = keys.map((k, i) => model.header.width[i]!);
    expect(widths).toEqual([33, 64, 65, 128, 256, 1024]);
    let expanded: ViewRow[] = rows;
    keys.forEach((k, i) => { expanded = setExpanded(expanded, k, true, bitsShown(widths[i]!))!; });
    const flat = flatRows(expanded);
    expect(flat.length).toBe(6 + 33 + 64 + 64 + 64 + 64 + 64);
    const views = buildRowViews(model, expanded, createDeclIndex(model));
    const expectChanges = fixture("24-wide-vectors.vcd").expect.changes;
    let compared = 0;
    keys.forEach((busKey, i) => {
      const path = `top.${signalAt(model, i).leaf}`;
      const bits = views.filter((v) => v.bitOf === busKey);
      expect(bits.length, busKey).toBe(bitsShown(widths[i]!));
      // Most significant shown bit first, with the declared index in its name.
      expect(bits[0]!.label).toBe(`${signalAt(model, i).leaf}[${bitsShown(widths[i]!) - 1}]`);
      expect(bits[bits.length - 1]!.label).toBe(`${signalAt(model, i).leaf}[0]`);
      for (const [time, canonical] of expectChanges[path]!) {
        for (const view of bits) {
          const pos = view.bit!;
          const wanted = canonical[canonical.length - 1 - pos]!;
          expect(rowValue(model, view, Number(time)).text, `${path} bit ${pos} at ${time}`).toBe(wanted);
          compared++;
        }
      }
    });
    expect(compared).toBeGreaterThan(500);
    // A bit row is a bit: width 1, no radix, no names, and its parent keeps the bus.
    const sample = views.find((v) => v.bitOf !== undefined)!;
    expect(sample.width).toBe(1);
    expect(sample.radix).toBeUndefined();
  });

  it("W4-A2 06-names-ranges: an ascending range counts down from the most significant bit, an offset range keeps its numbers, per-bit scalars stay scalars", () => {
    expect([7, 6, 0].map((pos) => bitIndexOf(pos, [7, 0]))).toEqual([7, 6, 0]);
    expect([7, 6, 0].map((pos) => bitIndexOf(pos, [0, 7]))).toEqual([0, 1, 7]);
    expect([7, 0].map((pos) => bitIndexOf(pos, [11, 4]))).toEqual([11, 4]);
    const { model, rows, keys } = busRows(ranges);
    const rbusKey = keys.find((k) => k.startsWith("top.rbus"))!;
    const expanded = setExpanded(rows, rbusKey, true, 8)!;
    const views = buildRowViews(model, expanded, createDeclIndex(model));
    const bits = views.filter((v) => v.bitOf === rbusKey);
    // rbus [0:7]: declared index 0 is the most significant bit, so the first row is rbus[0] and the last is rbus[7].
    expect(bits.map((v) => v.label)).toEqual(["rbus[0]", "rbus[1]", "rbus[2]", "rbus[3]", "rbus[4]", "rbus[5]", "rbus[6]", "rbus[7]"]);
    const canonical = fixture("06-names-ranges.vcd").expect.changes["top.rbus"]!;
    for (const [time, value] of canonical) bits.forEach((view, n) => expect(rowValue(model, view, Number(time)).text).toBe(value[n]));
    // The per-bit scalars `q [5]` and `mem[3]` are one-bit rows of their own and cannot expand.
    const q = views.find((v) => v.path === "top.q")!;
    expect(q.width).toBe(1);
    expect(q.label).toBe("q [5]");
    expect(canExpand(q.store, q.width)).toBe(false);
    expect(canExpand(views.find((v) => v.path === "top.bus")!.store, 8)).toBe(true);
    const offset = parseText(makeVcdRaw(["$var wire 8 ! off [11:4] $end"], [[0, ["b10000001 !"]], [5, ["b00000001 !"]]]));
    const offsetModel = mustModel(offset);
    const offsetKey = signalAt(offsetModel, 0).key;
    const offsetViews = buildRowViews(offsetModel, setExpanded([{ type: "signal", path: "top.off", key: offsetKey }], offsetKey, true, 8)!, createDeclIndex(offsetModel));
    expect(offsetViews.filter((v) => v.bitOf).map((v) => v.label)).toEqual(["off[11]", "off[10]", "off[9]", "off[8]", "off[7]", "off[6]", "off[5]", "off[4]"]);
  });

  it("W4-A2 E expands the selected bus into bit rows below it, says so for a bus over 64 bits, and E on a bit row collapses its bus", async () => {
    const zeros = "0".repeat(512);
    const text = makeVcdRaw(
      ["$var wire 512 ! wide [511:0] $end", "$var wire 4 \" nib [3:0] $end", "$var wire 1 # q [5] $end"],
      [[0, [`b${zeros} !`, 'b0000 "', "0#"]], [5, [`b${"1".repeat(512)} !`, 'b0101 "', "1#"]], [10, [`b${"1" + "0".repeat(510) + "1"} !`, 'b1010 "', "0#"]]],
    );
    mounted = await mountDocument({ source: text });
    const { host, store } = mounted;
    const rowsNow = () => store.getState().edits.present.rows;

    await selectKeys(store, ["top.wide [511:0]"]);
    await key(host, "e");
    expect(messageOf(host)).toBe("Showing bits 63..0 of 512");
    const bus = rowsNow().find((r) => r.type === "signal" && r.path === "top.wide")!;
    expect(bus.type === "signal" && bus.expanded).toBe(true);
    expect(bus.type === "signal" && bus.bits).toBe(64);
    expect(flatRows(rowsNow()).length).toBe(3 + 64);
    // The first bit row sits right below the bus and is a one-bit row named after its index; the chevron of the bus says it is open.
    const first = host.querySelector<HTMLElement>('[data-row="top.wide [511:0]#63"]')!;
    expect(first.textContent).toBe("wide[63]");
    expect(first.className).toContain("is-nested");
    expect(host.querySelector('[data-row="top.wide [511:0]"] button[data-chevron="bus"]')!.getAttribute("aria-expanded")).toBe("true");

    // E on a bit row collapses its bus; the saved view has no bit rows either way.
    await selectKeys(store, ["top.wide [511:0]#63"]);
    await key(host, "e");
    expect(flatRows(rowsNow()).length).toBe(3);
    expect(messageOf(host)).toBe("Collapsed wide [511:0]");

    // A 4-bit bus says how many bits it expanded into; a one-bit row cannot expand and says why.
    await selectKeys(store, ["top.nib [3:0]"]);
    await key(host, "e");
    expect(messageOf(host)).toBe("Expanded nib [3:0] into 4 bits");
    expect(flatRows(rowsNow()).map((r) => r.key).filter((k) => k.startsWith("top.nib"))).toEqual(["top.nib [3:0]", "top.nib [3:0]#3", "top.nib [3:0]#2", "top.nib [3:0]#1", "top.nib [3:0]#0"]);
    await selectKeys(store, ["top.q [5]"]);
    await key(host, "e");
    expect(messageOf(host)).toBe("Select a bus first");
    await dispatch(store, { type: "history/undo" });
    expect(flatRows(rowsNow()).length).toBe(3);
  });
});
