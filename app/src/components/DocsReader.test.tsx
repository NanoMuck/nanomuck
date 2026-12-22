// @vitest-environment jsdom
// release-1: the (i) popovers' "Read more" shows the documentation inside the app. The desktop window drops a link that
// asks for a new window, and the repository the old links pointed at is private.
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeCommand, type CommandContext, type CommandState } from "../ide/commands";
import { DOC_PAGES, closeDoc, loadDoc, openDoc, type DocPage } from "../ide/docs";
import type { TourFacts } from "../learning/tourFacts";
import { tour } from "../learning/tourStore";
import { Modal } from "../ui";
import { click, mount, press, typeText } from "../ui/testing";
import { DocsReader } from "./DocsReader";
import { MarkdownView } from "./MarkdownView";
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
    expect(dialogs().map(item => item.querySelector("h2")!.textContent)).toEqual(["A form", "Documentation"]);
    await shows((await loadDoc("runtimeSetup")).split(/\r?\n/)[0].replace(/^#\s+/, ""));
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

  it.each(Object.keys(DOC_PAGES) as DocPage[])("draws %s with its tables, lists and code as such", async (page) => {
    const { host } = await mount(<MarkdownView source={await loadDoc(page)} />);
    expect(host.querySelector("h1, h2")).not.toBeNull();
    const leftOver = [...host.querySelectorAll("p, li")].map(item => item.textContent ?? "").filter(text => /^\s*\|.*\|/.test(text) || /\|\s*---/.test(text) || text.includes("```"));
    expect(leftOver).toEqual([]);
    for (const table of host.querySelectorAll("table")) {
      const columns = table.querySelectorAll("thead th").length;
      expect([...table.querySelectorAll("tbody tr")].filter(row => row.children.length !== columns).map(row => row.textContent)).toEqual([]);
    }
  });
});
