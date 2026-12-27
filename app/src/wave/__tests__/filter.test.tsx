// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { activityCounts } from "../query/digital";
import { click } from "./doc-support";
import { mustModel, parseText } from "./tree-support";
import { collectRows, makeVcd, mountTree, names, typeInto } from "./tree-support";

const HIDE_KEY = "nanomuck.wave.hideConstants";
let tree: Awaited<ReturnType<typeof mountTree>> | null = null;
beforeEach(() => { try { window.localStorage.removeItem(HIDE_KEY); } catch { /* none */ } });
afterEach(async () => { await tree?.unmount(); tree = null; try { window.localStorage.removeItem(HIDE_KEY); } catch { /* none */ } });

/** 1,798 signals, twelve of them named like a counter. */
const many = () => mustModel(parseText(makeVcd({ scopes: [{ name: "top", signals: [...names("cnt", 12), ...names("n", 1786)] }], steps: 2 })));
const field = (host: HTMLElement) => host.querySelector<HTMLInputElement>(".wave-tree-field")!;
const matches = (host: HTMLElement) => host.querySelector(".wave-tree-matches")!.textContent;

describe("W3b2-A2 filter, glob, regex and Hide constants (SIG-02)", () => {
  it("W3b2-A2 cnt narrows to 12 of 1,798 with the matched text marked", async () => {
    const model = many();
    tree = await mountTree({ header: model.header, activity: null, initialHideConstants: false, height: 280 });
    await typeInto(field(tree.host), "cnt");
    expect(matches(tree.host)).toBe("12 of 1,798");
    expect((await collectRows(tree.host)).length).toBe(12);
    const marks = [...tree.host.querySelectorAll("mark.wave-match")];
    expect(marks.length).toBe(12);
    expect(marks.every((mark) => mark.textContent === "cnt")).toBe(true);
    expect(tree.host.querySelector("[data-scope]")).not.toBeNull();
  });

  it("W3b2-A2 * and ? are glob wildcards and text between slashes is a regular expression", async () => {
    tree = await mountTree({ header: many().header, activity: null, initialHideConstants: false, height: 280 });
    for (const [text, expected] of [["cnt1?", "2 of 1,798"], ["c*t5", "1 of 1,798"], ["/^cnt\\d+$/", "12 of 1,798"], ["/^cnt1\\d$/", "2 of 1,798"], ["/N17\\d\\d/", "86 of 1,798"]] as const) {
      await typeInto(field(tree.host), text);
      expect(matches(tree.host), text).toBe(expected);
    }
  });

  const design = () => mustModel(parseText(makeVcd({
    scopes: [{ name: "cpu_tb", signals: ["clk", "done"], children: [
      { name: "u_core", signals: ["clk", "pc"], children: [{ name: "u_regs", signals: ["we", "wdata"], children: [{ name: "bank", signals: ["q0", "q1"] }] }, { name: "u_alu", signals: ["op", "regs_busy"] }] },
    ] }],
  })));
  const shown = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].map((row) => row.querySelector(".wave-tree-name")!.textContent);
  it("the name of a block finds the block with its signals, also with a wildcard", async () => {
    tree = await mountTree({ header: design().header, activity: null, initialHideConstants: false, height: 600 });
    for (const [text, mark] of [["u_regs", "u_regs"], ["U_REGS", "u_regs"], ["u_re?", "u_reg"]] as const) {
      await typeInto(field(tree.host), text);
      expect(matches(tree.host), text).toBe("4 of 10");
      // The blocks on the way are open, the found one too; what lies deeper in it stays closed.
      expect(shown(tree.host), text).toEqual(["cpu_tb", "u_core", "u_regs", "bank", "we", "wdata"]);
      expect(tree.host.querySelector("[data-scope] mark.wave-match")!.textContent, text).toBe(mark);
    }
    // A signal and a block with the word in their names: both.
    await typeInto(field(tree.host), "regs");
    expect(shown(tree.host)).toEqual(["cpu_tb", "u_core", "u_regs", "bank", "we", "wdata", "u_alu", "regs_busy"]);
  });

  it("a block that holds the whole file does not undo a search, but its own name still finds it", async () => {
    tree = await mountTree({ header: mustModel(parseText(makeVcd({ scopes: [{ name: "TOP", children: [{ name: "count_tb", signals: ["clk", "count"], children: [{ name: "dut", signals: ["clk", "count", "en"] }] }] }] }))).header, activity: null, initialHideConstants: false, height: 600 });
    await typeInto(field(tree.host), "count");
    expect(matches(tree.host)).toBe("2 of 5");
    expect(shown(tree.host)).toEqual(["TOP", "count_tb", "dut", "count", "count"]);
    await typeInto(field(tree.host), "count_tb");
    expect(matches(tree.host)).toBe("5 of 5");
  });

  it("W3b2-A2 an invalid pattern shows Not a valid pattern, nothing throws and the list stays whole", async () => {
    tree = await mountTree({ header: many().header, activity: null, initialHideConstants: false, height: 280 });
    await typeInto(field(tree.host), "/(/");
    expect(field(tree.host).getAttribute("aria-invalid")).toBe("true");
    expect(tree.host.querySelector('[role="alert"]')!.textContent).toBe("Not a valid pattern");
    expect(tree.host.querySelector('[role="tree"]')!.getAttribute("data-total")).toBe("1");
    await typeInto(field(tree.host), "/(a|b)/");
    expect(tree.host.querySelector('[role="alert"]')).toBeNull();
  });

  it("W3b2-A2 No signals match shows the state line and Clear filter brings the list back", async () => {
    tree = await mountTree({ header: many().header, activity: null, initialHideConstants: false, height: 280 });
    await typeInto(field(tree.host), "zzzz");
    expect(tree.host.textContent).toContain('No signals match "zzzz"');
    expect(tree.host.querySelector('[role="tree"]')).toBeNull();
    await click(tree.host.querySelector('[data-action="clearFilter"]')!);
    expect(field(tree.host).value).toBe("");
    expect(tree.host.querySelector('[role="tree"]')!.getAttribute("data-total")).toBe("1");
  });

  it("W3b2-A2 Hide constants hides signals that never change, not one that changes once, shows the count and is remembered", async () => {
    const model = mustModel(parseText(makeVcd({ scopes: [{ name: "top", signals: ["a", "b", "c", "d", "e"] }], constants: ["top.c"], once: ["top.d"], steps: 4 })));
    const activity = activityCounts(model);
    tree = await mountTree({ header: model.header, activity, initialHideConstants: true, height: 280 });
    expect((await collectRows(tree.host)).map((row) => row.text)).toEqual(["a", "b", "d", "e"]);
    expect(tree.host.querySelector(".wave-tree-status")!.textContent).toBe("1 hidden");
    const toggle = tree.host.querySelector<HTMLInputElement>('.wave-tree-toggle input[type="checkbox"]')!;
    expect(toggle.checked).toBe(true);
    await click(toggle);
    expect((await collectRows(tree.host)).map((row) => row.text)).toEqual(["a", "b", "c", "d", "e"]);
    expect(tree.host.querySelector(".wave-tree-status")!.textContent).toBe("");
    expect(window.localStorage.getItem(HIDE_KEY)).toBe("off");
    // The change count is in every signal's tooltip.
    const rows = await collectRows(tree.host);
    expect(rows.find((row) => row.text === "a")!.title).toContain("4 changes");
    expect(rows.find((row) => row.text === "d")!.title).toContain("1 change");
  });

  it("a search that finds only constants says so and can show them", async () => {
    const model = mustModel(parseText(makeVcd({ scopes: [{ name: "top", signals: ["a", "b", "done"] }], constants: ["top.done"], steps: 4 })));
    tree = await mountTree({ header: model.header, activity: activityCounts(model), initialHideConstants: true, height: 280 });
    await typeInto(field(tree.host), "done");
    expect(tree.host.textContent).toContain('Only signals that never change match "done"');
    expect(tree.host.textContent).not.toContain("No signals match");
    await click(tree.host.querySelector('[data-action="showConstants"]')!);
    expect((await collectRows(tree.host)).map((row) => row.text)).toContain("done");
    await typeInto(field(tree.host), "zzzz");
    expect(tree.host.textContent).toContain('No signals match "zzzz"');
    expect(tree.host.querySelector('[data-action="showConstants"]')).toBeNull();
  });
});
