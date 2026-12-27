import { expect, it } from "vitest";
import { hasDrawing } from "./drawingQuestion";

const disk: Record<string, string> = {
  "schematic/test.sch": "C {schmitt.sym} 0 0 0 0 {name=x1}\nC {devices/vsource.sym} 0 0 0 0 {name=V1}\n",
  "schematic/schmitt.sch": "C {cells/inverter.sym} 0 0 0 0 {name=x1}\nC {symbols/nfet_06v0.sym} 0 0 0 0 {name=M1}\n",
  "schematic/cells/inverter.sch": "C {schematic/test.sym} 0 0 0 0 {name=x1}\n", // a circle: it has to end
  "schematic/other.sch": "C {devices/res.sym} 0 0 0 0 {name=R1}\n",
};
const read: string[] = [];
const inside = (circuit: string | null, drawing: string) => hasDrawing(circuit, drawing, Object.keys(disk), async path => { read.push(path); if (!(path in disk)) throw new Error("missing"); return disk[path]; });

it("finds a drawing in the simulated sheet, also through another sheet", async () => {
  expect(await inside("schematic/test.sch", "schematic/schmitt.sch")).toBe(true);
  expect(await inside("schematic/test.sch", "schematic/cells/inverter.sch")).toBe(true);
});

it("says no for a drawing beside it, for a circuit file and without a circuit, and reads no part of the kit", async () => {
  read.length = 0;
  expect(await inside("schematic/test.sch", "schematic/other.sch")).toBe(false);
  expect(read.sort()).toEqual(["schematic/cells/inverter.sch", "schematic/schmitt.sch", "schematic/test.sch"]);
  expect(await inside("analog/top.cir", "schematic/schmitt.sch")).toBe(false);
  expect(await inside(null, "schematic/schmitt.sch")).toBe(false);
});
