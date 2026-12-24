import { NumberInput } from "../ui";
import { type OnFormProblem, useFieldProblems, useSaid } from "./CurveLimits";

const EMPTY_SIZE = "Write the width and the height, or untick the size: the build then chooses it.";
/** The size of the chip as width and height. The project file has the left, bottom, right and top edge; the lower left corner stays where it is. */
export function DieSize({ value, change, onProblem }: { value: unknown; change: (value: number[]) => void; onProblem: OnFormProblem }) {
  const numbers = useFieldProblems();
  const box = Array.isArray(value) && value.length === 4 && value.every(edge => typeof edge === "number") ? value as number[] : null;
  const [left, bottom, right, top] = box ?? [0, 0, 0, 0], short = (size: number) => Number(size.toFixed(4)), none = box && right === left && top === bottom && !numbers.typed;
  useSaid(!box ? "These are not four numbers. Correct them under Edit as text." : none ? EMPTY_SIZE : numbers.reason ?? (right <= left || top <= bottom ? "Width and height must be larger than 0." : null), numbers.typed, onProblem);
  if (!box) return null;
  return <div className="die-size">
    <label>Width (µm)<NumberInput label="Width of the chip in µm" above={0} value={short(right - left) || null} onValue={width => change([left, bottom, short(left + width), top])} {...numbers.guard} /></label>
    <label>Height (µm)<NumberInput label="Height of the chip in µm" above={0} value={short(top - bottom) || null} onValue={height => change([left, bottom, right, short(bottom + height)])} {...numbers.guard} /></label>
    {none && <small>{EMPTY_SIZE}</small>}
    {(left !== 0 || bottom !== 0) && <small>The lower left corner stays at {left}, {bottom} µm.</small>}
  </div>;
}
