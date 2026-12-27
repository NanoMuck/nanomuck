/**
 * The clock period of a digital chip in each process: what a new project starts with (the period of the examples for it) and from where
 * on a wish is so fast that only very short logic reaches it. The second number is a rule of thumb, so it only makes a note and never
 * stops anybody: what a design can do is said by its timing. `whole`: the flow of this process has no timing check before the layout.
 */
const PERIODS: Readonly<Record<string, { ns: number; fast: number; whole?: boolean }>> = {
  sky130A: { ns: 10, fast: 4 }, gf180mcuD: { ns: 25, fast: 10 }, "ihp-sg13g2": { ns: 20, fast: 4 }, "ihp-sg13cmos5l": { ns: 20, fast: 4 }, asap7: { ns: 0.5, fast: 0.2, whole: true },
};
const OTHERWISE = PERIODS.sky130A!.ns;

export const usualPeriod = (kit: string | null | undefined): number => PERIODS[kit ?? ""]?.ns ?? OTHERWISE;

/** "100 MHz" for 10 ns; empty for no number. `down`: the clock that a chip has to keep, never said too fast. The service says it alike, mostly with one digit more (timing_check.speed). */
export function clockWords(ns: number | null | undefined, round?: "down"): string {
  if (typeof ns !== "number" || !(ns > 0) || !Number.isFinite(ns)) return "";
  if (ns < 0.1) return "far too fast for any chip here";
  const rate = 1000 / ns, step = 10 ** (Math.floor(Math.log10(rate)) - 2);
  // The unit is chosen after the rounding: 999.96 MHz is 1 GHz.
  const mhz = round === "down" ? Math.floor(Number((rate / step).toFixed(6))) * step : Number(rate.toPrecision(rate >= 1000 ? 4 : 3));
  const [value, unit] = mhz >= 1000 ? [mhz / 1000, "GHz"] : mhz < 0.01 ? [mhz * 1000, "kHz"] : [mhz, "MHz"];
  return `${Number(value.toPrecision(4))} ${unit}`;
}

/** The note at the field when a period is far below what the process is used with. A kit of the person's own is not known here. */
export function clockNote(kit: string | null | undefined, ns: number | null | undefined): string | null {
  const known = PERIODS[kit ?? ""];
  if (!known || typeof ns !== "number" || !(ns > 0) || ns >= known.fast) return null;
  return `${ns < 0.1 ? "This clock" : clockWords(ns)} is very fast for ${kit}. A usual clock there is ${clockWords(known.ns)} (${known.ns} ns), so the build will probably not reach this one.${known.whole ? "" : " Check the timing before layout: it needs much less time than a build."}`;
}

/** How much a slack is, as a person writes it: "2.9 ns", "0.004 ns", and never "0 ns" for something that is missed. */
export const slackSize = (slack: number): string => { const much = Math.abs(slack); return `${Number(much >= 0.1 ? much.toFixed(1) : much.toPrecision(2))} ns`; };

type Chip = { pdk?: unknown; clock?: unknown };
const periodOf = (chip: Chip | undefined) => (chip?.clock as { periodNs?: unknown } | undefined)?.periodNs;
const kitOf = (chip: Chip | undefined) => (typeof chip?.pdk === "string" ? chip.pdk : "");
/** A part for the chip that was just added, with the period of its process. The project file allows 1 ns, and no chip there keeps that. */
export const withUsualClock = <T extends Chip>(chip: T): T => ({ ...chip, clock: { ...(chip.clock as object), periodNs: usualPeriod(kitOf(chip)) } });
/**
 * The process was changed and the period is still the usual one of the process before: it becomes the usual one of the new process.
 * `typed` remembers that a person changed the period. The number alone does not say it: 25 ns can be a wish and the usual one of GF180.
 */
export function followClock<T extends Chip>(before: Chip | undefined, after: T, typed = { current: false }): T {
  if (before && periodOf(before) !== periodOf(after)) typed.current = true;
  if (!before || typed.current || kitOf(before) === kitOf(after)) return after;
  return periodOf(after) === usualPeriod(kitOf(before)) ? withUsualClock(after) : after;
}
