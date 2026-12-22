// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { click, mount, press, typeText } from "../ui/testing";
import { parseSchematic, SchematicCanvas } from "./SchematicCanvas";

const START = "v {xschem version=3.4.6 file_version=1.2}\nC {res.sym} 300 120 0 0 {name=R1 value=1k m=1}\nN 300 90 300 40 {lab=in}\n"
  + "C {lab_pin.sym} 100 60 0 0 {name=p1 lab=net1 sig_type=std_logic}\nC {vsource.sym} 100 200 0 0 {name=V1 value=\"PULSE(0 1.8 0 1n 1n 5n 10n)\"}\n";
let text = START, writes = 0;
function Host() {
  const [source, setSource] = useState(START);
  text = source;
  return <SchematicCanvas source={source} onChange={(next) => { writes += 1; setSource(next); }} onOpenSource={() => undefined} />;
}
const open = async () => { writes = 0; await mount(<Host />); };
const parts = () => [...document.querySelectorAll<SVGGElement>("g.schematic-part")];
const field = (name: string) => [...document.querySelectorAll(".schematic-properties label")].find((label) => label.firstChild!.textContent === name)!.querySelector("input")!;
const place = (index: number) => { const { x, y } = parseSchematic(text).components[index]; return { x, y }; };
/** Types as a person does: the old text away, then one more character each time. */
const type = async (input: HTMLInputElement, value: string) => {
  const seen: string[] = [];
  await act(async () => input.focus());
  for (let end = 0; end <= value.length; end += 1) { await typeText(input, value.slice(0, end)); seen.push(input.value); }
  return seen;
};
const leave = (input: HTMLInputElement) => act(async () => input.blur());

beforeAll(() => { // jsdom has no pointer capture and no SVG points
  Object.assign(SVGElement.prototype, {
    setPointerCapture: () => undefined, getScreenCTM: () => null,
    createSVGPoint: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }),
  });
});

describe("the place of a part", () => {
  it("stays as it is typed, and the part moves once, to the grid", async () => {
    await open(); await click(parts()[0]);
    expect(await type(field("X"), "175")).toEqual(["", "1", "17", "175"]);
    expect(text).toBe(START);
    await press(field("X"), "Enter");
    expect(place(0)).toEqual({ x: 180, y: 120 });
    expect(field("X").value).toBe("180");
    await leave(field("X"));
    expect(writes).toBe(1);
    expect(parseSchematic(text).wires[0]).toMatchObject({ a: { x: 180, y: 90 }, b: { x: 300, y: 40 } }); // the wire at its pin comes along
  });

  it("does not move for an empty field or for words, and says why", async () => {
    await open(); await click(parts()[0]);
    await type(field("Y"), "left"); await leave(field("Y"));
    expect(document.querySelector(".schematic-properties")!.textContent).toContain('"left" is not a number.');
    await type(field("Y"), ""); await leave(field("Y"));
    expect(document.querySelector(".schematic-properties")!.textContent).toContain("Enter a number.");
    expect(text).toBe(START);
  });

  it("is not lost and does not go to the other part when that one is taken with the mouse", async () => {
    await open(); await click(parts()[1]);
    await type(field("X"), "150");
    await click(parts()[2]); // stands at the same x
    expect(place(1)).toEqual({ x: 150, y: 60 });
    expect(place(2)).toEqual({ x: 100, y: 200 });
    expect(field("X").value).toBe("100");
    expect(field("Y").value).toBe("200");
  });

  it("holds when the same part is taken with the mouse", async () => {
    await open(); await click(parts()[1]);
    await type(field("X"), "150");
    await act(async () => { parts()[1].dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 40, clientY: 40 })); });
    await act(async () => { parts()[1].dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 60, clientY: 40 })); });
    expect(place(1)).toEqual({ x: 170, y: 60 });
  });
});

describe("the names of the parts", () => {
  it("are words a person knows", async () => {
    await open();
    const seen: string[] = [];
    for (const part of parts()) { await click(part); seen.push(document.querySelector(".schematic-properties strong")!.textContent!); }
    expect(seen).toEqual(["Resistor", "Net label", "Voltage source"]);
    await click(parts()[1]);
    expect([...document.querySelectorAll(".schematic-properties label")].map((label) => label.firstChild!.textContent)).toEqual(["Name", "Net name", "X", "Y"]);
    await typeText(field("Net name"), "out");
    expect(text).toContain("{name=p1 lab=out sig_type=std_logic}"); // the words of the file stay
  });

  it("a long value stands beside the sign and is cut there, whole under the mouse", async () => {
    await open();
    const sign = parts()[2].querySelector("text")!;
    expect(sign.getAttribute("class")).toBe("schematic-beside");
    expect(sign.textContent).toBe("V1 PULSE(0 1.8 0…");
    expect(parts()[2].querySelector("title")!.textContent).toBe("V1 PULSE(0 1.8 0 1n 1n 5n 10n)");
    expect(parts()[0].querySelector("title")).toBeNull();
  });
});
