// @vitest-environment jsdom
// release-1: the (i) popovers' "Read more" shows the documentation inside the app. The desktop window drops a link that
// asks for a new window, and the repository the old links pointed at is private.
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMANDS, executeCommand, type CommandContext, type CommandState } from "../ide/commands";
import { DOC_GROUPS, DOC_PAGES, closeDoc, loadDoc, openDoc, resolveDocLink, type DocPage } from "../ide/docs";
import type { TourFacts } from "../learning/tourFacts";
import { tour } from "../learning/tourStore";
import { Modal } from "../ui";
import { click, mount, press, typeText } from "../ui/testing";
import { chaptersOf } from "./DocsContents";
import { DocsReader } from "./DocsReader";
import { headingAnchor, MarkdownView } from "./MarkdownView";
import { Explain } from "./Prose";

// Reading 34 pages can take a busy PC longer than the usual 5 s, and one page left open fails every later test.
vi.setConfig({ testTimeout: 30_000 });

afterEach(async () => { await act(async () => { closeDoc(); }); });

const reader = () => document.querySelector<HTMLElement>(".docs-reader");
const dialogs = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')];
const button = (root: ParentNode, name: string) => [...root.querySelectorAll("button")].find(item => item.textContent?.trim() === name || item.getAttribute("aria-label") === name)!;
/** Waits, letting React apply what a loaded page changes, until the check passes. */
async function until(check: () => void) {
  for (let tries = 0; ; tries += 1) {
    try { check(); return; } catch (error) { if (tries >= 1500) throw error; }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}
const shows = (text: string) => until(() => expect(reader()?.querySelector(".markdown-view")?.textContent).toContain(text));

describe("the documentation reader", () => {
  it("opens from an (i) inside a dialog, over it, and closing returns to the (i) with the typed text kept", async () => {
    function Form() {
      const [name, setName] = useState("");
      return <><Modal open title="A form" onClose={() => undefined}>
        <input aria-label="Name" value={name} onChange={event => setName(event.target.value)} />
        <p>Short. <Explain label="About the form" docs="runtimeSetup">Why it is short.</Explain></p>
      </Modal><DocsReader /></>;
    }
    await mount(<Form />);
    await typeText(document.querySelector("input")!, "counter");
    const info = document.querySelector<HTMLButtonElement>('button[aria-label="About the form"]')!;
    await click(info);
    await click(button(document.querySelector(".ui-pop")!, "Read more"));
    expect(dialogs()).toHaveLength(2);
    const title = (await loadDoc("runtimeSetup")).split(/\r?\n/)[0].replace(/^#\s+/, "");
    await shows(title);
    expect(dialogs().map(item => item.querySelector("h2")!.textContent)).toEqual(["A form", title]);      // the box has the name of the page
    expect(reader()!.textContent).toContain("Shipped with this version: docs/user-guide/RUNTIME_SETUP.md");
    expect(document.activeElement).toBe(reader()); // the top of the page, not a link somewhere down it
    await press(document.activeElement!, "Escape");
    expect(dialogs().map(item => item.querySelector("h2")!.textContent)).toEqual(["A form"]);
    expect(document.activeElement).toBe(info);
    expect(document.querySelector("input")!.value).toBe("counter");
  });

  it("follows a link to another bundled page and goes back; a link that leaves the app is written out, never an anchor", async () => {
    await mount(<DocsReader />);
    await act(async () => { openDoc("asicFlow"); });
    await shows("RTL");
    expect(reader()!.querySelector("a")).toBeNull();
    const link = [...reader()!.querySelectorAll<HTMLButtonElement>("button.docs-link")][0];
    await click(link);
    await until(() => expect((document.activeElement as HTMLElement).dataset.anchor).toBe("build-acceptance-fail-closed"));
    expect(reader()!.textContent).toContain("docs/RTL_TO_GDS.md");
    // A page that the app does not carry is written out; PDKS.md, which RTL_TO_GDS.md names too, is one of its own.
    expect([...reader()!.querySelectorAll(".docs-elsewhere")].map(item => item.textContent)).not.toContain("(docs/PDKS.md, not part of the app)");
    expect(reader()!.querySelector(".docs-elsewhere")?.textContent).toMatch(/^\(.+, not part of the app\)$/);
    expect(reader()!.querySelector("a")).toBeNull();
    await click(button(reader()!, "Back"));
    await shows("RTL");
    expect(reader()!.textContent).toContain("docs/user-guide/ASIC_FLOW.md");
    expect(button(reader()!, "Back")).toBeUndefined();
    await click(button(document.body, "Close dialog"));
    expect(reader()).toBeNull();
    await act(async () => { openDoc("learning"); });
    await shows("Nand2Tetris");
    expect([...reader()!.querySelectorAll(".docs-elsewhere code")].map(item => item.textContent)).toContain("https://www.nand2tetris.org/license");
    expect(reader()!.querySelector("a")).toBeNull();
  });

  const body = () => reader()!.closest<HTMLElement>(".ui-modal-body")!;

  it("Back goes to the place where one was reading, and so does the same guide when it is opened again", async () => {
    await mount(<DocsReader />);
    await act(async () => { openDoc("projects"); });
    await until(() => expect(reader()!.querySelector("button.docs-link")).not.toBeNull());
    expect(button(reader()!, "To the top")).toBeUndefined();
    body().scrollTop = 500;
    await click(reader()!.querySelector("button.docs-link")!);
    await until(() => expect(button(reader()!, "Back")).toBeDefined());
    await until(() => expect(reader()!.querySelector(".markdown-view")).not.toBeNull());
    body().scrollTop = 90;
    await click(button(reader()!, "Back"));
    await until(() => expect(body().scrollTop).toBe(500));
    expect(reader()!.textContent).toContain("docs/user-guide/PROJECTS.md");
    // A guide is closed to do a step, and opened again to read the next one.
    body().scrollTop = 640;
    await press(document.activeElement!, "Escape");
    expect(reader()).toBeNull();
    await act(async () => { openDoc("projects"); });
    await until(() => expect(reader()!.querySelector(".markdown-view")).not.toBeNull());
    await until(() => expect(body().scrollTop).toBe(640));
    await click(button(reader()!, "To the top"));
    expect(body().scrollTop).toBe(0);
    expect(button(reader()!, "To the top")).toBeUndefined();
    expect(document.activeElement).toBe(reader());
  });

  it("a command that a guide names has a button that opens it; one that starts a run has none", async () => {
    // What the command opens gives the focus back to what has it now: that must be the place the guide was opened from, not a button that is gone.
    const from: (Element | null)[] = [], execute = vi.fn(() => { from.push(document.activeElement); });
    tour.publish({ settled: false } as TourFacts, execute);
    const { host } = await mount(<><button type="button">Help</button><DocsReader /></>);
    host.querySelector("button")!.focus();
    await act(async () => { openDoc("firstChip"); });
    await until(() => expect(reader()!.querySelector(".docs-open")).not.toBeNull());
    const named = [...reader()!.querySelectorAll(".docs-open")].map(item => item.textContent);
    expect(named).toContain("Open Runtime setup");
    expect(named).toContain("Open Chip project guide");
    expect(named.join()).not.toMatch(/Simulate RTL|Build ASIC/);
    expect(reader()!.textContent).toContain("Simulate RTL");
    await click(button(reader()!, "Open Runtime setup"));
    expect(reader()).toBeNull(); // the guide steps aside, and keeps its place
    await until(() => expect(execute).toHaveBeenCalledExactlyOnceWith("tools.runtime"));
    expect(from).toEqual([host.querySelector("button")]);
  });

  it("offers no such button over another dialog, where it would open something behind it", async () => {
    await mount(<><Modal open title="A form" onClose={() => undefined}><p>Typed work.</p></Modal><DocsReader /></>);
    await act(async () => { openDoc("firstChip"); });
    await until(() => expect(reader()!.querySelector(".markdown-view")).not.toBeNull());
    expect(reader()!.textContent).toContain("Runtime setup");
    expect(reader()!.querySelector(".docs-open")).toBeNull();
  });

  it("opens a page for every guide that Help lists, and the (i) of the tools page still opens the tools page", async () => {
    await mount(<DocsReader />);
    const where = () => reader()!.querySelector(".docs-reader-where code")!.textContent;
    for (const [command, page] of [["help.first-run", "docs/user-guide/FIRST_RUN.md"], ["help.first-chip", "docs/FIRST_CHIP.md"], ["help.troubleshooting", "docs/TROUBLESHOOTING.md"]]) {
      await act(async () => { executeCommand(command, { state: {} as CommandState, context: {} as CommandContext }); });
      await until(() => expect(where()).toBe(page));
      await until(() => expect(reader()!.querySelector(".markdown-view h1")).not.toBeNull());
      expect(reader()!.textContent!.includes("The lines that start with Evidence are for the developers of NanoMuck.")).toBe(command === "help.troubleshooting");
      if (command === "help.first-chip") expect(button(reader()!, "first run guide")).toBeDefined(); // a first-time person is sent to the Counter
    }
    await act(async () => { openDoc("troubleshooting"); });
    await until(() => expect(where()).toBe("docs/user-guide/TROUBLESHOOTING_TOOLS.md"));
  });

  const find = () => reader()!.querySelector<HTMLInputElement>('[aria-label="Find on this page"]')!;
  const count = () => reader()!.querySelector(".docs-find [role=status]")!.textContent;
  const key = async (target: Element, init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    await act(async () => { target.dispatchEvent(event); });
    return event.defaultPrevented;
  };

  it("finds words on the page: Ctrl+F, the number of places, Enter to the next, and marks that go with the page", async () => {
    const marks = new Map<string, Set<Range>>(), scrolled: Element[] = [];
    vi.stubGlobal("Highlight", class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } });
    vi.stubGlobal("CSS", { highlights: marks });
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function () { scrolled.push(this); };
    try {
      await mount(<DocsReader />);
      await act(async () => { openDoc("troubleshootingAll"); });
      await shows("Troubleshooting");
      expect(await key(document.activeElement!, { key: "f", ctrlKey: true })).toBe(true);
      expect(document.activeElement).toBe(find());
      expect(count()).toBe("");
      // Also over the border of a word in code: the message is found as it stands on the screen.
      await typeText(find(), "SERVICE does not answer");
      const places = [...marks.get("docs-find")!];
      expect(places.length).toBeGreaterThan(1);
      expect(new Set(places.map(place => place.toString().toLowerCase()))).toEqual(new Set(["service does not answer"]));
      expect(count()).toBe(`1 of ${places.length}`);
      expect([...marks.get("docs-find-now")!]).toEqual([places[0]]);
      expect(scrolled.at(-1)!.textContent).toContain("service does not answer");
      await key(find(), { key: "Enter" });
      expect(count()).toBe(`2 of ${places.length}`);
      await key(find(), { key: "Enter", shiftKey: true });
      await click(button(reader()!, "Previous place"));
      expect(count()).toBe(`${places.length} of ${places.length}`);
      await click(button(reader()!, "Next place"));
      expect(count()).toBe(`1 of ${places.length}`);
      await typeText(find(), "zebra crossing");
      expect(count()).toBe("Not on this page");
      expect(marks.size).toBe(0);
      // Escape empties the field first; the page closes with the next one, and leaves no mark.
      await typeText(find(), "service");
      expect(marks.size).toBe(2);
      await press(find(), "Escape");
      expect(find().value).toBe("");
      expect(marks.size).toBe(0);
      await typeText(find(), "service");
      await act(async () => { closeDoc(); });
      expect(marks.size).toBe(0);
      expect(await key(document.body, { key: "f", ctrlKey: true })).toBe(false);      // without a page the keys are not ours
    } finally { vi.unstubAllGlobals(); Element.prototype.scrollIntoView = scroll; }
  });

  it("has a list of the chapters and a list of all pages, and Back leads out of both", async () => {
    await mount(<DocsReader />);
    await act(async () => { openDoc("firstRun"); });
    await shows("eight steps");
    const list = (name: string) => reader()!.querySelector<HTMLElement>(`nav[aria-label="${name}"]`);
    expect(list("Contents")).toBeNull();
    await click(button(reader()!, "Contents"));
    expect(button(reader()!, "Contents").getAttribute("aria-expanded")).toBe("true");
    expect([...list("Contents")!.querySelectorAll("button")].map(item => item.textContent)).toEqual([...reader()!.querySelectorAll(".markdown-view h2, .markdown-view h3")].map(item => item.textContent));
    // Escape closes the list and not the page.
    await press(list("Contents")!.querySelector("button")!, "Escape");
    expect(list("Contents")).toBeNull();
    expect(document.activeElement).toBe(button(reader()!, "Contents"));
    body().scrollTop = 70;
    await click(button(reader()!, "Contents"));
    await click(button(list("Contents")!, "The tools"));
    expect(list("Contents")).toBeNull();
    expect((document.activeElement as HTMLElement).dataset.anchor).toBe("the-tools");
    await click(button(reader()!, "Back"));
    await until(() => expect(body().scrollTop).toBe(70));

    await click(button(reader()!, "All pages"));
    expect(list("All pages")!.querySelector('[aria-current="page"]')!.textContent).toBe("First run");
    await click(button(reader()!, "Contents"));      // one list at a time
    expect(list("All pages")).toBeNull();
    await click(button(reader()!, "All pages"));
    await click(button(list("All pages")!, "Waveforms"));
    await until(() => expect(reader()!.textContent).toContain("docs/user-guide/WAVEFORMS.md"));
    expect(list("All pages")).toBeNull();
    await until(() => expect(reader()!.querySelector(".markdown-view h1")).not.toBeNull());
    await click(button(reader()!, "Back"));
    await until(() => expect(reader()!.textContent).toContain("docs/user-guide/FIRST_RUN.md"));
  });

  it("has no Contents button on a page without chapters", async () => {
    await mount(<DocsReader />);
    await act(async () => { openDoc("buildPerformance"); });
    await until(() => expect(reader()!.querySelector(".markdown-view h1")).not.toBeNull());
    expect(chaptersOf(await loadDoc("buildPerformance"))).toEqual([]);
    expect(button(reader()!, "Contents")).toBeUndefined();
    expect(button(reader()!, "All pages")).toBeDefined();
  });

  it("closes the open list when one searches: the place that is found would be behind it", async () => {
    await mount(<DocsReader />);
    await act(async () => { openDoc("firstRun"); });
    await shows("eight steps");
    const lists = () => reader()!.querySelectorAll(".docs-list").length;
    await click(button(reader()!, "Contents"));
    expect(lists()).toBe(1);
    await typeText(find(), "WSL");
    expect([lists(), count()!.slice(0, 5)]).toEqual([0, "1 of "]);
    // Opened again with the word still in the field: the next place closes it too.
    await click(button(reader()!, "All pages"));
    expect(lists()).toBe(1);
    await key(find(), { key: "Enter" });
    expect([lists(), count()!.slice(0, 5)]).toEqual([0, "2 of "]);
  });

  it("lists every page of the app once", () => {
    const listed = DOC_GROUPS.flatMap(group => group.pages);
    expect(listed.map(([page]) => page).sort()).toEqual(Object.keys(DOC_PAGES).sort());
    expect(new Set(listed.map(([, name]) => name)).size).toBe(listed.length);
  });

  it("draws no frame that the edges of the box cut off", async () => {
    // @ts-expect-error the window's own types know no files
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/components/docs-reader.css", "utf8") as string;
    expect(css).not.toMatch(/\.docs-reader:focus-visible\s*\{[^}]*outline: [^n]/);
    expect(css).toMatch(/\.docs-reader:focus-visible > \.docs-reader-bar\s*\{[^}]*var\(--focus\)/);
  });

  it.each<[DocPage, RegExp, RegExp]>([
    ["firstRun", /^# First run.*\n\nThis guide takes you from the installed app to your first layout/, /Written from the source and checked on one developer PC/],
    ["troubleshootingAll", /^# Troubleshooting\n\n\*\*Start here\.\*\*/, /Checklist item QUAL-2[^]*Evidence class S/],
  ])("%s begins with what the reader can do, and says at its end how it was made", async (page, begins, made) => {
    const text = (await loadDoc(page)).replace(/\r/g, ""), chapters = text.split(/^## /m);
    expect(text).toMatch(begins);
    expect(text.slice(0, 2500)).not.toMatch(/QUAL-2|Evidence class|test_evidence_ledger|Status of this guide/);
    expect(chapters.at(-1)).toMatch(/^About this page\n/);
    expect(chapters.at(-1)).toMatch(made);
    expect(chapters[0]).toContain("(#about-this-page)");
  });

  it("the first screen of Troubleshooting names ten messages, each with what to do and the way to its entry", async () => {
    const text = (await loadDoc("troubleshootingAll")).replace(/\r/g, ""), rows = text.split("## Ten messages to look at first\n")[1]!.split("\n## ")[0]!.split("\n").filter(line => /\]\(#t-\d\d/.test(line));
    expect(rows).toHaveLength(10);
    const headings = new Set([...text.matchAll(/^### (.+)$/gm)].map(match => headingAnchor(match[1]!)));
    for (const row of rows) expect(headings, row).toContain(/\]\(#(t-[^)]+)\)/.exec(row)![1]);
    expect(text.indexOf("## Ten messages")).toBeLessThan(text.indexOf("## How to read an entry"));
  });

  it("the installation guide is a page of the app, and the first chip has one name", async () => {
    expect(resolveDocLink("firstRun", "INSTALL.md")).toEqual({ kind: "page", page: "install", anchor: undefined });
    expect(await loadDoc("firstChip")).toMatch(new RegExp(`^# ${COMMANDS.find(command => command.id === "help.first-chip")!.title}\\r?\\n`));
  });

  it.each(Object.keys(DOC_PAGES) as DocPage[])("draws %s with its tables, lists and code as such", async (page) => {
    const { host } = await mount(<MarkdownView source={await loadDoc(page)} />);
    expect(host.querySelector("h1, h2")).not.toBeNull();
    expect(chaptersOf(await loadDoc(page)).map(item => item.anchor)).toEqual([...host.querySelectorAll<HTMLElement>("h2, h3")].map(item => item.dataset.anchor)); // each chapter of the contents is there to go to
    const leftOver = [...host.querySelectorAll("p, li")].map(item => item.textContent ?? "").filter(text => /^\s*\|.*\|/.test(text) || /\|\s*---/.test(text) || text.includes("```"));
    expect(leftOver).toEqual([]);
    for (const table of host.querySelectorAll("table")) {
      const columns = table.querySelectorAll("thead th").length;
      expect([...table.querySelectorAll("tbody tr")].filter(row => row.children.length !== columns).map(row => row.textContent)).toEqual([]);
    }
  });
});
