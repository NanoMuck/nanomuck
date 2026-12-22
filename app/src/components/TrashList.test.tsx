// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrashedItem, TrashedItems } from "../types";
import { TrashList } from "./TrashList";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const item = (original: string, more: Partial<TrashedItem> = {}): TrashedItem => ({ trashed: `.wafersmith/trash/20261222T100000-abcdef/${original}`, original, when: "2026-12-22T10:00:00Z", kind: "file", files: 1, ...more });
let host: HTMLDivElement, root: Root;
const show = async (read: () => Promise<TrashedItems>, onRestore: (item: TrashedItem) => Promise<void> = async () => undefined) => act(async () => root.render(<TrashList read={read} onRestore={onRestore} onClose={() => undefined} />));
const rows = () => [...document.querySelectorAll("tbody tr")];
const back = async (row: number) => act(async () => rows()[row]!.querySelector("button")!.click());

describe("the list of the project trash", () => {
  beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; });

  it("names each item with its folder and time, and says when there is nothing or more than it shows", async () => {
    await show(async () => ({ items: [], more: 0 }));
    expect(document.body.textContent).toContain("Nothing is in the trash.");
    await act(async () => root.unmount()); root = createRoot(host);
    await show(async () => ({ items: [item("rtl/a.v"), item("docs", { kind: "directory", files: 3, when: null })], more: 7 }));
    expect(rows().map(row => row.querySelector("td")!.textContent)).toEqual(["rtl/a.v", "docs/ 3 files"]);
    expect([rows()[0]!.querySelector("time")?.dateTime, rows()[1]!.children[1]!.textContent]).toEqual(["2026-12-22T10:00:00.000Z", "unknown"]);
    expect(document.body.textContent).toContain("7 older ones are not in this list.");
    const button = rows()[0]!.querySelector("button")!;
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toBe("rtl/a.v"); // which one the button is for
  });

  it("brings one back and stays open with the rest", async () => {
    let items = [item("rtl/a.v"), item("rtl/b.v")];
    const restore = vi.fn(async (gone: TrashedItem) => { items = items.filter(entry => entry !== gone); });
    await show(async () => ({ items, more: 0 }), restore);
    await back(0);
    expect(restore.mock.calls[0]![0].original).toBe("rtl/a.v");
    expect(rows().map(row => row.querySelector("code")!.textContent)).toEqual(["rtl/b.v"]);
  });

  it("says a refusal at its own row, and the list stays", async () => {
    let refuse = true;
    await show(async () => ({ items: [item("rtl/a.v"), item("rtl/b.v")], more: 0 }), async () => { if (refuse) throw new Error("rtl/b.v already exists; rename it first"); });
    await back(1);
    expect(rows()[1]!.querySelector('[role="alert"]')!.textContent).toBe("rtl/b.v already exists; rename it first");
    expect(rows()[0]!.querySelector('[role="alert"]')).toBeNull();
    refuse = false;
    await back(1);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("says why the trash could not be read", async () => {
    await show(async () => { throw new Error("The folder cannot be read."); });
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("The folder cannot be read.");
  });
});
