// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount } from "../ui/testing";
import { FileLocation } from "./FileLocation";

const ROOT = String.raw`C:\chips\counter`;
const writeText = vi.fn(async (_text: string) => undefined);
const buttons = (host: Element) => [...host.querySelectorAll("button")];
const said = (host: Element) => host.querySelector('[role="status"]')!.textContent;
beforeEach(() => { writeText.mockReset(); vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } }); });
afterEach(() => { vi.unstubAllGlobals(); });
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
/** The window of the desktop program: only there a folder of Windows can be opened. */
const inTheProgram = () => { vi.stubGlobal("__TAURI_INTERNALS__", {}); invoke.mockReset(); };

describe("FileLocation: where a file lies on this PC", () => {
  it("shows the full path with one kind of stroke, also of a hidden folder, and copies exactly that", async () => {
    const { host } = await mount(<FileLocation root={ROOT} path=".wafersmith/submissions/ttsky26d-1" />);
    const full = String.raw`C:\chips\counter\.wafersmith\submissions\ttsky26d-1`;
    expect(host.querySelector("code")!.textContent).toBe(full);
    expect(said(host)).toBe("");
    await click(buttons(host)[0]!);
    expect(writeText).toHaveBeenCalledWith(full);
    expect(said(host)).toBe("Copied the path.");
  });

  it("shows a path that is known in full as it is", async () => {
    const { host } = await mount(<FileLocation root={ROOT} path="chip.zip" full="D:/shared/chip.zip" />);
    expect(host.querySelector("code")!.textContent).toBe("D:/shared/chip.zip");
  });

  it("does not call the next file copied", async () => {
    const { host, rerender } = await mount(<FileLocation root={ROOT} path="a.gds" />);
    await click(buttons(host)[0]!);
    expect(said(host)).toBe("Copied the path.");
    await rerender(<FileLocation root={ROOT} path="b.gds" />);
    expect(said(host)).toBe("");
  });

  it("says how to copy by hand when the clipboard is not available", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const { host } = await mount(<FileLocation root={ROOT} path="a.gds" />);
    await click(buttons(host)[0]!);
    expect(said(host)).toBe("The clipboard is not available here. Select the path and press Ctrl+C.");
  });

  it("two of them on one page: each button is described by its own path", async () => {
    const { host } = await mount(<><FileLocation root={ROOT} path="out/tile" /><FileLocation root={ROOT} path="out/tile.zip" /></>);
    const paths = buttons(host).map(item => { expect(item.textContent).toBe("Copy path"); return document.getElementById(item.getAttribute("aria-describedby")!)!.textContent; });
    expect(paths).toEqual([String.raw`C:\chips\counter\out\tile`, String.raw`C:\chips\counter\out\tile.zip`]);
  });

  it("shows the folder in Windows, and names the file by its project, never by the full path", async () => {
    inTheProgram(); invoke.mockResolvedValue(undefined);
    const { host } = await mount(<FileLocation root={ROOT} path="out/chip.gds" />);
    expect(buttons(host).map(item => item.textContent)).toEqual(["Show in folder", "Copy path"]);
    await click(buttons(host)[0]!);
    expect(invoke).toHaveBeenCalledWith("show_in_folder", { root: ROOT, path: "out/chip.gds" });
    expect(said(host)).toBe("");
  });

  it("says when the file is gone, and forgets it with the next press", async () => {
    inTheProgram(); invoke.mockRejectedValue("This file is not there any more.");
    const { host } = await mount(<FileLocation root={ROOT} path="out/chip.gds" />);
    await click(buttons(host)[0]!);
    expect(said(host)).toBe("This file is not there any more.");
    await click(buttons(host)[1]!);
    expect(said(host)).toBe("Copied the path.");
  });

  it("a place outside of a project can only be copied", async () => {
    inTheProgram();
    const { host } = await mount(<FileLocation root={ROOT} path="chip.zip" full="D:/shared/chip.zip" />);
    expect(buttons(host).map(item => item.textContent)).toEqual(["Copy path"]);
  });

  it("does not speak of links that do not work: it also stands where there is no link", async () => {
    const { host } = await mount(<FileLocation root={ROOT} path="a.gds" />);
    expect(host.textContent).toBe(String.raw`C:\chips\counter\a.gds` + "Copy path");
  });
});
