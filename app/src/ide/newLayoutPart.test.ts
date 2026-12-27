import { describe, expect, it } from "vitest";
import { newLayoutPart, newLayoutTest } from "./newLayoutPart";

const EMPTY = { engine: "magic", source: "", cell: "", pdk: "sky130A", reference: { cell: "" } };
const analog = { engine: "ngspice", pdk: "gf180mcuD", corner: "ss", schematic: "schematic/test.sch", analysis: { type: "transient", step: "5n", stop: "80u", signals: ["v(vin)", "v(clean)"] } } as const;
const FILES = ["layout/nfet_06v0_8DZ7QJ.mag", "layout/schmitt.mag", ".wafersmith/runs/layout-1/schmitt.mag", "schematic/schmitt.sch", "schematic/schmitt.sym", "schematic/test.sch"];
type Draft = Parameters<typeof newLayoutPart>[1];

describe("adding the settings of a layout", () => {
  it("takes the process of the drawing, the layout and the circuit of the same name", () => {
    expect(newLayoutPart(EMPTY, { analog } as unknown as Draft, FILES)).toEqual({ engine: "magic", source: "layout/schmitt.mag", cell: "schmitt", pdk: "gf180mcuD", reference: { cell: "schmitt", spice: "schematic/schmitt.sch" } });
  });
  it("prefers the drawing to a netlist, and takes a netlist when there is no drawing", () => {
    const spice = (files: string[]) => (newLayoutPart(EMPTY, {}, files) as typeof EMPTY & { reference: { spice: string } }).reference.spice;
    expect(spice(["layout/amp.mag", "reference/amp.spice", "schematic/amp.sch"])).toBe("schematic/amp.sch");
    expect(spice(["layout/amp.mag", "reference/amp.spice"])).toBe("reference/amp.spice");
  });
  it("guesses nothing that the project does not say", () => {
    expect(newLayoutPart(EMPTY, {}, ["layout/a.mag", "layout/b.mag"])).toEqual({ ...EMPTY, reference: { cell: "", spice: "" } });
    expect(newLayoutPart(EMPTY, {}, [])).toEqual({ ...EMPTY, reference: { cell: "", spice: "" } });
    expect(newLayoutPart(EMPTY, {}, ["layout/a.mag"])).toMatchObject({ source: "layout/a.mag", cell: "a", pdk: "sky130A" });
  });
  it("gives the simulation of the layout the test of the circuit", () => {
    const empty = { bench: "", corner: "tt", analysis: { step: "", stop: "", signals: [] } };
    const draft = { analog, layout: newLayoutPart(EMPTY, { analog } as unknown as Draft, FILES) } as unknown as Draft;
    expect(newLayoutTest(empty, draft)).toEqual({ bench: "schematic/test.sch", corner: "ss", analysis: { step: "5n", stop: "80u", signals: ["v(vin)", "v(clean)"] } });
    // The compared circuit alone is no test, and another kind of analysis has no times.
    expect(newLayoutTest(empty, { ...draft, analog: { ...analog, schematic: "schematic/schmitt.sch", analysis: { type: "ac", source: "V1", start: "1", stop: "1meg", points: 10, signals: ["v(out)"] } } } as unknown as Draft)).toEqual({ ...empty, corner: "ss" });
    expect(newLayoutTest(empty, {})).toBe(empty);
  });
});
