import { WaveDocument, type WaveDocumentProps } from "../wave";
import "../wave/wave.css";

// The old SVG viewer is gone (docs/WAVEFORM_V2.md 5.2): this component renders the wave document, and the three legacy
// functions that other code and tests import are re-exported from the compatibility layer.
export { changeTimes, parseVcd, valueAt } from "../wave/compat";

export function WaveformViewer(props: WaveDocumentProps) {
  return <WaveDocument {...props} />;
}
