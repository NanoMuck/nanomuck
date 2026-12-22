// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARRIVAL_MS, clearOf, GOOD_NEWS_MS, Notice } from "./Notice";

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
  it("a failure is an alert that stays until it is closed", () => {
    const close = vi.fn(); show(false, close);
    expect(host.querySelector(".toast")!.getAttribute("role")).toBe("alert");
    act(() => { vi.advanceTimersByTime(GOOD_NEWS_MS * 5); }); expect(close).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLButtonElement>("button[aria-label=Dismiss]")!.click()); expect(close).toHaveBeenCalledTimes(1);
  });
});
