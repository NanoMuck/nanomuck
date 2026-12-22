// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { RunCompare, type RunComparison } from "./RunCompare";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function shown(more: Partial<RunComparison>, look: () => void) {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<RunCompare comparison={{ newer: "asic-2", older: "asic-1", parameters: [], files: [], settingsChanged: false, configsRecorded: true, ...more }} onClose={() => {}} />));
    look();
  } finally { await act(async () => root.unmount()); host.remove(); }
}
/** The rows that stand outside a fold. */
const open = () => [...document.querySelectorAll(".run-compare tbody tr")].filter(row => !row.closest("details")).map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent));
const folds = () => [...document.querySelectorAll(".run-compare details")].map(item => `${item.querySelector("summary")!.textContent}: ${item.querySelectorAll("tbody tr").length}`);

it("says the measurements in words, with their unit, the changed ones first", () => shown({ measurements: [
  { name: "wns", label: "Worst time reserve (WNS)", unit: "ns", before: 12.748793492849442, after: 12, delta: -0.748793492849442 },
  { name: "tns", label: "Sum of all late paths (TNS)", unit: "ns", before: 0, after: 0, delta: 0 },
  { name: "utilizationPercent", label: "Utilisation", unit: "%", before: 50, after: 56.81, delta: 6.81 },
  { name: "drcCount", label: "Routing rule errors", unit: "", before: null, after: 0, delta: null },
] }, () => {
  expect(open()).toEqual([["Worst time reserve (WNS)", "12.749 ns", "12 ns", "-0.749"], ["Utilisation", "50 %", "56.81 %", "+6.81"], ["Routing rule errors", "Not recorded", "0", "—"]]);
  expect(document.querySelector<HTMLElement>('[title="12.748793492849442"]')!.textContent).toBe("12.749 ns");
  expect(folds()).toEqual(["1 value is equal: 1"]);
}));

it("shows the one check that changed among twenty, and folds the equal ones", () => shown({ checks: Array.from({ length: 20 }, (_, at) => (
  { name: `check_${at}`, label: `Check ${at}`, before: at === 7 ? "review" : "passed", after: "passed" })) }, () => {
  expect(open()).toEqual([["Check 7", "review", "→ passed"]]);
  expect(folds()).toEqual(["19 checks are equal: 19"]);
}));

it("reads the answer of an older service, without words and units", () => shown({ measurements: [{ name: "wns", before: 1, after: 2, delta: 1 }], checks: [{ name: "drc", after: "passed" }] }, () => {
  expect(open()).toEqual([["wns", "1", "2", "+1"], ["drc", "Not recorded", "→ passed"]]);
}));
