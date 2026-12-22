import { expect, it } from "vitest";
import { outputTitles } from "./outputTabs";

const at = (hour: number, minute: number, second = 0, day = 22) => new Date(2026, 11, day, hour, minute, second).toISOString();
const tab = (id: string, createdAt: string, name = "wave.vcd", path = `.wafersmith/runs/${id}/${name}`) => ({ job: { id, createdAt, runName: `Lamp · RTL simulation · ${id}` }, artifact: { name, path } });
const titles = (...tabs: ReturnType<typeof tab>[]) => outputTitles(tabs, new Date(2026, 11, 22, 18, 0)).map(item => item.title);

it("says the file and the time, and the run only in the tooltip", () => {
  expect(titles(tab("sim-1", at(14, 2)))).toEqual(["wave.vcd · 14:02"]);
  expect(outputTitles([tab("sim-1", at(14, 2))], new Date(2026, 11, 22, 18, 0))[0]!.hint).toBe("wave.vcd · 14:02\nLamp · RTL simulation · sim-1\nsim-1");
});
it("shows the day of an earlier day", () => { expect(titles(tab("sim-1", at(14, 2, 0, 20)))).toEqual(["wave.vcd · 20 Dec 14:02"]); });
it("shows the seconds of two runs of one minute, and only of these", () => {
  expect(titles(tab("sim-1", at(14, 2, 5)), tab("sim-2", at(14, 2, 41)), tab("sim-3", at(14, 9)))).toEqual(["wave.vcd · 14:02:05", "wave.vcd · 14:02:41", "wave.vcd · 14:09"]);
});
it("tells two files of one run apart by their folder", () => {
  const path = (corner: string) => `.wafersmith/runs/asic-1/design/runs/RUN/55-openroad-stapostpnr/${corner}/max.rpt`;
  expect(titles(tab("asic-1", at(9, 0), "max.rpt", path("max_ss")), tab("asic-1", at(9, 0), "max.rpt", path("min_ff")))).toEqual(["max.rpt · 09:00 · max_ss", "max.rpt · 09:00 · min_ff"]);
});
it("leaves the time out when the run did not record one", () => { expect(titles(tab("sim-1", ""))).toEqual(["wave.vcd"]); });
