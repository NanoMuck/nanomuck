/**
 * The one date form of the app (design v2, "one date form"): "20 Nov 12:00" in the viewer's time zone, and the exact
 * instant in UTC for the tooltip ("20 Nov 2026, 12:00:00 UTC"). Every panel that says when something happened uses these
 * two functions or the `When` component, so the pipeline card, Results, Problems and Diagnostics all read alike.
 * The month names are fixed English words on purpose: the form must not change with the browser's locale.
 */
export type Moment = string | number | Date | null | undefined;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (value: number) => String(value).padStart(2, "0");

/** The instant as a Date, or null when the stamp is missing or unreadable. */
export function toMoment(value: Moment): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Today in the viewer's time zone, written like the last day of a round: "2026-12-22". */
export const today = (): string => new Date().toLocaleDateString("sv-SE");
/** The last day of a round in words. That day itself still counts. "passed" is never said here: beside a chip it reads like a check. */
export const roundClosed = (lastDay: string | null | undefined, now = today()): boolean => Boolean(lastDay && now > lastDay);
export const roundDate = (lastDay: string, now = today()): string => `${roundClosed(lastDay, now) ? "closed on" : "hand in by"} ${lastDay}`;

/** "20 Nov 12:00" in the viewer's time zone; empty when the stamp is missing or unreadable. */
export function formatWhen(value: Moment): string {
  const date = toMoment(value);
  return date ? `${date.getDate()} ${MONTHS[date.getMonth()]} ${two(date.getHours())}:${two(date.getMinutes())}` : "";
}

/** "20 Nov 2026, 12:00:00 UTC": the tooltip of a date, so the local form never hides which instant it means. */
export function whenTitle(value: Moment): string | undefined {
  const date = toMoment(value);
  if (!date) return undefined;
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} UTC`;
}
