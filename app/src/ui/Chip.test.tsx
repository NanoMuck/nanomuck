// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHIP_STATUSES, CHIP_WORDS, Chip } from "./Chip";
import { advance, hover, mount, nameOf } from "./testing";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("has exactly the six statuses, each with its fixed word", async () => {
  expect(CHIP_STATUSES).toEqual(["passed", "needs-review", "failed", "running", "not-run", "out-of-date"]);
  expect(CHIP_STATUSES.map(status => CHIP_WORDS[status])).toEqual(["Passed", "Needs review", "Failed", "Running", "Not run", "Out of date"]);
  const { host } = await mount(<>{CHIP_STATUSES.map(status => <Chip key={status} status={status} />)}</>);
  const chips = [...host.querySelectorAll(".ui-chip")];
  expect(chips.map(chip => nameOf(chip))).toEqual(["Passed", "Needs review", "Failed", "Running", "Not run", "Out of date"]);
  expect(chips.map(chip => (chip as HTMLElement).dataset.status)).toEqual([...CHIP_STATUSES]);
});

it("is never colour alone: every status has its own icon shape next to the word", async () => {
  const { host } = await mount(<>{CHIP_STATUSES.map(status => <Chip key={status} status={status} />)}</>);
  const icons = [...host.querySelectorAll(".ui-chip svg")];
  expect(icons).toHaveLength(6);
  expect(icons.every(icon => icon.getAttribute("aria-hidden") === "true")).toBe(true);
  expect(new Set(icons.map(icon => icon.innerHTML)).size).toBe(6); // six different drawings
  expect(host.querySelector('.ui-chip[data-status="running"] svg')?.classList.contains("ui-spin")).toBe(true);
});

it("is a status, not a control: a plain span with no role, no tab stop and no click handler in its type", async () => {
  const { host } = await mount(<Chip status="failed" />);
  const chip = host.querySelector(".ui-chip") as HTMLElement;
  expect(chip.tagName).toBe("SPAN");
  expect(chip.hasAttribute("role")).toBe(false);
  expect(chip.hasAttribute("tabindex")).toBe(false);
  // @ts-expect-error a chip takes no onClick: it is never clickable
  const clickable = <Chip status="failed" onClick={() => undefined} />;
  expect(clickable).toBeTruthy();
});

it("a count replaces the word but the status still decides icon and colour", async () => {
  const { host } = await mount(<><Chip status="passed" label="8 passed" /><Chip status="failed" label="1 failed" /></>);
  const chips = [...host.querySelectorAll<HTMLElement>(".ui-chip")];
  expect(chips.map(nameOf)).toEqual(["8 passed", "1 failed"]);
  expect(chips.map(chip => chip.dataset.status)).toEqual(["passed", "failed"]);
});

it("a compact mark keeps icon and colour; the word is the accessible name and the tooltip", async () => {
  const { host } = await mount(<Chip status="needs-review" compact />);
  const mark = host.querySelector(".ui-chip") as HTMLElement;
  expect(mark.hasAttribute("data-compact")).toBe(true);
  expect(mark.getAttribute("role")).toBe("img");
  expect(nameOf(mark)).toBe("Needs review");
  expect(mark.textContent).toBe(""); // no visible word
  expect(mark.querySelector("svg")).not.toBeNull();
  expect(document.querySelector(".ui-tip")).toBeNull();
  await hover(mark);
  await advance(600);
  expect(document.querySelector(".ui-tip")?.textContent).toBe("Needs review");
});

it("a compact mark with a count names itself with the count", async () => {
  const { host } = await mount(<Chip status="needs-review" label="1 needs review" compact />);
  expect(nameOf(host.querySelector(".ui-chip")!)).toBe("1 needs review");
});
