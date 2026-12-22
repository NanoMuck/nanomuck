import { formatWhen, toMoment, whenTitle, type Moment } from "../ide/dates";

/** A date in the one date form ("20 Nov 12:00"), with the exact UTC instant as its tooltip. Renders nothing for a missing stamp. */
export function When({ value }: { value: Moment }) {
  const date = toMoment(value);
  if (!date) return null;
  return <time dateTime={date.toISOString()} title={whenTitle(date)}>{formatWhen(date)}</time>;
}
