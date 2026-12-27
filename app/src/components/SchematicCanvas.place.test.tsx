// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { visualUndo } from "../ide/textHistory";
import { click, mount, press, typeText } from "../ui/testing";
import { parseSchematic, SchematicCanvas } from "./SchematicCanvas";

// @ts-ignore Node built-ins have no types here.
const { readFileSync } = await import("node:fs");
/** The drawing of the shipped RC sample. */
const RC = (readFileSync("../examples/rc-transient/schematic/rc_lowpass.sch", "utf8") as string).replace(/\r\n/g, "\n");

const START = "v {xschem version=3.4.6 file_version=1.2}\nC {res.sym} 300 120 0 0 {name=R1 value=1k m=1}\nN 300 90 300 40 {lab=in}\n"
  + "C {lab_pin.sym} 100 60 0 0 {name=p1 lab=net1 sig_type=std_logic}\nC {vsource.sym} 100 200 0 0 {name=V1 value=\"PULSE(0 1.8 0 1n 1n 5n 10n)\"}\n";
let text = START, writes = 0, show: (path: string, source: string) => void;
function Host() {
  const [file, setFile] = useState({ path: "a.sch", source: START });
  text = file.source; show = (path, source) => setFile({ path, source });
  return <SchematicCanvas path={file.path} source={file.source} onChange={(next) => { writes += 1; setFile({ ...file, source: next }); }} onOpenSource={() => undefined} />;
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

const button = (title: string) => document.querySelector<HTMLButtonElement>(`.schematic-palette button[title^="${title}"]`)!;
const canvas = () => document.querySelector<SVGSVGElement>("svg.schematic-edit-canvas")!;
const wires = () => [...document.querySelectorAll<SVGElement>(".schematic-wire")];
const holds = () => [...document.querySelectorAll<SVGElement>(".schematic-wire-hold")];
const write = async (name: string, value: string) => { for (let end = 1; end <= value.length; end += 1) await typeText(field(name), value.slice(0, end)); };
const keys = (key: string, init: KeyboardEventInit = {}) => press(document.activeElement!, key, init);
const pointer = (target: Element, type: string, clientX: number, clientY: number) => act(async () => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY })); });
const dragging = async (target: Element, dx: number, dy: number) => {
  await pointer(target, "pointerdown", 100, 100); await pointer(target, "pointermove", 100 + dx / 2, 100 + dy / 2); await pointer(target, "pointermove", 100 + dx, 100 + dy); await pointer(target, "pointerup", 100 + dx, 100 + dy);
};

describe("a wire", () => {
  it("is chosen with a click and removed with Delete; the parts stay", async () => {
    await open(); await click(holds()[0]);
    expect(wires()[0].classList.contains("selected")).toBe(true);
    expect(button("Delete").disabled).toBe(false);
    await keys("Delete");
    expect(wires()).toHaveLength(0);
    expect(text).toBe(START.replace("N 300 90 300 40 {lab=in}\n", ""));
    expect(button("Delete").disabled).toBe(true);
    await keys("z", { ctrlKey: true });
    expect(text).toBe(START);
    expect(wires()[0].classList.contains("selected")).toBe(false); // line numbers can have moved: nothing is chosen after Undo
    await click(holds()[0]); await click(button("Delete"));
    expect(wires()).toHaveLength(0);
    expect(document.activeElement).toBe(canvas());
  });

  it("while wires are drawn a click on a wire sets a point of the new one", async () => {
    await open(); await click(button("Wire"));
    for (const [x, y] of [[300, 60], [400, 60]]) await pointer(holds()[0], "click", x, y);
    expect(wires()[0].classList.contains("selected")).toBe(false);
    expect(parseSchematic(text).wires[1]).toMatchObject({ a: { x: 300, y: 60 }, b: { x: 400, y: 60 } });
    await keys("z", { ctrlKey: true });
    expect(text).toBe(START);
  });
});

describe("Undo and Redo on the sheet", () => {
  it("take back a new part, a drag and the typing in a field, one step each", async () => {
    await open();
    await click(button("Resistor")); const added = text;
    await dragging(parts()[1], 40, 20); const moved = text;
    expect(place(1)).toEqual({ x: 140, y: 80 });
    await click(parts()[1]); await write("Net name", "out");
    expect(text).toContain("lab=out");
    await click(button("Undo")); expect(text).toBe(moved);
    await click(button("Undo")); expect(text).toBe(added);
    await click(button("Undo")); expect(text).toBe(START);
    expect(document.activeElement).toBe(button("Redo"));
    await keys("y", { ctrlKey: true }); await keys("y", { ctrlKey: true });
    expect(text).toBe(moved);
  });

  it("the keys in a field stay with the field", async () => {
    await open(); await click(parts()[1]); await write("Net name", "out");
    const before = text;
    for (const key of ["Delete", "Backspace"]) await press(field("Net name"), key);
    expect(await press(field("Net name"), "z", { ctrlKey: true })).toBe(false);
    expect(text).toBe(before);
  });

  it("a part that is deleted in the middle of a drag leaves the other lines alone", async () => {
    await open(); await pointer(parts()[0], "pointerdown", 100, 100);
    await keys("Delete"); const without = text;
    expect(parts()).toHaveLength(2);
    await pointer(canvas(), "pointermove", 160, 100);
    expect(text).toBe(without);
  });

  it("another file, or a newer text of this one, begins without steps", async () => {
    await open(); await click(button("Ground")); const mine = text;
    await click(parts()[0]);
    await act(async () => show("b.sch", mine)); // a copy with the same text
    expect([button("Undo").disabled, button("Delete").disabled]).toEqual([true, true]);
    await click(button("Ground"));
    await act(async () => show("b.sch", START));
    await keys("z", { ctrlKey: true });
    expect(text).toBe(START);
    expect(visualUndo()).not.toBeNull();
  });
});

const EMPTY = "v {xschem version=3.4.6 file_version=1.2}\nG {}\nK {}\nV {}\nS {}\nE {}\n";
const view = () => canvas().getAttribute("viewBox")!.split(" ").map(Number);
const inside = ({ x, y }: { x: number; y: number }) => { const [left, top, width, height] = view(); return x - 30 >= left && x + 30 <= left + width && y - 30 >= top && y + 30 <= top + height; };

describe("a new part", () => {
  it("stands beside the others, on the sheet that is shown, and is chosen", async () => {
    await open(); await act(async () => show("new.sch", EMPTY));
    for (const title of ["Resistor", "Capacitor", "Voltage source", "Ground", "Net label"]) await click(button(title));
    const placed = parseSchematic(text).components;
    expect(new Set(placed.map((part) => part.y)).size).toBe(1);
    expect(placed.map((part) => part.x - placed[0].x)).toEqual([0, 100, 200, 300, 400]);
    expect(placed.every(inside)).toBe(true);
    expect(parts().map((part) => part.classList.contains("selected"))).toEqual([false, false, false, false, true]);
    expect(field("Net name").value).toBe("net1");
  });

  it("gets a name that no other part has, and the symbol the sheet already uses", async () => {
    await open(); await act(async () => show("b.sch", EMPTY));
    for (let count = 0; count < 3; count += 1) await click(button("Resistor"));
    await click(parts()[0]); await click(button("Delete")); await click(button("Resistor"));
    expect(parseSchematic(text).components.map((part) => part.properties.name)).toEqual(["R2", "R3", "R4"]);
    await act(async () => show("c.sch", `${EMPTY}C {devices/lab_pin.sym} 100 60 0 0 {name=p1 lab=in}\n`));
    await click(button("Net label"));
    expect(text).toMatch(/C \{devices\/lab_pin\.sym\} -?\d+ -?\d+ 0 0 \{name=p2 lab=net2 /);
  });
});

describe("a field that is emptied", () => {
  it("stays, says what it wants and takes the new text", async () => {
    await open(); await click(parts()[0]);
    const value = field("Value");
    expect(await type(value, "22n")).toEqual(["", "2", "22", "22n"]);
    expect(document.activeElement).toBe(value);
    expect(text).toContain("{name=R1 value=22n m=1}");
    await typeText(value, "");
    expect(text).toContain('{name=R1 value="" m=1}');
    expect(document.querySelector(".schematic-properties")!.textContent).toContain("Enter a value, for example 10k.");
    expect(parseSchematic(text).components[0].properties).toEqual({ name: "R1", value: "", m: "1" });
    await click(canvas()); await click(parts()[0]);
    expect(field("Value").value).toBe("");
  });

  it("is there for a part whose value is missing in the file", async () => {
    await open(); await act(async () => show("b.sch", `${EMPTY}C {capa.sym} 100 60 0 0 {name=C1 value= m=1}\nC {capa.sym} 300 60 0 0 {name=C2}\nC {code.sym} 500 60 0 0 {name=s1}\n`));
    for (const index of [0, 1]) { await click(parts()[index]); expect(field("Value").value).toBe(""); await typeText(field("Value"), "1n"); }
    expect(text).toContain("{name=C1 value=1n m=1}"); expect(text).toContain("{name=C2 value=1n}");
    await click(parts()[2]);
    expect([...document.querySelectorAll(".schematic-properties label")].map((label) => label.firstChild!.textContent)).toEqual(["Name", "X", "Y"]); // what this program does not know it does not ask for
  });
});

describe("the sheet", () => {
  it("shows every part, and holds still while one is dragged out of it", async () => {
    await open(); await act(async () => show("b.sch", `${START}C {res.sym} 1500 900 0 0 {name=R9 value=1k}\n`));
    expect(inside(place(3))).toBe(true);
    const before = view();
    await pointer(parts()[3], "pointerdown", 0, 0); await pointer(canvas(), "pointermove", 900, 0);
    expect(place(3)).toEqual({ x: 2400, y: 900 });
    expect(view()).toEqual(before); // the sheet would run away under the mouse
    await pointer(canvas(), "pointerup", 900, 0);
    expect(inside(place(3))).toBe(true);
  });

  it("gets larger with the buttons, and Fit shows all of it again", async () => {
    await open(); const whole = view();
    expect([button("Smaller").disabled, button("Show the whole sheet").disabled]).toEqual([true, true]);
    await click(button("Larger")); await click(button("Larger"));
    expect(view()[2]).toBeCloseTo(whole[2] / 1.5625);
    await click(button("Smaller"));
    expect(view()[2]).toBeCloseTo(whole[2] / 1.25);
    await click(button("Show the whole sheet"));
    expect(view()).toEqual(whole);
    await click(button("Larger"));
    await act(async () => show("b.sch", text));
    expect(view()).toEqual(whole);
    const turn = async (init: WheelEventInit) => { const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 190, clientY: -80, ...init }); await act(async () => { canvas().dispatchEvent(event); }); return event.defaultPrevented; };
    expect(await turn({ deltaY: 100 })).toBe(false); // nothing to move while all of it is shown
    expect(await turn({ deltaY: -100, ctrlKey: true })).toBe(true); // and the window keeps its own size
    expect(view()[2]).toBeCloseTo(608);
    const [left, top] = view();
    await turn({ deltaY: 20 }); await turn({ deltaY: 10, shiftKey: true });
    expect(view().slice(0, 2)).toEqual([left + 10, top + 20]);
    await turn({ deltaY: 9999 });
    expect(view()[1]).toBe(-220 + 560 - 448);
    await turn({ deltaY: 100, ctrlKey: true });
    expect(view()).toEqual(whole);
    await act(async () => show("b.sch", `${text}C {res.sym} 1500 900 0 0 {name=R9 value=1k}\n`));
    expect(inside(place(3))).toBe(true); // the whole sheet stays the whole sheet when it grows
  });

  it("a part can be taken in its middle, and moved with the arrow keys; a held key is one step", async () => {
    await open();
    for (const part of parts()) expect(part.querySelector(".schematic-hold")).not.toBeNull();
    await act(async () => parts()[0].focus()); // as Tab does
    expect(parts()[0].getAttribute("aria-label")).toBe("Resistor R1 1k");
    expect(parts()[0].classList.contains("selected")).toBe(true);
    for (let count = 0; count < 3; count += 1) await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true })); });
    expect(place(0)).toEqual({ x: 330, y: 120 });
    await keys("ArrowDown");
    expect(place(0).y).toBe(130);
    await keys("z", { ctrlKey: true });
    expect(place(0).y).toBe(120);
    await keys("z", { ctrlKey: true });
    expect(text).toBe(START);
    await act(async () => holds()[0].focus()); await keys("Delete");
    expect(wires()).toHaveLength(0);
  });
});

const sheet = async (source: string) => { await open(); await act(async () => show("b.sch", source)); };
const part = (name: string) => parts()[parseSchematic(text).components.findIndex((item) => item.properties.name === name)];
const at = (name: string) => { const { x, y } = parseSchematic(text).components.find((item) => item.properties.name === name)!; return { x, y }; };
const said = () => document.querySelector(".schematic-said")!.textContent;
/** A key that is held: many times down, once up. */
const hold = async (key: string, count: number) => {
  for (let step = 0; step < count; step += 1) await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true })); });
};
const N = (text: string) => text.split("\n").filter((line) => line.startsWith("N ")).map((line) => line.replace(/ \{.*/, ""));

describe("the wires of a part that moves", () => {
  it.each(["held keys", "single presses", "the mouse"])("come along, and the end of another wire on the way stays where it is (%s)", async (way) => {
    await sheet(RC); await act(async () => part("C1").focus());
    const go = async (key: string, dy: number) => {
      if (way === "held keys") await hold(key, 8);
      else if (way === "single presses") for (let step = 0; step < 8; step += 1) await keys(key);
      else { await pointer(part("C1"), "pointerdown", 100, 100); for (let y = 0; Math.abs(y) <= 80; y += Math.sign(dy) * 10) await pointer(canvas(), "pointermove", 100, 100 + y); await pointer(canvas(), "pointerup", 100, 100 + dy); }
    };
    await go("ArrowUp", -80);
    expect(at("C1")).toEqual({ x: 440, y: -90 });
    expect(N(text)).toEqual(["N 160 -100 270 -100", "N 330 -100 440 -100", "N 160 -100 160 -40", "N 160 20 160 80", "N 440 -100 440 -120", "N 440 -60 440 80"]);
    await go("ArrowDown", 80);
    expect(text).toBe(RC);
    expect(said()).toBe("");
  });

  it("a stop on another wire says what is connected now, and the way back lets it go", async () => {
    await sheet(RC); await act(async () => part("C1").focus());
    await hold("ArrowUp", 12); // the lower pin stands on the net label
    expect(said()).toBe("Now connected: GND and out. Ctrl+Z goes back one step.");
    await keys("ArrowDown");
    expect(said()).toBe("");
    await keys("ArrowUp");
    await click(canvas()); // the word stays as long as it is true
    expect(said()).toContain("GND and out");
    await keys("z", { ctrlKey: true });
    expect(said()).toBe("");
  });

  it("each press is a step of its own, and no word promises that Undo takes the whole move back", async () => {
    await sheet(`${EMPTY}C {res.sym} 280 120 0 0 {name=R1 value=1k}\nC {lab_pin.sym} 300 90 0 0 {name=p1 lab=x}\nN 300 90 500 90 {}\n`);
    await act(async () => part("R1").focus());
    for (let step = 0; step < 5; step += 1) await keys("ArrowRight");
    expect(at("R1").x).toBe(330);
    expect(said()).toBe("Now connected: R1 and x. Ctrl+Z goes back one step.");
    await keys("z", { ctrlKey: true });
    expect(at("R1").x).toBe(320);
  });

  it("a part that is put on a wire and taken again with the mouse says both", async () => {
    await sheet(`${RC}C {res.sym} 600 -100 1 0 {name=R2 value=1k}\n`);
    await dragging(part("R2"), -130, 0);
    expect(said()).toBe("Now connected: out and R2. Ctrl+Z goes back one step.");
    await dragging(part("R2"), 100, 0);
    expect(said()).toBe("No longer connected: out and R2. Ctrl+Z goes back one step.");
    expect(N(text)).toEqual(N(RC));
    await dragging(part("R2"), -100, 0); await act(async () => part("R1").focus()); // another part is chosen: R2 is connected now
    await dragging(part("R2"), 100, 0);
    expect(said()).toBe("");
    expect(N(text)).toEqual([...N(RC), "N 440 -100 540 -100"]);
    await act(async () => show("c.sch", `${RC}C {res.sym} 600 -100 1 0 {name=R2 value=1k}\n`));
    await dragging(part("R2"), -130, 0); await keys("ArrowRight");
    expect(said()).toContain("No longer connected: out and R2.");
  });

  it("what touches without a wire end stays connected with a new wire, also in single moves back", async () => {
    await sheet(`${EMPTY}C {res.sym} 100 100 0 0 {name=R1 value=1k}\nC {capa.sym} 100 160 0 0 {name=C1 value=1u}\nN 60 190 300 190 {}\nC {gnd.sym} 200 190 0 0 {name=l1 lab=GND}\n`);
    await dragging(part("C1"), 50, 0);
    expect(N(text)).toEqual(["N 60 190 300 190", "N 100 130 150 130", "N 100 190 150 190"]);
    expect(said()).toBe("");
    await dragging(part("C1"), -50, 0);
    expect(N(text)).toEqual(["N 60 190 300 190"]);
    await act(async () => part("l1").focus()); await dragging(part("l1"), 0, 40);
    expect(N(text)).toEqual(["N 60 190 300 190", "N 200 190 200 230"]);
  });

  it("a net without a name is called after its parts, a wire without a pin a loose wire", async () => {
    await sheet(`${EMPTY}C {res.sym} 100 100 0 0 {name=R1 value=1k}\nC {res.sym} 300 100 0 0 {name=R2 value=1k}\nN 100 70 300 70 {}\nC {res.sym} 500 100 0 0 {name=R3 value=1k}\nN 600 0 700 0 {}\n`);
    await dragging(part("R3"), -200, -60);
    expect(said()).toContain("Now connected: the wire R1–R2 and R3.");
    await dragging(part("R3"), 300, -10);
    expect(said()).toBe("Now connected: R3 and a loose wire. No longer connected: the wire R1–R2 and R3. Ctrl+Z goes back one step.");
  });

  it("a wire of no length that a move has left becomes long again", async () => {
    await sheet(RC); await act(async () => part("C1").focus());
    await hold("ArrowUp", 6); await act(async () => part("R1").focus()); await act(async () => part("C1").focus());
    await hold("ArrowDown", 6);
    expect(N(text)).toEqual(N(RC));
  });

  it("a turned capacitor has its pins left and right", async () => {
    await sheet(`${EMPTY}C {capa.sym} 100 100 1 0 {name=C1 value=1u}\nN 130 100 200 100 {}\n`);
    await dragging(part("C1"), 0, 40);
    expect(N(text)[0]).toBe("N 130 140 200 100");
  });
});

describe("the drawing with the keyboard", () => {
  it("the arrow keys move a part that was just added, and stay with a field", async () => {
    await open(); await click(button("Resistor"));
    expect(document.activeElement).toBe(button("Resistor"));
    const { x, y } = at("R2");
    await keys("ArrowRight");
    expect(at("R2")).toEqual({ x: x + 10, y });
    await act(async () => field("Value").focus());
    expect(await keys("ArrowRight")).toBe(false);
    expect(at("R2")).toEqual({ x: x + 10, y });
  });

  it("Enter goes from a part to its first field, Escape goes back", async () => {
    await open(); await act(async () => parts()[0].focus());
    await keys("Enter");
    expect(document.activeElement).toBe(field("Name"));
    const heard: string[] = [], listen = (event: KeyboardEvent) => heard.push(event.key);
    window.addEventListener("keydown", listen);
    await act(async () => field("Value").focus()); await keys("Escape");
    expect(document.activeElement).toBe(parts()[0]);
    await keys("Escape"); // out of the panel the key is the window's again
    window.removeEventListener("keydown", listen);
    expect(heard).toEqual(["Escape"]);
    expect(field("Name").value).toBe("R1");
  });

  it("a size button that turns grey gives the focus to the drawing, another one keeps it", async () => {
    await open(); await click(parts()[0]); await click(button("Larger"));
    expect(document.activeElement).toBe(button("Larger"));
    await click(button("Show the whole sheet"));
    expect(document.activeElement).toBe(canvas());
    await keys("Delete");
    expect(parts()).toHaveLength(2);
    for (let count = 0; count < 12 && !button("Larger").disabled; count += 1) await click(button("Larger"));
    expect(document.activeElement).toBe(canvas());
  });
});

describe("a part that is written over several lines", () => {
  const R1 = 'C {devices/res.sym} 100 -140 0 0 {name=R1\nvalue=1k\nfootprint=1206\ndevice="ceramic \\\\"x\\\\""\nm=1}\n';
  const spread = `${EMPTY}${R1}N 100 -200 100 -170 {\nlab=a}\nC {devices/code_shown.sym} 500 100 0 0 {name=s1 value="\n.op\n"}\nC {capa.sym} 500 -100 0 0 {name=C1 value=1u}\n`;
  it("is shown and can be changed, and nothing else of its text changes", async () => {
    await sheet(spread);
    expect(parts().map((item) => item.getAttribute("aria-label"))).toEqual(["Resistor R1 1k", "code_shown s1", "Capacitor C1 1u"]);
    expect(document.querySelector(".schematic-text-only")).toBeNull();
    await dragging(part("R1"), 0, 20);
    expect(text).toBe(spread.replace("100 -140 0 0", "100 -120 0 0").replace("100 -200 100 -170", "100 -200 100 -150"));
    await dragging(part("R1"), 0, -20);
    expect(text).toBe(spread);
    await act(async () => part("R1").focus()); await type(field("Value"), "47k");
    expect(text).toBe(spread.replace("value=1k", "value=47k"));
    await click(part("C1")); await type(field("Value"), "2u"); // the lines behind the other parts are still counted right
    expect(text).toBe(spread.replace("value=1k", "value=47k").replace("value=1u", "value=2u"));
  });
  it("is removed whole, and a wire too", async () => {
    await sheet(spread); await act(async () => part("R1").focus()); await keys("Delete");
    expect(text).toBe(spread.replace(R1, ""));
    await click(holds()[0]); await keys("Delete");
    expect(text).toBe(spread.replace(R1, "").replace("N 100 -200 100 -170 {\nlab=a}\n", ""));
  });
  it("keeps its name and its place, and a text of several lines is not squeezed into one", async () => {
    await sheet(spread); await click(button("Resistor"));
    expect(text).toBe(`${spread}C {devices/res.sym} ${at("R2").x} ${at("R2").y} 1 0 {name=R2 value=1k m=1}\n`);
    expect(at("R2")).not.toEqual({ x: 100, y: -140 });
    await click(part("s1"));
    expect(document.querySelector<HTMLTextAreaElement>(".schematic-properties textarea")).toMatchObject({ readOnly: true, value: "\n.op\n" });
  });
  it("a file with Windows line ends keeps them", async () => {
    const windows = RC.replaceAll("\n", "\r\n");
    await sheet(windows); await dragging(part("C1"), 0, 20); await dragging(part("C1"), 0, -20);
    expect(text).toBe(windows);
    await click(button("Ground"));
    expect(text.startsWith(windows)).toBe(true);
    expect(text.replaceAll("\r\n", "")).not.toContain("\n");
  });
});

describe("the Wire tool and another sheet", () => {
  const starts = () => document.querySelectorAll(".wire-start").length;
  it("is off when another sheet opens", async () => {
    await open(); await click(button("Wire")); await click(canvas());
    expect([button("Wire").className, starts()]).toEqual(["active", 1]);
    await act(async () => show("b.sch", RC));
    expect([button("Wire").className, starts(), canvas().getAttribute("class")]).toEqual(["", 0, "schematic-edit-canvas "]);
    await click(part("R1"));
    expect(field("Name").value).toBe("R1");
  });
  it("does nothing on a sheet that is only shown, also when the same file has become one", async () => {
    const source = `${EMPTY}C {sky130_fd_pr/nfet_01v8.sym} 280 120 0 0 {name=M1 W=1 L=0.15}\n`;
    await open();
    for (const path of ["b.sch", "a.sch"]) {
      await act(async () => show("a.sch", START)); await click(button("Wire"));
      await act(async () => show(path, source));
      expect([button("Wire").className, button("Wire").disabled]).toEqual(["", true]);
      await click(part("M1"));
      expect(document.querySelector(".schematic-properties")!.textContent).toContain("W1");
      expect(starts()).toBe(0);
    }
  });
});

describe("a sheet with parts that only Xschem knows", () => {
  const OTA = (readFileSync("../examples/sky130-ota/schematic/follower.sch", "utf8") as string).replace(/\r\n/g, "\n");
  const all = () => [...document.querySelectorAll<HTMLButtonElement>(".schematic-palette button")];
  it.each([["a drawing of a process", OTA, "This sheet has transistors of SKY130A."], ["a part of the project", `${RC}C {mine/res.sym} 600 0 0 0 {name=X1}\n`, "res"], ["a line that is no Xschem", `${RC}??\n`, "Line 20"]])("is shown whole and never changes: %s", async (_, source, words) => {
    await sheet(source);
    expect(document.querySelector(".schematic-text-only")!.textContent).toContain(words);
    expect([parts().length, wires().length]).toEqual([source.match(/^C /gm)!.length, source.match(/^N /gm)!.length]);
    expect(all().filter((item) => !item.disabled).map((item) => item.title)).toEqual(["Larger (Ctrl+wheel)"]);
    writes = 0;
    for (const item of parts()) { await dragging(item, 40, 40); await act(async () => item.focus()); for (const key of ["ArrowRight", "Delete", "Backspace", "Enter"]) await keys(key); }
    await click(holds()[0]); await keys("Delete"); await keys("z", { ctrlKey: true });
    expect([writes, text]).toEqual([0, source]);
  });
  it("says what a part is and all that it holds", async () => {
    await sheet(OTA); await click(part("M1"));
    const panel = document.querySelector(".schematic-properties")!;
    expect(panel.querySelector("strong")!.textContent).toBe("nfet_01v8");
    expect(panel.querySelector("dl")!.textContent).toContain("W2");
    expect(panel.querySelectorAll("input, button")).toHaveLength(0);
    expect([...part("M1").querySelectorAll("text")].map((item) => item.textContent)).toEqual(["M1", "nfet_01v8"]);
    expect(part("M1").querySelector(".schematic-pin")).toBeNull(); // where its pins are is not known here
  });
});

it("lines, boxes and texts of the sheet are drawn too", async () => {
  await sheet(`${EMPTY}L 4 0 0 100 50 {}\nB 2 600 0 900 200 {flags=graph\ny1=0}\nA 4 5 5 20 0 360 {}\nA 4 5 5 20 0 90 {}\nT {Two\nlines} 1500 20 0 0 0.4 0.4 {}\nC {devices/gnd.sym} 0 0 0 0 {name=l1 lab=vss}\n`);
  const drawn = document.querySelector(".schematic-drawn")!;
  expect([...drawn.children].map((item) => item.tagName)).toEqual(["polyline", "rect", "text", "circle", "path", "text"]);
  expect([...drawn.querySelectorAll("tspan")].map((item) => item.textContent)).toEqual(["Two", "lines"]);
  expect(inside({ x: 1500, y: 20 })).toBe(true);
  expect(parts()[0].querySelector("text")!.textContent).toBe("vss"); // the name of the file, not always GND
});
