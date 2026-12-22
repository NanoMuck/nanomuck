/**
 * The time cursor as a slider (ACC-03, docs/WAVEFORM_V2.md 3.3): the one focusable control of the wave pane. The canvas stays
 * a named image that cannot take focus, so a screen reader switches to focus mode here and the arrow keys keep their native
 * slider meaning. The keys themselves run through the command registry (Left and Right step to the previous and next change)
 * because the slider sits inside the viewer root, where `onKeyDown` of the document sees them. Values are in ticks, the text
 * is the formatted time (`120 ns`).
 */
import { S } from "./strings";

export interface CursorSliderProps {
  min: number;
  max: number;
  now: number;
  /** `120 ns`, or `No cursor`. */
  text: string;
}

export function CursorSlider({ min, max, now, text }: CursorSliderProps) {
  return (
    <div
      role="slider" tabIndex={0} className="wave-slider" aria-label={S.cursorSlider} aria-orientation="horizontal"
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={now} aria-valuetext={text} aria-keyshortcuts="ArrowLeft ArrowRight"
    />
  );
}
