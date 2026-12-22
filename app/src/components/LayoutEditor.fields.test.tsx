// @vitest-environment jsdom
import { act, useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { visualUndo } from "../ide/textHistory";
import { mount, press, typeText } from "../ui/testing";
import { LayoutEditor, parseMagic } from "./LayoutEditor";

vi.mock("../editor/SourceEditor", () => ({ SourceEditor: ({ value, onChange }: { value: string; onChange: (text: string) => void }) => <textarea aria-label="source" value={value} onChange={event => onChange(event.target.value)} /> }));
beforeAll(() => { // jsdom has no pointer capture and no SVG points
  Object.assign(SVGElement.prototype, {
    setPointerCapture: () => undefined, getScreenCTM: () => null,
    createSVGPoint: () => ({ x: 0, y: 0, matrixTransform() { return { x: this.x, y: this.y }; } }),
  });
});

const START = "magic\ntech sky130A\n<< metal2 >>\nrect 1860 7960 5940 8040\nrect 4000 4200 4480 4800\n<< end >>\n";
let text = START, show: (path: string, source: string) => void;
function Host() {
  const [file, setFile] = useState({ path: "/p/a.mag", source: START });
  text = file.source; show = (path, source) => setFile({ path, source });
  return <LayoutEditor path={file.path} source={file.source} onChange={source => setFile({ ...file, source })} />;
}
const first = () => parseMagic(text).rectangles[0];
const fields = () => [...document.querySelectorAll<HTMLInputElement>(".layout-properties input")];
const shapes = () => [...document.querySelectorAll<SVGRectElement>("svg rect[stroke]")];
const click = (target: Element) => act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
/** Types as a person does: one more character each time. */
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => input.focus());
  for (let end = 1; end <= value.length; end += 1) await typeText(input, value.slice(0, end));
};
const leave = (input: HTMLInputElement) => act(async () => input.blur());

describe("the numbers of a shape", () => {
  it("stay as they are typed, also when a half-typed number is odd", async () => {
    await mount(<Host />); await click(shapes()[0]);
    await type(fields()[0], "3600");
    expect(fields()[0].value).toBe("3600");
    expect(first()).toMatchObject({ x1: 3600, y1: 7960, x2: 5940, y2: 8040 });
  });

  it("may be negative", async () => {
    await mount(<Host />); await click(shapes()[0]);
    await type(fields()[0], "-120");
    expect(first().x1).toBe(-120);
  });

  it("let a corner pass the other one: the file always has the lower left corner first", async () => {
    await mount(<Host />); await click(shapes()[1]);
    const wrong: string[] = [];
    await type(fields()[0], "5000"); // now x1 is larger than x2
    expect(fields().map(field => field.value)).toEqual(["5000", "4200", "4480", "4800"]);
    if (shapes().some(shape => Number(shape.getAttribute("width")) < 0)) wrong.push("a negative width");
    expect(parseMagic(text).rectangles[1]).toMatchObject({ x1: 4480, x2: 5000 });
    await type(fields()[2], "6000");
    expect(parseMagic(text).rectangles[1]).toMatchObject({ x1: 5000, x2: 6000 });
    expect(wrong).toEqual([]);
  });

  it("go to the grid of two units when the person leaves them", async () => {
    await mount(<Host />); await click(shapes()[0]);
    await type(fields()[1], "7001");
    expect(first().y1).toBe(7001);
    await leave(fields()[1]);
    expect(first().y1).toBe(7002);
    expect(fields()[1].value).toBe("7002");
  });

  it("keep a comma on the screen and never read it as another number", async () => {
    await mount(<Host />); await click(shapes()[0]);
    await type(fields()[0], "18,5");
    expect(fields()[0].type).toBe("text"); // a number field of the browser would drop the comma and give 185
    expect(fields()[0].value).toBe("18,5");
    expect(text).toBe(START); // and not the half-typed 18
    await act(async () => fields()[2].focus()); // the wrong text does not hold back the next field
    expect(fields()[0].value).toBe("1860");
    await type(fields()[2], "5000");
    expect(first()).toMatchObject({ x1: 1860, x2: 5000 });
  });

  it("an empty field changes nothing, and shows the old number again after leaving it", async () => {
    await mount(<Host />); await click(shapes()[0]);
    await act(async () => fields()[0].focus());
    await typeText(fields()[0], "");
    expect(text).toBe(START);
    await leave(fields()[0]);
    expect(fields()[0].value).toBe("1860");
  });

  it("a click on the empty ground puts the shape down", async () => {
    await mount(<Host />); await click(shapes()[0]);
    expect(fields()).toHaveLength(4);
    await click(document.querySelector("svg.layout-edit-canvas > rect:not([stroke])")!);
    expect(fields()).toHaveLength(0);
  });
});

const button = (name: string) => [...document.querySelectorAll("button")].find(item => item.textContent!.trim() === name)!;
const canvas = () => document.querySelector<SVGSVGElement>("svg.layout-edit-canvas")!;
const pointer = (target: Element, type: string, clientX: number, clientY: number) => act(async () => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY })); });
/** Press, two moves and up, as a mouse gives them. */
const dragging = async (target: Element, dx: number, dy: number) => {
  await pointer(target, "pointerdown", 100, 100); await pointer(target, "pointermove", 100 + dx / 2, 100 + dy / 2); await pointer(target, "pointermove", 100 + dx, 100 + dy); await pointer(target, "pointerup", 100 + dx, 100 + dy);
};
const keys = (key: string, init: KeyboardEventInit = {}) => press(document.activeElement!, key, init);

describe("Undo and Redo in the layout view", () => {
  it("bring a shape back that was deleted with its button", async () => {
    await mount(<Host />); await click(shapes()[1]);
    await act(async () => { button("Delete").focus(); button("Delete").click(); });
    expect(shapes()).toHaveLength(1);
    expect(document.activeElement).toBe(canvas()); // the button is grey now, and a grey button hears no key
    await keys("z", { ctrlKey: true });
    expect(text).toBe(START);
    await keys("y", { ctrlKey: true });
    expect(shapes()).toHaveLength(1);
    await click(button("Undo"));
    expect(text).toBe(START);
  });

  it("the Delete key removes the chosen shape, and only that", async () => {
    await mount(<Host />); await pointer(shapes()[0], "pointerdown", 0, 0);
    await keys("Delete");
    expect(parseMagic(text).rectangles).toEqual([expect.objectContaining({ x1: 4000, y1: 4200 })]);
    await pointer(canvas(), "pointermove", 60, 0); // the button of the mouse is still down: the other shape does not take its place
    expect(parseMagic(text).rectangles).toEqual([expect.objectContaining({ x1: 4000, y1: 4200 })]);
    await keys("Backspace"); // nothing is chosen any more
    expect(shapes()).toHaveLength(1);
  });

  it("a drag is one step, and a press without a move is none", async () => {
    await mount(<Host />); await dragging(shapes()[1], 40, 0);
    expect(parseMagic(text).rectangles[1]).toMatchObject({ x1: 4040, x2: 4520 });
    await dragging(shapes()[1], 20, 0);
    expect(parseMagic(text).rectangles[1]).toMatchObject({ x1: 4060 });
    await keys("z", { ctrlKey: true });
    expect(parseMagic(text).rectangles[1]).toMatchObject({ x1: 4040 });
    await keys("z", { ctrlKey: true });
    expect(text).toBe(START);
    await act(async () => show("/p/a.mag", START.replaceAll("\n", "\r\n")));
    const before = text;
    await pointer(shapes()[1], "pointerdown", 5, 5); await pointer(shapes()[1], "pointermove", 5, 5); await pointer(shapes()[1], "pointerup", 5, 5);
    expect(text).toBe(before);
  });

  it("in the middle of a drag Undo ends the drag, so that it writes over no other line", async () => {
    await mount(<Host />); await click(button("Rectangle"));
    await dragging(canvas(), 60, 60); // a new shape
    expect(shapes()).toHaveLength(3);
    await click(button("Select"));
    await pointer(shapes()[2], "pointerdown", 100, 100);
    await keys("z", { ctrlKey: true });
    await pointer(canvas(), "pointermove", 160, 100);
    expect(text).toBe(START);
  });

  it("the typing in the numbers is one step, with the step to the grid; the keys stay with the field", async () => {
    await mount(<Host />); await click(shapes()[0]);
    await type(fields()[1], "7001");
    expect(await press(fields()[1], "z", { ctrlKey: true })).toBe(false);
    await press(fields()[1], "Delete"); await press(fields()[1], "Backspace");
    expect(first().y1).toBe(7001);
    await pointer(canvas(), "pointerdown", 0, 0); // leaves the field
    expect(first().y1).toBe(7002);
    await keys("z", { ctrlKey: true });
    expect(text).toBe(START);
  });

  it("nothing that was typed in the source, or in another file, is lost to an older text", async () => {
    await mount(<Host />); await click(shapes()[1]); await click(button("Delete"));
    await click(button("Source"));
    expect(visualUndo()).toBeNull(); // the text editor has its own
    const typed = `${text}# a note\n`;
    await typeText(document.querySelector("textarea")!, typed);
    await click(button("Layout"));
    expect(button("Undo").disabled).toBe(true);
    await press(canvas(), "z", { ctrlKey: true });
    expect(text).toBe(typed);
    await click(shapes()[0]);
    await act(async () => show("/p/b.mag", typed));
    expect(button("Delete").disabled).toBe(true); // a shape that was chosen in one file is not chosen in the next
    expect(visualUndo()).not.toBeNull();
  });
});

describe("a layout with parts inside", () => {
  const BLOCK = "use sky130_fd_pr__nfet_01v8_ADG  sky130_fd_pr__nfet_01v8_ADG_0\ntimestamp 1\ntransform 1 0 5438 0 1 377\nbox -211 -410 211 410\nuse pfet  M2\ntimestamp 1\ntransform 1 0 1000 0 1 9000\nbox -100 -100 100 100\n";
  const WHOLE = `magic\ntech sky130A\nmagscale 1 2\n<< metal2 >>\nrect 1860 7960 5940 8040\n${BLOCK}<< labels >>\nrlabel metal2 0 0 0 0 1 out\nport 1 nsew\n<< end >>\n`;
  const parts = () => [...document.querySelectorAll<SVGGElement>(".layout-part")];
  const open = async () => { await mount(<Host />); await act(async () => show("/p/b.mag", WHOLE)); };

  it("shows each with its outline and its name, and says that Magic opens them", async () => {
    await open();
    expect(parts().map(part => part.querySelector("text")!.textContent)).toEqual(["nfet_01v8_ADG_0", "M2"]);
    expect(parts()[0].querySelector("title")!.textContent).toBe("sky130_fd_pr__nfet_01v8_ADG_0 (sky130_fd_pr__nfet_01v8_ADG)");
    expect(document.querySelector(".layout-about")!.textContent).toBe("2 parts inside: their outlines and names are drawn here. Open in native Magic to see and change them. Not drawn here: 1 label.");
    const [, top, , height] = canvas().getAttribute("viewBox")!.split(" ").map(Number);
    for (const box of parts().map(part => part.querySelector("rect")!)) { // the picture is large enough for them
      expect(Number(box.getAttribute("y"))).toBeGreaterThanOrEqual(top);
      expect(Number(box.getAttribute("y")) + Number(box.getAttribute("height"))).toBeLessThanOrEqual(top + height);
    }
    await click([...document.querySelectorAll("button")].find(item => item.textContent === "Parts inside2")!);
    expect(parts()).toHaveLength(0);
    await act(async () => show("/p/a.mag", START));
    expect(document.querySelector(".layout-about")).toBeNull();
  });

  it("keeps their lines letter by letter when shapes are added, moved and deleted", async () => {
    await open(); await click(button("Rectangle")); await dragging(canvas(), 60, 60); // metal1, a new layer
    expect(text).toContain(`rect 1860 7960 5940 8040\n<< metal1 >>\nrect `);
    await act(async () => { const layer = document.querySelector("select")!; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(layer, "metal2"); layer.dispatchEvent(new Event("change", { bubbles: true })); });
    await dragging(canvas(), 80, 80); // the last layer before the parts
    expect(parseMagic(text).rectangles.map(({ layer }) => layer)).toEqual(["metal2", "metal2", "metal1"]);
    await click(button("Select")); await dragging(shapes()[0], 40, 0); await click(shapes()[1]); await click(button("Delete"));
    expect(text).toContain(BLOCK + "<< labels >>\nrlabel metal2 0 0 0 0 1 out\nport 1 nsew\n<< end >>\n");
    expect(parseMagic(text).parts).toHaveLength(2);
  });

  it("says the size of a shape in micrometres, and every control has a name", async () => {
    await open(); expect(document.querySelector(".layout-properties")!.textContent).toBe("Click a shape to see its numbers.");
    await click(shapes()[0]);
    expect(document.querySelector(".layout-size")!.textContent).toBe("20.4 × 0.4 µm");
    expect(document.querySelector(".layout-properties")!.textContent).toContain("Magic units of 0.005 µm");
    for (const control of document.querySelectorAll<HTMLElement>(".layout-editor button, .layout-editor select, .layout-editor input"))
      expect((control.getAttribute("aria-label") ?? control.title) || control.textContent || (control as HTMLInputElement).labels?.[0]?.textContent).toBeTruthy();
    expect(document.querySelector(".layout-properties header button")!.getAttribute("aria-label")).toBe("Delete the chosen shape");
    expect(document.querySelector(".layout-tools select")!.getAttribute("aria-label")).toBe("Layer of a new rectangle");
    await act(async () => show("/p/c.mag", WHOLE.replace("sky130A", "scmos"))); await click(shapes()[0]);
    expect(document.querySelector(".layout-size")).toBeNull();
  });
});
