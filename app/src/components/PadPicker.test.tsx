// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it } from "vitest";
import { click, mount } from "../ui/testing";
import { padGroups, PadPicker, padRanges } from "./PadPicker";

const pads = ["rst_n_PAD", ...Array.from({ length: 4 }, (_, index) => `input_PAD[${index}]`), ...Array.from({ length: 40 }, (_, index) => `bidir_PAD[${index}]`)];

it("groups the pads and writes neighbours as a range", () => {
  expect(padGroups(pads).map((group) => [group.name, group.pads.length])).toEqual([["Reset", 1], ["Inputs", 4], ["Both ways", 40]]);
  expect(padRanges(["rst_n_PAD", "input_PAD[3]", "bidir_PAD[0]", "bidir_PAD[1]", "bidir_PAD[2]", "bidir_PAD[7]"])).toEqual(["rst_n_PAD", "input_PAD[3]", "bidir_PAD[0] to [2]", "bidir_PAD[7]"]);
});

async function show(first: string[]) {
  let chosen = first;
  function Form() { const [value, set] = useState(first); chosen = value; return <PadPicker pads={pads} chosen={value} onChange={set} />; }
  const { host } = await mount(<Form />);
  const box = (pad: string) => [...host.querySelectorAll("label")].find((label) => label.textContent === pad)!.querySelector("input")!;
  const group = (name: string) => [...host.querySelectorAll("details")].find((part) => part.querySelector("summary")!.textContent!.startsWith(name))!;
  const tick = (pad: string, shiftKey = false) => act(async () => { box(pad).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey })); });
  return { host, box, group, tick, chosen: () => chosen };
}

it("folds a long group in which nothing is chosen, and names the chosen pads on top", async () => {
  const ui = await show(["rst_n_PAD", "input_PAD[0]", "input_PAD[1]"]);
  expect(ui.host.querySelector("p")!.textContent).toBe("Chosen: rst_n_PAD, input_PAD[0] to [1]");
  expect(["Reset", "Inputs", "Both ways"].map((name) => ui.group(name).open)).toEqual([true, true, false]);
  expect(ui.group("Both ways").querySelector("summary")!.textContent).toBe("Both ways (40 pads, none chosen)");
  await ui.tick("input_PAD[0]"); await ui.tick("input_PAD[1]");
  expect(ui.group("Inputs").open).toBe(true); // it does not close under the hand
  await ui.tick("rst_n_PAD");
  expect(ui.host.querySelector("p")!.textContent).toBe("No pad is chosen.");
});

it("ticks and unticks 21 pads by their first and last one, in the order of the pads", async () => {
  const ui = await show(["rst_n_PAD"]), part = ui.group("Both ways");
  const choose = (name: string, value: string) => act(async () => { const select = part.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!; select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await choose("Both ways: From", "20"); await choose("Both ways: to", "0"); // also the wrong way round
  await click([...part.querySelectorAll("button")].find((button) => button.textContent === "Tick these")!);
  await ui.tick("input_PAD[2]");
  expect(ui.chosen()).toEqual(["rst_n_PAD", "input_PAD[2]", ...pads.slice(5, 26)]);
  await click([...part.querySelectorAll("button")].find((button) => button.textContent === "Untick these")!);
  expect(ui.chosen()).toEqual(["rst_n_PAD", "input_PAD[2]"]);
});

it("a click with Shift does to all pads since the last click what it does to its own, inside one group only", async () => {
  const ui = await show([]);
  await ui.tick("bidir_PAD[0]"); await ui.tick("bidir_PAD[20]", true);
  expect(ui.chosen()).toEqual(pads.slice(5, 26));
  await ui.tick("bidir_PAD[18]", true);
  expect(ui.chosen()).toEqual(pads.slice(5, 23));
  await ui.tick("input_PAD[1]", true); // pads of another group are not ticked on the way
  expect(ui.chosen()).toEqual(["input_PAD[1]", ...pads.slice(5, 23)]);
});
