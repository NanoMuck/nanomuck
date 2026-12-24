// @vitest-environment jsdom
import { act, StrictMode, useState, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { Field, ProblemLine } from "./Field";
import { NumberInput, useNumberProblems, type NumberInputProps } from "./NumberInput";
import { describedBy, mount, nameOf, press, typeText } from "./testing";

const field = (name = "Clock period") => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const said = () => [...document.querySelectorAll(".ui-field-error")].map(item => item.textContent);
/** One key after the other, as a person types: what the field shows after each key is what the next key is added to. */
async function keys(input: HTMLInputElement, text: string) {
  const seen: string[] = [];
  for (const key of text) { await typeText(input, input.value + key); seen.push(input.value); }
  return seen;
}
const enter = (input: HTMLInputElement) => act(async () => { input.focus(); });
const leave = (input: HTMLInputElement) => act(async () => { input.focus(); input.blur(); });

type Options = Partial<Omit<NumberInputProps, "onValue" | "onProblem" | "resetKey">> & { start?: number | null; round?: (value: number | null) => number | null };
/** A form as the panels write it: it holds the number, blocks on the first problem and can be reset. */
function form({ start = 10, round = value => value, ...rest }: Options = {}) {
  const heard: Array<number | null> = [];
  let set = (_: number | null | undefined) => {}, reset = () => {}, redraw = () => {};
  function Form() {
    const [value, setValue] = useState<number | null | undefined>(start);
    const [, tick] = useState(0);
    const numbers = useNumberProblems();
    set = setValue; reset = numbers.reset; redraw = () => tick(count => count + 1);
    return <><label>Clock period <NumberInput label="Clock period" value={value} onValue={(next: number | null) => { heard.push(next); setValue(round(next)); }} {...rest} {...numbers.guard} /> ns</label>
      <output>{numbers.reason ?? "free"}</output></>;
  }
  return { Form, heard, set: (value: number | null | undefined) => act(async () => set(value)), reset: () => act(async () => reset()), redraw: () => act(async () => redraw()) };
}
const reason = () => document.querySelector("output")!.textContent;

it("keeps an empty field empty and reports nothing", async () => {
  const { Form, heard } = form();
  await mount(<Form />);
  await enter(field());
  await typeText(field(), "");
  expect(field().value).toBe("");
  expect(heard).toEqual([]);
  expect(said()).toEqual([]); // the person is about to type
  expect(reason()).toBe("Clock period: Enter a number."); // but the form cannot be saved like this
  expect(await keys(field(), "12")).toEqual(["1", "12"]);
  expect(heard).toEqual([1, 12]);
  expect(reason()).toBe("free");
});

const shows = () => [...document.querySelectorAll(".ui-field-said")].map(item => item.textContent);
it("a clock field takes a frequency, and shows the time it understood before anything is applied", async () => {
  const { Form, heard, set } = form({ clock: true, unit: "ns", above: 0 });
  await mount(<Form />);
  expect(await keys(Object.assign(field(), {}), " MHz")).toEqual(["10 ", "10 M", "10 MH", "10 MHz"]);
  expect(said()).toEqual([]); // no complaint while the unit is being typed
  expect(shows()).toEqual(["10 MHz = 100 ns"]);
  expect(describedBy(field())).toEqual(["10 MHz = 100 ns"]);
  expect(reason()).toBe("free");
  await leave(field());
  // The sentence stays: a line that goes away moves the button under the mouse, and the press is lost.
  expect([field().value, shows(), heard]).toEqual(["100", ["10 MHz = 100 ns"], [100]]);
  await typeText(field(), "40");
  expect([shows(), heard]).toEqual([[], [100, 40]]);
  await typeText(field(), "25 MHz");
  await set(7);
  expect([field().value, shows()]).toEqual(["7", []]);
});
it("a clock field in a narrow column shows it too, and says what it cannot read when it is left", async () => {
  const { Form, heard } = form({ clock: true, unit: "ns", above: 0, note: false });
  await mount(<Form />);
  await typeText(field(), "25 MHz");
  expect(shows()).toEqual(["25 MHz = 40 ns"]);
  await typeText(field(), "25 M");
  expect([shows(), field().getAttribute("aria-invalid"), heard]).toEqual([[], null, [40, 10]]);
  expect(reason()).toBe('Clock period: "25 M" is not a clock. Write a time such as 40 ns, or a frequency such as 25 MHz.');
  await leave(field());
  expect(field().getAttribute("aria-invalid")).toBe("true");
  expect(field().value).toBe("25 M");
});

it("says that a number is missing once the field is left empty", async () => {
  const { Form } = form();
  await mount(<Form />);
  await typeText(field(), "");
  await leave(field());
  expect(field().value).toBe("");
  expect(said()).toEqual(["Enter a number."]);
  expect(field().getAttribute("aria-invalid")).toBe("true");
});

it.each([["-5", -5], ["1e9", 1e9], ["0,5", 0.5], ["0,265", 0.265], ["5*10^17", 5e17]])("shows every key of %s as it was typed", async (text, value) => {
  const { Form, heard } = form({ start: null });
  await mount(<Form />);
  expect(await keys(field(), text)).toEqual([...text].map((_, index) => text.slice(0, index + 1)));
  expect(heard.at(-1)).toBe(value);
  expect(reason()).toBe("free");
});

it("10,5 is read as 10.5 and still shown as typed; after leaving it shows 10.5", async () => {
  const { Form, heard } = form();
  await mount(<Form />);
  await enter(field());
  await typeText(field(), "10,5");
  expect(heard).toEqual([10.5]);
  expect(field().value).toBe("10,5");
  await leave(field());
  expect(field().value).toBe("10.5");
  expect(heard).toEqual([10.5]);
});

it("1,000 is refused with a sentence that names both readings", async () => {
  const { Form, heard } = form({ start: 7 });
  await mount(<Form />);
  await typeText(field(), "1,000");
  expect(said()).toEqual(["\"1,000\" can mean 1 or 1000. Write it with a decimal point, or without the comma."]);
  expect(field().value).toBe("1,000");
  expect(heard).toEqual([]);
  await leave(field());
  expect(field().value).toBe("1,000"); // nothing is corrected behind the person's back
  expect(reason()).toContain("can mean 1 or 1000");
});

it("does not leave a half-typed number in the form behind a wrong text", async () => {
  const { Form, heard, reset } = form({ start: 2400 });
  await mount(<Form />);
  await typeText(field(), "");
  await keys(field(), "1,000");
  expect(heard).toEqual([1, 2400]); // the 1 of "1,000" counted for a moment, as in every number
  expect(field().value).toBe("1,000");
  await leave(field());
  expect(field().value).toBe("1,000");
  await reset();
  expect(field().value).toBe("2400");
  await typeText(field(), "25");
  await leave(field());
  await typeText(field(), "25x");
  await reset();
  expect(field().value).toBe("25"); // a number that was finished stays
});

it("an optional field goes back to nothing in the same way", async () => {
  const { Form, heard } = form({ start: null, optional: true });
  await mount(<Form />);
  await keys(field(), "4x");
  expect(heard).toEqual([4, null]);
  expect(field().value).toBe("4x");
});

it("names the range at once, and not while a number is half typed", async () => {
  const { Form, heard } = form({ min: 8, max: 32, whole: true });
  await mount(<Form />);
  await typeText(field(), "200");
  expect(said()).toEqual(["Between 8 and 32."]);
  expect(heard).toEqual([]);
  await typeText(field(), "-");
  expect(said()).toEqual([]);
  expect(field().hasAttribute("aria-invalid")).toBe(false);
  await typeText(field(), "14");
  expect(heard).toEqual([14]);
  expect(field().inputMode).toBe("numeric");
});

it("a re-render with the same number does not overwrite a half-typed text", async () => {
  const { Form, redraw } = form();
  await mount(<Form />);
  await typeText(field(), "1e");
  await redraw();
  expect(field().value).toBe("1e");
});

it("a new number from outside replaces it, and the old text does not come back with the old number", async () => {
  const { Form, set } = form();
  await mount(<Form />);
  await typeText(field(), "abc");
  expect(reason()).toContain("\"abc\" is not a number.");
  await set(20);
  expect(field().value).toBe("20");
  expect(reason()).toBe("free");
  await set(10);
  expect(field().value).toBe("10");
  expect(reason()).toBe("free");
});

it("a reset to the last good number clears a wrong text", async () => {
  const { Form, reset } = form();
  await mount(<Form />);
  await typeText(field(), "abc");
  await reset();
  expect(field().value).toBe("10");
  expect(said()).toEqual([]);
  expect(reason()).toBe("free");
});

it("shows the number of a form that takes another one than was typed", async () => {
  const { Form } = form({ round: value => Math.min(value!, 32) });
  await mount(<Form />);
  await typeText(field(), "99");
  expect(field().value).toBe("32");
});

it("removing the field removes its problem", async () => {
  function Rows() {
    const numbers = useNumberProblems();
    const [rows, setRows] = useState(["A", "B"]);
    return <>{rows.map(row => <NumberInput key={row} label={row} value={1} onValue={() => undefined} {...numbers.guard} />)}
      <button onClick={() => setRows(["B"])}>Remove A</button><output>{numbers.reason ?? "free"}</output></>;
  }
  await mount(<StrictMode><Rows /></StrictMode>);
  await typeText(field("B"), "b");
  await typeText(field("A"), "a");
  expect(reason()).toBe("B: \"b\" is not a number. Write a number such as 10.5."); // the first one stays the first one
  await typeText(field("B"), "bb");
  expect(reason()).toContain("\"bb\"");
  await typeText(field("B"), "2");
  expect(reason()).toContain("A: \"a\"");
  await act(async () => document.querySelector("button")!.click());
  expect(reason()).toBe("free");
});

it("does not run in circles when the form gives a new function each time", async () => {
  const draws = vi.fn();
  function Form() {
    const [problems, setProblems] = useState<Record<string, string | null>>({});
    draws();
    return <NumberInput label="Clock period" value={null} onValue={() => undefined} onProblem={(id, _, problem) => setProblems(all => ({ ...all, [id]: problem }))} title={Object.values(problems).join()} />;
  }
  await mount(<Form />);
  expect(field().title).toBe("Enter a number.");
  expect(draws.mock.calls.length).toBeLessThan(5);
});

it("leave mode reports once, on Enter or blur", async () => {
  const { Form, heard } = form({ when: "leave", start: 100, round: value => Math.round(value! / 10) * 10 });
  await mount(<Form />);
  await enter(field());
  await typeText(field(), "");
  expect(await keys(field(), "175")).toEqual(["1", "17", "175"]);
  expect(heard).toEqual([]);
  await press(field(), "Enter");
  expect(heard).toEqual([175]);
  expect(field().value).toBe("180");
  await leave(field());
  expect(heard).toEqual([175]);
  await enter(field());
  await typeText(field(), "42,5");
  await leave(field());
  expect(heard).toEqual([175, 42.5]);
  expect(field().value).toBe("40");
  await typeText(field(), "x");
  await leave(field());
  expect(heard).toEqual([175, 42.5]);
  expect(field().value).toBe("x");
  expect(said()).toEqual(["\"x\" is not a number. Write a number such as 10.5."]);
});

it("optional empty reports null, also to a form that then holds nothing", async () => {
  const { Form, heard } = form({ optional: true, round: value => value ?? undefined as unknown as null, placeholder: "Default" });
  await mount(<Form />);
  await typeText(field(), "");
  expect(heard).toEqual([null]);
  expect(field().value).toBe("");
  await leave(field());
  expect(said()).toEqual([]);
  expect(reason()).toBe("free");
  expect(field().placeholder).toBe("Default");
  await typeText(field(), "4");
  expect(heard).toEqual([null, 4]);
});

it("name is the label only, the sentence is the description", async () => {
  const { Form } = form();
  await mount(<Form />);
  expect(field().hasAttribute("type")).toBe(false); // a number field of the browser drops the comma before the program sees it
  expect(field().hasAttribute("aria-describedby")).toBe(false);
  await typeText(field(), "abc");
  expect(nameOf(field())).toBe("Clock period");
  expect(describedBy(field())).toEqual(["\"abc\" is not a number. Write a number such as 10.5."]);
  expect(document.querySelector(".ui-field-error")!.closest("[aria-live]")?.getAttribute("aria-live")).toBe("polite");
});

it("leaves the sentence to the form where there is no room, and still marks the field", async () => {
  const { Form } = form({ note: false, min: 0, unit: "µm" });
  await mount(<Form />);
  await typeText(field(), "-1");
  expect(said()).toEqual([]);
  expect(field().getAttribute("aria-invalid")).toBe("true");
  expect(field().title).toBe("At least 0 µm.");
  expect(reason()).toBe("Clock period: At least 0 µm.");
});

it("the line of a form says the problem, and is announced because it was there before", async () => {
  const { host, rerender } = await mount(<ProblemLine text={null} />);
  const line = host.querySelector("p")!;
  expect(line.getAttribute("aria-live")).toBe("polite");
  expect(line.childNodes).toHaveLength(0); // :empty, so it takes no room
  await rerender(<ProblemLine text="SRAM 1 x: Enter a number." />);
  expect(host.querySelector("p")).toBe(line);
  expect(line.textContent).toBe("SRAM 1 x: Enter a number.");
});

it("takes the unit, the lock and the error of a Field around it", async () => {
  const draw = (error?: string): ReactNode => <Field label="Clock period" unit="ns" error={error} disabled><NumberInput label="Clock period" value={10} onValue={() => undefined} note={false} /></Field>;
  const { rerender } = await mount(draw());
  expect(describedBy(field())).toEqual(["ns"]);
  expect(field().disabled).toBe(true);
  expect(document.querySelector("label")!.htmlFor).toBe(field().id);
  await rerender(draw("Too short for this design."));
  expect(field().getAttribute("aria-invalid")).toBe("true");
  expect(describedBy(field())).toEqual(["ns", "Too short for this design."]);
});

it("is marked for a problem that only the form around it knows", async () => {
  await mount(<NumberInput label="Clock period" value={0} onValue={() => undefined} aria-invalid />);
  expect(field().getAttribute("aria-invalid")).toBe("true");
});

it("calls the handlers of the place as well", async () => {
  const onBlur = vi.fn(), onKeyDown = vi.fn();
  const { Form } = form({ onBlur, onKeyDown });
  await mount(<Form />);
  await enter(field());
  await press(field(), "Enter");
  await leave(field());
  expect(onKeyDown).toHaveBeenCalledOnce();
  expect(onBlur).toHaveBeenCalledOnce();
});
