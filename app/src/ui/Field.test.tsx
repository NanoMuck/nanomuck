// @vitest-environment jsdom
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { Field, FieldGroup, Input, Select } from "./Field";
import { click, describedBy, mount, nameOf, typeText } from "./testing";

it("puts the label above and names the control with it", async () => {
  const { host } = await mount(<Field label="Clock period"><Input defaultValue="10" /></Field>);
  const label = host.querySelector("label")!;
  const input = host.querySelector("input")!;
  expect(label.htmlFor).toBe(input.id);
  expect(input.id).not.toBe("");
  expect(nameOf(input)).toBe("Clock period");
  const order = [...host.querySelector(".ui-field")!.children].map(child => child.className);
  expect(order.slice(0, 2)).toEqual(["ui-field-head", "ui-field-control"]); // label row first, then the control
});

it("the (i) opens a popover named after the field, without becoming part of the label", async () => {
  const onDocs = vi.fn();
  const { host } = await mount(<Field label="Clock period" info="The time between two rising edges." onDocs={onDocs}><Input /></Field>);
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="About Clock period"]')!;
  expect(trigger).not.toBeNull();
  expect(host.querySelector("label")!.contains(trigger)).toBe(false); // clicking it must not click the control
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const popup = document.querySelector('[role="dialog"]')!;
  expect(popup.textContent).toContain("The time between two rising edges.");
  await click([...popup.querySelectorAll("button")].find(item => item.textContent === "Read more")!);
  expect(onDocs).toHaveBeenCalledTimes(1);
});

it("holds the unit inside the control box and describes the control with it", async () => {
  const { host } = await mount(<Field label="Clock period" unit="ns"><Input defaultValue="10" /></Field>);
  const box = host.querySelector(".ui-field-control")!;
  const unit = box.querySelector(".ui-field-unit")!;
  expect(unit.textContent).toBe("ns");
  expect(box.querySelector("input")).not.toBeNull();
  expect(describedBy(host.querySelector("input")!)).toEqual(["ns"]);
});

it("an error sets the danger state, one sentence, an icon, and is what the control is described by", async () => {
  const message = "The top module has no port called clk.";
  const { host, rerender } = await mount(<Field label="Clock port" error={message}><Input defaultValue="clk" /></Field>);
  const input = host.querySelector("input")!;
  const field = host.querySelector(".ui-field") as HTMLElement;
  expect(field.hasAttribute("data-invalid")).toBe(true);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(describedBy(input)).toEqual([message]);
  const error = host.querySelector(".ui-field-error")!;
  expect(error.textContent).toBe(message);
  expect(error.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(error.closest("[aria-live]")?.getAttribute("aria-live")).toBe("polite"); // announced when it appears
  await rerender(<Field label="Clock port"><Input defaultValue="clk" /></Field>);
  expect(host.querySelector(".ui-field")!.hasAttribute("data-invalid")).toBe(false);
  expect(host.querySelector("input")!.hasAttribute("aria-invalid")).toBe(false);
  expect(host.querySelector(".ui-field-error")).toBeNull();
  expect(host.querySelector("[aria-live]")).not.toBeNull(); // the live region stays, so the next error is announced
});

it("marks a required field for assistive technology and hides the asterisk from it", async () => {
  const { host } = await mount(<Field label="Design name" required><Input /></Field>);
  expect(host.querySelector("input")!.getAttribute("aria-required")).toBe("true");
  expect(host.querySelector(".ui-field-required")!.getAttribute("aria-hidden")).toBe("true");
  expect(nameOf(host.querySelector("input")!)).toBe("Design name");
});

it("a disabled field disables its control and carries the state for the styles", async () => {
  const { host } = await mount(<Field label="Process node" disabled><Select><option>SKY130</option></Select></Field>);
  expect(host.querySelector("select")!.disabled).toBe(true);
  expect(host.querySelector(".ui-field")!.hasAttribute("data-disabled")).toBe(true);
});

it("works with a controlled input and with a custom control through the render prop", async () => {
  const seen = vi.fn();
  function Form() {
    const [value, setValue] = useState("counter");
    return <>
      <Field label="Design name"><Input value={value} onChange={event => { setValue(event.target.value); seen(event.target.value); }} /></Field>
      <Field label="Notes">{control => <textarea {...control} defaultValue="x" />}</Field>
    </>;
  }
  const { host } = await mount(<Form />);
  const input = host.querySelector("input")!;
  await typeText(input, "adder");
  expect(seen).toHaveBeenCalledWith("adder");
  expect(input.value).toBe("adder");
  const area = host.querySelector("textarea")!;
  expect(nameOf(area)).toBe("Notes");
});

it("lays fields out in a two-column grid inside a container that can stack them", async () => {
  const { host } = await mount(<FieldGroup><Field label="A"><Input /></Field><Field label="B" wide><Input /></Field></FieldGroup>);
  const grid = host.querySelector(".ui-form > .ui-form-grid")!;
  expect(grid.querySelectorAll(":scope > .ui-field")).toHaveLength(2);
  expect(grid.children[1]!.hasAttribute("data-wide")).toBe(true);
});
