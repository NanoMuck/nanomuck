import { useState } from "react";

interface Limits { minimum: number | null; maximum: number | null }
interface Measurement {
  mean: number; stddev: number; minimum: number; maximum: number; signal: string; statistic: string;
  // Not in reports of earlier versions.
  unit?: string; limits?: Limits; where?: string;
}
interface Report {
  seed: number; variation: string; samples: number; passed: number; note: string;
  summary: Record<string, Measurement>;
  records: { sample: number; seed: number; passed: boolean; measurements: Record<string, number> }[];
}

const within = (value: number, limits: Limits) => value >= (limits.minimum ?? -Infinity) && value <= (limits.maximum ?? Infinity);

/** The values to draw: all samples, and a limit that is not further away than they are spread. */
function scale(values: number[], limits: Limits | undefined) {
  const lo = Math.min(...values), hi = Math.max(...values), spread = hi - lo;
  const near = [limits?.minimum, limits?.maximum].filter(limit => limit != null && limit >= lo - spread && limit <= hi + spread) as number[];
  return { from: Math.min(lo, ...near), to: Math.max(hi, ...near), near };
}

export function MonteCarloViewer({ source }: { source: string }) {
  const [selected, setSelected] = useState("");
  let report: Report;
  try { report = JSON.parse(source) as Report; } catch { return <div className="output-message">Invalid Monte Carlo report.</div>; }
  const name = selected || Object.keys(report.summary)[0];
  const stat = report.summary[name];
  if (!stat) return <div className="output-message">No statistical measurements were recorded.</div>;
  const values = report.records.map(record => record.measurements[name]);
  const { from: lo, to: hi, near } = scale(values, stat.limits);
  const place = (value: number) => (value - lo) / Math.max(hi - lo, 1e-30);
  const bins = Array.from({ length: 12 }, () => 0);
  for (const value of values) bins[Math.min(11, Math.floor(place(value) * 12))]++;
  const tallest = Math.max(1, ...bins);
  const format = (value: number) => `${value.toPrecision(6)}${stat.unit ? ` ${stat.unit}` : ""}`;
  const limits = ([["at least", stat.limits?.minimum], ["at most", stat.limits?.maximum]] as const)
    .flatMap(([word, value]) => value == null ? [] : [{ word: `${word} ${value}${stat.unit ? ` ${stat.unit}` : ""}`, value }]);
  const limited = !!stat.limits;
  // A report of an earlier version does not say which limits there were.
  const unchecked = Object.values(report.summary).every(one => one.limits && one.limits.minimum == null && one.limits.maximum == null);
  const above = 16 * limits.length, row = (index: number) => 12 + 16 * index - above; // each limit has a line of its own above the bars
  const whole = (record: Report["records"][number]) => {
    if (unchecked) return "not checked";
    if (record.passed) return "passed";
    const missed = Object.entries(report.summary).filter(([key, one]) => one.limits && !within(record.measurements[key], one.limits)).map(([key]) => key);
    return missed.length ? `outside: ${missed.join(", ")}` : "outside the limits";
  };
  return <div className="mc-viewer">
    <div className="output-toolbar"><strong>Monte Carlo</strong><span>{report.samples} native ngspice samples</span><span>{report.variation} · seed {report.seed}</span><select value={name} onChange={event => setSelected(event.target.value)}>{Object.keys(report.summary).map(key => <option key={key}>{key}</option>)}</select></div>
    <div className="mc-summary"><span>{unchecked ? `${report.samples} measured, no limits set` : `Pass fraction: ${report.passed}/${report.samples}`}</span><span>Mean: {format(stat.mean)}</span><span>σ: {format(stat.stddev)}</span><span>Range: {format(stat.minimum)} – {format(stat.maximum)}</span></div>
    <svg viewBox={`0 ${-above} 800 ${300 + above}`} role="img" aria-label={`${name} distribution`} className="mc-histogram">
      <line x1="35" y1="260" x2="780" y2="260" stroke="#8290a3" />
      {bins.map((count, index) => <g key={index}><rect x={40 + index * 60} y={260 - count / tallest * 220} width="52" height={count / tallest * 220} fill="#64c9ae" /><text x={66 + index * 60} y={250 - count / tallest * 220} textAnchor="middle" fill="#c7d0dc" fontSize="12">{count}</text></g>)}
      {limits.map(({ word, value }, index) => {
        if (near.includes(value)) {
          const x = 40 + place(value) * 720, right = x > 400;
          return <g key={word}><line className="mc-limit" x1={x} x2={x} y1={row(index) - 6} y2="260" stroke="var(--warn)" strokeWidth="2" strokeDasharray="6 4" /><text x={right ? x - 6 : x + 6} y={row(index)} textAnchor={right ? "end" : "start"} fill="var(--warn)" fontSize="12">{word}</text></g>;
        }
        const left = value < lo;
        return <text key={word} x={left ? 40 : 760} y={row(index)} textAnchor={left ? "start" : "end"} fill="var(--warn)" fontSize="12">{left ? `← ${word}` : `${word} →`}</text>;
      })}
      <text x="40" y="288" fill="#c7d0dc" fontSize="12">{format(lo)}</text><text x="755" y="288" textAnchor="end" fill="#c7d0dc" fontSize="12">{format(hi)}</text>
    </svg>
    <p>{stat.signal} · {stat.where ?? stat.statistic}. {report.note}</p>
    <table><thead><tr><th>Sample</th><th>Seed</th><th>{name}</th>{limited && <th>Its limits</th>}<th>Whole sample</th></tr></thead><tbody>{report.records.map(record => <tr key={record.sample}><td>{record.sample}</td><td>{record.seed}</td><td>{format(record.measurements[name])}</td>{stat.limits && <td>{limits.length ? within(record.measurements[name], stat.limits) ? "inside" : "outside" : "no limit"}</td>}<td>{whole(record)}</td></tr>)}</tbody></table>
  </div>;
}
