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
const show = async (report: unknown, mode = "cdc", status = "succeeded", ok = true, onSettings?: () => void) => {
  const ask = vi.fn(async (_url: string) => ({ ok, json: async () => ({ memories: [], ...report as object }) }));
  vi.stubGlobal("fetch", ask);
  const onSource = vi.fn(), name = `${mode}-report.json`;
  await act(async () => root.render(<CheckFindings onSource={onSource} onSettings={onSettings}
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

it("says which memories were looked at, beside the points and beside 'Nothing to look at'", async () => {
  const memories = { severity: "info", text: "3 memories were looked at: GPR and data_mem work with one clock.", file: null, line: null, todo: null, code: "memory" };
  await show({ items: [memories] });
  expect([...host.querySelectorAll("p")].map(line => line.textContent)).toEqual(["Nothing to look at. The review reads the structure and is no proof.", memories.text]);
  expect(host.querySelector("li")).toBeNull();
  await show({ items: [reset, memories] });
  expect([...host.querySelectorAll("li")]).toHaveLength(1);
  expect(host.querySelector("p")!.textContent).toBe(memories.text);
  expect(host.textContent).not.toContain("Nothing to look at");
});

it("opens the settings from a point that is answered there, and from no other", async () => {
  const onSettings = vi.fn(), answer = { ...input, code: "input" };
  await show({ items: [{ ...reset, code: "reset" }, answer] }, "cdc", "succeeded", true, onSettings);
  const buttons = [...host.querySelectorAll("button")].filter(button => button.textContent === "Open clock settings");
  expect(buttons.map(button => button.closest("li")!.textContent)).toEqual([`${answer.text}${answer.todo} Open clock settings`]);
  act(() => buttons[0]!.click());
  expect(onSettings).toHaveBeenCalledTimes(1);
  await show({ items: [answer] }); // without a way to the settings there is no button
  expect(host.querySelector("button")).toBeNull();
});

it("asks for a new run when the version of the report could not read memories", async () => {
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ items: [reset] }) }));
  await act(async () => root.render(<CheckFindings onSource={vi.fn()} job={{ id: "cdc-early", status: "succeeded", artifacts: [{ name: "cdc-report.json", path: "a" }] } as unknown as Job} />));
  expect(host.querySelector("p")!.textContent).toBe("This run is from an earlier version, which could not read memories. Run it again.");
});

it("does not call an old or a damaged report empty", async () => {
  await show({ crossings: [{}] });
  expect(host.textContent).toContain("Run it again to see here what it found.");
  await show({ detail: "gone" }, "constraints", "succeeded", false);
  expect(host.textContent).toContain("cannot be read");
});
