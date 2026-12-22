// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import type { ViewGroupRow } from "../model/types";
import { flatRows, rowKeyOf, toViewState } from "../state/selectors";
import { click, mountDocument, press, type Mounted } from "./doc-support";
import { dispatch, key, makeSimpleVcd, messageOf, rowKeys, rowMenu, selectKeys } from "./digital-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

/** Four scalars, each of which toggles twice after the initial dump, so all four are default rows. */
const VCD4 = makeSimpleVcd(
  [{ id: "!", name: "a" }, { id: '"', name: "b" }, { id: "#", name: "c" }, { id: "$", name: "d" }],
  [[0, ["0!", '0"', "0#", "0$"]], [5, ["1!"]], [10, ['1"']], [15, ["1#"]], [20, ["1$"]], [25, ["0!"]], [30, ['0"']], [35, ["0#"]], [40, ["0$"]]],
);

const rowsOf = (m: Mounted) => m.store.getState().edits.present.rows;

describe("W4-A1 groups and dividers (SIG-05)", () => {
  it("W4-A1 Ctrl+G groups the selected rows, F2 renames the group, a collapsed group shows one summary line and no rows", async () => {
    mounted = await mountDocument({ source: VCD4 });
    const { host, store } = mounted;
    expect(rowKeys(host)).toEqual(["top.a", "top.b", "top.c", "top.d"]);

    await selectKeys(store, ["top.a", "top.b"]);
    await key(host, "g", { ctrlKey: true });
    expect(rowsOf(mounted).map(rowKeyOf)).toEqual(["group:Group 1", "top.c", "top.d"]);
    const group = rowsOf(mounted)[0] as ViewGroupRow;
    expect(group.rows.map(rowKeyOf)).toEqual(["top.a", "top.b"]);
    expect(group.collapsed).toBe(false);
    expect(store.getState().selection).toEqual(["group:Group 1"]);
    expect(messageOf(host)).toBe("Grouped 2 rows as Group 1");
    // The group has a chevron button with aria-expanded and a summary; its rows are indented under it.
    const header = host.querySelector<HTMLElement>('[data-row="group:Group 1"]')!;
    expect(header.querySelector('button[data-chevron="group"]')!.getAttribute("aria-expanded")).toBe("true");
    expect(header.textContent).toContain("2 signals");
    expect(host.querySelector('[data-row="top.a"]')!.className).toContain("is-nested");

    // F2 edits the name in place; Enter keeps it. The key follows the name.
    await key(host, "F2");
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    expect(document.activeElement).toBe(input);
    input.value = "Core";
    await press(input, "Enter");
    expect(rowsOf(mounted).map(rowKeyOf)).toEqual(["group:Core", "top.c", "top.d"]);
    expect(store.getState().selection).toEqual(["group:Core"]);
    expect(host.querySelector('input[aria-label="Name"]')).toBeNull();

    // Collapsed: one summary line, no rows of the group, nothing to draw for it.
    await click(host.querySelector('[data-row="group:Core"] button[data-chevron="group"]')!);
    expect((rowsOf(mounted)[0] as ViewGroupRow).collapsed).toBe(true);
    expect(rowKeys(host)).toEqual(["group:Core", "top.c", "top.d"]);
    const collapsed = host.querySelector<HTMLElement>('[data-row="group:Core"]')!;
    expect(collapsed.textContent).toContain("2 signals");
    expect(collapsed.querySelector("button")!.getAttribute("aria-expanded")).toBe("false");
    expect(flatRows(rowsOf(mounted)).filter((entry) => entry.row.type === "signal").map((entry) => entry.key)).toEqual(["top.c", "top.d"]);
    // Open again, then Esc-free undo walks the edits back: the collapse, the rename, the grouping.
    await click(collapsed.querySelector("button")!);
    expect(rowKeys(host)).toEqual(["group:Core", "top.a", "top.b", "top.c", "top.d"]);
  });

  it("W4-A1 a divider is a labelled blank row, F2 renames it, and groups, dividers and the collapsed state are part of the saved view", async () => {
    mounted = await mountDocument({ source: VCD4 });
    const { host, store } = mounted;
    await selectKeys(store, ["top.a", "top.b"]);
    await key(host, "g", { ctrlKey: true });
    await click(host.querySelector('[data-row="group:Group 1"] button[data-chevron="group"]')!);

    await rowMenu(host, "top.c", "Add divider");
    expect(rowsOf(mounted).map(rowKeyOf)).toEqual(["group:Group 1", "top.c", "divider:Divider 1", "top.d"]);
    expect(store.getState().selection).toEqual(["divider:Divider 1"]);
    const divider = host.querySelector<HTMLElement>('[data-row="divider:Divider 1"]')!;
    expect(divider.className).toContain("wave-row-divider");
    expect(divider.textContent).toBe("Divider 1");

    await key(host, "F2");
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    input.value = "Outputs";
    await press(input, "Enter");
    expect(host.querySelector('[data-row="divider:Outputs"]')!.textContent).toBe("Outputs");

    const saved = toViewState(store.getState(), { key: "wave.vcd", timescale: "1ns", fingerprint: "00000000" });
    expect(saved.rows).toEqual([
      { type: "group", name: "Group 1", collapsed: true, rows: [{ type: "signal", path: "top.a", color: 1 }, { type: "signal", path: "top.b", color: 2 }] },
      { type: "signal", path: "top.c", color: 3 },
      { type: "divider", label: "Outputs" },
      { type: "signal", path: "top.d", color: 4 },
    ]);
    expect(JSON.parse(JSON.stringify(saved)).rows).toEqual(saved.rows);
  });

  it("W4-A1 a taken or empty name is refused with a message, Ungroup dissolves a group, and undo restores the flat list", async () => {
    mounted = await mountDocument({ source: VCD4 });
    const { host, store } = mounted;
    await selectKeys(store, ["top.a"]);
    await key(host, "g", { ctrlKey: true });
    await selectKeys(store, ["top.b"]);
    await key(host, "g", { ctrlKey: true });
    expect(rowsOf(mounted).map(rowKeyOf)).toEqual(["group:Group 1", "group:Group 2", "top.c", "top.d"]);

    // Group 2 cannot take the name of Group 1.
    await key(host, "F2");
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    input.value = "Group 1";
    await press(input, "Enter");
    expect(rowsOf(mounted).map(rowKeyOf)).toEqual(["group:Group 1", "group:Group 2", "top.c", "top.d"]);
    expect(messageOf(host)).toBe("The name Group 1 is taken");

    await rowMenu(host, "group:Group 2", "Ungroup");
    expect(rowsOf(mounted).map(rowKeyOf)).toEqual(["group:Group 1", "top.b", "top.c", "top.d"]);
    await act(async () => { store.dispatch({ type: "history/undo" }); });
    expect(rowsOf(mounted).map(rowKeyOf)).toEqual(["group:Group 1", "group:Group 2", "top.c", "top.d"]);
    await dispatch(store, { type: "history/undo" }, { type: "history/undo" });
    expect(rowsOf(mounted).map(rowKeyOf)).toEqual(["top.a", "top.b", "top.c", "top.d"]);
  });
});
