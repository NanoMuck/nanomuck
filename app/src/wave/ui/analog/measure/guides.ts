/** The measurement levels (base, top, 10 % and 90 %, a crossing level) as thin dotted lines under the traces of their lane. */
import type { AnalogTraceDraw } from "../../../render/contract";
import { GUTTER, yOf, type PlotExtension } from "../plot";
import { toDisplay } from "../scale";
import type { Guide } from "./compute";

export function guideExtension(guides: readonly Guide[]): PlotExtension | undefined {
  if (guides.length === 0) return undefined;
  return {
    // Under the traces: a level such as "top" lies along a settled trace and must not hide it.
    under(box, view, at) {
      return guides.flatMap((guide): AnalogTraceDraw[] => {
        const trace = box.traces.find((t) => t.name === guide.trace);
        if (!trace) return [];
        // A mag() trace on a dB lane is converted; a trace already in dB or degrees is drawn as it is.
        const scale = box.scale.mode === "db" && trace.role !== "mag" ? { mode: "lin" as const, abs: false } : box.scale;
        const y = yOf(at, toDisplay(scale, guide.value));
        return y === y ? [{ points: [GUTTER, y, view.width, y], line: true, color: trace.color, dash: 2, marker: -1, width: 1, label: guide.label }] : [];
      });
    },
  };
}
