// @vitest-environment jsdom
import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { Menu, type MenuEntry } from "./Menu";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const undo of cleanup.reverse()) await undo(); cleanup = []; });

async function mount(node: ReactNode) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  cleanup.push(async () => { await act(async () => root.unmount()); host.remove(); });
  return host;
}
const press = async (target: Element, key: string) => act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')];
const entries = (onSelect = vi.fn()): MenuEntry[] => [
  { id: "a", label: "Expand", shortcut: "Ctrl+M", onSelect },
  { id: "b", label: "Pop out", disabled: true, onSelect },
  { kind: "separator", id: "s" },
  { id: "c", label: "Close", onSelect },
];

it("opens from the keyboard, keeps one tabbable item and skips disabled items", async () => {
  const host = await mount(<Menu label="Panel menu" trigger="..." entries={entries()} />);
  const trigger = host.querySelector("button")!;
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  trigger.focus();
  await press(trigger, "ArrowDown");
  expect(menu()).not.toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(items().map(item => item.querySelector(".ui-menu-label")?.textContent)).toEqual(["Expand", "Pop out", "Close"]);
  expect(document.activeElement).toBe(items()[0]);
  expect(items().filter(item => item.tabIndex === 0)).toHaveLength(1);
  await press(menu()!, "ArrowDown");
  expect(document.activeElement).toBe(items()[2]); // Pop out is disabled and skipped
  await press(menu()!, "ArrowDown");
  expect(document.activeElement).toBe(items()[0]); // wraps
  await press(menu()!, "ArrowUp");
  expect(document.activeElement).toBe(items()[2]);
  await press(menu()!, "Home");
  expect(document.activeElement).toBe(items()[0]);
  await press(menu()!, "End");
  expect(document.activeElement).toBe(items()[2]);
  expect(items().filter(item => item.tabIndex === 0)).toHaveLength(1);
  expect(items()[1]!.getAttribute("aria-disabled")).toBe("true");
});

it("ArrowUp opens on the last item and Escape closes the menu and returns focus to the button", async () => {
  const host = await mount(<Menu label="Panel menu" trigger="..." entries={entries()} />);
  const trigger = host.querySelector("button")!;
  trigger.focus();
  await press(trigger, "ArrowUp");
  expect(document.activeElement).toBe(items()[2]);
  await press(menu()!, "Escape");
  expect(menu()).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
});

it("choosing an item runs it, closes the menu and returns focus to the button", async () => {
  const onSelect = vi.fn();
  const host = await mount(<Menu label="Panel menu" trigger="..." entries={entries(onSelect)} />);
  const trigger = host.querySelector("button")!;
  await act(async () => { trigger.click(); });
  expect(menu()).not.toBeNull();
  await act(async () => { items()[0]!.click(); });
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(trigger);
  await act(async () => { trigger.click(); });
  await act(async () => { items()[1]!.click(); }); // disabled: nothing happens, the menu stays open
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(menu()).not.toBeNull();
});

it("puts the focus on the button before the action runs, so a dialog it opens can give the focus back there", async () => {
  let focused: Element | null = null;
  const host = await mount(<Menu label="Panel menu" trigger="..." entries={entries(vi.fn(() => { focused = document.activeElement; }))} />);
  const trigger = host.querySelector("button")!;
  await press(trigger, "ArrowDown");
  await act(async () => { items()[0]!.click(); });
  expect(focused).toBe(trigger);
});

it("toggles are menuitemcheckbox rows whose state is announced", async () => {
  function Panels() {
    const [shown, setShown] = useState(false);
    const rows: MenuEntry[] = [{ kind: "heading", id: "h", label: "Panels" }, { kind: "check", id: "p", label: "Explorer", checked: shown, onSelect: () => setShown(value => !value) }];
    return <Menu label="Panels" trigger="View" entries={rows} />;
  }
  const host = await mount(<Panels />);
  const trigger = host.querySelector("button")!;
  await act(async () => { trigger.click(); });
  expect(items()).toHaveLength(1);
  expect(items()[0]!.getAttribute("role")).toBe("menuitemcheckbox");
  expect(items()[0]!.getAttribute("aria-checked")).toBe("false");
  await act(async () => { items()[0]!.click(); });
  await act(async () => { trigger.click(); });
  expect(items()[0]!.getAttribute("aria-checked")).toBe("true");
});

it("a press outside closes the menu", async () => {
  const host = await mount(<><Menu label="Panel menu" trigger="..." entries={entries()} /><button id="elsewhere">elsewhere</button></>);
  await act(async () => { host.querySelector("button")!.click(); });
  expect(menu()).not.toBeNull();
  await act(async () => { host.querySelector("#elsewhere")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
  expect(menu()).toBeNull();
});

it("typeahead jumps to the next row that starts with the typed letter; a longer prefix narrows it; disabled rows are skipped", async () => {
  vi.useFakeTimers();
  try {
    const rows: MenuEntry[] = ["Expand", "Explorer", "Close", "Terminal", "Timing"].map((label, index) => ({ id: label, label, disabled: label === "Terminal" || undefined, onSelect: vi.fn() }) as MenuEntry);
    expect(rows).toHaveLength(5);
    const host = await mount(<Menu label="Panels" trigger="View" entries={rows} />);
    const trigger = host.querySelector("button")!;
    trigger.focus();
    await press(trigger, "ArrowDown");
    const label = () => document.activeElement?.querySelector(".ui-menu-label")?.textContent;
    const type = async (key: string, wait = 800) => { await press(menu()!, key); await act(async () => { vi.advanceTimersByTime(wait); }); };
    expect(label()).toBe("Expand");
    await type("t");
    expect(label()).toBe("Timing"); // Terminal is disabled and not offered
    await type("e");
    expect(label()).toBe("Expand"); // wraps round to the next row starting with e
    await type("e");
    expect(label()).toBe("Explorer");
    await type("c");
    expect(label()).toBe("Close");
    await type("e", 0);
    await type("x", 0); // "ex" typed together: a prefix, so it stays on the first row that matches
    await type("p", 0);
    expect(label()).toBe("Expand");
    await type("l");
    expect(label()).toBe("Explorer"); // "expl"
    expect(items().filter(item => item.tabIndex === 0)).toHaveLength(1);
    await type("z");
    expect(label()).toBe("Explorer"); // nothing starts with z: focus stays
  } finally { vi.useRealTimers(); }
});

it("Tab closes the menu and puts focus on the button, so the browser moves on from there", async () => {
  const host = await mount(<><Menu label="Panel menu" trigger="..." entries={entries()} /><button id="next">Next</button></>);
  const trigger = host.querySelector("button")!;
  await act(async () => { trigger.click(); });
  expect(menu()).not.toBeNull();
  expect(document.activeElement).toBe(items()[0]);
  await press(menu()!, "Tab");
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("the button points at the open menu with aria-controls", async () => {
  const host = await mount(<Menu label="Panel menu" trigger="..." entries={entries()} />);
  const trigger = host.querySelector("button")!;
  expect(trigger.hasAttribute("aria-controls")).toBe(false);
  await act(async () => { trigger.click(); });
  expect(menu()!.id).not.toBe("");
  expect(trigger.getAttribute("aria-controls")).toBe(menu()!.id);
  expect(menu()!.closest("[data-ui-layer]")).not.toBeNull(); // a modal dialog lets focus move into it
});

const nested = (onSelect = vi.fn()): MenuEntry[] => [
  { kind: "submenu", id: "file", label: "File", entries: [{ id: "new", label: "New project", onSelect }, { id: "save", label: "Save", onSelect, disabled: true, reason: "No unsaved changes." }] },
  { kind: "heading", id: "h", label: "View" },
  { kind: "submenu", id: "panels", label: "Panels", entries: [{ kind: "check", id: "ex", label: "Explorer", checked: true, onSelect }] },
  { id: "x", label: "Expand", onSelect },
];
const labels = () => items().map(item => item.querySelector(".ui-menu-label")?.textContent);

it("a submenu row opens its own list under a Back row; Back, ArrowLeft and Escape return one level", async () => {
  const onSelect = vi.fn();
  const host = await mount(<Menu label="Main menu" trigger="..." entries={nested(onSelect)} />);
  await act(async () => host.querySelector("button")!.click());
  expect(labels()).toEqual(["File", "Panels", "Expand"]);
  expect(items()[0]!.getAttribute("aria-haspopup")).toBe("menu");
  await act(async () => items()[0]!.click());
  expect(labels()).toEqual(["‹ Main menu", "New project", "Save"]);
  expect(menu()!.getAttribute("aria-label")).toBe("File");
  expect(document.activeElement).toBe(items()[1]); // the first real row, not the Back row
  await press(menu()!, "ArrowLeft");
  expect(labels()).toEqual(["File", "Panels", "Expand"]);
  await press(menu()!, "ArrowDown");
  await press(menu()!, "ArrowRight");
  expect(labels()).toEqual(["‹ Main menu", "Explorer"]);
  await press(menu()!, "Escape");
  expect(labels()).toEqual(["File", "Panels", "Expand"]);
  await act(async () => items()[0]!.click());
  await act(async () => items()[0]!.click()); // the Back row
  expect(labels()).toEqual(["File", "Panels", "Expand"]);
  expect(onSelect).not.toHaveBeenCalled();
});

it("choosing a row inside a submenu runs it and closes the whole menu; Escape at the top closes it", async () => {
  const onSelect = vi.fn();
  const host = await mount(<Menu label="Main menu" trigger="..." entries={nested(onSelect)} />);
  const trigger = host.querySelector("button")!;
  await act(async () => trigger.click());
  await act(async () => items()[0]!.click());
  await act(async () => items()[1]!.click());
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(menu()).toBeNull();
  await act(async () => trigger.click());
  expect(menu()).not.toBeNull();
  await press(menu()!, "Escape");
  expect(menu()).toBeNull();
});

it("a disabled row says why: the reason is its tooltip and accessible description, and choosing it does nothing", async () => {
  const onSelect = vi.fn();
  const host = await mount(<Menu label="Main menu" trigger="..." entries={[{ id: "save", label: "Save", disabled: true, reason: "No unsaved changes.", onSelect }, { id: "open", label: "Open", onSelect }]} />);
  await act(async () => host.querySelector("button")!.click());
  const row = items()[0]!;
  expect(row.title).toBe("No unsaved changes.");
  expect(row.getAttribute("aria-description")).toBe("No unsaved changes.");
  expect(row.getAttribute("aria-disabled")).toBe("true");
  await act(async () => row.click());
  expect(onSelect).not.toHaveBeenCalled();
  expect(menu()).not.toBeNull();
  expect(items()[1]!.title).toBe("");
});
