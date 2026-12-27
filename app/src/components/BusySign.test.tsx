// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BusySign } from "./BusySign";

let root: Root; let host: HTMLElement;
const draw = (sign: { id: number; text: string } | null, runs = 0) => act(async () => root.render(<BusySign sign={sign} runs={runs} />));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const shown = () => host.querySelector('[role="status"]')?.textContent?.trim() ?? null;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); vi.useFakeTimers(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); });

it("shows nothing for something quick, then the words, then the seconds", async () => {
  await draw({ id: 1, text: "Starting the simulation." });
  await wait(200);
  expect(shown()).toBeNull();
  await wait(400);
  expect(shown()).toBe("Starting the simulation.");
  await wait(5000);
  expect(shown()).toBe("Starting the simulation. 5 s");
  await draw({ id: 2, text: "Opening Magic." }); // the next action starts its own clock
  await wait(600);
  expect(shown()).toBe("Opening Magic.");
  await draw(null);
  expect(shown()).toBeNull();
});

it("names other runs once it takes long", async () => {
  await draw({ id: 1, text: "Opening Magic." }, 1);
  await wait(1000);
  expect(shown()).toBe("Opening Magic.");
  await wait(5000);
  expect(shown()).toContain("Another run is going on at the same time.");
});

it("is silent while the program asks the person something, and does not count that time", async () => {
  await draw({ id: 1, text: "Opening the project." });
  await wait(1000);
  const question = document.createElement("div"); question.setAttribute("role", "dialog"); question.setAttribute("aria-modal", "true"); document.body.append(question);
  await wait(30_000);
  expect(shown()).toBeNull();
  question.remove();
  await wait(400);
  expect(shown()).toBe("Opening the project.");
});

it("is not held back by a window that is closed and only kept in the page", async () => {
  const kept = document.createElement("div"); kept.hidden = true; kept.innerHTML = '<div role="dialog" aria-modal="true">Experiments</div>'; document.body.append(kept);
  await draw({ id: 1, text: "Starting the simulation." });
  await wait(1000);
  expect(shown()).toBe("Starting the simulation.");
  kept.hidden = false;
  await wait(400);
  expect(shown()).toBeNull();
});
