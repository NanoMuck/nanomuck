// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "../ui";
import { ARRIVAL_MS, clearOf, freePlace, GOOD_NEWS_MS, Notice } from "./Notice";

const box = { left: 784, right: 1264, height: 60 };

describe("the place of the message", () => {
  it("stays at the lower edge when nothing is in its way", () => {
    expect(clearOf(box, [], 800)).toBe(40);
    expect(clearOf(box, [{ left: 0, right: 700, top: 700, bottom: 760 }], 800)).toBe(40);
  });
  it("stands above the buttons of a dialog and above the lesson strip, one after the other", () => {
    expect(clearOf(box, [{ left: 200, right: 1080, top: 700, bottom: 750 }], 800)).toBe(108);
    expect(clearOf(box, [{ left: 0, right: 1280, top: 690, bottom: 770 }, { left: 200, right: 1080, top: 600, bottom: 650 }], 800)).toBe(208);
  });
  it("never leaves the window", () => {
    expect(clearOf(box, [{ left: 0, right: 1280, top: 10, bottom: 790 }], 800)).toBe(732);
  });
  const pane = { width: 1280, height: 800 }, row = (left: number, right: number, top: number, bottom: number) => ({ left, right, top, bottom });
  it("covers no button and no field: it goes up to the next free place, then to the other side", () => {
    expect(freePlace(box, [], [row(900, 1000, 720, 750)], pane)).toEqual({ side: "right", bottom: 88 });
    expect(freePlace(box, [], [row(20, 300, 720, 750)], pane)).toEqual({ side: "right", bottom: 40 });
    const column = Array.from({ length: 20 }, (_, i) => row(900, 1000, 10 + i * 40, 40 + i * 40));
    expect(freePlace(box, [], column, pane)).toEqual({ side: "left", bottom: 40 });
  });
  it("in a window full of fields the buttons of the dialog count most", () => {
    const full = Array.from({ length: 20 }, (_, i) => row(0, 1280, 10 + i * 40, 40 + i * 40));
    expect(freePlace(box, [row(200, 1080, 700, 750)], full, pane)).toEqual({ side: "right", bottom: 108 });
  });
});

describe("the message", () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.useFakeTimers(); host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
  const show = (good: boolean, close: () => void) => act(() => root.render(<Notice good={good} onClose={close}>Restored notes.md</Notice>));

  it("good news is a status that goes away by itself", () => {
    const close = vi.fn(); show(true, close);
    const shown = host.querySelector(".toast")!;
    expect(shown.getAttribute("role")).toBe("status"); expect(shown.classList.contains("good")).toBe(true);
    act(() => { vi.advanceTimersByTime(GOOD_NEWS_MS - 1); }); expect(close).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); }); expect(close).toHaveBeenCalledTimes(1);
  });
  it("good news stays while the focus is in it", () => {
    const close = vi.fn(); show(true, close);
    act(() => host.querySelector("button")!.focus());
    act(() => { vi.advanceTimersByTime(GOOD_NEWS_MS * 3); }); expect(close).not.toHaveBeenCalled();
  });
  it("the word of a finished run goes after 20 seconds, but not while the focus is in it", () => {
    const close = vi.fn(), finished = (key: string) => act(() => root.render(<Notice key={key} arrival open={{ label: "Open wave.vcd", run: () => undefined }} onClose={close}>The run finished.</Notice>));
    finished("held"); act(() => host.querySelector("button")!.focus());
    act(() => { vi.advanceTimersByTime(ARRIVAL_MS * 2); }); expect(close).not.toHaveBeenCalled();
    finished("free");
    act(() => { vi.advanceTimersByTime(ARRIVAL_MS - 1); }); expect(close).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); }); expect(close).toHaveBeenCalledTimes(1);
  });
  it("a failure waits behind a dialog that was opened after it, and is there again afterwards", () => {
    const close = vi.fn(), form = (open: boolean, words = "Build failed.", good = false) => act(() => { root.render(<><Notice good={good} onClose={close}>{words}</Notice><Modal open={open} title="Chip & pads" onClose={() => undefined}><input aria-label="Width" /></Modal></>); });
    form(false); form(true); act(() => { vi.advanceTimersByTime(400); });
    expect(host.querySelector(".toast")).toBeNull(); expect(close).not.toHaveBeenCalled();
    form(false); act(() => { vi.advanceTimersByTime(400); });
    expect(host.querySelector(".toast")!.textContent).toContain("Build failed.");
  });
  it("a failure that comes while a dialog is open belongs to it and is shown", () => {
    const form = (words: string | null) => act(() => { root.render(<><Modal open title="Chip & pads" onClose={() => undefined}><input aria-label="Width" /></Modal>{words && <Notice onClose={() => undefined}>{words}</Notice>}</>); });
    form(null); form("The pads were not saved."); act(() => { vi.advanceTimersByTime(4000); });
    expect(host.querySelector(".toast")!.textContent).toContain("The pads were not saved.");
  });
  describe("beside a window that stays in the page when it is closed", () => {
    const draw = (open: boolean | null, words: string | null) => act(() => { root.render(<>{words && <Notice onClose={() => undefined}>{words}</Notice>}{open !== null && <Modal open={open} keepMounted title="Build experiments" onClose={() => undefined}><input aria-label="Vary" /></Modal>}</>); });
    const later = () => act(() => { vi.advanceTimersByTime(1200); }), said = () => host.querySelector(".toast")?.textContent ?? "";
    it("a failure is there again as soon as that window is closed", () => {
      draw(null, "Build failed."); later(); draw(true, "Build failed."); later(); // it comes into the page with its first opening
      expect(said()).toBe("");
      draw(false, "Build failed."); later();
      expect(document.querySelector('[role="dialog"]')).not.toBeNull(); // out of sight, and still in the page
      expect(said()).toContain("Build failed.");
    });
    it("a failure that comes while that window is closed waits behind it when it is opened again", () => {
      draw(true, null); draw(false, null); draw(false, "Build failed."); later();
      expect(said()).toContain("Build failed.");
      draw(true, "Build failed."); later();
      expect(said()).toBe("");
    });
    it("a failure that came inside that window waits behind it when it is closed and opened again", () => {
      draw(true, null); draw(true, "The experiment did not start."); later();
      expect(said()).toContain("did not start");
      draw(false, "The experiment did not start."); later();
      expect(said()).toContain("did not start");
      draw(true, "The experiment did not start."); later();
      expect(said()).toBe("");
    });
  });
  it("moves off a button that is under it, and leaves the text of the editor out of it", () => {
    const at = (top: number, left = 800) => ({ left, right: left + 100, top, bottom: top + 30, width: 100, height: 30, x: left, y: top, toJSON: () => null }) as DOMRect;
    const own = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { return this.className.includes("toast") ? { ...at(window.innerHeight - 100, window.innerWidth - 496), width: 480, height: 60 } : this.dataset.top ? at(Number(this.dataset.top), window.innerWidth - 300) : at(-100); });
    const bar = document.body.appendChild(document.createElement("div")), button = bar.appendChild(document.createElement("button")); button.dataset.top = String(window.innerHeight - 80);
    try {
      show(false, () => undefined);
      expect(host.querySelector<HTMLElement>(".toast")!.style.bottom).toBe("88px");
      bar.className = "monaco-editor"; act(() => { vi.advanceTimersByTime(400); });
      expect(host.querySelector<HTMLElement>(".toast")!.style.bottom).toBe("40px");
    } finally { own.mockRestore(); bar.remove(); }
  });
  it("a failure is an alert that stays until it is closed", () => {
    const close = vi.fn(); show(false, close);
    expect(host.querySelector(".toast")!.getAttribute("role")).toBe("alert");
    act(() => { vi.advanceTimersByTime(GOOD_NEWS_MS * 5); }); expect(close).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLButtonElement>("button[aria-label=Dismiss]")!.click()); expect(close).toHaveBeenCalledTimes(1);
  });
});
