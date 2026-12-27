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
/** Rows of 30 px, one under the other, as on the screen. */
const rowBoxes = () => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { const top = Math.max(0, items().indexOf(this)) * 30; return { x: 0, y: top, left: 0, top, width: 220, height: 30, right: 220, bottom: top + 30 } as DOMRect; });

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

it("a mouse that rests on a submenu row opens it; a mouse that passes, a touch and a key do not", async () => {
  vi.useFakeTimers();
  const boxes = rowBoxes();
  try {
    const onSelect = vi.fn();
    const rows: MenuEntry[] = [...nested(onSelect), { kind: "submenu", id: "off", label: "Tools", entries: [], disabled: true, reason: "No project." }];
    const host = await mount(<Menu label="Main menu" trigger="..." entries={rows} />);
    const point = async (type: string, row: number, x: number, y: number, more: object = {}) => act(async () => {
      items()[row]!.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: type === "click" ? 1 : 0 }), { pointerType: "mouse", ...more }));
    });
    const wait = async (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
    await act(async () => host.querySelector("button")!.click());
    const root = ["File", "Panels", "Expand", "Tools"];
    await point("pointermove", 0, 10, 10); await wait(150);
    await point("pointermove", 1, 10, 40); await wait(150);          // on its way: neither row opened
    expect(labels()).toEqual(root);
    await point("pointermove", 2, 10, 70); await wait(1000);          // no submenu
    await point("pointermove", 3, 10, 90); await wait(1000);          // a grey one
    await point("pointermove", 1, 10, 41, { pointerType: "touch" }); await wait(1000);
    await point("pointermove", 1, 10, 42); await press(menu()!, "ArrowDown"); await wait(1000);
    await point("pointermove", 1, 10, 43); await act(async () => { items()[1]!.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body })); }); await wait(1000);
    expect(labels()).toEqual(root);
    await point("pointermove", 0, 10, 12); await wait(250);
    expect(labels()).toEqual(["‹ Main menu", "New project", "Save"]);
    // The press that was meant for the row File arrives when its list is there already: it must not run what lies under the mouse now.
    await point("pointerdown", 1, 10, 12); await point("click", 1, 10, 12);
    expect(onSelect).not.toHaveBeenCalled(); expect(menu()).not.toBeNull();
    // The list came under a mouse that stands still: nothing opens by itself, back at the top neither.
    await press(menu()!, "Escape");
    await point("pointermove", 1, 10, 12); await wait(1000);
    expect(labels()).toEqual(root);
    await point("pointermove", 1, 10, 45); await wait(250);
    expect(labels()).toEqual(["‹ Main menu", "Explorer"]);
    await wait(600); await point("pointermove", 1, 10, 47); await point("pointerdown", 1, 10, 47); await point("click", 1, 10, 47);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(menu()).toBeNull();
  } finally { boxes.mockRestore(); vi.useRealTimers(); }
});

it("a list that comes under the mouse waits until the mouse leaves its place: a hand that trembles runs and opens nothing", async () => {
  vi.useFakeTimers();
  const boxes = rowBoxes();
  try {
    const onSelect = vi.fn();
    const rows: MenuEntry[] = [{ kind: "submenu", id: "file", label: "File", entries: [{ id: "new", label: "New project", onSelect }, { id: "save", label: "Save", onSelect }] }, ...nested(onSelect).slice(1)];
    const host = await mount(<Menu label="Main menu" trigger="..." entries={rows} />);
    const trigger = host.querySelector("button")!;
    const wait = async (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
    /** What a mouse at this height sends: to the row that lies there now. */
    const mouse = async (type: string, y: number) => act(async () => {
      items()[Math.floor(y / 30)]!.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 20, clientY: y, detail: type === "click" ? 1 : 0 }), { pointerType: "mouse" }));
    });
    const press = async (down: number, up = down) => { await mouse("pointerdown", down); if (up !== down) await mouse("pointermove", up); await mouse("click", up); };
    const root = ["File", "Panels", "Expand"], panels = ["‹ Main menu", "Explorer"], file = ["‹ Main menu", "New project", "Save"];
    await act(async () => trigger.click());
    // The press meant for Panels comes when its list is there already, and the hand moves a little before and during it.
    await mouse("pointermove", 58); await wait(250);
    expect(labels()).toEqual(panels);
    await mouse("pointermove", 57); await press(57, 58);
    expect(onSelect).not.toHaveBeenCalled(); expect(labels()).toEqual(panels);
    await wait(500); await mouse("pointerdown", 58); await wait(200); await mouse("click", 58); // begun in time, let go later
    expect(onSelect).not.toHaveBeenCalled(); expect(labels()).toEqual(panels);
    await press(58);
    expect(onSelect).toHaveBeenCalledTimes(1); expect(menu()).toBeNull();
    // Over the edge of the row it is still that press; a row farther away is meant as it stands there, at once.
    await act(async () => trigger.click());
    await mouse("pointermove", 28); await wait(250);
    expect(labels()).toEqual(file);
    await press(29, 31);
    expect(onSelect).toHaveBeenCalledTimes(1); expect(labels()).toEqual(file);
    await mouse("pointermove", 70); await press(70);
    expect(onSelect).toHaveBeenCalledTimes(2); expect(menu()).toBeNull();
    // Back: the menu stays, although the mouse rests on File now. File opens again when the mouse comes from another row.
    await act(async () => trigger.click());
    await mouse("pointermove", 40); await press(40);
    expect(labels()).toEqual(panels);
    await mouse("pointermove", 12); await press(12);
    expect(labels()).toEqual(root);
    await mouse("pointermove", 13); await wait(1000);
    expect(labels()).toEqual(root);
    await mouse("pointermove", 80); await mouse("pointermove", 14); await wait(250);
    expect(labels()).toEqual(file);
    // A menu that its button opened has no mouse on it: its first row opens by resting, also where the mouse was before.
    await act(async () => trigger.click()); await act(async () => trigger.click());
    expect(labels()).toEqual(root);
    await mouse("pointermove", 15); await wait(250);
    expect(labels()).toEqual(file);
  } finally { boxes.mockRestore(); vi.useRealTimers(); }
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

it("keeps every row in its place while it is open: one that has gone is switched off, a new one comes at the end", async () => {
  const boxes = rowBoxes(), stop = vi.fn(), simulate = vi.fn(), check = vi.fn();
  try {
    const stopRow: MenuEntry = { id: "stop", label: "Stop the simulation", onSelect: stop, gone: "This run has ended." }, line: MenuEntry = { kind: "separator", id: "line" };
    const rows: MenuEntry[] = [{ id: "sim", label: "Simulate RTL", onSelect: simulate }, { id: "check", label: "Check the timing", onSelect: check }];
    let set!: (entries: MenuEntry[]) => void;
    function Runs() { const [entries, change] = useState<MenuEntry[]>([stopRow, line, ...rows]); set = change; return <Menu label="More runs" trigger="v" entries={entries} />; }
    const host = await mount(<Runs />), trigger = host.querySelector("button")!;
    /** What a mouse sends to the row that lies at this height now. */
    const at = (type: string, y: number) => act(async () => { items()[Math.floor(y / 30)]!.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 20, clientY: y, detail: type === "click" ? 1 : 0 })); });
    await act(async () => trigger.click());
    expect(document.activeElement).toBe(items()[0]);
    await at("pointerdown", 10); await act(async () => set(rows)); await at("click", 10); // the run ends under the finger
    expect([stop, simulate].map(ran => ran.mock.calls.length)).toEqual([0, 0]);
    expect(labels()).toEqual(["Stop the simulation", "Simulate RTL", "Check the timing"]);
    expect([items()[0]!.getAttribute("aria-disabled"), items()[0]!.title, menu()!.querySelectorAll('[role="separator"]').length]).toEqual(["true", "This run has ended.", 1]);
    expect(document.activeElement).toBe(items()[0]); // the keyboard does not fall out of the menu, and goes on from here
    await press(menu()!, "ArrowDown");
    expect(document.activeElement).toBe(items()[1]);
    await act(async () => trigger.click()); await act(async () => trigger.click()); // opened again, it is what it is now
    expect(labels()).toEqual(["Simulate RTL", "Check the timing"]);
    await at("pointerdown", 10); await act(async () => set([stopRow, line, rows[1]!])); await at("click", 10); // a run begins, and the button itself says Simulate RTL now
    expect(labels()).toEqual(["Simulate RTL", "Check the timing", "Stop the simulation"]);
    expect(items()[0]!.title).toBe("This has changed while the menu was open. Open the menu again.");
    expect([stop, simulate].map(ran => ran.mock.calls.length)).toEqual([0, 0]);
    await at("click", 40);
    expect(check).toHaveBeenCalledTimes(1);
  } finally { boxes.mockRestore(); }
});

/** A menu whose entries the test changes while it is open. */
async function live(first: MenuEntry[]) {
  let set!: (entries: MenuEntry[]) => void;
  function Live() { const [entries, change] = useState(first); set = change; return <Menu label="Main menu" trigger="..." entries={entries} />; }
  const trigger = (await mount(<Live />)).querySelector("button")!;
  return { trigger, set: (entries: MenuEntry[]) => act(async () => set(entries)) };
}

it("keeps rows apart that share an id: a heading, a line and two rows never take each other's place", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined); // React names the double id there
  try {
    const one = vi.fn(), two = vi.fn();
    const rows = (zoom: number, ...items: MenuEntry[]): MenuEntry[] => [{ kind: "heading", id: "x", label: "Recent projects" }, ...items, { kind: "separator", id: "x" }, { kind: "heading", id: "zoom", label: `Zoom ${zoom}%` }];
    const first: MenuEntry = { id: "x", label: "One", onSelect: one }, second: MenuEntry = { id: "x", label: "Two", onSelect: two };
    const drawn = () => [...menu()!.children].map(item => item.getAttribute("role") === "separator" ? "-" : `${item.querySelector(".ui-menu-label")?.textContent ?? `[${item.textContent}]`}${item.getAttribute("aria-disabled") ? " (off)" : ""}`);
    const { trigger, set } = await live(rows(100, first, second));
    await act(async () => trigger.click());
    expect(drawn()).toEqual(["[Recent projects]", "One", "Two", "-", "[Zoom 100%]"]);
    await set(rows(110, second)); // the words of a heading go on; the row that has gone is not the other one
    expect(drawn()).toEqual(["[Recent projects]", "One (off)", "Two", "-", "[Zoom 110%]"]);
    await act(async () => items()[0]!.click());
    expect([one, two].map(ran => ran.mock.calls.length)).toEqual([0, 0]);
    await act(async () => items()[1]!.click());
    expect([one, two].map(ran => ran.mock.calls.length)).toEqual([0, 1]);
  } finally { error.mockRestore(); }
});

it("an open submenu that has gone leaves the menu at its parent, where one Escape closes it", async () => {
  const boxes = rowBoxes(), ran = vi.fn();
  try {
    const others: MenuEntry[] = [{ id: "a", label: "Open", onSelect: ran }, { id: "b", label: "Close", onSelect: ran }];
    const recent: MenuEntry = { kind: "submenu", id: "recent", label: "Recent projects", entries: [{ id: "one", label: "One", onSelect: ran }] };
    const { trigger, set } = await live([recent, ...others]);
    await act(async () => trigger.click()); await act(async () => items()[0]!.click());
    expect(labels()).toEqual(["‹ Main menu", "One"]);
    const point = (type: string) => act(async () => { items()[1]!.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 20, clientY: 40, detail: type === "click" ? 1 : 0 }), { pointerType: "mouse" })); });
    await point("pointermove");
    await set(others);
    expect(labels()).toEqual(["Open", "Close"]);
    expect(document.activeElement).toBe(items()[0]);
    await point("pointerdown"); await point("click"); // meant for the row "One", which lay there
    expect(ran).not.toHaveBeenCalled();
    await set([recent, ...others]); // there again: the list on the screen stays
    expect(labels()).toEqual(["Open", "Close", "Recent projects"]);
    await press(menu()!, "Escape");
    expect(menu()).toBeNull(); expect(document.activeElement).toBe(trigger);
  } finally { boxes.mockRestore(); }
});
