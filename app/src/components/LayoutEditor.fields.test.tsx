// @vitest-environment jsdom
import { act, useState } from "react";
import { describe, expect, it } from "vitest";
import { mount, typeText } from "../ui/testing";
import { LayoutEditor, parseMagic } from "./LayoutEditor";

const START = "magic\ntech sky130A\n<< metal2 >>\nrect 1860 7960 5940 8040\nrect 4000 4200 4480 4800\n<< end >>\n";
let text = START;
function Host() {
  const [source, setSource] = useState(START);
  text = source;
  return <LayoutEditor path="/p/a.mag" source={source} onChange={setSource} />;
}
const first = () => parseMagic(text).rectangles[0];
const fields = () => [...document.querySelectorAll<HTMLInputElement>(".layout-properties input")];
const shapes = () => [...document.querySelectorAll<SVGRectElement>("svg rect[stroke]")];
/** Only the click: jsdom has no pointer capture and no SVG points. */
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
