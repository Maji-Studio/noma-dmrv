/**
 * Shared formatting utilities for display values.
 *
 * Every formatter here absorbs null itself and returns a shared missing-value
 * token, so no component ever needs `?? 0` or a hand-written placeholder.
 * Which token depends on what the formatter's input is, not on its unit:
 * a value an operator records returns "Not recorded" when null and a short
 * reason ("Unreadable date") when it cannot be parsed. A formatter for a value
 * the app derives (CO₂e, tonnes, file size) takes a number only, so the caller
 * leaves the figure out when there is none. The full rule lives with the
 * vocabulary in `@/lib/copy-utils`.
 */

import { format } from "date-fns/format";
import { isValid } from "date-fns/isValid";
import { parseISO } from "date-fns/parseISO";
import { countedRoundTripKm } from "@/lib/calculations/round-trip";
import { MASS_KG_STORAGE_DECIMALS } from "@/config/numeric-storage";
import { MASS_KG_FORMAT_OPTIONS } from "@/lib/mass-precision";
import { MISSING_VALUE, UNREADABLE_DATE, UNREADABLE_TIME } from "@/lib/copy-utils";
import { formatFacilityTime, formatUtcDate, parseLocalDateString, SHORT_MONTH_NAMES } from "@/lib/date-utils";

export const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_FORMAT = "MMM d, yyyy";
const TIME_FORMAT = "HH:mm";
const DATE_TIME_FORMAT = `MMM d, yyyy, ${TIME_FORMAT}`;
const FACILITY_DATE_TIME_WITH_OFFSET_FORMAT = "yyyy-MM-dd HH:mm xxx";
const SAME_YEAR_RANGE_START_FORMAT = "MMM d";
const SHORT_DAY_FORMAT = "MMM d";
const YEAR_FORMAT = "yyyy";
const UTC_ZONE = "UTC";
const KG_PER_TONNE = 1000;
export const CO2E_TONNES_MAX_FRACTION_DIGITS = 3;
/** A CO₂e preview shows kg to one decimal, so a short run does not read as zero. */
export const CO2E_PREVIEW_KG_FRACTION_DIGITS = 1;
const CO2E_PREVIEW_MIN_KG = 0.1;
const PERCENT_DEFAULT_FRACTION_DIGITS = 1;

type DateValue = string | Date | null | undefined;

function parseDateValue(value: DateValue): Date | null {
  if (!value) return null;

  try {
    const date =
      typeof value === "string" && DATE_ONLY_PATTERN.test(value)
        ? parseLocalDateString(value)
        : typeof value === "string"
          ? parseISO(value)
          : value;

    return isValid(date) ? date : null;
  } catch {
    return null;
  }
}

/**
 * Format a calendar date for user-facing display. Bare `YYYY-MM-DD` values are
 * parsed in local time so they cannot drift to the previous day west of UTC.
 * Returns "Not recorded" for null or undefined and "Unreadable date" for a
 * value it cannot parse.
 */
export function formatDate(value: DateValue): string {
  if (!value) return MISSING_VALUE.notRecorded;
  const date = parseDateValue(value);
  return date ? format(date, DATE_FORMAT) : UNREADABLE_DATE;
}

/**
 * Format an already-resolved `YYYY-MM-DD` day string for display ("Aug 1, 2026")
 * WITHOUT reparsing it into an instant — the parts are read directly, so a
 * facility-local day never drifts into the viewer's timezone. Use this for
 * server-computed day strings (e.g. `nextCountableSamplingDay`); use `formatDate`
 * for `Date`/timestamp values. Returns "Not recorded" for null or undefined and
 * "Unreadable date" for malformed input.
 */
export function formatDayString(day: string | null | undefined): string {
  if (!day) return MISSING_VALUE.notRecorded;
  if (!DATE_ONLY_PATTERN.test(day)) return UNREADABLE_DATE;
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  const monthName = SHORT_MONTH_NAMES[month - 1];
  if (!monthName) return UNREADABLE_DATE;
  return `${monthName} ${dayOfMonth}, ${year}`;
}

/** Business dates still persisted as UTC-midnight timestamps, such as order and intake dates. */
export function formatCalendarDate(value: DateValue): string {
  if (!value) return MISSING_VALUE.notRecorded;
  if (typeof value === "string" && DATE_ONLY_PATTERN.test(value)) return formatDayString(value);
  const date = typeof value === "string" ? parseISO(value) : value;
  return isValid(date) ? formatDayString(formatUtcDate(date)) : UNREADABLE_DATE;
}

/**
 * Format a date and time for user-facing display using a 24-hour clock.
 * Returns "Not recorded" for null or undefined and "Unreadable date" for a
 * value it cannot parse.
 */
export function formatDateTime(value: DateValue): string {
  if (!value) return MISSING_VALUE.notRecorded;
  const date = parseDateValue(value);
  return date ? format(date, DATE_TIME_FORMAT) : UNREADABLE_DATE;
}

/**
 * Format the time of day on a 24-hour clock ("14:30"), on the viewer's clock.
 * Returns "Not recorded" for null or undefined and "Unreadable time" for a
 * value it cannot parse.
 */
export function formatTime(value: DateValue): string {
  if (!value) return MISSING_VALUE.notRecorded;
  const date = parseDateValue(value);
  return date ? format(date, TIME_FORMAT) : UNREADABLE_TIME;
}

/** Time of day on the facility clock, using the app's 24-hour format. */
export function formatFacilityClockTime(value: DateValue, timeZone: string): string {
  if (!value) return MISSING_VALUE.notRecorded;
  const date = typeof value === "string" ? new Date(value) : value;
  return isValid(date) ? formatFacilityTime(date, timeZone, TIME_FORMAT) : UNREADABLE_TIME;
}

/**
 * Format an instant in house style ("Sep 15, 2026, 14:30") on a facility's
 * wall clock. Output stock event times always read on the facility clock.
 */
export function formatFacilityDateTime(value: Date | string | null | undefined, timeZone: string): string {
  if (!value) return MISSING_VALUE.notRecorded;
  const date = typeof value === "string" ? new Date(value) : value;
  return isValid(date) ? formatFacilityTime(date, timeZone, DATE_TIME_FORMAT) : UNREADABLE_DATE;
}

/**
 * Format an instant's calendar day ("Sep 15, 2026") on a facility's wall
 * clock, for a list column that shows a stock event's day without its time.
 */
export function formatFacilityDay(value: Date | string | null | undefined, timeZone: string): string {
  if (!value) return MISSING_VALUE.notRecorded;
  const date = typeof value === "string" ? new Date(value) : value;
  return isValid(date) ? formatFacilityTime(date, timeZone, DATE_FORMAT) : UNREADABLE_DATE;
}

/**
 * A compact day for one-line rows ("Nov 9"), with the year only when it is not
 * the current year ("Nov 9, 2025"), on the facility clock. A bare `YYYY-MM-DD`
 * or a business date stored as UTC midnight (`calendarDay`) reads in UTC, so
 * it never drifts a day. Returns "Not recorded" for null and "Unreadable date"
 * for a value it cannot parse.
 */
export function formatFacilityShortDay(
  value: Date | string | null | undefined,
  timeZone: string,
  options: { calendarDay?: boolean; now?: Date } = {},
): string {
  if (!value) return MISSING_VALUE.notRecorded;
  const bareDay = typeof value === "string" && DATE_ONLY_PATTERN.test(value);
  const date = typeof value === "string" ? new Date(bareDay ? `${value}T00:00:00Z` : value) : value;
  if (!isValid(date)) return UNREADABLE_DATE;
  const zone = options.calendarDay || bareDay ? UTC_ZONE : timeZone;
  const now = options.now ?? new Date();
  const sameYear = formatFacilityTime(date, zone, YEAR_FORMAT) === formatFacilityTime(now, zone, YEAR_FORMAT);
  return formatFacilityTime(date, zone, sameYear ? SHORT_DAY_FORMAT : DATE_FORMAT);
}

/** A compact day and time on the facility clock ("Nov 9, 13:37"), the year as in `formatFacilityShortDay`. */
export function formatFacilityShortDateTime(
  value: Date | string | null | undefined,
  timeZone: string,
  now?: Date,
): string {
  if (!value) return MISSING_VALUE.notRecorded;
  const date = typeof value === "string" ? new Date(value) : value;
  if (!isValid(date)) return UNREADABLE_DATE;
  return `${formatFacilityShortDay(date, timeZone, { now })}, ${formatFacilityClockTime(date, timeZone)}`;
}

/** Format an instant in a facility's timezone with its numeric UTC offset. */
export function formatFacilityDateTimeWithOffset(
  value: Date,
  timeZone: string,
): string {
  return formatFacilityTime(
    value,
    timeZone,
    FACILITY_DATE_TIME_WITH_OFFSET_FORMAT,
  );
}

/**
 * Format a user-facing date range. Ranges within one calendar year omit the
 * year from the start; cross-year ranges show both years in full.
 * Returns "Not recorded" when either boundary is null or undefined, and
 * "Unreadable date" when either cannot be parsed.
 */
export function formatDateRange(start: DateValue, end: DateValue): string {
  if (!start || !end) return MISSING_VALUE.notRecorded;
  const startDate = parseDateValue(start);
  const endDate = parseDateValue(end);
  if (!startDate || !endDate) return UNREADABLE_DATE;

  if (startDate.getFullYear() === endDate.getFullYear()) {
    return `${format(startDate, SAME_YEAR_RANGE_START_FORMAT)} to ${format(endDate, DATE_FORMAT)}`;
  }

  return `${format(startDate, DATE_FORMAT)} to ${format(endDate, DATE_FORMAT)}`;
}

/**
 * The default mass formatter: kg below a tonne, tonnes at or above it.
 *
 * `formatMass` and `formatMassKg` differ in **two** ways, not one — swapping
 * one for the other changes the number as well as the unit:
 *
 * | | unit | precision below 1 t |
 * | --- | --- | --- |
 * | `formatMass` | switches to `t` at 1,000 kg (1 decimal) | **whole kg** — `4.5` → `"5 kg"` |
 * | `formatMassKg` | always `kg` | **1 decimal** — `4.5` → `"4.5 kg"` |
 *
 * So reach for `formatMass` for a lone mass, where the tonne switch keeps big
 * numbers readable and sub-kg precision is noise. Reach for `formatMassKg` when
 * a set of related figures must stay comparable, or when the fractional part
 * carries meaning. Both formatters return `"Not recorded"` for null, undefined,
 * and `NaN` — a mass is something an operator records.
 */
export function formatMass(kg: number | null | undefined): string {
  if (kg == null || Number.isNaN(kg)) return MISSING_VALUE.notRecorded;
  if (kg >= KG_PER_TONNE) return `${(kg / KG_PER_TONNE).toFixed(1)} t`;
  return `${Math.round(kg).toLocaleString()} kg`;
}

/**
 * Format a mass in kg **without** the tonne switch — grouped kg, up to one
 * decimal. Use when the caller has already fixed the unit for a set of related
 * figures (a wet/dry split, a stock-take delta) and mixing "1.1 t" against
 * "900 kg" in the same readout would make them incomparable. Everywhere a lone
 * mass is shown, prefer `formatMass`.
 *
 * Pass `digits` when a saved-record view needs the storage precision
 * (`MASS_KG_STORAGE_DECIMALS`).
 * Note the precision difference as well as the unit one — see `formatMass`.
 */
export function formatMassKg(kg: number | null | undefined, opts?: { digits?: number }): string {
  if (kg == null || Number.isNaN(kg)) return MISSING_VALUE.notRecorded;
  return `${kg.toLocaleString(undefined, {
    ...MASS_KG_FORMAT_OPTIONS,
    maximumFractionDigits: opts?.digits ?? MASS_KG_FORMAT_OPTIONS.maximumFractionDigits,
  })} kg`;
}

/**
 * A moved mass at the first precision that keeps it visible: `formatMassKg`'s
 * default, then the decimals a mass is stored at (`MASS_KG_STORAGE_DECIMALS`),
 * so a positive movement never reads "0 kg" (the bin stock history's rule).
 */
export function formatVisibleMassKg(kg: number | null | undefined): string {
  if (kg == null || Number.isNaN(kg) || kg === 0) return formatMassKg(kg);
  const shown = formatMassKg(kg);
  return shown === formatMassKg(0) || shown === formatMassKg(-0) ? formatMassKg(kg, { digits: MASS_KG_STORAGE_DECIMALS }) : shown;
}

/** Whether a mass displays as zero at formatMassKg's default precision. */
export function massKgRoundsToZero(kg: number): boolean {
  return formatMassKg(kg) === formatMassKg(0);
}

/**
 * Format a 0–100 percentage for display — one decimal by default, trailing
 * ".0" trimmed, "Not recorded" for null. Lab analytics that need more resolution pass
 * `digits`; moisture always goes through `formatMoisturePercent`
 * (`@/lib/mass-moisture`), which pins the precision for that one quantity.
 */
export function formatPercent(
  value: number | null | undefined,
  opts?: { digits?: number }
): string {
  if (value == null || Number.isNaN(value)) return MISSING_VALUE.notRecorded;
  const digits = opts?.digits ?? PERCENT_DEFAULT_FRACTION_DIGITS;
  return `${Number(value.toFixed(digits)).toLocaleString(undefined, { maximumFractionDigits: digits })}%`;
}

/**
 * Format a CO₂e mass in kg with accounting-grade precision — tonnes (up to 3
 * decimals, trailing zeros trimmed) once the magnitude reaches 1 t, otherwise
 * whole kg. Unlike `formatMass` (1-decimal tonnes) this keeps small deltas
 * legible, so a 15 kg uncertainty haircut next to a 1.04 t sequestration both
 * read true. Takes a number only: CO₂e is derived rather than recorded, so a
 * caller with no figure leaves it out or says why (`docs/ux-writing.md`).
 * `signed` prepends +/− (zero stays unsigned). The unit suffix is dropped when
 * `unit` is the empty string.
 */
export function formatCo2e(
  kg: number,
  opts?: { signed?: boolean; unit?: string }
): string {
  const { signed = false, unit } = opts ?? {};
  const abs = Math.abs(kg);
  const inTonnes = abs >= KG_PER_TONNE;
  // Round first, then take the sign from the *displayed* magnitude: a value that
  // rounds to 0 (e.g. 0.4 kg) must read "0 kg CO₂e", never a misleading "+0".
  const roundedMagnitude = inTonnes
    ? Number((abs / KG_PER_TONNE).toFixed(CO2E_TONNES_MAX_FRACTION_DIGITS))
    : Math.round(abs);
  const magnitude = inTonnes
    ? roundedMagnitude.toLocaleString(undefined, {
        maximumFractionDigits: CO2E_TONNES_MAX_FRACTION_DIGITS,
      })
    : roundedMagnitude.toLocaleString();
  const suffix = unit ?? (inTonnes ? "t CO₂e" : "kg CO₂e");
  const sign = signed && roundedMagnitude !== 0 ? (kg > 0 ? "+" : "−") : "";
  return `${sign}${magnitude}${suffix ? ` ${suffix}` : ""}`;
}

/**
 * A CO₂e preview next to recorded hours: kg with one decimal (trailing zero
 * trimmed, "5.2 kg CO₂e"), "<0.1 kg CO₂e" for a positive value that would round
 * to zero, and `formatCo2e` (tonnes) from 1 t. Zero stays "0 kg CO₂e".
 */
export function formatCo2ePreview(kg: number): string {
  const rounded = Number(kg.toFixed(CO2E_PREVIEW_KG_FRACTION_DIGITS));
  // A value that only rounds up to 1,000 kg reads as the tonne it is shown as.
  // By magnitude: a negative net of -1,500 kg reads in tonnes too, with its sign kept.
  if (Math.abs(rounded) >= KG_PER_TONNE) return `${kg < 0 ? "-" : ""}${formatCo2e(Math.max(Math.abs(kg), KG_PER_TONNE))}`;
  if (kg > 0 && rounded < CO2E_PREVIEW_MIN_KG) return `<${CO2E_PREVIEW_MIN_KG.toLocaleString(undefined, { minimumFractionDigits: CO2E_PREVIEW_KG_FRACTION_DIGITS })} kg CO₂e`;
  return `${rounded.toLocaleString(undefined, { maximumFractionDigits: CO2E_PREVIEW_KG_FRACTION_DIGITS })} kg CO₂e`;
}

/**
 * Format a value already expressed in tonnes (NOT kg — use `formatMass` for kg).
 * Takes a number only: callers pass derived registry and roll-up figures, so a
 * caller with no figure leaves it out. Defaults to 2 decimals and a "t" unit;
 * pass `unit: "t CO₂e"` for stored-carbon displays.
 */
export function formatTonnes(
  value: number,
  opts?: { digits?: number; unit?: string }
): string {
  const { digits = 2, unit = "t" } = opts ?? {};
  return `${value.toFixed(digits)} ${unit}`;
}

/**
 * Round a distance in km to a single decimal, locale-grouped, with no unit.
 * Stored distances carry haversine noise (e.g. 61.52174); never surface those
 * raw. Use when the caller appends its own unit casing (e.g. the map's "KM").
 */
export function roundKmDisplay(km: number): string {
  return km.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

/**
 * Format a distance in km for display — one decimal, locale-grouped, "km".
 * Returns "Not recorded" for null/undefined: a leg distance is entered by an
 * operator or resolved from their addresses.
 */
export function formatDistanceKm(km: number | null | undefined): string {
  if (km == null) return MISSING_VALUE.notRecorded;
  return `${roundKmDisplay(km)} km`;
}

/**
 * A leg's one-way distance with the round trip it counts in emissions, e.g.
 * "240 km one way · 480 km round trip counted". Every leg counts its round
 * trip (`@/lib/calculations/round-trip`), so wherever a leg distance is shown
 * the counted figure sits beside what the operator entered.
 */
export function formatLegDistanceKm(oneWayKm: number | null | undefined): string {
  if (oneWayKm == null) return MISSING_VALUE.notRecorded;
  return `${formatDistanceKm(oneWayKm)} one way · ${formatRoundTripKm(oneWayKm)}`;
}

/**
 * The compact pair for chips and rails where the full sentence does not fit:
 * "240 km · 480 km counted". Pair it with `formatLegDistanceKm` as the
 * accessible name so screen readers still hear "one way" and "round trip".
 */
export function formatLegDistanceCompactKm(oneWayKm: number | null | undefined): string {
  if (oneWayKm == null) return MISSING_VALUE.notRecorded;
  return `${formatDistanceKm(oneWayKm)} · ${formatDistanceKm(countedRoundTripKm(oneWayKm))} counted`;
}

/** Just the counted part, "480 km round trip counted", for a one-way figure shown elsewhere. */
export function formatRoundTripKm(oneWayKm: number): string {
  return `${formatDistanceKm(countedRoundTripKm(oneWayKm))} round trip counted`;
}

/** Static cue for a one-way distance field: the counted round trip once a value exists. */
export function oneWayDistanceCue(
  oneWayKm: number | null | undefined,
  emptyCue: string,
): string {
  return oneWayKm != null && Number.isFinite(oneWayKm) && oneWayKm > 0
    ? formatRoundTripKm(oneWayKm)
    : emptyCue;
}

export const ONE_WAY_EACH_DELIVERY_CUE = "One way. Each delivery counts the round trip.";
export const ONE_WAY_CUE = "One way";

export const BYTES_PER_KB = 1024;
export const BYTES_PER_MB = 1024 * 1024;

/** Format a stored file size. Takes a number only; a caller without one leaves the size out. */
export function formatFileSize(bytes: number): string {
  if (bytes < BYTES_PER_KB) return `${bytes} B`;
  if (bytes < BYTES_PER_MB) return `${(bytes / BYTES_PER_KB).toFixed(1)} KB`;
  return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
}
