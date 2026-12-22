// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHIP_STATUSES } from "./Chip";
import { UiKitGallery } from "./UiKitGallery";
import { advance, click, mount, nameOf, press } from "./testing";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];

/** The accessibility audit every state of the gallery must pass: names, unique ids, resolvable references. */
function audit() {
  const unnamed = all('button, a[href], input, select, textarea, [role="img"], [role="dialog"], [role="region"]').filter(element => nameOf(element) === "");
  expect(unnamed.map(element => element.outerHTML.slice(0, 80))).toEqual([]);
  const ids = all("[id]").map(element => element.id);
  expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  const dangling: string[] = [];
  for (const element of all("[aria-describedby], [aria-labelledby], [aria-controls]")) {
    for (const attribute of ["aria-describedby", "aria-labelledby", "aria-controls"]) {
      if (attribute === "aria-controls" && element.getAttribute("aria-expanded") === "false") continue; // a closed popup is not in the page
      for (const id of (element.getAttribute(attribute) ?? "").split(/\s+/).filter(Boolean)) if (!document.getElementById(id)) dangling.push(`${attribute}=${id}`);
    }
  }
  expect(dangling).toEqual([]);
}

it("shows every variant, size and state of every primitive", async () => {
  await mount(<UiKitGallery />);
  for (const variant of ["primary", "secondary", "ghost", "danger"]) {
    for (const size of [28, 36]) expect(all(`.ui-btn:not(.ui-btn--icon)[data-variant="${variant}"][data-size="${size}"]`).length).toBeGreaterThanOrEqual(2); // default and disabled at least
  }
  expect(all('.ui-btn[aria-disabled="true"]:not([aria-busy="true"])').length).toBeGreaterThanOrEqual(10);
  expect(all('.ui-btn[aria-busy="true"]').length).toBe(4);
  expect(all(".ui-btn--icon").length).toBe(8);
  for (const status of CHIP_STATUSES) {
    expect(all(`.ui-chip[data-status="${status}"]:not([data-compact])`).length).toBeGreaterThanOrEqual(1);
    expect(all(`.ui-chip[data-status="${status}"][data-compact]`)).toHaveLength(1);
  }
  expect(all(".ui-field")).toHaveLength(6);
  expect(all(".ui-field[data-invalid]")).toHaveLength(1);
  expect(all(".ui-field[data-disabled]")).toHaveLength(1);
  expect(all(".ui-field-unit").map(unit => unit.textContent)).toEqual(["ns", "%"]);
  expect(all('button[aria-label^="About"]')).toHaveLength(2); // the popover and the clock period field
  expect(all('[aria-haspopup="menu"]')).toHaveLength(1);
  expect(all(".ui-form")).toHaveLength(1);
  expect(all(".ui-number input").map(input => [nameOf(input), input.getAttribute("aria-invalid")])).toEqual([["Font size", null], ["Tab size", "true"]]);
  expect(all(".ui-number .ui-field-error").map(said => said.textContent)).toEqual(["Between 1 and 8."]);
});

it("has no unnamed control, no duplicate id and no dangling reference", async () => {
  await mount(<UiKitGallery />);
  audit();
});

it("with every layer open there is one scrim, a popover, three toasts (errors kept) and still no accessibility finding", async () => {
  await mount(<UiKitGallery initial={{ modal: "dirty", popover: true, toasts: true }} />);
  expect(all(".ui-scrim")).toHaveLength(1);
  expect(all('[role="dialog"].ui-modal')).toHaveLength(1);
  expect(all('[role="dialog"]:not(.ui-modal)')).toHaveLength(1);
  expect(all(".ui-toast-title").map(title => title.textContent)).toEqual(["Run saved", "Constraints are generic", "Timing failed"]);
  audit();
  await advance(7000);
  expect(all(".ui-toast-title").map(title => title.textContent)).toEqual(["Timing failed"]);
});

it("opens each dialog width from its button, closes it with Escape and returns focus to the button", async () => {
  await mount(<UiKitGallery />);
  for (const width of [480, 640, 880]) {
    const button = all("button").find(candidate => nameOf(candidate) === `Open ${width} dialog`)!;
    await click(button);
    expect(document.querySelector<HTMLElement>(".ui-modal")!.style.width).toBe(`${width}px`);
    audit();
    await press(document.activeElement!, "Escape");
    expect(document.querySelector(".ui-modal")).toBeNull();
    expect(document.activeElement).toBe(button);
  }
});

it("every toast kind can be shown from its button", async () => {
  await mount(<UiKitGallery />);
  for (const kind of ["info", "success", "warning", "error"]) await click(all("button").find(candidate => nameOf(candidate) === `Show ${kind}`)!);
  expect(all(".ui-toast")).toHaveLength(3);
  expect(all('.ui-toast[data-kind="error"]')).toHaveLength(1);
  audit();
});
