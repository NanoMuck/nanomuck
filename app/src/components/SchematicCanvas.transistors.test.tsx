// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import type { PdkNode } from "../types";
import { click, mount, press, typeText } from "../ui/testing";
import { parseSchematic, SchematicCanvas } from "./SchematicCanvas";

// @ts-ignore Node built-ins have no types here.
const { readFileSync } = await import("node:fs");
const read = (path: string) => (readFileSync(`../examples/${path}`, "utf8") as string).replace(/\r\n/g, "\n");
const EMPTY = "v {xschem version=3.4.6 file_version=1.2}\nG {}\nK {}\nV {}\nS {}\nE {}\n";

beforeAll(() => {
  // jsdom has neither a place of the drawing on the screen nor a pointer that can be held.
  Object.assign(SVGElement.prototype, { getScreenCTM: () => null, setPointerCapture: () => undefined, createSVGPoint: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }) });
});
let text = "", put: (source: string) => void, take: (pdk: PdkNode | null) => void;
function Host({ source, pdk: first }: { source: string; pdk?: PdkNode | null }) {
  const [now, setNow] = useState(source), [pdk, setPdk] = useState(first); text = now; put = setNow; take = setPdk;
  return <SchematicCanvas path="a.sch" source={now} pdk={pdk} onChange={setNow} onOpenSource={() => undefined} />;
}
const sheet = (pdk: PdkNode | null | undefined, source = EMPTY) => mount(<Host source={source} pdk={pdk} />);
const button = (words: string) => [...document.querySelectorAll<HTMLButtonElement>(".schematic-palette button")].find((item) => item.textContent === words)!;
const parts = () => [...document.querySelectorAll<SVGGElement>(".schematic-part")];
const components = () => parseSchematic(text).components;
const part = (name: string) => parts()[components().findIndex((item) => item.properties.name === name)];
const field = (label: string) => document.querySelector<HTMLInputElement>(`.schematic-properties input[aria-label="${label}"]`)!;
const panel = () => document.querySelector(".schematic-properties")!;
const lines = () => text.split("\n").filter((line) => /^C /.test(line));
const locked = () => document.querySelector(".schematic-text-only")?.textContent ?? "";
const pointer = (target: Element, type: string, clientX: number, clientY: number) => act(async () => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY })); });
/** What the panel says of the pins: drain, gate, source, body. */
const pins = () => [...panel().querySelectorAll(".schematic-pins dd")].map((item) => item.textContent);
/** A part of the sheet as a line of a circuit, in the way in which Xschem writes it for this kit (recorded in tests/daemon/test_ngspice.py for SKY130). */
async function circuitLine(name: string, title = "") {
  await click(part(name));
  const { W, L, nf, model, spiceprefix } = components().find((item) => item.properties.name === name)!.properties;
  return `${spiceprefix}${name} ${pins().join(" ")} ${title}${model} L=${L} W=${W} nf=${nf}`;
}

describe("the transistors of the process", () => {
  it.each([
    ["sky130A", "C {sky130_fd_pr/nfet_01v8.sym} X Y 0 0 {name=M1 W=1 L=0.15 nf=1 mult=1 model=nfet_01v8 spiceprefix=X}",
      "C {sky130_fd_pr/pfet_01v8.sym} X Y 0 0 {name=M2 W=2 L=0.15 nf=1 mult=1 model=pfet_01v8 spiceprefix=X}",
      "sky130_fd_pr__", "XM1 d g s b sky130_fd_pr__nfet_01v8 L=0.15 W=1 nf=1", "XM2 d g s b sky130_fd_pr__pfet_01v8 L=0.15 W=2 nf=1"],
    ["gf180mcuD", "C {symbols/nfet_03v3.sym} X Y 0 0 {name=M1 W=1u L=0.28u nf=1 m=1 model=nfet_03v3 spiceprefix=X}",
      "C {symbols/pfet_03v3.sym} X Y 0 0 {name=M2 W=2u L=0.28u nf=1 m=1 model=pfet_03v3 spiceprefix=X}",
      "", "XM1 d g s b nfet_03v3 L=0.28u W=1u nf=1", "XM2 d g s b pfet_03v3 L=0.28u W=2u nf=1"],
  ] as Array<[PdkNode, string, string, string, string, string]>)("%s: a press adds the symbol of the kit with the usual size", async (pdk, n, p, title, lineN, lineP) => {
    await sheet(pdk);
    await click(button("NMOS"));
    expect(part("M1").classList.contains("selected")).toBe(true);
    await press(button("PMOS"), "Enter");
    expect(lines().map((line) => line.replace(/\} -?\d+ -?\d+ /, "} X Y "))).toEqual([n, p]);
    expect(parts().map((item) => item.getAttribute("aria-label"))).toEqual([`n transistor M1 width 1 µm length ${pdk === "sky130A" ? 0.15 : 0.28} µm`, `p transistor M2 width 2 µm length ${pdk === "sky130A" ? 0.15 : 0.28} µm`]);
    expect(pins()).toEqual(Array(4).fill("not connected"));
    // A name on each pin: the drain of an n transistor is above, that of a p transistor below, as on every drawing.
    const places = { M1: [[20, -30, "d"], [-20, 0, "g"], [20, 30, "s"], [20, 0, "b"]], M2: [[20, 30, "d"], [-20, 0, "g"], [20, -30, "s"], [20, 0, "b"]] };
    for (const [name, line] of [["M1", lineN], ["M2", lineP]] as const) {
      const { x, y } = components().find((item) => item.properties.name === name)!;
      const labels = places[name].map(([dx, dy, lab], index) => `C {lab_pin.sym} ${x + Number(dx)} ${y + Number(dy)} 0 0 {name=p${index} lab=${lab}}\n`).join("");
      const without = text; await act(async () => put(`${without}${labels}`));
      expect(await circuitLine(name, title)).toBe(line);
      await act(async () => put(without));
    }
  });

  it("are the same circuit as the one written by hand, in the op-amp of the samples", async () => {
    await sheet("sky130A", read("sky130-ota/cace/design/sky130_ota.sch"));
    expect(locked()).toBe("");
    const written = [...read("sky130-ota/reference/sky130_ota.spice").matchAll(/^XM(\d) (.+?) sky130_fd_pr__([np])fet_01v8 w=(\S+) l=(\S+)$/gm)];
    expect(written).toHaveLength(6);
    for (const [, number, nodes, kind, W, L] of written) {
      expect(await circuitLine(`M${number}`)).toBe(`XM${number} ${nodes} ${kind}fet_01v8 L=${L} W=${W} nf=1`);
      expect(panel().querySelector("strong")!.textContent).toBe(`${kind} transistor`);
    }
  });

  it.each([
    [null, "Transistors come from the chip process of the project. Choose one in Project settings, Analog simulation."],
    [undefined, "Transistors come from the chip process of the project. Choose one in Project settings, Analog simulation."],
    ["ihp-sg13g2", "NanoMuck cannot draw the transistors of IHP SG13G2 yet. Write them in the circuit file (.cir), or draw them in Xschem."],
    ["ihp-sg13cmos5l", "NanoMuck cannot draw the transistors of IHP SG13CMOS5L yet. Write them in the circuit file (.cir), or draw them in Xschem."],
  ] as Array<[PdkNode | null | undefined, string]>)("are grey and say why without a process that this sheet knows (%s)", async (pdk, why) => {
    await sheet(pdk);
    for (const words of ["NMOS", "PMOS"]) {
      const grey = button(words);
      expect([grey.disabled, grey.getAttribute("aria-disabled")]).toEqual([false, "true"]); // the keyboard still reaches it, and hears the reason
      expect(document.getElementById(grey.getAttribute("aria-describedby")!)!.textContent).toBe(why);
      await click(grey);
      expect(document.querySelector(".schematic-said")!.textContent).toBe(why);
    }
    expect(text).toBe(EMPTY);
    await click(button("R"));
    expect(components()).toHaveLength(1);
    expect(document.querySelector(".schematic-said")!.textContent).toBe("");
  });
});

it("the reason goes when the process is chosen, and another process gets its own", async () => {
  await sheet(null); await click(button("NMOS"));
  const said = () => document.querySelector(".schematic-said")!.textContent;
  expect(said()).toContain("Choose one in Project settings");
  await act(async () => take("ihp-sg13g2"));
  expect(said()).toBe("");
  await click(button("NMOS"));
  expect(said()).toContain("IHP SG13G2");
  await act(async () => take("sky130A"));
  expect([said(), button("NMOS").getAttribute("aria-disabled")]).toEqual(["", null]);
});

describe("the size of a transistor", () => {
  it.each([["sky130A", "0.15", "0.42", ""], ["gf180mcuD", "0.28", "0.22", "u"]] as Array<[PdkNode, string, string, string]>)("%s: below the lowest it is refused with the lowest value", async (pdk, shortest, narrowest, unit) => {
    await sheet(pdk); await click(button("NMOS"));
    const sizes = () => { const { W, L, nf } = components()[0].properties; return [W, L, nf]; }, before = text;
    expect(panel().textContent).toContain(`Smallest size: ${narrowest} µm wide for each finger, ${shortest} µm long.`);
    await typeText(field("Width (µm)"), "0.1");
    expect(panel().textContent).toContain(`At least ${narrowest} µm.`);
    await typeText(field("Length (µm)"), "0.1");
    expect(panel().textContent).toContain(`At least ${shortest} µm.`);
    expect(text).toBe(before);
    await typeText(field("Width (µm)"), "2,5"); await typeText(field("Length (µm)"), "0.5");
    expect(sizes()).toEqual([`2.5${unit}`, `0.5${unit}`, "1"]);
  });

  it("the width is shared by the fingers, and each of them needs the lowest width", async () => {
    await sheet("sky130A"); await click(button("NMOS")); // 1 µm
    await typeText(field("Fingers"), "3");
    expect(panel().textContent).toContain("Between 1 and 2.");
    await typeText(field("Fingers"), "2");
    expect(components()[0].properties).toMatchObject({ W: "1", nf: "2" });
    await typeText(field("Width (µm)"), "0.5");
    expect(panel().textContent).toContain("At least 0.84 µm.");
    expect(components()[0].properties.W).toBe("1");
    expect(part("M1").getAttribute("aria-label")).toBe("n transistor M1 width 1 µm length 0.15 µm fingers 2");
  });

  it("takes the numbers with it that follow from the width; the kit then works them out itself", async () => {
    const source = read("sky130-cmos-inverter/schematic/sky130_cmos_inverter.sch");
    await sheet("sky130A", source); await click(part("M_N"));
    await typeText(field("Length (µm)"), "0.2");
    expect(text).toBe(source.replace("name=M_N L=0.15", "name=M_N L=0.2"));
    await typeText(field("Width (µm)"), "0.84");
    expect(text).toBe(source.replace("name=M_N L=0.15 W=0.42 nf=1 mult=1 model=nfet_01v8 spiceprefix=X ad=0.1218 as=0.1218 pd=1.42 ps=1.42 nrd=0.690476 nrs=0.690476 sa=0", "name=M_N L=0.2 W=0.84 nf=1 mult=1 model=nfet_01v8 spiceprefix=X sa=0"));
    await click(button("Undo")); await click(button("Undo"));
    expect(text).toBe(source);
  });

  it("a formula of the kit follows by itself and stays", async () => {
    const formula = `ad="'int((nf+1)/2) * W/nf * 0.18u'"`;
    await sheet("gf180mcuD", `${EMPTY}C {symbols/nfet_03v3.sym} 100 100 0 0 {name=M1\nL=0.28u\nW=500n\nnf=1\nm=1\n${formula}\nmodel=nfet_03v3\nspiceprefix=X}\n`);
    await click(part("M1"));
    expect(field("Width (µm)").value).toBe("0.5");
    await typeText(field("Width (µm)"), "3");
    expect(text).toContain(`W=3u\nnf=1\nm=1\n${formula}\n`);
  });

  it("a size that is a formula is shown and stays as it is", async () => {
    const source = `${EMPTY}C {sky130_fd_pr/nfet_01v8.sym} 100 100 0 0 {name=M1 W=wn L=0.15 nf=1 model=nfet_01v8 spiceprefix=X}\n`;
    await sheet("sky130A", source); await click(part("M1"));
    expect(field("Width (µm)")).toMatchObject({ readOnly: true, value: "wn" });
    expect(panel().textContent).toContain("change it in the source.");
    expect(part("M1").getAttribute("aria-label")).toBe("n transistor M1 width wn length 0.15 µm");
    expect(text).toBe(source);
  });
});

describe("a transistor on the sheet", () => {
  const M = (flip: number, kind = "n") => `${EMPTY}C {sky130_fd_pr/${kind}fet_01v8.sym} 200 100 0 ${flip} {name=M1 W=1 L=0.15 nf=1 mult=1 model=${kind}fet_01v8 spiceprefix=X}\n`;
  const four = (side: number) => `N ${200 + 20 * side} 70 ${200 + 20 * side} 0 {}\nN ${200 - 20 * side} 100 ${200 - 100 * side} 100 {}\nN ${200 + 20 * side} 130 ${200 + 20 * side} 200 {}\nN ${200 + 20 * side} 100 ${200 + 100 * side} 100 {}\n`;
  it.each([[0, 1], [1, -1]])("has its wires at all four pins, also mirrored (%i), and they come along", async (flip, side) => {
    await sheet("sky130A", M(flip) + four(side));
    await act(async () => part("M1").focus()); await press(document.activeElement!, "ArrowDown");
    expect(text).toContain(`\nN ${200 + 20 * side} 80 ${200 + 20 * side} 0 {}\nN ${200 - 20 * side} 110 ${200 - 100 * side} 100 {}\nN ${200 + 20 * side} 140 ${200 + 20 * side} 200 {}\nN ${200 + 20 * side} 110 ${200 + 100 * side} 100 {}\n`);
    const drawn = [...part("M1").querySelectorAll(".schematic-pin")].map((pin) => [Number(pin.getAttribute("cx")), Number(pin.getAttribute("cy"))]);
    expect(drawn).toEqual([[20 * side, -30], [-20 * side, 0], [20 * side, 30], [20 * side, 0]]);
    expect(part("M1").querySelector("path")!.getAttribute("transform") ?? "").toBe(flip ? "scale(-1 1)" : "");
  });

  it("says where each pin goes: a name, the parts on the wire, another pin of its own, or nowhere", async () => {
    await sheet("sky130A", `${M(0, "p")}C {res.sym} 220 190 0 0 {name=R1 value=1k m=1}\nN 220 130 220 160 {}\nN 220 70 260 70 {}\nN 260 70 260 100 {}\nN 260 100 220 100 {}\nC {lab_pin.sym} 180 100 0 0 {name=p1 lab=in}\n`);
    await click(part("M1"));
    expect([...panel().querySelectorAll(".schematic-pins dt")].map((item) => item.textContent)).toEqual(["Drain", "Gate", "Source", "Body"]);
    expect(pins()).toEqual(["R1", "in", "Body", "Source"]);
    await click(part("p1")); await press(document.activeElement!, "Delete"); await click(part("M1"));
    expect(pins()[1]).toBe("not connected");
    expect(panel().querySelector(".schematic-pins .open")!.textContent).toBe("not connected");
  });

  it("is moved with the mouse, removed with Delete, and gets a name of its own", async () => {
    await sheet("sky130A", M(0));
    await pointer(part("M1"), "pointerdown", 100, 100); await pointer(document.querySelector("svg.schematic-edit-canvas")!, "pointermove", 140, 100); await pointer(document.querySelector("svg.schematic-edit-canvas")!, "pointerup", 140, 100);
    expect(components()[0]).toMatchObject({ x: 240, y: 100 });
    await click(button("PMOS"));
    expect(components().map((item) => item.properties.name)).toEqual(["M1", "M2"]);
    await click(part("M1")); await press(document.activeElement!, "Delete"); await click(button("NMOS"));
    expect(components().map((item) => item.properties.name)).toEqual(["M2", "M3"]);
  });

  it.each([
    ["of another process", "gf180mcuD", M(0), "This sheet has transistors of SKY130A, but the project uses GF180MCU."],
    ["without a process", null, M(0), "This sheet has transistors of SKY130A. To change them here, choose this process in Project settings, Analog simulation."],
    ["of another kind", "sky130A", M(0).replaceAll("nfet_01v8", "nfet_01v8_lvt"), "This sheet has parts that only Xschem can draw and change: nfet_01v8_lvt."],
    ["that is turned", "sky130A", M(0).replace("200 100 0 0", "200 100 1 0"), "This sheet has parts that only Xschem can draw and change: nfet_01v8 (turned)."],
  ] as Array<[string, PdkNode | null, string, string]>)("%s it stays a box that is not changed", async (_, pdk, source, why) => {
    await sheet(pdk, source);
    expect(locked()).toContain(why);
    expect(["R", "NMOS", "PMOS"].map((words) => button(words).disabled)).toEqual([true, true, true]);
    expect(part("M1").querySelector(".schematic-pin")).toBeNull();
    await click(part("M1")); await press(document.activeElement!, "Delete");
    expect(text).toBe(source);
  });
});
