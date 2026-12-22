/**
 * The legend (AXS-01, AXS-02; docs/WAVEFORM_V2.md 3.2): every trace with a checkbox, a swatch that shows its colour and line
 * style, the name, the unit and the values at the cursors, the lane menu and the probe. More than 12 traces add a filter.
 * Under 480 px the document shows it as the `Traces (3 of 5)` popover. Trace names are text nodes only (untrusted).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { MenuList, type MenuEntry } from "../../../ui/Menu";
import { ContextMenu } from "../ContextMenu";
import { DASHES } from "../../render/analog";
import { commandById, type CommandHost } from "../../state/commands";
import { analogActions } from "../../state/slices/analog";
import { S, fill } from "../strings";
import { formatValue } from "./Readout";
import { FILTER_AFTER, laneOf, visibleLanes } from "./lanes";
import { cursorDelta, hasNegative, laneUnit, readAt, type PlotData, type PlotTrace } from "./plot";

export interface LegendProps {
  data: PlotData;
  host: CommandHost;
  onProbe?: ((signal: string) => void) | undefined;
  /** The popover form (narrow documents): it has a close button and takes the focus. */
  popover?: boolean;
  id?: string;
  onClose?(): void;
}

/** What the legend shows for a trace at the cursors: `A 1 V`, or `A`, `B` and the difference. */
function values(data: PlotData, trace: PlotTrace, host: CommandHost): string[] {
  const state = host.state.analog;
  const lane = laneOf(state.edits.present.lanes, trace.name);
  const scale = { mode: lane && !lane.logic ? lane.scale : "lin" as const, abs: lane?.abs === true };
  const unit = lane && !lane.logic ? laneUnit(lane, data.model.stimulus) : trace.unit;
  const { a, b } = state.cursors;
  const xScale = state.edits.present.xScale;
  const at = (x: number) => readAt(data, trace.name, scale, xScale, x).value;
  if (a === null) return [];
  const va = at(a);
  if (b === null) return [fill(S.analog.valueA, { value: formatValue(va, unit) })];
  const vb = at(b);
  return [
    fill(S.analog.valueA, { value: formatValue(va, unit) }), fill(S.analog.valueB, { value: formatValue(vb, unit) }),
    fill(S.analog.valueDelta, { value: formatValue(vb - va, unit) }),
  ];
}

export function Legend({ data, host, onProbe, popover, id, onClose }: LegendProps) {
  const state = host.state.analog;
  const { lanes, hidden } = state.edits.present;
  const off = new Set(hidden);
  const [filter, setFilter] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const [place, setPlace] = useState({ x: 0, y: 0 });
  const closeMenu = useCallback(() => setMenu(null), []);
  const root = useRef<HTMLDivElement>(null);
  const filtered = data.traces.filter((trace) => trace.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const drawn = visibleLanes(lanes, off);

  useEffect(() => { if (popover) root.current?.querySelector<HTMLElement>("input, button")?.focus(); }, [popover]);
  useEffect(() => {
    if (menu === null) return undefined;
    const close = (event: Event) => { if (!(event.target as Element).closest?.(".wave-legend-menu")) setMenu(null); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [menu]);

  const entries = (trace: PlotTrace): MenuEntry[] => {
    const lane = laneOf(lanes, trace.name);
    const run = (id: string, label: string, disabled: boolean, action: () => void): MenuEntry => ({
      id, label, disabled, onSelect: () => { setMenu(null); action(); root.current?.querySelector<HTMLElement>(`[data-menu="${data.traces.indexOf(trace)}"]`)?.focus(); },
    });
    const title = (command: string) => commandById(command)!.title;
    const list: MenuEntry[] = [
      run("newLane", title("analog.newLane"), !lane || lane.traces.length < 2, () => host.dispatch(analogActions.newLane(trace.name))),
      ...drawn.flatMap((other, i) => (other === lane || other.logic ? [] : [run(`to-${other.id}`, fill(S.analog.toLane, { n: i + 1 }), false, () => host.dispatch(analogActions.toLane(trace.name, other.id)))])),
      run("onePerTrace", title("analog.onePerTrace"), false, () => host.dispatch(analogActions.onePerTrace())),
      run("removeLane", title("analog.removeLane"), !lane, () => host.dispatch(analogActions.removeLane(lane!.id))),
      run("logic", lane?.logic ? S.analog.cmd.asAnalog : title("analog.logic"), !lane, () => host.dispatch(analogActions.logic(trace.name, !lane!.logic))),
    ];
    if (lane && !lane.logic) {
      if (lane.abs || hasNegative(data, lane)) list.push(run("plotAbs", lane.abs ? S.analog.plotSigned : title("analog.plotAbs"), false, () => host.dispatch(analogActions.plotAbs(lane.id))));
      list.push(run("axisRange", title("analog.axisRange"), off.has(trace.name), () => host.analog?.openAxis(lane.id)));
    }
    return list;
  };

  const delta = state.cursors.a !== null && state.cursors.b !== null ? cursorDelta(state.cursors.a, state.cursors.b, state.edits.present.xScale, state.xUnit) : null;
  return (
    <div
      ref={root} id={id} className={popover ? "wave-legend wave-legend-popover" : "wave-legend"} role={popover ? "dialog" : "group"} aria-label={S.analog.legend}
      data-cursors={delta ? 2 : 1}
      onKeyDown={popover ? (event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose?.(); } } : undefined}
    >
      {popover ? <button type="button" className="wave-tool" onClick={onClose}>{S.analog.closeLegend}</button> : null}
      {data.traces.length > FILTER_AFTER ? (
        <input type="search" className="wave-legend-filter" aria-label={S.analog.filter} placeholder={S.analog.filter} value={filter} onChange={(event) => setFilter(event.target.value)} />
      ) : null}
      <ul className="wave-legend-list">
        {filtered.map((trace) => {
          const index = data.traces.indexOf(trace);
          const lane = laneOf(lanes, trace.name);
          const unit = lane && !lane.logic ? laneUnit(lane, data.model.stimulus) : trace.unit;
          return (
            <li key={trace.name} className="wave-legend-row" data-trace={trace.name} data-on={!off.has(trace.name)} data-selected={state.selected === trace.name || undefined}>
              <input type="checkbox" checked={!off.has(trace.name)} aria-label={fill(S.analog.show, { name: trace.name })} onChange={(event) => host.dispatch(analogActions.toggle(trace.name, event.target.checked))} />
              <svg className={`wave-swatch wave-swatch-${trace.color}`} width="28" height="8" aria-hidden="true" data-dash={trace.dash}>
                <line x1="0" y1="4" x2="28" y2="4" strokeDasharray={DASHES[trace.dash]!.join(" ")} />
              </svg>
              <button type="button" className="wave-legend-name" aria-pressed={state.selected === trace.name} title={trace.name} onClick={() => host.dispatch(analogActions.select(trace.name))}>{trace.name}</button>
              <span className="wave-legend-unit">{unit === "" ? S.analog.unitless : unit}</span>
              {trace.role === "derived" ? <span className="wave-computed-mark" role="img" aria-label={S.expr.computed} title={S.expr.computed}>{S.expr.mark}</span> : null}
              <span className="wave-legend-menu">
                <button
                  type="button" className="wave-tool" data-menu={index} aria-haspopup="menu" aria-expanded={menu === trace.name} aria-label={fill(S.analog.laneMenu, { name: trace.name })}
                  onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); setPlace({ x: box.left, y: box.bottom }); setMenu(menu === trace.name ? null : trace.name); }}
                >
                  {S.strip.moreMark}
                </button>
                {menu === trace.name ? (
                  <ContextMenu x={place.x} y={place.y} className="wave-tools-menu" onClose={closeMenu}>
                    <MenuList entries={entries(trace)} label={fill(S.analog.laneMenu, { name: trace.name })} onDismiss={() => { setMenu(null); root.current?.querySelector<HTMLElement>(`[data-menu="${index}"]`)?.focus(); }} />
                  </ContextMenu>
                ) : null}
              </span>
              {onProbe && trace.role !== "derived" ? <button type="button" className="wave-tool wave-legend-probe" aria-label={fill(S.analog.probe, { name: trace.name })} onClick={() => onProbe(trace.name)}>{S.analog.probeShort}</button> : null}
              <span className="wave-legend-values">{values(data, trace, host).map((text) => <span key={text.slice(0, 2)}>{text}</span>)}</span>
            </li>
          );
        })}
      </ul>
      {filtered.length === 0 ? <p className="wave-legend-empty">{S.analog.noMatch}</p> : null}
    </div>
  );
}
