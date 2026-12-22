import { AnalogIntegration, type AnalogIntegrationProps } from "../wave/integration/AnalogIntegration";
import { AnalogDocument } from "../wave/ui/analog";
import "../wave/wave.css";

// The old SVG plot is gone (docs/WAVEFORM_V2.md 5.2): this component renders the analog wave document, and the legacy parser
// that other code and tests import is re-exported from the compatibility layer.
export { parseAnalogCsv, type AnalogData } from "../wave/compat";

/** `source` is the text of a CSV; `src` a URL the viewer's engine reads (a run's output, of any size the engine takes). */
export function AnalogWaveformViewer(props: AnalogIntegrationProps) {
  // PER-01, EXP, INT-03: with a project or a handle the document comes with its saved view, exports and handle.
  if (props.project === undefined && !props.viewStore && !props.ref) return <AnalogDocument {...props} />;
  return <AnalogIntegration key={props.viewPath} {...props} />;
}
