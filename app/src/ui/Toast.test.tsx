// @vitest-environment jsdom
import { Component, act, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAX_VISIBLE_TOASTS, ToastProvider, settleToasts, useToast, type ToastApi, type ToastInput, type ToastRecord } from "./Toast";
import { advance, click, hover, mount, nameOf, unhover } from "./testing";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

let api!: ToastApi;
function Grab() { api = useToast(); return null; }
const show = async (input: ToastInput) => { let id = ""; await act(async () => { id = api.show(input); }); return id; };
const titles = () => [...document.querySelectorAll(".ui-toast-title")].map(node => node.textContent);
const region = (live: "polite" | "assertive") => document.querySelector(`.ui-toast-region[aria-live="${live}"]`)!;
const dismissButtons = () => [...document.querySelectorAll<HTMLElement>('button[aria-label="Dismiss notification"]')];
const provide = (onError?: (toast: ToastRecord) => void) => mount(<ToastProvider onError={onError}><Grab /></ToastProvider>);

it("announces information politely and errors assertively, in regions that exist before the first toast", async () => {
  await provide();
  expect(nameOf(document.querySelector('[role="region"]')!)).toBe("Notifications");
  expect(region("polite").getAttribute("role")).toBe("status");
  expect(region("assertive").getAttribute("role")).toBe("alert");
  await show({ kind: "success", title: "Run saved" });
  await show({ kind: "error", title: "Timing failed", message: "Setup slack -2.788 ns." });
  expect(region("polite").textContent).toContain("Run saved");
  expect(region("polite").textContent).not.toContain("Timing failed");
  expect(region("assertive").textContent).toContain("Timing failed");
  expect(region("assertive").textContent).toContain("Setup slack -2.788 ns.");
  expect(document.querySelector('.ui-toast[data-kind="error"]')).not.toBeNull();
});

it("a toast that is not an error goes after six seconds; an error stays until it is dismissed", async () => {
  await provide();
  await show({ title: "Saved" });
  await show({ kind: "error", title: "Failed" });
  await advance(5900);
  expect(titles()).toEqual(["Saved", "Failed"]);
  await advance(200);
  expect(titles()).toEqual(["Failed"]);
  await advance(10 * 60 * 1000);
  expect(titles()).toEqual(["Failed"]);
  await click(dismissButtons()[0]!);
  expect(titles()).toEqual([]);
});

it("waits while the pointer is over a toast, then leaves a moment to read it", async () => {
  await provide();
  await show({ title: "Saved" });
  await advance(5000);
  const toast = document.querySelector(".ui-toast")!;
  await hover(toast);
  await advance(60_000);
  expect(titles()).toEqual(["Saved"]);
  await unhover(toast);
  await advance(1400);
  expect(titles()).toEqual(["Saved"]);
  await advance(200);
  expect(titles()).toEqual([]);
});

it("waits while focus is inside a toast", async () => {
  await provide();
  await show({ title: "Saved", action: { label: "Undo", onSelect: () => undefined } });
  const undo = [...document.querySelectorAll<HTMLElement>(".ui-toast button")].find(button => nameOf(button) === "Undo")!;
  await advance(5000);
  undo.focus();
  await advance(60_000);
  expect(titles()).toEqual(["Saved"]);
  undo.blur();
  await advance(1600);
  expect(titles()).toEqual([]);
});

it("shows at most three: a newer toast pushes out the oldest one that is not an error", async () => {
  expect(MAX_VISIBLE_TOASTS).toBe(3);
  await provide();
  for (const title of ["A", "B", "C", "D", "E"]) await show({ title });
  expect(titles()).toEqual(["C", "D", "E"]);
});

it("never lets a toast displace an error; errors beyond three wait their turn", async () => {
  const onError = vi.fn();
  await provide(onError);
  for (const title of ["E1", "E2", "E3"]) await show({ kind: "error", title });
  await show({ title: "Late" });
  expect(titles()).toEqual(["E1", "E2", "E3"]); // the information toast gave way
  await show({ kind: "error", title: "E4" });
  expect(titles()).toEqual(["E1", "E2", "E3"]); // waiting, not lost
  expect(onError.mock.calls.map(call => (call[0] as ToastRecord).title)).toEqual(["E1", "E2", "E3", "E4"]); // already reported
  await click(dismissButtons()[0]!);
  expect(titles()).toEqual(["E2", "E3", "E4"]);
});

it("settleToasts drops the oldest non-error first and keeps arrival order", () => {
  const record = (title: string, kind: ToastRecord["kind"]): ToastRecord => ({ id: title, kind, title, durationMs: 6000, createdAt: 0 });
  const list = [record("A", "info"), record("E1", "error"), record("B", "info"), record("C", "warning")];
  expect(settleToasts(list, 3).map(toast => toast.title)).toEqual(["E1", "B", "C"]);
  expect(settleToasts(list, 4)).toBe(list);
  const errors = [record("E1", "error"), record("E2", "error"), record("E3", "error"), record("E4", "error")];
  expect(settleToasts(errors, 3)).toBe(errors);
});

it("reports every error to the callback once, with what the Problems list needs, and nothing else", async () => {
  const onError = vi.fn();
  await provide(onError);
  await show({ kind: "info", title: "Checking" });
  expect(onError).not.toHaveBeenCalled();
  const id = await show({ kind: "error", title: "Timing failed", message: "Setup slack -2.788 ns." });
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({ id, kind: "error", title: "Timing failed", message: "Setup slack -2.788 ns.", createdAt: expect.any(Number) }));
  await click(dismissButtons()[0]!);
  expect(onError).toHaveBeenCalledTimes(1);
});

it("showing a toast with a live id replaces it and restarts its timer", async () => {
  await provide();
  await show({ id: "run", title: "Running" });
  await advance(5000);
  await show({ id: "run", kind: "success", title: "Done" });
  expect(titles()).toEqual(["Done"]);
  await advance(5000);
  expect(titles()).toEqual(["Done"]);
  await advance(1100);
  expect(titles()).toEqual([]);
});

it("an action runs and closes the toast; the dismiss button is named", async () => {
  const onSelect = vi.fn();
  await provide();
  await show({ title: "File deleted", action: { label: "Undo", onSelect } });
  expect(dismissButtons()).toHaveLength(1);
  const undo = [...document.querySelectorAll<HTMLElement>(".ui-toast button")].find(button => nameOf(button) === "Undo")!;
  await click(undo);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(titles()).toEqual([]);
});

it("clear and dismiss remove toasts", async () => {
  await provide();
  const id = await show({ title: "One" });
  await show({ title: "Two" });
  await act(async () => api.dismiss(id));
  expect(titles()).toEqual(["Two"]);
  await act(async () => api.clear());
  expect(titles()).toEqual([]);
});

it("useToast without a provider fails loudly instead of dropping the toast", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  class Boundary extends Component<{ children: ReactNode }, { message: string | null }> {
    state = { message: null as string | null };
    static getDerivedStateFromError(error: Error) { return { message: error.message }; }
    render() { return this.state.message ?? this.props.children; }
  }
  const { host } = await mount(<Boundary><Grab /></Boundary>);
  expect(host.textContent).toContain("ToastProvider");
});
