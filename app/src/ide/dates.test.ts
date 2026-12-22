import { describe, expect, it } from "vitest";
import { formatWhen, toMoment, whenTitle, roundClosed, roundDate } from "./dates";

describe("the one date form", () => {
  it("writes day, month and time in the viewer's time zone", () => {
    expect(formatWhen(new Date(2026, 10, 20, 12, 5))).toBe("20 Nov 12:05");
    expect(formatWhen(new Date(2026, 0, 3, 3, 4, 59))).toBe("3 Jan 03:04");
    expect(formatWhen(new Date(2026, 11, 31, 23, 59))).toBe("31 Dec 23:59");
  });

  it("reads ISO strings and epoch milliseconds like dates", () => {
    const instant = new Date(2026, 9, 12, 3, 14);
    expect(formatWhen(instant.toISOString())).toBe("12 Oct 03:14");
    expect(formatWhen(instant.getTime())).toBe("12 Oct 03:14");
  });

  it("is empty, never a locale default, for a missing or unreadable stamp", () => {
    for (const value of [null, undefined, "", "not a date", Number.NaN, new Date("x")]) {
      expect(formatWhen(value)).toBe("");
      expect(whenTitle(value)).toBeUndefined();
      expect(toMoment(value)).toBeNull();
    }
  });

  it("keeps one shape whatever the locale: no year, no seconds, no AM or PM", () => {
    expect(formatWhen("2026-11-20T12:00:00Z")).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{2}:\d{2}$/);
  });

  it("gives the exact instant in UTC for the tooltip", () => {
    expect(whenTitle("2026-11-20T12:00:00Z")).toBe("20 Nov 2026, 12:00:00 UTC");
    expect(whenTitle("2026-01-03T03:04:05+00:00")).toBe("3 Jan 2026, 03:04:05 UTC");
    expect(whenTitle("2026-11-20T13:00:00+01:00")).toBe("20 Nov 2026, 12:00:00 UTC");
  });
});

it("keeps a round open on its last day, and says closed after it, never passed", () => {
  expect(roundDate("2026-12-16", "2026-12-15")).toBe("hand in by 2026-12-16");
  expect(roundDate("2026-12-16", "2026-12-16")).toBe("hand in by 2026-12-16");
  expect(roundDate("2026-12-16", "2026-12-17")).toBe("closed on 2026-12-16");
  expect(roundClosed(null)).toBe(false);
  expect(roundClosed("2000-01-01")).toBe(true);
});
