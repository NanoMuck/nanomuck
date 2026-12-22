// @vitest-environment jsdom
// The percentage of a picture viewer is the width on screen against the picture's own width. jsdom lays nothing out,
// so the two widths are given; the real layout is checked in e2e/screens.spec.ts.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { BinaryFileNotice, ImageView, isBinaryPath, isLayoutPath, isViewOnlyPath } from "./FileViewers";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ""; });

async function mount(own: number, drawn: number) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<ImageView src="p.png" name="p.png" />));
  const image = host.querySelector("img")!;
  Object.defineProperties(image, { naturalWidth: { value: own }, clientWidth: { value: drawn } });
  await act(async () => { image.dispatchEvent(new Event("load")); });
  const press = async (name: string) => act(async () => [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name)!.click());
  const label = () => host.querySelector(".output-toolbar button[aria-label=\"Zoom out\"] + span")!.textContent;
  return { image, press, label };
}

it("says what a fitted picture is shrunk to, and Actual size means its own pixels", async () => {
  const { image, press, label } = await mount(1200, 557);
  expect(label()).toBe("46%");
  expect(image.style.maxWidth).toBe("100%");
  await press("Actual size");
  expect(label()).toBe("100%");
  expect(image.style.width).toBe("1200px");
  expect(image.style.maxWidth).toBe("none");
  await press("Zoom out");
  expect(label()).toBe("80%");
  expect(image.style.width).toBe("960px");
  await press("Fit to window");
  expect(label()).toBe("46%");
  expect(image.style.width).toBe("");
});

it("steps by a quarter of what is on screen, also for a picture far larger than the panel", async () => {
  const { image, press, label } = await mount(3000, 557);   // fitted at 19%
  expect(label()).toBe("19%");
  await press("Zoom in");
  expect(label()).toBe("24%");
  expect(image.style.width).toBe("712.5px");
  await press("Fit to window");
  await press("Zoom out");
  expect(label()).toBe("15%");
  expect(image.style.width).toBe("456px");
});

it("knows the files that the layout viewer draws; nobody edits them as text", () => {
  for (const path of ["layout/vref.gds", "layout/VREF.GDS", "a.gds2", "a.oas"]) expect([path, isLayoutPath(path), isBinaryPath(path), isViewOnlyPath(path)]).toEqual([path, true, true, true]);
  for (const path of ["layout/vref.mag", "gds", "a.gds.txt", "chip.odb"]) expect(isLayoutPath(path)).toBe(false);
});

it("says nothing about build outputs for a file of the project", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<BinaryFileNotice path="layout/vref.gds" />));
  expect(host.textContent).toContain("vref.gds is a binary file");
  expect(host.textContent).not.toContain("build outputs");
  expect(host.textContent).toContain("The layout viewer draws it");
});
