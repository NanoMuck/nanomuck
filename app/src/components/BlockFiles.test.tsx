// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { click, mount } from "../ui/testing";
import { BlockFiles, type BlockFilesAnswer } from "./BlockFiles";

const made: BlockFilesAnswer = { state: "made", files: ["layout/vref.gds", "layout/vref.lef", "layout/vref.v"], message: "layout/vref.gds, layout/vref.lef and layout/vref.v are made from this check." };
const exists: BlockFilesAnswer = { state: "exists", files: ["layout/vref.gds"], message: "The project has layout/vref.gds already, with other content. Replace it?" };
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const words = () => document.querySelector('[role="status"]')!.textContent;

it("makes the files with one press and says where they are", async () => {
  let done!: (answer: BlockFilesAnswer) => void;
  const make = vi.fn(() => new Promise<BlockFilesAnswer>(resolve => { done = resolve; }));
  await mount(<BlockFiles make={make} />);
  await click(button("Make block files (GDS, LEF, Verilog)"));
  expect(make).toHaveBeenCalledExactlyOnceWith(false);
  expect(button("Making the block files…").disabled).toBe(true);
  await act(async () => done(made));
  expect(words()).toBe(made.message);
  expect(button("Make block files (GDS, LEF, Verilog)").disabled).toBe(false);
});

it("replaces files of the project only after a yes", async () => {
  const make = vi.fn(async (overwrite: boolean) => overwrite ? made : exists);
  await mount(<BlockFiles make={make} />);
  await click(button("Make block files (GDS, LEF, Verilog)"));
  expect(words()).toBe(exists.message);
  expect(document.activeElement).toBe(button("Keep what is there"));
  await click(button("Keep what is there"));
  expect(make).toHaveBeenCalledTimes(1);
  expect(words()).toBe("Nothing was made or changed. The three files belong together, so they are made only all at once.");
  expect(document.activeElement).toBe(button("Make block files (GDS, LEF, Verilog)"));
  await click(button("Make block files (GDS, LEF, Verilog)"));
  await click(button("Replace"));
  expect(make.mock.calls).toEqual([[false], [false], [true]]);
  expect(words()).toBe(made.message);
});

it("says why there are no files, beside the button", async () => {
  await mount(<BlockFiles make={async () => { throw new Error("This layout has no ports. Mark its pins as ports in Magic, then run the check again."); }} />);
  await click(button("Make block files (GDS, LEF, Verilog)"));
  expect(document.querySelector('[role="alert"]')!.textContent).toContain("This layout has no ports.");
  expect(button("Make block files (GDS, LEF, Verilog)").disabled).toBe(false);
});
