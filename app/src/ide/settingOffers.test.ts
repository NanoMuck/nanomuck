import { describe, expect, it } from "vitest";
import { offerFixes } from "./problemFixes";
import { lossSaid, offerSaid, withOffer, type SettingOffer } from "./settingOffers";

/** The question behind each button "Use <file>", as the service names what the files hold (design_hierarchy.choice). */
const asked = (also: Record<string, string[]>, files = ["src/a.sv", "src/b.sv"]) =>
  offerFixes({ choose: { module: "my_pkg", files, used: files[0]!, also } }).map(fix => lossSaid(fix as SettingOffer));

it("writes the top module of a further test and says so", () => {
  const offer: SettingOffer = { kind: "use-top", at: "simulation.moreTests.0.top", name: "reset_tb" };
  const descriptor = { schemaVersion: 1, name: "Small", simulation: { engine: "verilator", top: "tb", trace: true, moreTests: [{ name: "Reset", top: "gone" }] } } as Parameters<typeof withOffer>[0];
  expect(withOffer(descriptor, offer)).toMatchObject({ simulation: { top: "tb", moreTests: [{ name: "Reset", top: "reset_tb" }] } });
  expect(offerSaid(offer)).toBe("The test starts with reset_tb now. Run again.");
  expect(offerSaid({ ...offer, at: "simulation.top" })).toBe("The simulation starts with reset_tb now. Run again.");
});

describe("what goes with a file that leaves the project's list", () => {
  it("names the packages and interfaces of the file, too, each with its kind", () => {
    expect(asked({ "src/b.sv": ["package types_pkg"] })).toEqual(["src/b.sv also holds the package types_pkg. The project does not use it any more then.", null]);
    expect(asked({ "src/b.sv": ["interface bus", "lamp", "package types_pkg"] })[0])
      .toBe("src/b.sv also holds the interface bus, the module lamp and the package types_pkg. The project does not use them any more then.");
    expect(asked({ "src/a.sv": ["package types_pkg", "package more_pkg"], "src/c.sv": ["lamp"] }, ["src/a.sv", "src/b.sv", "src/c.sv"])[1])
      .toBe("src/a.sv and src/c.sv also hold the packages types_pkg and more_pkg and the module lamp. The project does not use them any more then.");
  });
  it("keeps the words for modules", () => {
    expect(asked({ "src/b.sv": ["adder"] })[0]).toBe("src/b.sv also holds the module adder. The project does not use it any more then.");
    expect(asked({ "src/b.sv": ["adder", "lamp", "sum"] })[0]).toBe("src/b.sv also holds the modules adder, lamp and sum. The project does not use them any more then.");
  });
  it("asks nothing when the file that stays has the same", () => {
    expect(asked({})).toEqual([null, null]);
    expect(asked({ "src/a.sv": ["package types_pkg"], "src/b.sv": ["package types_pkg"] })).toEqual([null, null]);
    // A module and a package of one name are two things.
    expect(asked({ "src/a.sv": ["types_pkg"], "src/b.sv": ["package types_pkg"] })[0]).toContain("also holds the package types_pkg.");
  });
});
