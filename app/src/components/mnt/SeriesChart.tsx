import { useMemo, useState } from "react";
import type { Series } from "../../api/mntClient";
import { flat, logMarks, marks, percentTop, valueText } from "./chartScale";
import { FALLBACK_COLORS } from "./shared";

const traceColor = (index: number) => `var(--wave-trace-${(index % 8) + 1}, ${FALLBACK_COLORS[(index * 3 + 1) % FALLBACK_COLORS.length]})`;
const WIDTH = 520, HEIGHT = 220, TOP = 30, RIGHT = 36, BOTTOM = 40;
/** About the width of one letter of the marks. */
const LETTER = 5.7;

/** One chart for each pair of axes: a current in ampere and its logarithm cannot share a scale. The service can ask for one more picture with `panel`. */
export function SeriesChart({ series }: { series: Series[] }) {
  const groups = new Map<string, Series[]>();
  for (const s of series) {
    const axes = JSON.stringify([s.xLabel, s.xUnit, s.yLabel, s.yUnit, s.percent === true, s.panel ?? ""]);
    groups.set(axes, [...(groups.get(axes) ?? []), s]);
  }
  return <>{[...groups].map(([axes, members]) => <Chart key={axes} series={members} />)}</>;
}

/** What is drawn: percent as percent, and the ends of both axes. Null when there is nothing to draw. */
function extent(series: Series[]) {
  const percent = series[0].percent === true, times = percent ? 100 : 1;
  const curves = series.map(s => s.points.map(([x, y]): [number, number | null] => [x, y === null ? null : y * times]));
  const lines = series.flatMap(s => s.lines ?? []).map(line => ({ ...line, y: line.y * times }));
  const xs = new Set<number>();
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const curve of curves) for (const [x, y] of curve) if (y !== null) { xs.add(x); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (!(x0 <= x1) || !(y0 <= y1)) return null;
  for (const { y } of lines) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { percent, curves, lines, places: [...xs].sort((a, b) => a - b), x0, x1, y0, y1 };
}

function Chart({ series }: { series: Series[] }) {
  const all = useMemo(() => extent(series), [series]);
  const [chosen, setChosen] = useState<boolean | null>(null); // the switch, once it was used
  const [reading, setReading] = useState<{ at: number; keys: boolean } | null>(null);
  if (!all) return null;
  const { percent, curves, lines, places, x0, x1, y0, y1 } = all;
  // Doping falls over many powers of ten: on a straight axis everything but the first point lies at zero.
  const canLog = y0 > 0 && !flat(y0, y1), log = canLog && (chosen ?? (!percent && y1 / y0 > 1000));
  const bottom = log ? Math.max(y0, y1 * 1e-9) : percent ? 0 : y0, top = percent && !log ? percentTop(y1) : y1;
  const upright = log ? logMarks(bottom, top) : marks(bottom, top).at, yStep = marks(bottom, top).step;
  const left = Math.max(40, 12 + LETTER * Math.max(...upright.map(mark => mark.text.length))), wide = WIDTH - left - RIGHT;
  // Fewer marks when their texts would touch.
  const along = [5, 3, 2].map(count => marks(x0, x1, count)).find(found => found.at.length * (Math.max(...found.at.map(mark => mark.text.length)) + 2) * LETTER < wide) ?? marks(x0, x1, 1);
  const part = (y: number) => log ? Math.log(Math.max(y, bottom) / bottom) / Math.log(top / bottom) : top > bottom ? (y - bottom) / (top - bottom) : 0.5;
  const sx = (x: number) => left + (flat(x0, x1) ? 0.5 : (x - x0) / (x1 - x0)) * wide;
  const sy = (y: number) => HEIGHT - BOTTOM - part(y) * (HEIGHT - TOP - BOTTOM);
  // A missing value is a gap in the line, not a straight bridge over it.
  const pieces = (points: [number, number | null][]) => points.reduce<[number, number][][]>((done, [x, y]) => { if (y === null) done.push([]); else done[done.length - 1].push([x, y]); return done; }, [[]]).filter(piece => piece.length);
  const { xLabel, xUnit, yLabel, yUnit } = series[0], unit = percent ? "%" : yUnit;
  const words = (y: number) => `${valueText(y, log ? Math.abs(y) : yStep)}${unit ? ` ${unit}` : ""}`;
  const at = reading ? places[Math.min(reading.at, places.length - 1)] : null;
  const found = at === null ? [] : curves.flatMap((curve, i) => { const y = curve.find(point => point[0] === at && point[1] !== null)?.[1]; return y === null || y === undefined ? [] : [{ i, y }]; });
  const nearest = (event: React.PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (!(box.width > 0)) return;
    const x = x0 + ((event.clientX - box.left) / box.width * WIDTH - left) / wide * (x1 - x0);
    let low = 0, high = places.length - 1;
    while (low < high) { const middle = (low + high) >> 1; if (places[middle] < x) low = middle + 1; else high = middle; }
    setReading({ at: low > 0 && x - places[low - 1] < places[low] - x ? low - 1 : low, keys: false });
  };
  const move = (event: React.KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const last = places.length - 1, from = reading?.at ?? -1;
    const next = event.key === "ArrowRight" ? from + 1 : event.key === "ArrowLeft" ? (from < 0 ? last : from - 1) : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (next === null) return;
    event.preventDefault();
    setReading({ at: Math.min(last, Math.max(0, next)), keys: true });
  };
  const named = series.flatMap(s => s.mark && s.mark.x >= x0 && s.mark.x <= x1 ? [s.mark] : []);
  const halo = { paintOrder: "stroke", stroke: "var(--panel-3, #fff)", strokeWidth: 3 } as const;
  return <figure className="mnt-chart"><svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width="100%" role="img" tabIndex={0} aria-label={`${series.map(s => s.name).join(", ")}. The arrow keys read the values.`} onPointerMove={nearest} onPointerDown={nearest} onKeyDown={move}>
    {upright.map(mark => <line key={mark.value} x1={left} x2={WIDTH - RIGHT} y1={sy(mark.value)} y2={sy(mark.value)} stroke="currentColor" opacity={0.15} />)}
    {along.at.map(mark => <line key={mark.value} x1={sx(mark.value)} x2={sx(mark.value)} y1={HEIGHT - BOTTOM} y2={HEIGHT - BOTTOM + 4} stroke="currentColor" opacity={0.5} />)}
    <line x1={left} y1={HEIGHT - BOTTOM} x2={WIDTH - RIGHT} y2={HEIGHT - BOTTOM} stroke="currentColor" opacity={0.5} /><line x1={left} y1={TOP} x2={left} y2={HEIGHT - BOTTOM} stroke="currentColor" opacity={0.5} />
    {lines.map(line => <line key={line.name} className="mnt-chart-line" x1={left} x2={WIDTH - RIGHT} y1={sy(line.y)} y2={sy(line.y)} stroke="currentColor" strokeDasharray="6 4" />)}
    {named.map(mark => <line key={mark.name} x1={sx(mark.x)} x2={sx(mark.x)} y1={TOP} y2={HEIGHT - BOTTOM} stroke="currentColor" opacity={0.6} />)}
    {curves.map((curve, i) => pieces(curve).map((piece, j) => piece.length === 1 ? <circle key={`${i}-${j}`} cx={sx(piece[0][0])} cy={sy(piece[0][1])} r={2} style={{ fill: traceColor(i) }} />
      : <polyline key={`${i}-${j}`} fill="none" style={{ stroke: traceColor(i) }} strokeWidth={1.6} points={piece.map(p => `${sx(p[0])},${sy(p[1])}`).join(" ")} />))}
    {found.map(({ i, y }) => <circle key={i} cx={sx(at!)} cy={sy(y)} r={3.5} fill="none" stroke="currentColor" strokeWidth={1.5} />)}
    <g fill="currentColor" fontSize="11">{named.map(mark => { const x = sx(mark.x), over = x > WIDTH / 2; return <text key={mark.name} x={over ? x - 4 : x + 4} y={TOP + 12} textAnchor={over ? "end" : "start"} style={halo}>{mark.name}</text>; })}
      {lines.map(line => <text key={line.name} x={WIDTH - RIGHT} y={sy(line.y) - 4} textAnchor="end" style={halo}>{line.name}</text>)}
      {upright.map(mark => <text key={mark.value} x={left - 6} y={sy(mark.value) + 3.5} textAnchor="end" fontSize="10">{mark.text}</text>)}
      {along.at.map(mark => <text key={mark.value} x={sx(mark.value)} y={HEIGHT - BOTTOM + 15} textAnchor="middle" fontSize="10">{mark.text}</text>)}
      <text x={left + wide / 2} y={HEIGHT - 8} textAnchor="middle">{xLabel}{xUnit ? ` (${xUnit})` : ""}</text>
      <text x={4} y={14}>{yLabel}{unit ? ` (${unit})` : ""}, from {valueText(bottom, log ? bottom : yStep)} to {valueText(top, log ? top : yStep)}{log ? " (logarithmic axis: equal steps are equal factors)" : ""}</text></g>
  </svg><figcaption>{series.map((s, i) => <span key={i} className="mnt-legend"><i style={{ background: traceColor(i) }} />{s.name}</span>)}</figcaption>
    {/* The mouse moves over many points a second: only a reading with the keys is said aloud. */}
    <p className="mnt-chart-reading" aria-live={reading?.keys ? "polite" : "off"} aria-atomic="true">{at === null ? "Move the mouse over the curve to read its values."
      : `${valueText(at, along.step)}${xUnit ? ` ${xUnit}` : ""}: ${found.map(({ i, y }) => `${series.length > 1 ? `${series[i].name} ` : ""}${words(y)}`).join(", ")}${lines.length ? ` (${lines.map(line => `${line.name} ${words(line.y)}`).join(", ")})` : ""}`}</p>
    {canLog && <label className="mnt-chart-log"><input type="checkbox" checked={log} onChange={event => setChosen(event.target.checked)} /> Logarithmic scale</label>}</figure>;
}
