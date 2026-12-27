// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it, vi } from "vitest";
import type { PdkNode } from "../types";
import { click, mount } from "../ui/testing";
import { PdkSchematicViewer } from "./PdkSchematicViewer";

vi.mock("../editor/SourceEditor", () => ({ SourceEditor: () => null }));
// @ts-ignore Node built-ins have no types here.
const { readFileSync } = await import("node:fs");
const EMPTY = "v {xschem version=3.4.6 file_version=1.2}\nG {}\nK {}\nV {}\nS {}\nE {}\n";
const OTA = readFileSync("../examples/sky130-ota/schematic/follower.sch", "utf8") as string;

let text = "";
const open = vi.fn();
function Page({ source, pdk }: { source: string; pdk?: PdkNode }) {
  const [now, setNow] = useState(source); text = now;
  return <PdkSchematicViewer path="a.sch" source={now} pdk={pdk} onChange={setNow} onOpenNative={open} />;
}
const button = (words: string) => [...document.querySelectorAll("button")].find((item) => item.textContent!.trim() === words || item.title === words);

it.each([["sky130A", "SKY130A schematic"], ["gf180mcuD", "GF180MCU schematic"], ["ihp-sg13g2", "IHP SG13G2 schematic"],
  ["ihp-sg13cmos5l", "IHP SG13CMOS5L schematic"], [undefined, "Xschem schematic"]] as Array<[PdkNode | undefined, string]>)("names the process of the project: %s", async (pdk, title) => {
  await mount(<Page source={EMPTY} pdk={pdk} />);
  expect(document.querySelector("strong")?.textContent).toBe(title);
});

it("an empty sheet of a project with a process can be drawn here", async () => {
  await mount(<Page source={EMPTY} pdk="sky130A" />);
  await act(async () => button("Resistor")!.click());
  expect(text).toMatch(/\nC \{res\.sym\} .*\{name=R1 value=1k m=1\}\n$/);
  expect(document.querySelectorAll(".schematic-part")).toHaveLength(1);
});

it("the transistors of the project's process can be drawn here", async () => {
  await mount(<Page source={OTA} pdk="sky130A" />);
  expect(button("Open in native Xschem")).toBeUndefined();
  await click(button("NMOS")!);
  expect(text).toMatch(/\nC \{sky130_fd_pr\/nfet_01v8\.sym\} .*\{name=\w+ W=1 L=0\.15 nf=1 mult=1 model=nfet_01v8 spiceprefix=X\}\r?\n$/);
});

it("a sheet with transistors of another process is shown, not changed, and leads to Xschem", async () => {
  await mount(<Page source={OTA} pdk="gf180mcuD" />);
  expect(document.querySelectorAll(".schematic-part").length).toBeGreaterThan(10);
  expect(button("Resistor")!.disabled).toBe(true);
  await click(button("Open in native Xschem")!);
  expect(open).toHaveBeenCalledTimes(1);
  expect(text).toBe(OTA);
});

it("leaves the choice of the circuit to the one button beside Run SPICE", async () => {
  await mount(<Page source={EMPTY} pdk="gf180mcuD" />);
  expect(document.body.textContent).not.toMatch(/simulate/i);
});
