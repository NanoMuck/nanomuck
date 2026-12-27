import { expect, it } from "vitest";
import { withFiles, type AddedFile } from "./addFiles";
import { valuesGone, withoutValues } from "./projectStarter";
import { offerSaid, withOffer, type SettingOffer } from "./settingOffers";
import { withTop } from "./topModules";
import type { ProjectInfo } from "../types";

type Descriptor = ProjectInfo["descriptor"];
const GONE = "The values of the parameters are gone, because the design starts with another module now.";
const given = { schemaVersion: 1, name: "Small", design: { top: "counter", sources: ["src/counter.sv", "src/alu.sv"], testbenches: ["tb/counter_tb.sv"], parameters: { WIDTH: 16 } },
  simulation: { engine: "verilator", top: "counter_tb", trace: true } } as Descriptor;
const plain = withoutValues(given);

it("takes the values out and nothing else", () => {
  expect(plain).toEqual({ ...given, design: { top: "counter", sources: ["src/counter.sv", "src/alu.sv"], testbenches: ["tb/counter_tb.sv"] } });
  expect(withoutValues(plain)).toBe(plain); // nothing to take out: the same settings
  expect(given.design!.parameters).toEqual({ WIDTH: 16 });
});

it("does not give another top module the values of the last one", () => {
  expect(withTop(given, "design.top", "alu")!.design).toEqual({ ...plain.design, top: "alu" });
  expect(withTop(given, "design.top", "counter")).toBeNull();
  expect(withTop(given, "simulation.top", "alu_tb")!.design).toEqual(given.design); // a test is no new circuit
});

it("does the same when an added file becomes the top module", () => {
  const cpu: AddedFile = { path: "src/cpu.sv", kind: "rtl", text: "module cpu(input clk); counter one(); endmodule" };
  expect(withFiles(given, [cpu])!.design).toEqual({ ...plain.design, top: "cpu", sources: [...given.design!.sources, "src/cpu.sv"] });
  expect(withFiles(given, [{ ...cpu, top: false }])!.design).toEqual({ ...given.design, sources: [...given.design!.sources, "src/cpu.sv"] });
});

it("says it only when values went away", () => {
  const offer: SettingOffer = { kind: "use-top", at: "design.top", name: "alu" };
  expect(offerSaid(offer, given, withOffer(given, offer)!)).toBe(`The design starts with alu now. ${GONE} Run again.`);
  expect(offerSaid(offer, plain, withOffer(plain, offer)!)).toBe("The design starts with alu now. Run again.");
  expect(offerSaid({ ...offer, at: "simulation.top" }, given, given)).toBe("The simulation starts with alu now. Run again.");
  expect(valuesGone(given, withTop(given, "design.top", "alu"))).toBe(GONE);
  for (const [before, after] of [[given, given], [plain, plain], [plain, given], [given, null]] as const) expect(valuesGone(before, after)).toBe("");
});
