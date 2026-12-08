/**
 * Shared Zod helpers for schema validation
 */

import { z } from "zod";
import { MASS_KG_STORAGE_INCREMENT } from "@/config/numeric-storage";
import { numberBoundsOf, publishedJsonSchemas } from "./published-json-schema";

/**
 * Zod literal that matches "" and transforms it to null.
 * Use with .or() on optional/nullable UUID fields to handle
 * EntitySelect clearing (which sends "" instead of null).
 *
 * Example: z.string().uuid().nullable().or(emptyToNull)
 */
export const emptyToNull = z.literal("").transform((): null => null);

/**
 * A UUID in canonical lowercase. Either case validates, as the published
 * `uuid` format allows, and PostgreSQL matches either, but rows come back
 * lowercase, so an id compared as a string after a read, or hashed into an
 * idempotency fingerprint, must arrive lowercase too. The overwrite leaves
 * the published JSON Schema unchanged. Existing chains with their own
 * messages (`z.string().min(1, ...).uuid(...)`) end in `.toLowerCase()`
 * instead: piping them into this schema would drop `format: uuid` from the
 * published contract. New schemas use this helper.
 */
export function uuidSchema(message?: string) {
  return z.uuid(message).toLowerCase();
}

/** 24-hour wall-clock time, HH:MM, with zero-padded hours and minutes. */
export const LOCAL_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Accept the form's string or a native Date for server re-validation.
 * RHF's Zod resolver shows the first branch's first issue for invalid_union.
 * Put strings first and repeat that issue on the union so forms and server
 * actions show the same guidance. Every branch uses our copy for wrong types.
 */
export function dateOrStringSchema<Out>(
  message: string,
  fromString: (text: z.ZodString) => z.ZodType<Out, string>,
  fromDate: (date: z.ZodDate) => z.ZodDate = (date) => date,
) {
  return z.union([
    fromString(z.string({ error: message })),
    fromDate(z.date({ error: message })),
  ], {
    error: (issue) => issue.code === "invalid_union"
      ? issue.errors[0]?.[0]?.message ?? message
      : message,
  });
}

// ============================================
// GPS Coordinate Schemas
// ============================================

/**
 * GPS latitude validation (-90 to 90)
 */
export const latitudeSchema = z
  .number()
  .min(-90, "Latitude must be between -90 and 90")
  .max(90, "Latitude must be between -90 and 90")
  .optional()
  .nullable();

/**
 * GPS longitude validation (-180 to 180)
 */
export const longitudeSchema = z
  .number()
  .min(-180, "Longitude must be between -180 and 180")
  .max(180, "Longitude must be between -180 and 180")
  .optional()
  .nullable();

export const requiredLatitudeSchema = z
  .number({ error: (iss) => iss.input === undefined ? "Latitude is required" : "Expected number" })
  .min(-90, "Latitude must be between -90 and 90")
  .max(90, "Latitude must be between -90 and 90");

export const requiredLongitudeSchema = z
  .number({ error: (iss) => iss.input === undefined ? "Longitude is required" : "Expected number" })
  .min(-180, "Longitude must be between -180 and 180")
  .max(180, "Longitude must be between -180 and 180");

/**
 * Combined GPS coordinates schema
 */
export const gpsCoordinatesSchema = z.object({
  latitude: latitudeSchema,
  longitude: longitudeSchema,
});

export type GpsCoordinates = z.infer<typeof gpsCoordinatesSchema>;

/**
 * Both-or-neither GPS validation that points the error at the coordinate the
 * operator still needs to enter — not the one they already filled, which the
 * old single-message refine did. Use via `.superRefine(gpsPairSuperRefine)` on
 * any schema carrying `gpsLatitude` / `gpsLongitude`.
 */
export function gpsPairSuperRefine(
  data: { gpsLatitude?: number | null; gpsLongitude?: number | null },
  ctx: z.RefinementCtx,
): void {
  const hasLat = data.gpsLatitude != null;
  const hasLng = data.gpsLongitude != null;
  if (hasLat && !hasLng) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["gpsLongitude"],
      message: "Longitude is required when a latitude is entered.",
    });
  } else if (hasLng && !hasLat) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["gpsLatitude"],
      message: "Latitude is required when a longitude is entered.",
    });
  }
}

// ============================================
// Zod Preprocessors for Form String → Number Coercion
// ============================================

/** Preprocess form string values to number | undefined. Empty/null/whitespace strings become undefined (pair with Zod 4's unified `error` parameter for custom required messages). */
export const toNumberOrUndefined = (v: unknown): unknown => {
  if (v === null || v === undefined) return undefined;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed === "") return undefined;
    return Number(trimmed);
  }
  return v;
};

/** Preprocess form string values to number | null. Empty/whitespace strings become null. */
export const toNumberOrNull = (v: unknown): unknown => {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed === "") return null;
    return Number(trimmed);
  }
  return v;
};

/** Optional numeric field: preprocess form string → number | null, then validate as finite number. */
export const optionalNumber = z.preprocess(
  toNumberOrNull,
  z.number().finite().nullable().optional()
);

/** Optional non-negative numeric field: preprocess form string → number | null, then validate >= 0. */
export const optionalPositiveNumber = z.preprocess(
  toNumberOrNull,
  z.number().finite().min(0, "Must be a non-negative number").nullable().optional()
);

/**
 * Required numeric field: preprocess form strings to number | undefined, then
 * surface a friendly required/invalid message instead of Zod's raw type error.
 */
export function requiredNumber(
  requiredMessage = "Required",
  invalidMessage = "Enter a valid number.",
) {
  return z.preprocess(
    toNumberOrUndefined,
    z
      .number({
        error: (iss) =>
          iss.input === undefined ? requiredMessage : invalidMessage,
      })
      .finite(invalidMessage),
  );
}

/**
 * Pipe a form preprocess into the canonical number it must satisfy, and
 * advertise that number's bounds. JSON Schema generation reads only a pipe's
 * input side, which for a form preprocess is a bare number, so without the
 * metadata a published contract would lose the minimum, maximum and step
 * (`requiredPositiveMassKgSchema` generated only `{"type":"number"}`). The
 * bounds are read from `canonical` itself, so each rule value stays defined
 * once. Runtime parsing is unchanged.
 */
export function pipeToCanonicalNumber<
  In extends z.ZodType,
  Out extends z.ZodType<unknown, z.output<In>>,
>(input: In, canonical: Out) {
  return input.pipe(canonical).meta(numberBoundsOf(canonical));
}

// ============================================
// Clearable (patch) numeric fields
// ============================================

/**
 * Preprocess a **patch** field to number | null | undefined.
 *
 * This is `toNumberOrNull`'s partial-update sibling and the only preprocessor
 * that keeps the three states of the partial-update contract apart:
 * `undefined` = omitted (leave the stored value alone), `null`/`""` = explicit
 * clear, `0` = zero. `toNumberOrNull` folds omitted into cleared, which is
 * right for a create or a whole-form submit — every field is present there —
 * and wrong for an update schema, where an omitted key must not overwrite a
 * column. Use this family on `update*Schema` fields whose server-side writer
 * distinguishes "not supplied" from "cleared".
 */
export const toClearableNumber = (v: unknown): unknown => {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed === "") return null;
    return Number(trimmed);
  }
  return v;
};

/** Clearable numeric patch field: omitted stays omitted, empty clears. */
export const clearableNumber = z.preprocess(
  toClearableNumber,
  z.number().finite().nullable().optional(),
);

/** Clearable non-negative numeric patch field: omitted stays omitted, empty clears. */
export const clearablePositiveNumber = z.preprocess(
  toClearableNumber,
  z.number().finite().min(0, "Must be a non-negative number").nullable().optional(),
);

/** Optional percent field: preprocess form string → number | null, then validate 0–100 range. */
export const optionalPercent = z.preprocess(
  toNumberOrNull,
  z
    .number()
    .min(0, "Enter a value from 0 to 100")
    .max(100, "Enter a value from 0 to 100")
    .nullable()
    .optional()
);

// ============================================
// Exact Numeric Storage Precision
// ============================================

/** HTML/Zod increment for values stored through the `numeric(14,3)` family. */
export const MASS_KG_INPUT_STEP = MASS_KG_STORAGE_INCREMENT;
/** HTML/Zod increment for values stored through the `numeric(14,6)` tonnes family. */
export const MASS_TONNES_INPUT_STEP = 0.000001;
/** HTML/Zod increment for values stored through the `numeric(9,6)` family. */
export const STORED_PERCENT_DECIMALS = 6;
export const STORED_PERCENT_INPUT_STEP = 10 ** -STORED_PERCENT_DECIMALS;

export const MASS_KG_PRECISION_MESSAGE = "Use at most 3 decimal places";
export const STORED_PERCENT_PRECISION_MESSAGE =
  "Use at most 6 decimal places";

/** Percent value whose fractional precision round-trips through `numeric(9,6)`. */
export function storedPercentSchema() {
  return z
    .number()
    .multipleOf(STORED_PERCENT_INPUT_STEP, STORED_PERCENT_PRECISION_MESSAGE);
}

/** Stored moisture must leave a non-zero dry fraction. */
export function storedMoistureSchema() {
  return storedPercentSchema().finite().min(0, "Enter 0% or more.").lt(100, "Enter less than 100%.");
}

export const optionalStoredMoisture = pipeToCanonicalNumber(
  z.preprocess(toNumberOrNull, storedMoistureSchema().nullable().optional()),
  storedMoistureSchema().nullable().optional(),
);

/** Optional 0–100 percent input backed by the exact `numeric(9,6)` family. */
export const optionalStoredPercent = pipeToCanonicalNumber(
  optionalPercent,
  storedPercentSchema().nullable().optional(),
);

// ============================================
// Mass Input Caps
// ============================================

/**
 * Ceiling for any single mass form input, in kg. Far below the `massKg`
 * family's numeric(14,3) DB ceiling (~1e11 kg) so a fat-fingered entry fails
 * Zod validation with a friendly message instead of reaching Postgres as a
 * raw `numeric field overflow` (#342 review follow-up). 100,000,000 kg
 * (100 kt) is generous for any single bin, lot, delivery, or truckload.
 */
export const MASS_INPUT_MAX_KG = 100_000_000;
/** The same ceiling for tonne-denominated inputs (100,000 t). */
export const MASS_INPUT_MAX_TONNES = MASS_INPUT_MAX_KG / 1000;

export const MASS_MAX_KG_MESSAGE = `Must be ${MASS_INPUT_MAX_KG.toLocaleString("en-US")} kg or less`;
export const MASS_MAX_TONNES_MESSAGE = `Must be ${MASS_INPUT_MAX_TONNES.toLocaleString("en-US")} tonnes or less`;

/**
 * Smallest mass either exact-numeric family can persist. `massKg`
 * (`numeric(14,3)`) and `tonnes` (`numeric(14,6)`) both resolve to one gram,
 * so a smaller positive entry rounds to a stored zero. Use an explicit
 * minimum when inputs must not round down to zero: the `multipleOf` check can
 * accept subnormal numbers. Tonne inputs use the tonne bound instead.
 */
export const MASS_MIN_KG_MESSAGE = `Must be at least ${MASS_KG_INPUT_STEP} kg`;
export const MASS_MIN_TONNES_MESSAGE = `Must be at least ${MASS_TONNES_INPUT_STEP} tonnes`;

function massKgRangeSchema(minMessage = "Must be 0 or greater") {
  return z
    .number()
    .min(0, minMessage)
    .max(MASS_INPUT_MAX_KG, MASS_MAX_KG_MESSAGE);
}

export function massKgSchema(minMessage = "Must be 0 or greater") {
  return massKgRangeSchema(minMessage)
    .multipleOf(MASS_KG_INPUT_STEP, MASS_KG_PRECISION_MESSAGE);
}

export function positiveMassKgSchema(message = "Must be greater than 0") {
  return z
    .number()
    .positive(message)
    .max(MASS_INPUT_MAX_KG, MASS_MAX_KG_MESSAGE)
    .multipleOf(MASS_KG_INPUT_STEP, MASS_KG_PRECISION_MESSAGE);
}

export function requiredMassKgSchema(message = "Must be 0 or greater") {
  return pipeToCanonicalNumber(requiredNumber(), massKgSchema(message));
}

/**
 * Accepts a higher-precision mass that an authoritative boundary canonicalizes
 * to the persisted scale before writing.
 */
export function requiredCanonicalizableMassKgSchema(
  message = "Must be 0 or greater",
) {
  return pipeToCanonicalNumber(requiredNumber(), massKgRangeSchema(message));
}

export function requiredPositiveMassKgSchema(
  requiredMessage = "Mass is required",
  invalidMessage = "Mass must be a number",
  positiveMessage = "Mass must be greater than 0",
  minimum?: { value: number; message: string },
) {
  const canonical = positiveMassKgSchema(positiveMessage);
  return pipeToCanonicalNumber(
    requiredNumber(requiredMessage, invalidMessage),
    minimum ? canonical.min(minimum.value, minimum.message) : canonical,
  );
}

export function optionalMassKgSchema(message = "Must be 0 or greater") {
  return massKgSchema(message).optional().nullable();
}

/**
 * Accepts a higher-precision wet-mass snapshot that an authoritative boundary
 * canonicalizes to the persisted mass scale before writing.
 */
export function optionalCanonicalizableMassKgInputSchema(
  message = "Must be 0 or greater",
) {
  return z.preprocess(
    toNumberOrNull,
    massKgRangeSchema(message).optional().nullable(),
  );
}

/** Largest value a Postgres `integer` column can hold. */
export const PG_INTEGER_MAX = 2_147_483_647;

// ============================================
// Ratio Input Caps
// ============================================

/**
 * Ceiling for a single ratio/fraction form input backed by the `fraction`
 * DB family (`numeric(7,6)` — one integer digit + 6 decimal digits), for
 * fields whose domain exceeds [0, 1] (e.g. H:C org / O:C org atomic ratios,
 * #400). Fields that are true 0–1 fractions should keep their own `.max(1)`
 * instead of this constant.
 */
export const RATIO_INPUT_MAX = 9.999999;
export const RATIO_MAX_MESSAGE = `Must be ${RATIO_INPUT_MAX} or less`;

/** Plausible soil-temperature range for biochar application sites (°C). */
export const SOIL_TEMPERATURE_MIN_C = -50;
export const SOIL_TEMPERATURE_MAX_C = 60;

const SOIL_TEMPERATURE_RANGE_MESSAGE = `Soil temperature must be between ${SOIL_TEMPERATURE_MIN_C} and ${SOIL_TEMPERATURE_MAX_C} °C`;

/**
 * Optional default-soil-temperature field (°C), shared by customer-location
 * and facility-emission-config forms so empty/whitespace inputs normalize
 * identically (to null) on both surfaces.
 */
export const defaultSoilTemperatureSchema = pipeToCanonicalNumber(
  optionalNumber,
  z
    .number()
    .min(SOIL_TEMPERATURE_MIN_C, SOIL_TEMPERATURE_RANGE_MESSAGE)
    .max(SOIL_TEMPERATURE_MAX_C, SOIL_TEMPERATURE_RANGE_MESSAGE)
    .nullable()
    .optional(),
);

/** The same field on an update schema, where omitted must stay omitted. */
export const clearableDefaultSoilTemperature = pipeToCanonicalNumber(
  clearableNumber,
  z
    .number()
    .min(SOIL_TEMPERATURE_MIN_C, SOIL_TEMPERATURE_RANGE_MESSAGE)
    .max(SOIL_TEMPERATURE_MAX_C, SOIL_TEMPERATURE_RANGE_MESSAGE)
    .nullable()
    .optional(),
);

// ============================================
// Date-Only Input Helpers
// ============================================

const DAY_MS = 86_400_000;
const CALENDAR_MIN_YEAR = 1;
const CALENDAR_MAX_YEAR = 9999;
const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const INVALID_CALENDAR_DATE_MESSAGE = "Enter a valid date.";

/**
 * Decode a business date ("YYYY-MM-DD") to UTC midnight, the canonical
 * calendar for persisted date-only values (`toDateInputValue`, #46). Returns
 * null for anything else: a day the calendar does not have (`2026-02-31`
 * would otherwise roll into March) or a timestamp (`new Date` would turn
 * `2026-10-06T23:00:00-07:00` into 7 October).
 */
export function parseCalendarDate(value: string): Date | null {
  const match = CALENDAR_DATE_PATTERN.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < CALENDAR_MIN_YEAR || year > CALENDAR_MAX_YEAR) return null;
  const date = new Date(0);
  // Date.UTC remaps years 0 through 99 to 1900 through 1999.
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function isUtcCalendarDay(date: Date): boolean {
  const year = date.getUTCFullYear();
  return !isNaN(date.getTime()) && date.getTime() % DAY_MS === 0 &&
    year >= CALENDAR_MIN_YEAR && year <= CALENDAR_MAX_YEAR;
}

/**
 * Required business date: "YYYY-MM-DD" only, decoded to UTC midnight and
 * advertised as `format: date`. A `Date` passes only at UTC midnight, which is
 * what this decoder produces, so a server action can re-validate the form's
 * decoded value without accepting an arbitrary instant.
 */
export function calendarDateSchema(message = INVALID_CALENDAR_DATE_MESSAGE) {
  const schema = dateOrStringSchema(
    message,
    (text) => text.transform((value, ctx): Date => {
      const date = parseCalendarDate(value);
      if (!date) {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      }
      return date;
    }),
    (date) => date.refine(isUtcCalendarDay, message),
  );
  publishedJsonSchemas.add(schema, {
    jsonSchema: { type: "string", format: "date" },
  });
  return schema;
}

/** Clearable calendar date: omitted stays omitted; an empty input clears it. */
export function optionalCalendarDateSchema() {
  return z.preprocess(
    (value) => value === "" ? null : value,
    calendarDateSchema().optional().nullable(),
  );
}

/**
 * Required date field fed by `<input type="date">` ("YYYY-MM-DD").
 *
 * Parses date-only strings at LOCAL midnight for the same reason as
 * optionalDateOnly below: the field represents a calendar day, not an instant.
 */
export function requiredDateOnlySchema(requiredMessage = "Enter a date.") {
  return dateOrStringSchema(requiredMessage, (text) =>
    text.min(1, requiredMessage).transform((val, ctx): Date => {
      const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val);
      const date = dateOnly
        ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
        : new Date(val);
      if (
        dateOnly &&
        (date.getFullYear() !== Number(dateOnly[1]) ||
          date.getMonth() !== Number(dateOnly[2]) - 1 ||
          date.getDate() !== Number(dateOnly[3]))
      ) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: INVALID_CALENDAR_DATE_MESSAGE });
        return z.NEVER;
      }
      if (isNaN(date.getTime())) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: INVALID_CALENDAR_DATE_MESSAGE });
        return z.NEVER;
      }
      return date;
    }),
  );
}


/**
 * Optional date field fed by `<input type="date">` ("YYYY-MM-DD").
 *
 * Parses date-only strings at LOCAL midnight — `new Date("YYYY-MM-DD")`
 * parses as UTC midnight, which renders as the previous day in timezones
 * west of UTC and shifts the stored date back one day on every edit/save
 * round-trip. Empty or invalid input becomes undefined; Date values (e.g.
 * server-side re-validation of an already-transformed payload) pass through.
 */
export const optionalDateOnly = dateOrStringSchema(
  INVALID_CALENDAR_DATE_MESSAGE,
  (text) => text.transform((val): Date | undefined => {
    if (val === "") return undefined;
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val);
    const date = dateOnly
      ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
      : new Date(val);
    return isNaN(date.getTime()) ? undefined : date;
  }),
).optional();

// ============================================
// Instant Helpers
// ============================================

/**
 * A stock event's physical time on the wire: an ISO 8601 UTC instant,
 * normalized to `Date#toISOString` so instants order correctly as strings.
 * `EventTimeInput` resolves the facility wall clock to this instant.
 */
export function stockEventInstantSchema(message = "Enter the date and time.") {
  return z.iso.datetime({ error: message }).transform((value) => new Date(value).toISOString());
}

// ============================================
// Expected-version (optimistic concurrency)
// ============================================

const EXPECTED_VERSION_MESSAGE = "Reload this record before saving.";

/** Required integer row version loaded with the record, without coercion. */
export const expectedVersionSchema = z.number({ error: EXPECTED_VERSION_MESSAGE })
  .int({ error: EXPECTED_VERSION_MESSAGE })
  .positive({ error: EXPECTED_VERSION_MESSAGE });

/** Preprocess form string values to int | null. Empty/whitespace strings become null. Rejects partial parses like "12abc". */
export const toIntOrNull = (v: unknown): unknown => {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed === "") return null;
    const num = Number(trimmed);
    if (Number.isNaN(num) || !Number.isInteger(num)) return trimmed;
    return num;
  }
  return v;
};
