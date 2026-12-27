/** The fixture of W6-A1 and W6-A2: a state that sets every field of `WaveViewState` away from its default. */
import { VIEW_FORMAT, VIEW_VERSION, type WaveViewState } from "../model/types";

/** A state that sets every field of `WaveViewState` to a value that differs from its default. */
export const EVERY_FIELD: Required<WaveViewState> = {
  format: VIEW_FORMAT, version: VIEW_VERSION, kind: "digital", key: "build/wave.vcd#tran", timescale: "1ps", fingerprint: "7f3a9c01",
  rows: [
    { type: "signal", path: "TOP.tb.clk" },
    { type: "signal", path: "TOP.tb.count", key: "TOP.tb.count [7:0]", radix: "udec", color: 3, expanded: false },
    { type: "signal", path: "TOP.tb.code", radix: "sdec", curve: "line", signed: true, height: 128 },
    { type: "signal", path: "TOP.tb.dut.state", radix: "names", names: { "0": "IDLE", "1": "FETCH", "-1": "NEG" } },
    { type: "group", name: "Failure at 1,230 ns", collapsed: true, color: 5, rows: [{ type: "signal", path: "TOP.tb.dut.ovf" }, { type: "group", name: "inner", collapsed: false, rows: [] }] },
    { type: "divider", label: "Outputs" },
  ],
  viewport: { from: "0", to: "120000" },
  cursors: { a: "5000", b: "18446744073709551616", active: "b", snap: false },
  markers: [{ name: "reset release", time: "20000" }],
  layout: { nameWidth: 200, valueWidth: 120 },
  subset: ["TOP.tb.clk", "TOP.tb.count"],
  lanes: [{ id: "v", unit: "V", traces: ["v(out)", "diff"], scale: "db", range: [-1.5, 2.25e3], lock: true, logic: true, abs: true }],
  hidden: ["v(in)"],
  xScale: "log",
  runs: { files: [{ key: "pvt/ff.csv", visible: false, label: "ff" }, { key: "pvt/ss.csv", visible: true }], colourBy: "corner" },
  thresholds: [{ trace: "v(out)", value: 0.9, name: "half" }],
  exprs: [{ name: "diff", expr: "v(outp)-v(outn)" }],
  measures: [{ kind: "rise", trace: "v(out)", from: "1e-9", to: "2.5e-6", args: { level: 0.5, edge: "rise", on: true } }],
};
