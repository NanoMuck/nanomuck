// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Job } from "../types";
import { CheckFindings } from "./CheckFindings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root, runs = 0;
beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const show = async (report: unknown, mode = "cdc", status = "succeeded", ok = true) => {
  const ask = vi.fn(async (_url: string) => ({ ok, json: async () => report }));
  vi.stubGlobal("fetch", ask);
  const onSource = vi.fn(), name = `${mode}-report.json`;
  await act(async () => root.render(<CheckFindings onSource={onSource}
    job={{ id: `${mode}-${++runs}`, status, artifacts: [{ name: "run.log", path: "a/run.log" }, { name, path: `a/${name}` }] } as unknown as Job} />));
  return { ask, onSource };
};
const reset = { severity: "warning", text: "The reset rst_n ends at any time.", file: "src/dice.sv", line: 12, todo: "Bring its end to the clock." };
const input = { severity: "info", text: "No clock is named for 1 input: button.", file: null, line: null, todo: "Name it in Project settings." };

it("shows the points, what to do, and opens the line", async () => {
  const { ask, onSource } = await show({ items: [reset, input] });
  expect(ask.mock.calls[0][0]).toContain("cdc-");
  expect([...host.querySelectorAll("li")].map(row => row.textContent)).toEqual([
    "The reset rst_n ends at any time. Open src/dice.sv, line 12Bring its end to the clock.",
    "No clock is named for 1 input: button.Name it in Project settings."]);
  act(() => host.querySelector("button")!.click());
  expect(onSource.mock.calls).toEqual([["src/dice.sv", 12]]);
  expect(host.textContent).not.toContain("Nothing to look at");
});

it("says 'Nothing to look at' only when the run ended well and found nothing", async () => {
  await show({ items: [] });
  expect(host.textContent).toContain("Nothing to look at.");
  for (const mode of ["cdc", "constraints"]) {
    await show({ items: [input] }, mode); // a remark alone is something to look at
    expect(host.textContent).toBe(`${input.text}${input.todo}`);
  }
  const { ask } = await show({ items: [] }, "cdc", "failed");
  expect(host.textContent).toBe("");
  expect(ask).not.toHaveBeenCalled();
});

it("does not call an old or a damaged report empty", async () => {
  await show({ crossings: [{}] });
  expect(host.textContent).toContain("Run it again to see here what it found.");
  await show({ detail: "gone" }, "constraints", "succeeded", false);
  expect(host.textContent).toContain("cannot be read");
});
