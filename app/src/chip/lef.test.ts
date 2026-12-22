import { expect, it } from "vitest";
import { lefCells } from "./lef";

// @ts-ignore Node built-ins have no types here.
const { readFileSync } = await import("node:fs");

it("reads cell, size and supply pins from a LEF that a layout tool wrote", () => {
  const text = readFileSync("../examples/pwm-analog-chip/layout/digital/pwm4.lef", "utf8") as string;
  expect(lefCells(text)).toEqual([{ cell: "pwm4", size: [100, 100], pins: ["VPWR", "VGND"] }]);
  expect(lefCells(text.replaceAll(/\r?\n/g, "\r\n"))).toEqual(lefCells(text));
});

it("two power pins are not guessed at, and a text without a cell gives none", () => {
  const pin = (name: string, use: string) => `  PIN ${name}\n    USE ${use} ;\n  END ${name}\n`;
  expect(lefCells(`MACRO a\n${pin("vdd", "POWER")}${pin("vddio", "POWER")}${pin("vss", "GROUND")}END a\n`)).toEqual([{ cell: "a" }]);
  expect(lefCells("")).toEqual([]);
});
