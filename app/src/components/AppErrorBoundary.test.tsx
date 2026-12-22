// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepUnsavedText, unsavedText } from "../ide/unsavedCopy";
import { lastFile, noteFile } from "../ide/lastProject";
import { AppErrorBoundary, errorDetails } from "./AppErrorBoundary";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root; let host: HTMLElement; let copied: string[];
beforeEach(() => {
  copied = []; localStorage.clear();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  vi.spyOn(console, "error").mockImplementation(() => undefined); // React reports the caught fault there
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); keepUnsavedText({ path: null, content: "", dirty: false }); vi.restoreAllMocks(); });
function Broken(): never { throw new Error("no such file: C:\\Users\\O'Brien Jürgen\\chips\\counter.sv"); }
/** As App does: the text is handed over while drawing, then something below fails. */
function Window({ file }: { file: { path: string; content: string; dirty: boolean } }) { keepUnsavedText(file); return <Broken />; }
const mount = async (element: React.ReactElement, reload = vi.fn()) => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<AppErrorBoundary reload={reload}>{element}</AppErrorBoundary>));
  return reload;
};
const button = (name: string) => [...host.querySelectorAll("button")].find(item => item.textContent === name)!;

describe("the window after a fault in drawing it", () => {
  it("draws the app when nothing is wrong", async () => {
    await mount(<p>the app</p>);
    expect(host.textContent).toBe("the app");
  });

  it("shows the unsaved text with a copy button, and reloads only when asked", async () => {
    const reload = await mount(<Window file={{ path: "src/counter.sv", content: "module counter; // typed just now\n", dirty: true }} />);
    expect(host.textContent).toContain("Something in this window stopped working.");
    expect(host.textContent).toContain("Files you saved are not affected, and runs go on in the background service.");
    expect(host.textContent).toContain("Your unsaved changes to src/counter.sv are below. Copy them before you reload.");
    const field = host.querySelector("textarea")!;
    expect([field.value, field.readOnly]).toEqual(["module counter; // typed just now\n", true]);
    await act(async () => button("Copy").click());
    expect(copied).toEqual(["module counter; // typed just now\n"]);
    expect(reload).not.toHaveBeenCalled();
    await act(async () => button("Reload the window").click());
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("speaks of no unsaved text when everything is saved", async () => {
    await mount(<Window file={{ path: "src/counter.sv", content: "module counter;\n", dirty: false }} />);
    expect(unsavedText()).toBeNull();
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).not.toContain("unsaved");
  });

  it("opens without the remembered project when that is what cannot be drawn", async () => {
    localStorage.setItem("nanomuck.lastProject", "C:/chips/counter/counter.sbproj");
    localStorage.setItem("nanomuck.dock.open", "1");
    noteFile("C:/chips/counter/counter.sbproj", "layout/broken.sch", 1); // perhaps this file is what cannot be drawn
    noteFile("C:/chips/other/other.sbproj", "rtl/b.v", 1);
    const reload = await mount(<Broken />);
    expect(host.textContent).toContain("If this comes back after a reload, open NanoMuck without the project. The project stays as it is.");
    await act(async () => button("Reload the window").click());
    expect(localStorage.getItem("nanomuck.lastProject")).not.toBeNull(); // a reload comes back to the project
    reload.mockImplementation(() => expect(localStorage.getItem("nanomuck.lastProject")).toBeNull());
    await act(async () => button("Open without this project").click());
    expect(reload).toHaveBeenCalledTimes(2);
    expect([lastFile("C:/chips/counter/counter.sbproj"), lastFile("C:/chips/other/other.sbproj")?.file]).toEqual([null, "rtl/b.v"]); // the project then opens on its first file
    expect(localStorage.getItem("nanomuck.dock.open")).toBe("1"); // nothing else is forgotten
  });

  it("does not offer that when no project is remembered", async () => {
    await mount(<Broken />);
    expect(button("Open without this project")).toBeUndefined();
    expect(host.textContent).not.toContain("without the project");
  });

  it("copies details that name the fault but not the home folder", async () => {
    await mount(<Broken />);
    await act(async () => button("Copy the error details").click());
    expect(copied[0]).toContain("no such file: C:\\Users\\<name>\\chips\\counter.sv");
    expect(copied[0]).toContain("Broken");
    expect(copied[0]).not.toMatch(/O'Brien|Jürgen/);
  });

  it.each([
    "C:\\Users\\ada\\x.sv", "C:/Users/ada/x.sv", "C:\\\\Users\\\\ada\\\\x.sv", "file:///C:/Users/ada/x.sv", "/home/ada/x.sv", "/mnt/c/Users/ada/x.sv", "/Users/ada/x.sv",
    "C:/Users/%61da%20grace/x.sv".replace("%61", "a"), "http://127.0.0.1/files?root=C%3A%5CUsers%5Cada%5Cx.sv", "C:\\Users\\ada grace\\x.sv",
  ])("leaves the name out of %s", text => {
    const details = errorDetails(new Error(text), "");
    expect(details).not.toMatch(/\bada\b|grace/);
    expect(details).toContain("x.sv");
  });
});
