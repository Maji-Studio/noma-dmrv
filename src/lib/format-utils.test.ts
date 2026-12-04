import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MISSING_VALUE } from "./copy-utils";
import { MASS_KG_STORAGE_DECIMALS } from "@/config/numeric-storage";
import { roundDisplayedMassKg } from "./mass-precision";
import {
  formatCo2e,
  formatCo2ePreview,
  formatCalendarDate,
  formatDayString,
  formatDistanceKm,
  formatLegDistanceCompactKm,
  formatLegDistanceKm,
  formatRoundTripKm,
  formatFacilityDateTime,
  formatFacilityDateTimeWithOffset,
  formatFileSize,
  formatMass,
  formatMassKg,
  formatPercent,
  formatTonnes,
  massKgRoundsToZero,
  formatVisibleMassKg,
} from "./format-utils";

describe("missing-value routing", () => {
  // The rule: a formatter that receives a value an operator records returns
  // "Not recorded" for null; one for a value the app derives takes a number
  // only, so its caller leaves the figure out. See the vocabulary in ./copy-utils.
  it.each([
    ["formatMass", formatMass],
    ["formatMassKg", formatMassKg],
    ["formatPercent", formatPercent],
    ["formatDistanceKm", formatDistanceKm],
  ])("%s reports a recorded quantity as not recorded", (_name, format) => {
    expect(format(null)).toBe(MISSING_VALUE.notRecorded);
    expect(format(undefined)).toBe(MISSING_VALUE.notRecorded);
  });

  it.each([
    ["formatCo2e", formatCo2e],
    ["formatTonnes", formatTonnes],
    ["formatFileSize", formatFileSize],
  ])("%s formats a derived quantity and never a placeholder", (_name, format) => {
    expect(format(0)).not.toMatch(/Not /);
  });

  it("still formats a measured zero rather than a placeholder", () => {
    expect(formatMass(0)).toBe("0 kg");
    expect(formatDistanceKm(0)).toBe("0 km");
    expect(formatPercent(0)).toBe("0%");
  });
});

describe("formatLegDistanceKm", () => {
  it("shows the one-way distance with the round trip it counts", () => {
    expect(formatLegDistanceKm(240)).toBe("240 km one way · 480 km round trip counted");
    expect(formatRoundTripKm(18)).toBe("36 km round trip counted");
  });

  it("reads Not recorded when no distance is set", () => {
    expect(formatLegDistanceKm(null)).toBe(MISSING_VALUE.notRecorded);
  });
});

describe("formatLegDistanceCompactKm", () => {
  it("pairs the one-way distance with the counted round trip for chips", () => {
    expect(formatLegDistanceCompactKm(240)).toBe("240 km · 480 km counted");
    expect(formatLegDistanceCompactKm(undefined)).toBe(MISSING_VALUE.notRecorded);
  });
});

describe("formatFacilityDateTimeWithOffset", () => {
  it("formats facility-local time with its numeric UTC offset", () => {
    expect(
      formatFacilityDateTimeWithOffset(
        new Date("2026-07-31T12:34:00.000Z"),
        "Europe/Zurich",
      ),
    ).toBe("2026-07-31 14:34 +02:00");

    expect(
      formatFacilityDateTimeWithOffset(
        new Date("2026-07-31T12:34:00.000Z"),
        "UTC",
      ),
    ).toBe("2026-07-31 12:34 +00:00");
  });
});

describe("facility clock under the viewer's daylight-saving change", () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    process.env.TZ = originalTz;
  });

  // 02:30 on 2026-03-08 in Dar es Salaam (UTC+3, no DST) is 23:30Z the day
  // before. New York skips 02:00 to 03:00 that morning, so date-fns-tz, which
  // builds a Date from the facility wall clock in the viewer's zone, read it
  // as 03:30. Two viewer zones and both sides of the fold pin the facility
  // reading independent of the process clock.
  const DAR = "Africa/Dar_es_Salaam";
  const SPRING_GAP_INSTANT = "2026-03-07T23:30:00.000Z";
  const AUTUMN_FOLD_INSTANT = "2026-10-31T22:30:00.000Z";

  it.each(["America/New_York", "UTC", "Europe/Zurich"])(
    "reads the facility wall clock when the viewer is on %s",
    viewerZone => {
      process.env.TZ = viewerZone;
      expect(formatFacilityDateTime(SPRING_GAP_INSTANT, DAR)).toBe("Mar 8, 2026, 02:30");
      expect(formatFacilityDateTimeWithOffset(new Date(SPRING_GAP_INSTANT), DAR)).toBe("2026-03-08 02:30 +03:00");
      expect(formatFacilityDateTime(AUTUMN_FOLD_INSTANT, DAR)).toBe("Nov 1, 2026, 01:30");
    },
  );

  it("renders the facility offset on each side of the facility's own change", () => {
    process.env.TZ = "Africa/Dar_es_Salaam";
    expect(formatFacilityDateTimeWithOffset(new Date("2026-03-08T06:59:00.000Z"), "America/New_York")).toBe("2026-03-08 01:59 -05:00");
    expect(formatFacilityDateTimeWithOffset(new Date("2026-03-08T07:00:00.000Z"), "America/New_York")).toBe("2026-03-08 03:00 -04:00");
  });

  it("keeps the missing-value tokens", () => {
    expect(formatFacilityDateTime(null, DAR)).toBe(MISSING_VALUE.notRecorded);
    expect(formatFacilityDateTime("not a time", DAR)).toBe("Unreadable date");
  });
});

describe("formatDayString", () => {
  it("formats a YYYY-MM-DD day without reparsing into an instant", () => {
    expect(formatDayString("2026-08-01")).toBe("Aug 1, 2026");
    expect(formatDayString("2026-12-25")).toBe("Dec 25, 2026");
  });

  it("returns the fallback for null, undefined, or malformed input", () => {
    expect(formatDayString(null)).toBe("Not recorded");
    expect(formatDayString(undefined)).toBe("Not recorded");
    expect(formatDayString("")).toBe("Not recorded");
    expect(formatDayString("2026-08-01T12:00:00Z")).toBe("Unreadable date");
    expect(formatDayString("2026-13-01")).toBe("Unreadable date");
  });
});

describe("formatCalendarDate", () => {
  const originalTz = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = "America/Los_Angeles";
  });
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it.each(["2026-07-06", "2026-07-06T00:00:00.000Z", new Date("2026-07-06T00:00:00.000Z")])(
    "renders a persisted business date on its UTC calendar: %s",
    value => expect(formatCalendarDate(value)).toBe("Jul 6, 2026"),
  );

  it("preserves missing and invalid date feedback", () => {
    expect(formatCalendarDate(null)).toBe(MISSING_VALUE.notRecorded);
    expect(formatCalendarDate(undefined)).toBe(MISSING_VALUE.notRecorded);
    expect(formatCalendarDate("invalid")).toBe("Unreadable date");
  });
});

describe("formatMass", () => {
  it("rounds kilograms and converts larger masses to tonnes", () => {
    expect(formatMass(999.6)).toBe("1,000 kg");
    expect(formatMass(1_250)).toBe("1.3 t");
  });

  it("returns the fallback for null, undefined, and NaN", () => {
    expect(formatMass(null)).toBe("Not recorded");
    expect(formatMass(undefined)).toBe("Not recorded");
    expect(formatMass(Number.NaN)).toBe("Not recorded");
  });
});

describe("formatCo2e", () => {
  it("keeps kilograms whole below a tonne and gives tonnes three decimals", () => {
    expect(formatCo2e(15.4)).toBe("15 kg CO₂e");
    expect(formatCo2e(3_704)).toBe("3.704 t CO₂e");
  });

  it("signs from the displayed magnitude so a rounded zero stays unsigned", () => {
    expect(formatCo2e(1_040, { signed: true })).toBe("+1.04 t CO₂e");
    expect(formatCo2e(-15.4, { signed: true })).toBe("−15 kg CO₂e");
    expect(formatCo2e(0.4, { signed: true })).toBe("0 kg CO₂e");
  });
});

describe("formatCo2ePreview", () => {
  it("shows kilograms to one decimal and trims a trailing zero", () => {
    expect(formatCo2ePreview(5.158)).toBe("5.2 kg CO₂e");
    expect(formatCo2ePreview(0.41264)).toBe("0.4 kg CO₂e");
    expect(formatCo2ePreview(5)).toBe("5 kg CO₂e");
    expect(formatCo2ePreview(0)).toBe("0 kg CO₂e");
  });

  it("never turns a positive value into zero", () => {
    expect(formatCo2ePreview(0.04)).toBe("<0.1 kg CO₂e");
    expect(formatCo2ePreview(0.05)).toBe("0.1 kg CO₂e");
  });

  it("falls back to tonnes from one tonne, including a value that rounds up to it", () => {
    expect(formatCo2ePreview(2_063.2)).toBe("2.063 t CO₂e");
    expect(formatCo2ePreview(999.96)).toBe("1 t CO₂e");
  });

  it("reads a negative figure by magnitude and keeps its sign", () => {
    expect(formatCo2ePreview(-999.96)).toBe("-1 t CO₂e");
    expect(formatCo2ePreview(-1_500)).toBe("-1.5 t CO₂e");
    expect(formatCo2ePreview(-999.4)).toBe("-999.4 kg CO₂e");
  });
});

describe("formatPercent", () => {
  it("preserves requested lab precision", () => {
    expect(formatPercent(1.96, { digits: 2 })).toBe("1.96%");
  });
});

describe("formatMassKg explicit storage precision", () => {
  it.each([0, 0.04, 0.05, 1.05, 1.15, 125.125, 1_234.55, -0.04, -0.05, -1.15])(
    "agrees with displayed mass-balance rounding for %s kg",
    (kg) => {
      expect(formatMassKg(roundDisplayedMassKg(kg))).toBe(formatMassKg(kg));
    },
  );

  it("retains gram precision without changing the default display", () => {
    expect(formatMassKg(125.125, { digits: MASS_KG_STORAGE_DECIMALS })).toBe("125.125 kg");
    expect(formatMassKg(125.125)).toBe("125.1 kg");
    expect(formatMassKg(0.001, { digits: MASS_KG_STORAGE_DECIMALS })).toBe("0.001 kg");
  });
});

describe("massKgRoundsToZero", () => {
  it.each([
    [0, true],
    [0.03, true],
    [0.05, false],
    [0.06, false],
    [7.5, false],
  ])("matches the default mass display for %s kg", (kg, roundsToZero) => {
    expect(massKgRoundsToZero(kg)).toBe(roundsToZero);
    expect(formatMassKg(kg) === formatMassKg(0)).toBe(roundsToZero);
  });
});

describe("formatVisibleMassKg", () => {
  it("keeps the usual precision and never shows a positive movement as zero", () => {
    expect(formatVisibleMassKg(28.84)).toBe("28.8 kg");
    expect(formatVisibleMassKg(3_000)).toBe("3,000 kg");
    expect(formatVisibleMassKg(0.04)).toBe("0.04 kg");
    expect(formatVisibleMassKg(0)).toBe("0 kg");
    expect(formatVisibleMassKg(null)).toBe("Not recorded");
  });
});
