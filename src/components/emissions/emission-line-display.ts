/**
 * Pure vocabulary for the credit batch Emissions page (epic #1058, design C3c
 * "Source chips"). Every surface on the page (row, chips, drawer, add form,
 * bulk grid) reads a line's composition and its copy from here, so the words
 * match: records and manual entries add up to the Total.
 *
 * On screen an emissions entry is a "manual entry" (GLOSSARY.md: Emissions
 * entry). Records made on other pages are named by their origin ("3 production runs").
 */
import type { EmissionEntry, EmissionLine, LineRecords, RecordsSource } from "@/hooks/use-emission-entries";
import { EMISSION_LINE_STATE_LABELS, type EmissionFigure, type EmissionLineState } from "@/lib/certification/emission-lines";
import { canonicalDecimal, canonicalUnit } from "@/lib/isometric/template-observations/units";
import { co2ePreviewKg } from "@/lib/certification/emission-co2e-preview";
import type { QuantityKind } from "@/lib/isometric/template-observations/types";
import { MISSING_VALUE, pluralize } from "@/lib/copy-utils";
import { formatCo2ePreview } from "@/lib/format-utils";
import { facilityListHref } from "@/lib/dashboard-links";
import { recordHref } from "@/lib/record-links";
import { entryFieldName, isDecimal } from "@/schemas/emission-entry-form";

/* ---------- types ---------- */

export type { EmissionEntry, EmissionInput, EmissionLine, LineRecords, RecordsSource } from "@/hooks/use-emission-entries";
export type { EmissionFigure, EmissionLineState };
export { co2ePreviewKg };

/** The credit batch facts the page shows and validates dates against. */
export interface EmissionBatch { creditBatchId: string; code: string; startDate: string; endDate: string | null }

/* ---------- constants ---------- */

const MAX_FRACTION_DIGITS = 3;
const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: MAX_FRACTION_DIGITS });
export const NEEDS_SETUP_COPY = "noma cannot fill this component from its records yet. Its decision and the template are in Removal templates.";
export const SINGLE_LINE_CAPTION = "One manual entry per credit batch. It counts for the whole credit batch.";
export const CALCULATED_BY_ISOMETRIC = "Calculated by Isometric";

const OPEN_STATES: readonly EmissionLineState[] = ["needsSetup", "missingEvidence", "needsReview", "empty"];
const DONE_STATES: readonly EmissionLineState[] = ["filled", "confirmedZero"];
/** Most urgent first, then done. */
const STATE_ORDER: readonly EmissionLineState[] = [...OPEN_STATES, "confirmedZero", "filled"];

/* ---------- numbers and units ---------- */

const UNIT_ATOM_DISPLAY: Record<string, string> = { tonne: "t", "m^3": "m³" };
const MASS_ATOMS = new Set(["mg", "g", "kg", "tonne"]);
const DISTANCE_ATOMS = new Set(["m", "km", "mi"]);

/** What a stored magnitude that will not parse as a number shows in its place. */
export const UNREADABLE_FIGURE = "Unreadable figure";

export function formatMagnitude(magnitude: string | number): string {
  const value = Number(magnitude);
  return Number.isFinite(value) ? NUMBER_FORMAT.format(value) : UNREADABLE_FIGURE;
}

/** "km * tonne" reads "t·km"; "mg / kg" reads "mg/kg"; "tonne" reads "t". */
export function displayUnit(unit: string | null | undefined): string {
  if (!unit) return "";
  const atoms = unit.split(" * ");
  const mass = atoms.find((atom) => MASS_ATOMS.has(atom));
  const distance = atoms.find((atom) => DISTANCE_ATOMS.has(atom));
  if (atoms.length === 2 && mass && distance) return `${UNIT_ATOM_DISPLAY[mass] ?? mass}·${distance}`;
  return unit
    .split(" ")
    .map((token) => UNIT_ATOM_DISPLAY[token] ?? token)
    .join(" ")
    .replace(/ \* /g, "·")
    .replace(/ \/ /g, "/");
}

/** "46 L · 124.2 kg CO₂e" on a line whose template gives one fixed factor (a preview, Isometric calculates the official figure); the figure alone otherwise. */
export function withCo2ePreview(line: Pick<EmissionLine, "co2eFactor" | "contract">, figure: EmissionFigure): string {
  const text = formatFigure(figure);
  const kg = co2ePreviewKg(line, figure);
  return kg === null ? text : `${text}${CO2E_SEPARATOR}${formatCo2ePreview(kg)}`;
}

/** Between a figure and its CO₂e preview; the one place the pair is joined and split. */
export const CO2E_SEPARATOR = " · ";

/** The two parts of a text `withCo2ePreview` made: the figure, and the CO₂e preview (null when there is none). */
export function splitCo2ePreview(text: string): { figure: string; co2e: string | null } {
  const at = text.indexOf(CO2E_SEPARATOR);
  return at === -1 ? { figure: text, co2e: null } : { figure: text.slice(0, at), co2e: text.slice(at + CO2E_SEPARATOR.length) };
}

/** Whether any line on the page shows a preview, so the page explains it once. */
export function hasCo2ePreview(lines: readonly Pick<EmissionLine, "co2eFactor">[]): boolean {
  return lines.some((line) => line.co2eFactor !== null);
}

const FACTOR_PRECISION = 6;
const FACTOR_DECIMAL_INCREMENT = 10 ** -FACTOR_PRECISION;
const MIN_PLAIN_DECIMAL_FACTOR = 1e-12;
const FACTOR_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: FACTOR_PRECISION });
const SMALL_FACTOR_FORMAT = new Intl.NumberFormat("en-US", { maximumSignificantDigits: FACTOR_PRECISION });
const SCIENTIFIC_FACTOR_FORMAT = new Intl.NumberFormat("en-US", { notation: "scientific", maximumSignificantDigits: FACTOR_PRECISION });

/** "2.7 kg CO₂e per L": the template's fixed factor in the unit an entry is typed in. */
export function formatCo2eFactor(factor: { kgPerInputUnit: number; inputUnit: string }): string {
  const magnitude = Math.abs(factor.kgPerInputUnit);
  let formatter = FACTOR_FORMAT;
  if (magnitude > 0 && magnitude < FACTOR_DECIMAL_INCREMENT) {
    formatter = magnitude >= MIN_PLAIN_DECIMAL_FACTOR ? SMALL_FACTOR_FORMAT : SCIENTIFIC_FACTOR_FORMAT;
  }
  const amount = magnitude === 0 ? "0" : formatter.format(factor.kgPerInputUnit);
  return `${amount} kg CO₂e per ${displayUnit(factor.inputUnit)}`;
}

/** The explanation shared by the component and chart previews. */
export const CO2E_PREVIEW_HINT = "Preview from the template's factors. Isometric calculates the official figure.";

export function formatFigure(figure: EmissionFigure | null | undefined): string {
  if (!figure) return MISSING_VALUE.notRecorded;
  return `${formatMagnitude(figure.magnitude)} ${displayUnit(figure.unit)}`.trim();
}

export interface RecordsMassNote {
  /** One inline caption under the records link, or null when there is nothing to tell. */
  inline: string | null;
  /** The longer explanation behind the (i). */
  hint: string;
}

const SAFETY_MARGIN_HINT = "The row counts the dry biochar in this credit batch's Removals, drafts included. The margin is taken per tonne a Removal claims, so applied biochar not in a Removal adds nothing until a Removal holds it.";
const HELD_DRY_MASS_HINT = "The row counts the dry biochar in this credit batch's Removals, drafts included. Applied biochar not in a Removal adds nothing until a Removal holds it.";
const DELIVERY_TRANSPORT_RULE = "A delivery's whole transport counts once, with the Removal that sends it. Of that Removal's credit batches with biochar on the delivery, the one that starts first carries it. The others show 0 and link to it.";
const DELIVERY_TRANSPORT_WAITING: Record<WaitingGroupKey, string> = {
  notHeld: "Not in a Removal yet: it counts once a Removal holds it.",
  noEligibleRemoval: "In a Removal that cannot send delivery transport: the Removal is already sent or being deleted, or its Removal template has no delivery transport line.",
  awaitingFirstSend: "Several draft Removals: it counts with the first one sent.",
};

type MassNoteRecords = Pick<LineRecords, "figure" | "producedDryMass"> & Partial<Pick<LineRecords, "count" | "countedOn" | WaitingGroupKey>>;

/**
 * What the records row of the delivery-transport, safety-margin and biochar-dry-mass lines tells beside its figure (#1724), or null for any other line.
 * The (i) shows once per line, on its first records row, and the delivery-transport one explains only the waiting groups the line has; the inline "of X produced" caption on the batch's own row whenever its figure differs from production (a held 0 included), never on a Counted on row.
 */
export function recordsMassNote(line: Pick<EmissionLine, "contract">, records: MassNoteRecords): RecordsMassNote | null {
  const source = line.contract?.automaticSource;
  if (source === "delivery-transport") {
    // The rule, then one sentence per waiting group present on the records passed (the whole line's, so the (i) can sit on one row).
    const waiting = WAITING_GROUP_KEYS.filter(key => records[key]?.length).map(key => DELIVERY_TRANSPORT_WAITING[key]);
    return { inline: null, hint: [DELIVERY_TRANSPORT_RULE, ...waiting].join(" ") };
  }
  if (source === "biochar-dry-mass") return { inline: null, hint: HELD_DRY_MASS_HINT };
  if (source !== "safety-margin") return null;
  const applied = records.figure;
  const produced = records.producedDryMass;
  const ownRow = !records.countedOn?.length;
  const differs = ownRow && applied && produced && applied.unit === produced.unit && Number(applied.magnitude) !== Number(produced.magnitude);
  return {
    inline: differs ? `of ${formatFigure(produced)} produced` : null,
    hint: SAFETY_MARGIN_HINT,
  };
}

/** Mass and distance units a mass-distance line takes, from its canonical unit. */
export function massDistanceUnits(unit: string | null): { mass: string; distance: string } | null {
  if (!unit) return null;
  const atoms = unit.split(" * ");
  const mass = atoms.find((atom) => MASS_ATOMS.has(atom));
  const distance = atoms.find((atom) => DISTANCE_ATOMS.has(atom));
  return mass && distance && atoms.length === 2 ? { mass, distance } : null;
}

/**
 * Exact product of two entry decimals, as the server checks it for mass × distance.
 * multiplyEntryDecimals in emission-entry-rules pulls node-only template
 * comparison code, so the client keeps this small mirror and the server
 * re-validates every value.
 */
export function multiplyDecimals(a: string, b: string): string {
  const left = canonicalDecimal(a) ?? "0";
  const right = canonicalDecimal(b) ?? "0";
  const scale = (left.split(".")[1]?.length ?? 0) + (right.split(".")[1]?.length ?? 0);
  const digits = (BigInt(left.replace(".", "")) * BigInt(right.replace(".", ""))).toString().padStart(scale + 1, "0");
  return canonicalDecimal(scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits) ?? "0";
}

const KG_PER_TONNE_DIGITS = 3;

/** Moves the decimal point of a non-negative decimal by `places` (negative moves left), exactly and without floats. */
function shiftDecimal(raw: string, places: number): string {
  const [whole, fraction = ""] = (canonicalDecimal(raw) ?? "0").split(".");
  const digits = `${whole}${fraction}`;
  const point = whole.length + places;
  const padded = point < 0 ? `${"0".repeat(-point)}${digits}` : digits.padEnd(point, "0");
  const at = Math.max(point, 0);
  return canonicalDecimal(`${padded.slice(0, at) || "0"}${padded.slice(at) ? `.${padded.slice(at)}` : ""}`) ?? "0";
}

/** Kilograms to tonnes ("12" is "0.012"), exact. The form takes kg; the server stores tonnes. */
export function kgToTonnes(kg: string): string {
  return shiftDecimal(kg.trim(), -KG_PER_TONNE_DIGITS);
}

/** Tonnes to kilograms ("0.012" is "12"), exact. */
export function tonnesToKg(tonnes: string): string {
  return shiftDecimal(tonnes.trim(), KG_PER_TONNE_DIGITS);
}

/** The mass part of a mass-distance entry is typed in kg whenever the line stores it in tonnes. */
function massTypedInKg(units: { mass: string } | null): boolean {
  return units?.mass === "tonne";
}

/* ---------- records ---------- */

interface SourceVocabulary { one: string; many: string; shortOne: string; shortMany: string; open: string }
const SOURCE_WORDS: Record<RecordsSource, SourceVocabulary> = {
  productionRuns: { one: "production run", many: "production runs", shortOne: "run", shortMany: "runs", open: "Open production runs" },
  transportLegs: { one: "transport leg", many: "transport legs", shortOne: "leg", shortMany: "legs", open: "Open transport legs" },
  deliveries: { one: "delivery", many: "deliveries", shortOne: "delivery", shortMany: "deliveries", open: "Open deliveries" },
  applications: { one: "application", many: "applications", shortOne: "application", shortMany: "applications", open: "Open applications" },
};

export function lineRecords(line: EmissionLine): LineRecords | null {
  return line.records;
}

/** A records figure above zero. */
export function hasRecordsFigure(records: LineRecords | null): records is LineRecords & { figure: EmissionFigure } {
  return !!records?.figure && Number(records.figure.magnitude) > 0;
}

/** Every record this row links is carried by another credit batch, so the row counts none of it. */
export function isCountedElsewhere(records: LineRecords | null): records is LineRecords & { countedOn: NonNullable<LineRecords["countedOn"]> } {
  // A missing local reading is this batch's own gap: the row is not wholly counted elsewhere.
  return !!records?.countedOn?.length && !records.count && !records.hasMissingReadings;
}

/** This batch's own reading is missing while another batch carries the rest: a local gap beside Counted on. */
function hasLocalGapBesideCountedOn(records: LineRecords): boolean {
  return !!records.hasMissingReadings && !!records.countedOn?.length && !records.count;
}

/** Records no Removal holds yet. Editable views say "yet": a Removal can still take them. */
export const NOT_HELD = "Not in a Removal yet";
/** Read-only views state the same fact without "yet": no Removal can start. */
export const NOT_HELD_READ_ONLY = "Not in any Removal";
/** Deliveries several draft Removals use count with whichever is sent first. */
export const AWAITING_FIRST_SEND = "Counted with the first Removal sent";
/** Deliveries in a Removal that cannot send their transport: the fix is on the Removal or its template, not another Removal. */
export const NO_ELIGIBLE_REMOVAL = "In a Removal that cannot send delivery transport";
export const NO_ELIGIBLE_REMOVAL_READ_ONLY = "In a Removal that does not send delivery transport";

/** The waiting groups of a row in the order a status reads. */
export const WAITING_GROUP_KEYS = ["notHeld", "noEligibleRemoval", "awaitingFirstSend"] as const;
export type WaitingGroupKey = (typeof WAITING_GROUP_KEYS)[number];

/** The waiting groups in the order a status reads: records no Removal holds, then deliveries no Removal can send, then deliveries awaiting the first send. */
function waitingGroups(records: LineRecords, readOnly: boolean) {
  const text: Record<WaitingGroupKey, string> = {
    notHeld: readOnly ? NOT_HELD_READ_ONLY : NOT_HELD,
    noEligibleRemoval: readOnly ? NO_ELIGIBLE_REMOVAL_READ_ONLY : NO_ELIGIBLE_REMOVAL,
    awaitingFirstSend: AWAITING_FIRST_SEND,
  };
  return WAITING_GROUP_KEYS.map(key => ({ key, ids: records[key], text: text[key] }));
}

/** The first nonempty waiting group, whether or not the row also counts something. */
function firstWaitingGroup(records: LineRecords, readOnly = false) {
  return waitingGroups(records, readOnly).find(group => group.ids?.length) ?? null;
}

/** The first waiting group of a row, or null when the row counts something or waits on nothing. */
function firstWaiting(records: LineRecords, readOnly = false) {
  if (records.count) return null;
  return firstWaitingGroup(records, readOnly);
}

/** A row that counts some records and still has a group waiting: "1 not in a Removal yet". */
function partialWaitingTail(records: LineRecords, readOnly = false): string | null {
  const group = records.count ? firstWaitingGroup(records, readOnly) : null;
  return group ? `${formatMagnitude(group.ids?.length ?? 0)} ${clause(group.text)}` : null;
}

/** Why the waiting records are not counted ("Not in a Removal yet"), or null when every record is held (or the row counts something). */
export function recordsStatusText(records: LineRecords, readOnly = false): string | null {
  return firstWaiting(records, readOnly)?.text ?? null;
}

const SOURCE_RECORD_KIND = { productionRuns: "productionRun", transportLegs: "feedstock", deliveries: "delivery", applications: "application" } as const;

/** Where a waiting row's source link goes: the record itself when the group holds exactly one, else null (the batch-wide list stands in). */
export function waitingRecordLink(records: LineRecords, facilityId: string): { href: string; label: string } | null {
  const ids = firstWaiting(records)?.ids;
  if (ids?.length !== 1) return null;
  return { href: recordHref(SOURCE_RECORD_KIND[records.source], ids[0], { facilityId }), label: `Open ${SOURCE_WORDS[records.source].one}` };
}

/** The status as a clause after the count: "Not in a Removal yet" reads "not in a Removal yet". */
function clause(text: string): string {
  return `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

/** The records are known to be zero held while the credit batch produced some: a fact, not a gap. */
function isKnownZeroHeld(records: LineRecords): boolean {
  return !!records.figure && Number(records.figure.magnitude) === 0 && Number(records.producedDryMass?.magnitude) > 0;
}

/** The known zero held with no record counted yet: before the first one, nothing waits on a Removal. */
function isKnownZeroNoRecords(records: LineRecords): boolean {
  return isKnownZeroHeld(records) && !hasRecordsFigure(records) && !records.count;
}

/** A figure the row states: above zero, or the known zero held. */
function showsFigure(records: LineRecords): records is LineRecords & { figure: EmissionFigure } {
  return hasRecordsFigure(records) || isKnownZeroHeld(records);
}

export const COUNTED_ON_PREFIX = "Counted on";

/** "Counted on CB-26-001, CB-26-002". */
export function countedOnText(records: LineRecords & { countedOn: NonNullable<LineRecords["countedOn"]> }): string {
  return `${COUNTED_ON_PREFIX} ${records.countedOn.map((batch) => batch.code).join(", ")}`;
}

/** The registry calculates this line, so the records hold no figure of their own. */
export function isCalculatedByRegistry(records: LineRecords | null | undefined): boolean {
  return records?.calculatedBy === "isometric" && !hasRecordsFigure(records);
}

/** The source exists but holds nothing for this line. */
export function isRecordsGap(records: LineRecords | null): boolean {
  if (!records) return false;
  // Records still waiting for a Removal are an open item even when the rest counts.
  if (partialWaitingTail(records)) return true;
  // A waiting record is a gap, even beside a known zero held figure or records carried by another batch.
  if (recordsStatusText(records)) return true;
  if (showsFigure(records) || isCalculatedByRegistry(records)) return false;
  return !isCountedElsewhere(records);
}

/** "No deliveries yet", or "No deliveries counted in this preview" when sent trips on the line are left out of it. */
function noRecordsText(records: LineRecords, { lower = false } = {}): string {
  const text = `No ${SOURCE_WORDS[records.source].many} ${records.displacedTrips ? "counted in this preview" : "yet"}`;
  return lower ? text.toLowerCase() : text;
}

function withWaitingTail(text: string, records: LineRecords, readOnly: boolean): string {
  const tail = partialWaitingTail(records, readOnly);
  return tail ? `${text}, ${tail}` : text;
}

function countWords(count: number, one: string, many: string): string {
  return `${formatMagnitude(count)} ${pluralize(count, one, many)}`;
}

export function openSourceLabel(source: RecordsSource): string {
  return SOURCE_WORDS[source].open;
}

/** Records chip label: "22 runs", "None on 22 runs", "No deliveries yet"; not-held records show the status in place of the count. */
export function recordsChipText(records: LineRecords, readOnly = false): string {
  // A waiting record comes before Counted on: the row must not look handled while a record waits.
  const waiting = recordsStatusText(records, readOnly);
  if (waiting) return waiting;
  if (isCountedElsewhere(records)) return countedOnText(records);
  const words = SOURCE_WORDS[records.source];
  if (isKnownZeroNoRecords(records)) return noRecordsText(records);
  if (showsFigure(records) || isCalculatedByRegistry(records)) return withWaitingTail(countWords(records.count, words.shortOne, words.shortMany), records, readOnly);
  if (hasLocalGapBesideCountedOn(records)) return MISSING_VALUE.notRecorded;
  if (records.count > 0) return withWaitingTail(`None on ${countWords(records.count, words.shortOne, words.shortMany)}`, records, readOnly);
  return noRecordsText(records);
}

/** Full sentence: "120 L from 22 production runs", "Not recorded on 22 production runs", "No deliveries yet", "1 delivery, not in a Removal yet". */
export function recordsText(records: LineRecords, readOnly = false): string {
  const waiting = recordsStatusText(records, readOnly);
  if (waiting) return `${notHeldCount(records)}, ${clause(waiting)}`;
  if (isCountedElsewhere(records)) return countedOnText(records);
  const words = SOURCE_WORDS[records.source];
  const counted = countWords(records.count, words.one, words.many);
  if (isCalculatedByRegistry(records)) return withWaitingTail(counted, records, readOnly);
  if (isKnownZeroNoRecords(records)) return `${formatFigure(records.figure)}, ${noRecordsText(records, { lower: true })}`;
  if (showsFigure(records)) return withWaitingTail(`${formatFigure(records.figure)} from ${counted}`, records, readOnly);
  if (hasLocalGapBesideCountedOn(records)) return MISSING_VALUE.notRecorded;
  if (records.count === 0) return noRecordsText(records);
  return withWaitingTail(`Not recorded on ${counted}`, records, readOnly);
}

/** The records row's amount, including figures calculated by the registry. */
export function recordsFigureText(records: LineRecords): string {
  if (isCalculatedByRegistry(records)) return CALCULATED_BY_ISOMETRIC;
  return records.figure && (WAITING_GROUP_KEYS.some(key => records[key]?.length) || showsFigure(records) || isCountedElsewhere(records)) ? formatFigure(records.figure) : MISSING_VALUE.notRecorded;
}

/** "1 delivery": the source count of the records behind the row's status. */
function notHeldCount(records: LineRecords): string {
  const words = SOURCE_WORDS[records.source];
  return countWords(firstWaiting(records)?.ids?.length ?? 0, words.one, words.many);
}

/** Where the figure comes from, without repeating it: "3 production runs", "1 delivery" (its status reads beside it), "Not recorded on 22 production runs". */
export function recordsSourceText(records: LineRecords): string {
  if (recordsStatusText(records)) return notHeldCount(records);
  if (isCountedElsewhere(records)) return countedOnText(records);
  const words = SOURCE_WORDS[records.source];
  if (isKnownZeroNoRecords(records)) return noRecordsText(records);
  return showsFigure(records) ? countWords(records.count, words.one, words.many) : recordsText(records);
}

/** The credit batch that counts the legs, on its Emissions tab. */
export function countedOnHref(creditBatchId: string, facilityId: string): string {
  return recordHref("creditBatch", creditBatchId, { facilityId, tab: "emissions" });
}

/**
 * Most run ids a line's link carries in the URL (about 6 KB). The runs list chunks `ids` into
 * server requests of EXACT_ID_FILTER_MAX, so it lists them all.
 */
export const EMISSIONS_RUN_LINK_MAX_IDS = 150;

/**
 * Where the records are made. Runs link to the exact ones the line counted (failed contributors
 * included); past the URL budget, the batch's members, with a note when failed runs are left out.
 */
export function recordsHref(records: LineRecords, ids: { facilityId: string; creditBatchId: string }): string {
  if (records.source === "productionRuns" && records.runIds?.length && records.runIds.length <= EMISSIONS_RUN_LINK_MAX_IDS) {
    return facilityListHref("/production-runs", ids.facilityId, records.runIds, EMISSIONS_RUN_LINK_MAX_IDS);
  }
  const params = new URLSearchParams({ facility: ids.facilityId });
  if (records.source !== "transportLegs") params.set("creditBatch", ids.creditBatchId);
  const path = { productionRuns: "/production-runs", transportLegs: "/feedstock-intake", deliveries: "/deliveries", applications: "/applications" }[records.source];
  return `${path}?${params.toString()}`;
}

/** "2 failed runs are counted but not listed.": the run list opens the batch's members when the count is past the URL budget. */
export function runsNotListedNote(records: LineRecords): string | null {
  const failed = records.failedRunCount ?? 0;
  if (records.source !== "productionRuns" || failed === 0 || (records.runIds?.length ?? 0) <= EMISSIONS_RUN_LINK_MAX_IDS) return null;
  return `${countWords(failed, "failed run is", "failed runs are")} counted but not listed.`;
}

/** The records action's label: the members fallback says it opens the batch's members, not the counted runs. */
export function openRecordsLabel(records: LineRecords): string {
  return runsNotListedNote(records) ? "Open credit batch members" : openSourceLabel(records.source);
}

/* ---------- entries ---------- */

export function manualEntriesText(count: number): string {
  return countWords(count, "manual entry", "manual entries");
}

/** Counting value entries. */
export function valueEntries(line: EmissionLine): EmissionEntry[] {
  return line.entries.filter((entry) => entry.kind === "value" && entry.counts);
}

export function countingValueEntryCount(line: EmissionLine): number {
  return valueEntries(line).length;
}

export function stepManualEntriesText(line: EmissionLine): string | null {
  const count = countingValueEntryCount(line);
  return count > 0 ? manualEntriesText(count) : null;
}

/** Entries that stopped counting after a template change (Check entry). */
export function stoppedEntries(line: EmissionLine): EmissionEntry[] {
  return line.entries.filter((entry) => !entry.counts);
}
function entryFigureText(entry: EmissionEntry): string {
  return entry.values
    .map((value) => {
      const detail = value.massDistanceDetail;
      const figure = formatFigure({ magnitude: value.magnitude, unit: value.unit });
      if (!detail) return figure;
      return `${formatFigure(detail.mass)} × ${formatFigure(detail.distance)} = ${figure}`;
    })
    .join(", ");
}

/**
 * The row Total: the server total, the single entry's pair, a zero, or a
 * missing token. A line that holds figures the server could not add up (units
 * that differ, an entry that stopped counting) has no sum, so the Total is
 * left out (null), never Not recorded: something was recorded, and the
 * line's state already says it needs review.
 */
export function lineTotalText(line: EmissionLine): string | null {
  if (line.state === "needsSetup") return EMISSION_LINE_STATE_LABELS.needsSetup;
  if (line.total) return withCo2ePreview(line, line.total);
  if (isCalculatedByRegistry(line.records)) return CALCULATED_BY_ISOMETRIC;
  const values = valueEntries(line);
  if (values.length === 1 && values[0].values.length > 1) return values[0].waitingAfterClaim || values[0].countedOn ? "0" : entryFigureText(values[0]);
  if (line.state === "confirmedZero") return `0 ${displayUnit(line.unit)}`.trim();
  const recorded = line.hasUnresolvedAutomaticSource || hasRecordsFigure(line.records) || line.entries.some((entry) => entry.kind === "value");
  return recorded ? null : MISSING_VALUE.notRecorded;
}

/** The row's activity alone ("46 L"), without the CO₂e preview that `lineTotalText` appends. */
export function lineActivityText(line: EmissionLine): string | null {
  return line.state !== "needsSetup" && line.total ? formatFigure(line.total) : lineTotalText(line);
}

/** The Total is a missing token, not a figure: phones drop it, since the state already says so. */
export function isTotalMissing(line: EmissionLine): boolean {
  return !line.total && !isCalculatedByRegistry(line.records) && line.state !== "confirmedZero" && valueEntries(line).every((entry) => entry.values.length < 2);
}

/* ---------- what the operator may do ---------- */

/** Why Add manual entry is not offered, or null when it is. */
export function addEntryRefusal(line: EmissionLine): string | null {
  if (line.state === "needsSetup" || line.entryPolicy === "none" || line.contract?.scope !== "operating") return "This component takes no manual entries";
  if (line.entryPolicy === "single" && line.entries.some((entry) => entry.kind === "value" && !entry.carriedFromBatchId)) return "One manual entry per credit batch";
  if (!line.inputShape.length || line.inputShape.some((input) => !input.unit)) return "The template units are not read yet";
  return null;
}

export function isOpen(line: EmissionLine): boolean {
  return OPEN_STATES.includes(line.state);
}

/* ---------- filters, sort, groups ---------- */

export const LINE_FILTERS = ["open", "missing", "review", "notRecorded", "done"] as const;
export type LineFilter = (typeof LINE_FILTERS)[number];
export const LINE_SORTS = ["template", "state", "lastEntry"] as const;
export type LineSort = (typeof LINE_SORTS)[number];
export const LINE_SORT_LABELS: Record<LineSort, string> = { template: "Template order", state: "State", lastEntry: "Last entry" };

export function lineMatches(line: EmissionLine, filter: LineFilter | null): boolean {
  switch (filter) {
    case null: return true;
    case "open": return isOpen(line);
    case "missing": return line.state === "missingEvidence";
    case "review": return line.state === "needsReview";
    case "notRecorded": return line.state === "empty";
    case "done": return DONE_STATES.includes(line.state);
  }
}

export function lastEntryOn(line: EmissionLine): string | null {
  return line.entries.reduce<string | null>((latest, entry) => (!latest || entry.occurredOn > latest ? entry.occurredOn : latest), null);
}

export function sortLines(lines: EmissionLine[], sort: LineSort): EmissionLine[] {
  if (sort === "template") return lines;
  return [...lines].sort((a, b) =>
    sort === "state"
      ? STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state)
      : (lastEntryOn(b) ?? "").localeCompare(lastEntryOn(a) ?? ""),
  );
}

/**
 * Lines under their group, groups in first-seen order. A line removed from the
 * template sorts after every current group; it joins its group's end instead
 * of opening the same group a second time.
 */
export function groupLines(lines: EmissionLine[]): { key: string; label: string; lines: EmissionLine[] }[] {
  const groups = new Map<string, { key: string; label: string; lines: EmissionLine[] }>();
  for (const line of lines) {
    const group = groups.get(line.groupKey);
    if (group) group.lines.push(line);
    else groups.set(line.groupKey, { key: line.groupKey, label: line.groupName, lines: [line] });
  }
  return [...groups.values()];
}

export interface LineCounts { all: number; open: number; missing: number; review: number; notRecorded: number; done: number }
export function lineCounts(lines: EmissionLine[]): LineCounts {
  const count = (filter: LineFilter | null) => lines.filter((line) => lineMatches(line, filter)).length;
  return { all: lines.length, open: count("open"), missing: count("missing"), review: count("review"), notRecorded: count("notRecorded"), done: count("done") };
}

/* ---------- entry form fields ---------- */

export interface EntryFieldSpec { key: string; label: string; unit: string; inputKey: string; part: "value" | "mass" | "distance" }

/** The monitored time of a time-based line is the hours the pyrolyzer ran. */
const OPERATING_HOURS_LABEL = "Operating hours";
const TIME_BASED_BLUEPRINT_KEY = "time_based_emissions";

const INPUT_LABELS: Partial<Record<QuantityKind, string>> = {
  energy: "Energy used",
  volume: "Volume",
  mass: "Mass",
  distance: "Distance",
  mass_fraction: "Concentration in emitted gas",
};

/** Fields the add form shows for a line, in order. Mass-distance inputs split into mass and distance. */
export function entryFields(line: EmissionLine): EntryFieldSpec[] {
  const gas = line.inputShape.some((input) => input.quantityKind === "mass_fraction");
  return line.inputShape.flatMap((input): EntryFieldSpec[] => {
    if (input.quantityKind === "mass_distance") {
      const units = massDistanceUnits(input.unit);
      return [
        { key: `${input.key}:mass`, label: "Mass", unit: massTypedInKg(units) ? "kg" : displayUnit(units?.mass), inputKey: input.key, part: "mass" },
        { key: `${input.key}:distance`, label: "Distance", unit: displayUnit(units?.distance), inputKey: input.key, part: "distance" },
      ];
    }
    const label = gas && input.quantityKind === "mass" ? "Total mass flow of gas"
      : line.blueprintKey === TIME_BASED_BLUEPRINT_KEY && input.quantityKind === "time" ? OPERATING_HOURS_LABEL
        : (INPUT_LABELS[input.quantityKind] ?? "Value");
    return [{ key: input.key, label, unit: displayUnit(input.unit), inputKey: input.key, part: "value" }];
  });
}

/**
 * Where the server's issue paths land in the form: its nth value field is
 * named `entryFieldName(n)`. A mass-distance input's computed total
 * (`values.N.magnitude`) belongs to neither part, so it stays unmapped and
 * reads in the footer.
 */
export function entryRefusalAliases(line: EmissionLine): Record<string, string> {
  const aliases: Record<string, string> = { occurredOn: "date", note: "note" };
  entryFields(line).forEach((field, index) => {
    const inputIndex = line.inputShape.findIndex((input) => input.key === field.inputKey);
    const name = entryFieldName(index);
    if (field.part === "value") aliases[`values.${inputIndex}.magnitude`] = name;
    else aliases[`values.${inputIndex}.massDistanceDetail.${field.part}.magnitude`] = name;
  });
  return aliases;
}

/**
 * Draft field values from an existing entry (edit, enter again). A value whose
 * unit no longer matches the line's input stays empty: after a template change
 * from kWh to Wh, "2" must be typed again, never carried over as 2 Wh.
 */
export function draftFromEntry(entry: EmissionEntry, line: EmissionLine): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const value of entry.values) {
    const input = line.inputShape.find((candidate) => candidate.key === value.inputKey);
    if (!input?.unit) continue;
    if (value.massDistanceDetail) {
      const units = input.quantityKind === "mass_distance" ? massDistanceUnits(input.unit) : null;
      if (units?.mass !== value.massDistanceDetail.mass.unit || units.distance !== value.massDistanceDetail.distance.unit) continue;
      const { mass } = value.massDistanceDetail;
      draft[`${value.inputKey}:mass`] = mass.unit === "tonne" ? tonnesToKg(mass.magnitude) : mass.magnitude;
      draft[`${value.inputKey}:distance`] = value.massDistanceDetail.distance.magnitude;
    } else if (input.quantityKind !== "mass_distance" && value.unit === input.unit) draft[value.inputKey] = value.magnitude;
  }
  return draft;
}

function massDistanceDraft(input: EmissionLine["inputShape"][number], draft: Record<string, string>): EmissionFigure | null {
  const mass = draft[`${input.key}:mass`] ?? "";
  const distance = draft[`${input.key}:distance`] ?? "";
  if (!isDecimal(mass) || !isDecimal(distance)) return null;
  const tonnes = massTypedInKg(massDistanceUnits(input.unit)) ? kgToTonnes(mass) : mass.trim();
  return { magnitude: multiplyDecimals(tonnes, distance.trim()), unit: input.unit ?? "" };
}

/** The figure a mass-distance draft computes ("55.2 t·km"), or null until both parts are numbers. */
export function draftMassDistanceFigure(line: EmissionLine, draft: Record<string, string>): string | null {
  const input = line.inputShape.find((candidate) => candidate.quantityKind === "mass_distance");
  const figure = input ? massDistanceDraft(input, draft) : null;
  return figure ? formatFigure(figure) : null;
}

/** The CO₂e preview of a draft entry as it is typed ("24.3 kg CO₂e"), or null until its figure is a number or on a line with no factor. */
export function draftCo2eText(line: EmissionLine, draft: Record<string, string>): string | null {
  if (!line.co2eFactor || line.inputShape.length !== 1) return null;
  const [input] = line.inputShape;
  const value = draft[input.key] ?? "";
  const figure = input.quantityKind === "mass_distance"
    ? massDistanceDraft(input, draft)
    : isDecimal(value) ? { magnitude: value.trim(), unit: input.unit ?? "" } : null;
  const kg = co2ePreviewKg(line, figure);
  return kg === null ? null : formatCo2ePreview(kg);
}

/** The template units a draft is typed in. A change means the typed numbers no longer mean the same. */
export function inputShapeKey(line: EmissionLine): string {
  return line.inputShape.map((input) => `${input.key}:${input.quantityKind}:${input.unit ?? ""}`).join("|");
}

export const UNITS_CHANGED_MESSAGE = "The template units changed while you typed. Enter the values again in the units shown.";

/** Wire values for create and update. Call after the form schema passes. */
export function entryValues(line: EmissionLine, draft: Record<string, string>) {
  return line.inputShape.map((input) => {
    const unit = input.unit ?? "";
    if (input.quantityKind === "mass_distance") {
      const units = massDistanceUnits(unit)!;
      const typed = draft[`${input.key}:mass`].trim();
      const mass = massTypedInKg(units) ? kgToTonnes(typed) : typed;
      const distance = draft[`${input.key}:distance`].trim();
      return {
        inputKey: input.key,
        quantityKind: input.quantityKind,
        magnitude: multiplyDecimals(mass, distance),
        unit: canonicalUnit("mass_distance", `${units.mass} * ${units.distance}`) ?? unit,
        massDistanceDetail: { mass: { magnitude: mass, unit: units.mass }, distance: { magnitude: distance, unit: units.distance } },
      };
    }
    return { inputKey: input.key, quantityKind: input.quantityKind, magnitude: draft[input.key].trim(), unit, massDistanceDetail: null };
  });
}

/* ---------- dates ---------- */

/** Today clamped into the batch period. */
export function defaultEntryDate(today: string, batch: { startDate: string; endDate: string | null }): string {
  if (today < batch.startDate) return batch.startDate;
  if (batch.endDate && today > batch.endDate) return batch.endDate;
  return today;
}

/* ---------- files ---------- */

export const ENTRY_FILE_ACCEPT = "image/*,application/pdf,.pdf";
const IMAGE_EXTENSION = /\.(jpe?g|png|gif|webp|heic|heif)$/i;

/** Document type for an entry file: photos stay photos, everything else is filed as a PDF document. */
export function entryDocumentType(file: { name: string; type: string }): "photo" | "pdf" {
  return file.type.toLowerCase().startsWith("image/") || IMAGE_EXTENSION.test(file.name) ? "photo" : "pdf";
}
