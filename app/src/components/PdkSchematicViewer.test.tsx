// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PdkNode } from "../types";
import { PdkSchematicViewer } from "./PdkSchematicViewer";

vi.mock("../editor/SourceEditor", () => ({ SourceEditor: () => null }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });

it.each([["sky130A", "SKY130A schematic"], ["gf180mcuD", "GF180MCU schematic"], ["ihp-sg13g2", "IHP SG13G2 schematic"],
  ["ihp-sg13cmos5l", "IHP SG13CMOS5L schematic"], [undefined, "Process kit schematic"]] as Array<[PdkNode | undefined, string]>)("names the process of the project: %s", async (pdk, title) => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
  const open = vi.fn();
  root = createRoot(mountPoint);
  await act(async () => { root!.render(<PdkSchematicViewer path="a.sch" source="v {}" pdk={pdk} onChange={() => undefined} onOpenNative={open} />); });
  expect(document.querySelector("strong")?.textContent).toBe(title);
  expect(document.querySelectorAll(".pdk-schematic > button")).toHaveLength(2); // schematic.css draws them as buttons in every theme
  await act(async () => { [...document.querySelectorAll("button")].find(button => button.textContent === "Open in native Xschem")!.click(); });
  expect(open).toHaveBeenCalledTimes(1);
});

it("leaves the choice of the circuit to the one button beside Run SPICE", async () => {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
  root = createRoot(mountPoint);
  await act(async () => { root!.render(<PdkSchematicViewer path="a.sch" source="v {}" pdk="gf180mcuD" onChange={() => undefined} onOpenNative={() => undefined} />); });
  expect(document.body.textContent).not.toMatch(/simulate/i);
});
