import { describe, expect, it } from "vitest";
import { parseVcd } from "./WaveformViewer";

describe("parseVcd", () => {
  it("parses scalar and bus transitions with hierarchy", () => {
    const parsed = parseVcd(`$timescale 1ns $end
$scope module counter_tb $end
$var wire 1 # clk $end
$var wire 8 & count [7:0] $end
$upscope $end
$enddefinitions $end
#0
0#
b00000000 &
#5
1#
b00000001 &
`);

    expect(parsed.timescale).toBe("1ns");
    expect(parsed.endTime).toBe(5);
    expect(parsed.signals.map((signal) => signal.name)).toEqual([
      "counter_tb.clk",
      "counter_tb.count [7:0]",
    ]);
    expect(parsed.signals[1].transitions.at(-1)).toEqual({ time: 5, value: "00000001" });
  });
});
