/**
 * The FFT lane (MTH-03): the span of one transient trace resampled to a uniform grid, windowed (Hann or rectangular) and
 * drawn as dB over a linear frequency axis, with the resolution 1/T, the fundamental and the THD. The transform is
 * query/fft.ts (first party); the lane is its own small plot, since its x axis is not the time axis of the others.
 */
import { useMemo } from "react";
import { spectrum, type FftWindow } from "../../../query/fft";
import type { WaveAction } from "../../../state/actions";
import type { AnalogSliceState } from "../../../state/slices/analog";
import { measureActions, type MeasureState } from "../../../state/slices/analog-measure";
import { formatSI } from "../../../view/units";
import { S, fill } from "../../strings";
import { measureSpan } from "../measure/compute";
import type { PlotData } from "../plot";

const F = S.fft;
const W = 600;
const H = 96;
/** The lane shows this far below the largest peak. */
const FLOOR_DB = 120;

export function Spectrum({ data, state, fft, dispatch, onClose }: { data: PlotData; state: AnalogSliceState; fft: NonNullable<MeasureState["fft"]>; dispatch(action: WaveAction): void; onClose(): void }) {
  const span = measureSpan(state);
  const y = data.trace(fft.trace)?.y;
  const result = useMemo(() => (y ? spectrum(data.x, y, span.from, span.to, { window: fft.window }) : null), [data, y, span.from, span.to, fft.window]);
  const drawn = useMemo(() => {
    if (!result?.ok) return null;
    // One column keeps the largest bin it covers, so a narrow peak stays visible.
    const columns = Math.min(W, result.db.length);
    const best = new Float64Array(columns).fill(-Infinity);
    for (let i = 0; i < result.db.length; i++) { const c = Math.min(columns - 1, Math.floor((i / result.db.length) * columns)); if (result.db[i]! > best[c]!) best[c] = result.db[i]!; }
    const top = Math.ceil(Math.max(...best) / 10) * 10, bottom = top - FLOOR_DB;
    const points = Array.from(best, (v, c) => `${((c + 0.5) / columns) * W},${(((top - Math.max(bottom, v)) / FLOOR_DB) * H).toFixed(1)}`).join(" ");
    return { points, top, bottom, last: result.freq[result.freq.length - 1]! };
  }, [result]);
  const title = fill(F.title, { name: fft.trace });
  return (
    <section
      className="wave-measure wave-fft" aria-label={title}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dispatch(measureActions.fft(null)); } }}
    >
      <div className="wave-measure-head">
        <strong>{title}</strong>
        <label className="wave-measure-field">
          {F.window}
          <select value={fft.window} onChange={(event) => dispatch(measureActions.fft({ ...fft, window: event.target.value as FftWindow }))}>
            <option value="hann">{F.hann}</option>
            <option value="rect">{F.rect}</option>
          </select>
        </label>
        <button type="button" className="wave-tool wave-measure-close" onClick={onClose}>{F.close}</button>
      </div>
      <p className="wave-measure-span">{span.text}</p>
      {result?.ok && drawn ? (
        <>
          <p className="wave-fft-readings">
            <span data-reading="resolution">{fill(F.resolution, { value: formatSI(result.resolution, "Hz", 4), n: result.n })}</span>
            <span data-reading="fundamental">{fill(F.fundamental, { f: formatSI(result.fundamental.freq, "Hz", 5), a: formatSI(result.fundamental.amplitude, data.trace(fft.trace)!.unit, 4) })}</span>
            <span data-reading="thd">{result.noThd ? F.noThd[result.noThd] : fill(F.thd, { value: (result.thd! * 100).toFixed(2), n: result.harmonics.length + 1 })}</span>
          </p>
          <div className="wave-fft-plot">
            <span className="wave-fft-scale"><span>{fill(F.dB, { value: drawn.top })}</span><span>{fill(F.dB, { value: drawn.bottom })}</span></span>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={fill(F.picture, { name: fft.trace, f: formatSI(drawn.last, "Hz", 4) })}>
              <polyline points={drawn.points} />
            </svg>
          </div>
          <p className="wave-fft-axis"><span>{formatSI(0, "Hz", 3)}</span><span>{formatSI(drawn.last / 2, "Hz", 4)}</span><span>{formatSI(drawn.last, "Hz", 4)}</span></p>
        </>
      ) : <p role="status">{result && !result.ok ? S.measure.reasons[result.reason] : S.measure.reasons["no-data"]}</p>}
    </section>
  );
}
