// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import tiny8 from "../../../e2e/fixtures/wave/real/tiny8_cpu.vcd?raw";
import { declCount } from "../model/packed";
import { VCD_2, click, mountDocument, press, type Mounted } from "./doc-support";
import { mustModel, parseText } from "./tree-support";
import { collectRows, makeVcd, mountTree, names, treeRows } from "./tree-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

describe("W3b2-A1 the signal tree (SIG-01)", () => {
  it("W3b2-A1 tiny8_cpu lists 91 variables with 21 alias marks, kind icons and scope counts", async () => {
    const model = mustModel(parseText(tiny8));
    expect(declCount(model.header)).toBe(91);
    const tree = await mountTree({ header: model.header, activity: null, initialHideConstants: false, height: 280 });
    const rows = await collectRows(tree.host);
    expect(rows.length).toBe(91);
    const aliases = rows.filter((row) => row.alias);
    expect(aliases.length).toBe(21);
    for (const row of aliases) expect(row.title).toMatch(/same signal as TOP\./);
    for (const row of rows.filter((r) => !r.alias)) expect(row.title).not.toMatch(/same signal as/);
    const top = tree.host.querySelector<HTMLElement>("[data-scope]")!;
    expect(top.getAttribute("aria-expanded")).toBe("true");
    expect(top.querySelector('svg[data-kind="module"]')).not.toBeNull();
    expect(top.querySelector(".wave-tree-counts")!.textContent).toMatch(/· 91$/);
    expect(top.title).toContain("0 signals here, 91 in total");
    await tree.unmount();
  });

  it("W3b2-A1 a scope with 10,000 signals keeps at most 60 DOM rows and expands without decoding the rest (counter and record)", async () => {
    const model = mustModel(parseText(makeVcd({ scopes: [{ name: "big", signals: names("s", 10_000) }], steps: 2 })));
    const tree = await mountTree({ header: model.header, activity: null, initialHideConstants: false, height: 280 });
    expect(treeRows(tree.host).length).toBe(1);
    const t0 = performance.now();
    await click(tree.host.querySelector("[data-scope]")!);
    const ms = performance.now() - t0;
    const list = tree.host.querySelector('[role="tree"]')!;
    expect(list.getAttribute("data-total")).toBe("10001");
    expect(treeRows(tree.host).length).toBeLessThanOrEqual(60);
    expect(treeRows(tree.host).length).toBeGreaterThan(10);
    expect(Number(list.getAttribute("data-decoded"))).toBeLessThanOrEqual(60);
    console.info(`W3b2-A1 expand a scope of 10,000 signals: ${ms.toFixed(1)} ms (recorded, the counters gate)`);
    await tree.unmount();
  });

  it("W3b2-A1 no tree node is in the DOM while the browser is closed; A opens it and Esc closes it", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const nodes = () => document.querySelectorAll('[role="tree"], [role="treeitem"], .wave-panel').length;
    expect(nodes()).toBe(0);
    const button = mounted.host.querySelector('[data-tool="signals"]')!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await press(mounted.host.querySelector('[role="slider"]')!, "a");
    expect(mounted.host.querySelector('[role="tree"]')).not.toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await press(mounted.host.querySelector('[role="treeitem"]')!, "Escape");
    expect(nodes()).toBe(0);
  });

  it("W3b2-B10 the default document stays within 600 elements with the strip, and the tables and the browser are closed", async () => {
    mounted = await mountDocument({ source: makeVcd({ scopes: [{ name: "top", signals: names("s", 400) }], steps: 3 }) });
    const count = mounted.host.querySelectorAll("*").length;
    console.info(`W3b2-B10 default document with the strip: ${count} elements (limit 600)`);
    expect(count).toBeLessThanOrEqual(600);
    expect(mounted.host.querySelectorAll("table, [role=\"tree\"]").length).toBe(0);
  });
});
