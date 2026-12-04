/**
 * Pure: a credit batch's CO₂e balance for the waterfall (#1723).
 * CO₂e stored from the batch's stored preview, less each emission line's
 * CO₂e preview at the template's fixed factor (`lineCo2eKg`,
 * `sumBatchCo2ePreview`), gives the net preview. Nothing is estimated here:
 * a line with recorded activity that cannot be converted is named "not in preview" in
 * its group. Missing or incomplete components make the emissions a floor
 * and the net an upper bound ("at most").
 */
import type { CreditBatchCo2eStoredPreview } from "@/data-access/credit-batch-accounting-types";
import type { DisplacedTripGap as ReadModelDisplacedTripGap } from "@/lib/read-models/batches-emission-lines";
import { carbonEstimateGap } from "@/lib/certification/carbon-estimate-gap";
import { co2eFloorReasons, countsInBatchCo2ePreview, lineCo2eKg, sumBatchCo2ePreview, type Co2eFloorReasons } from "@/lib/certification/emission-co2e-preview";
import { CO2E_PREVIEW_KG_FRACTION_DIGITS, CO2E_TONNES_MAX_FRACTION_DIGITS, formatCo2ePreview } from "@/lib/format-utils";
import { countingValueEntryCount, type EmissionLine } from "./emission-line-display";

const KG_PER_TONNE = 1000;
const KG_DISPLAY_INCREMENT = 10 ** -CO2E_PREVIEW_KG_FRACTION_DIGITS;
const TONNE_DISPLAY_INCREMENT_KG = KG_PER_TONNE / 10 ** CO2E_TONNES_MAX_FRACTION_DIGITS;
const PERCENT = 100;
export const NOT_IN_PREVIEW_LABEL = "Not in preview";
const UNRESOLVED_SOURCE_REASON = "The component's automatic source needs review.";
const MISSING_VEHICLE_REASON = "A delivery has no vehicle. Select one on the delivery.";
const UNMAPPED_TRIP_REASON = "A delivery's vehicle type has no component. Map it in the Removal template setup.";
const NO_FLOOR_REASONS: Co2eFloorReasons = {
  missingVehicle: false, unmappedTrips: false, missingReading: false, awaitingConfirmation: false, needsReentry: false, stoppedEntry: false,
};

/** What the batch page knows about CO₂e stored: the figure, or why there is none. */
export interface Co2eStored {
  tonnes: number | null;
  /** The existing missing-value wording when there is no figure ("Missing: ..."). */
  gap: string | null;
}

export function co2eStoredOf(batch: {
  co2eStoredPreview?: Pick<CreditBatchCo2eStoredPreview, "co2eStoredTonnes" | "missingInputs"> | null;
}): Co2eStored {
  return {
    tonnes: batch.co2eStoredPreview?.co2eStoredTonnes ?? null,
    gap: carbonEstimateGap(batch.co2eStoredPreview?.missingInputs ?? []),
  };
}

export interface Co2eLineStep extends Co2eFloorReasons {
  componentId: string;
  label: string;
  line: EmissionLine;
  /** The line's CO₂e preview, or null when recorded activity cannot be previewed. */
  kg: number | null;
  incomplete: boolean;
}

export interface Co2eGroupStep extends Co2eFloorReasons {
  key: string;
  label: string;
  /** Sum of the group's previewed lines. */
  kg: number;
  incomplete: boolean;
  /** Lines with a preview, in template order. */
  lines: Co2eLineStep[];
  /** Lines with recorded activity and no preview. */
  notInPreview: Co2eLineStep[];
}

type DisplacedTripGap = Pick<ReadModelDisplacedTripGap, "componentId" | "tripCount" | "fact" | "instruction" | "href" | "eligible">;

export interface Co2eBalance {
  displacedTripGaps: readonly DisplacedTripGap[];
  storedKg: number | null;
  storedGap: string | null;
  groups: Co2eGroupStep[];
  emissionsKg: number;
  previewedLines: number;
  hasPreview: boolean;
  /** Previewed lines plus lines with activity that could not be previewed. Sent trips on a displaced component are not lines: see `displacedTripGaps`. */
  countedLines: number;
  notInPreviewCount: number;
  unresolvedSourceCount: number;
  /** Previewed lines with a known amount and activity still outstanding. */
  incompleteCount: number;
  /** Number of incomplete lines for each reason. A line can have several reasons. */
  missingReadingCount: number;
  awaitingConfirmationCount: number;
  needsReentryCount: number;
  stoppedEntryCount: number;
  /** Stored less the previewed emissions; null without a stored figure or without any previewed emission line. */
  netKg: number | null;
  /** True when a recorded line has an incomplete or missing preview, or a sent delivery trip is left out: the net can only be lower. */
  netIsUpperBound: boolean;
}

export function buildCo2eBalance(lines: readonly EmissionLine[], stored: Co2eStored, displacedTripGaps: readonly DisplacedTripGap[] = []): Co2eBalance {
  const sum = sumBatchCo2ePreview(lines);
  const incompleteIds = new Set(sum.incomplete);
  const groups = new Map<string, Co2eGroupStep>();
  let unresolvedSourceCount = 0;
  let missingReadingCount = 0;
  let awaitingConfirmationCount = 0;
  let needsReentryCount = 0;
  let stoppedEntryCount = 0;
  for (const line of lines) {
    if (!countsInBatchCo2ePreview(line)) continue;
    const kg = lineCo2eKg(line);
    const incomplete = incompleteIds.has(line.componentId);
    // A complete zero needs no step. Keep a recorded zero when it is only a floor.
    if (kg === 0 && !incomplete) continue;
    const group = groups.get(line.groupKey) ?? {
      key: line.groupKey, label: line.groupName, kg: 0, incomplete: false, ...NO_FLOOR_REASONS, lines: [], notInPreview: [],
    };
    // Components left out of the preview still show manual entry reasons alongside their gap reason.
    const floor = incomplete || kg === null ? co2eFloorReasons(line) : NO_FLOOR_REASONS;
    const reasons = { ...floor, missingReading: incomplete && floor.missingReading };
    const step: Co2eLineStep = { componentId: line.componentId, label: line.displayName, line, kg, incomplete, ...reasons };
    group.incomplete ||= incomplete;
    group.missingVehicle ||= reasons.missingVehicle;
    group.unmappedTrips ||= reasons.unmappedTrips;
    group.missingReading ||= reasons.missingReading;
    group.awaitingConfirmation ||= reasons.awaitingConfirmation;
    group.needsReentry ||= reasons.needsReentry;
    group.stoppedEntry ||= reasons.stoppedEntry;
    if (reasons.missingReading) missingReadingCount++;
    if (reasons.awaitingConfirmation) awaitingConfirmationCount++;
    if (reasons.needsReentry) needsReentryCount++;
    if (reasons.stoppedEntry) stoppedEntryCount++;
    if (kg === null) {
      group.notInPreview.push(step);
      if (line.hasUnresolvedAutomaticSource) unresolvedSourceCount++;
    } else {
      group.lines.push(step);
      group.kg += kg;
    }
    groups.set(line.groupKey, group);
  }
  const storedKg = stored.tonnes === null ? null : stored.tonnes * KG_PER_TONNE;
  const hasPreview = sum.previewedLines > 0;
  return {
    displacedTripGaps,
    storedKg,
    storedGap: storedKg === null ? stored.gap : null,
    groups: [...groups.values()],
    emissionsKg: sum.kg,
    previewedLines: sum.previewedLines,
    hasPreview,
    countedLines: sum.countedLines,
    notInPreviewCount: sum.missing.length,
    unresolvedSourceCount,
    incompleteCount: sum.incomplete.length,
    missingReadingCount,
    awaitingConfirmationCount,
    needsReentryCount,
    stoppedEntryCount,
    netKg: storedKg === null || !hasPreview ? null : storedKg - sum.kg,
    netIsUpperBound: displacedTripGaps.length > 0 || sum.missing.length > 0 || sum.incomplete.length > 0,
  };
}

/** A group's amount is a floor when a line has records without a reading or a component is left out of the preview. */
export function groupIsPartial(group: Pick<Co2eGroupStep, "incomplete" | "notInPreview">): boolean {
  return group.incomplete || group.notInPreview.length > 0;
}

export function stepNote(step: Co2eLineStep | Co2eGroupStep): string | null {
  if (!step.incomplete) return null;
  const reasons = [
    step.missingReading && "some records have no reading",
    step.awaitingConfirmation && "a manual entry awaits confirmation",
    step.needsReentry && "a manual entry must be entered again",
    step.stoppedEntry && "a manual entry no longer counts",
  ].filter(Boolean).join(" and ");
  return [reasons && `${reasons[0].toUpperCase()}${reasons.slice(1)}, so this is a partial amount.`,
    step.missingVehicle && MISSING_VEHICLE_REASON, step.unmappedTrips && UNMAPPED_TRIP_REASON].filter(Boolean).join(" ") || null;
}

type Co2eBound = "lower" | "upper";

/** Format a preview amount at the displayed precision, preserving its bound when present. */
export function co2eText(kg: number, bound?: Co2eBound): string {
  if (!bound) return formatCo2ePreview(kg);
  const roundsAwayFromZero = bound === "lower" ? kg < 0 : kg > 0;
  const absKg = Math.abs(kg);
  const inTonnes = absKg >= KG_PER_TONNE ||
    (roundsAwayFromZero && absKg > KG_PER_TONNE - KG_DISPLAY_INCREMENT);
  if (inTonnes) {
    // Round at tonne precision in kg first, before division can erase a fractional kg.
    const round = bound === "lower" ? Math.floor : Math.ceil;
    const tonnes = round(kg / TONNE_DISPLAY_INCREMENT_KG) * TONNE_DISPLAY_INCREMENT_KG / KG_PER_TONNE;
    return `${tonnes.toLocaleString(undefined, { maximumFractionDigits: CO2E_TONNES_MAX_FRACTION_DIGITS })} t CO₂e`;
  }
  const amount = kg.toLocaleString(undefined, {
    maximumFractionDigits: CO2E_PREVIEW_KG_FRACTION_DIGITS,
    roundingMode: bound === "lower" ? "floor" : "ceil",
    signDisplay: "negative",
  });
  return `${amount} kg CO₂e`;
}

/** The figure without its unit label: "4.278 t", "302.3 kg". */
export function co2eAmount(kg: number, bound?: Co2eBound): string {
  return co2eText(kg, bound).replace(" CO₂e", "");
}

/**
 * The signed contribution of a component or group in the balance's direction.
 * A partial amount (some records have no reading) reads "at least 4.2 kg".
 */
export function co2eContributionText(
  kg: number,
  balance: Pick<Co2eBalance, "storedKg">,
  { short = false, partial = false }: { short?: boolean; partial?: boolean } = {},
): string {
  if (partial) return `at least ${(short ? co2eAmount : co2eText)(Math.abs(kg), "lower")}`;
  const contribution = balance.storedKg === null ? kg : -kg;
  const amount = (short ? co2eAmount : co2eText)(Math.abs(contribution));
  return contribution < 0 ? `−${amount}` : amount;
}

/**
 * The second line under CO₂e stored in the credit batch's key numbers:
 * the net after emissions, or the emissions alone when there is no stored
 * figure. Null when no component has a preview yet (nothing to say).
 */
export function netPreviewLine(balance: Pick<Co2eBalance, "netKg" | "netIsUpperBound" | "emissionsKg" | "hasPreview" | "displacedTripGaps">): string | null {
  if (!balance.hasPreview) {
    const trips = displacedTripCount(balance);
    if (trips === 0) return null;
    return trips === 1 ? "One sent delivery trip is not in the preview" : `${trips} sent delivery trips are not in the preview`;
  }
  const figure = netText(balance) ?? emissionsText(balance);
  return figure === null ? null : `${figure.replace(" CO₂e", "")} ${balance.netKg === null ? "emissions" : "after emissions"} (preview)`;
}

/** The net figure with its bound: "at most 4.278 t CO₂e" when lines are left out. */
export function netText(balance: Pick<Co2eBalance, "netKg" | "netIsUpperBound">): string | null {
  if (balance.netKg === null) return null;
  return balance.netIsUpperBound ? `at most ${co2eText(balance.netKg, "upper")}` : co2eText(balance.netKg);
}

/** The previewed emissions with their bound: "at least 302.3 kg CO₂e" when lines are left out. */
export function emissionsText(balance: Pick<Co2eBalance, "emissionsKg" | "netIsUpperBound" | "hasPreview">): string | null {
  if (!balance.hasPreview) return null;
  return balance.netIsUpperBound ? `at least ${co2eText(balance.emissionsKg, "lower")}` : co2eText(balance.emissionsKg);
}

/** Share of CO₂e stored the emissions take, as a whole percent ("7%"), or "<1%". */
export function shareOfStored(kg: number, storedKg: number | null): string | null {
  if (storedKg === null || storedKg <= 0) return null;
  const percent = (kg / storedKg) * PERCENT;
  if (percent > 0 && percent < 1) return "<1%";
  return `${Math.round(percent)}%`;
}

/** "9 components": the Emissions tab calls a line a component. */
export function componentCountText(count: number): string {
  return `${count} ${count === 1 ? "component" : "components"}`;
}

/** "One component has" / "3 components have": the verb agrees with the count; "1 component has" mid-sentence. */
function componentsHave(count: number, { first = true }: { first?: boolean } = {}): string {
  if (count === 1) return first ? "One component has" : "1 component has";
  return `${count} components have`;
}

function previewGap(line: EmissionLine): "missingReading" | "conversion" | "unresolvedSource" | "noPreview" {
  if (line.hasUnresolvedAutomaticSource) return "unresolvedSource";
  const { records } = line;
  if (records && !records.figure && (records.count > 0 || records.hasMissingReadings)) return "missingReading";
  if (line.total || line.automaticFigure || countingValueEntryCount(line) > 0) {
    return "conversion";
  }
  return "noPreview";
}

const isManualOnlyGap = (step: Co2eLineStep) =>
  (step.awaitingConfirmation || step.needsReentry || step.stoppedEntry) && previewGap(step.line) === "noPreview";

/** Lines left out of the preview whose only stated reason is a stopped or outstanding manual entry. */
function manualOnlyGapCount(balance: Pick<Co2eBalance, "groups">): number {
  return balance.groups.reduce((total, group) => total + group.notInPreview.filter(isManualOnlyGap).length, 0);
}

/** The manual-entry reasons, in the sentence's "N components have ..." form; each count adds one phrase. */
function pushManualEntryReasons(reasons: string[], balance: Pick<Co2eBalance, "awaitingConfirmationCount" | "needsReentryCount" | "stoppedEntryCount">): void {
  for (const [count, singular, plural] of [
    [balance.awaitingConfirmationCount, "a manual entry awaiting confirmation", "manual entries awaiting confirmation"],
    [balance.needsReentryCount, "a manual entry that must be entered again", "manual entries that must be entered again"],
    [balance.stoppedEntryCount, "a manual entry that no longer counts", "manual entries that no longer count"],
  ] as const) {
    if (count) reasons.push(`${componentsHave(count, { first: reasons.length === 0 })} ${count === 1 ? singular : plural}`);
  }
}

function noPreviewSentence(balance: Co2eBalance): string {
  let missingReadings = 0;
  let conversionGaps = 0;
  const { unresolvedSourceCount } = balance;
  for (const group of balance.groups) {
    for (const { line } of group.notInPreview) {
      const gap = previewGap(line);
      if (gap === "missingReading") missingReadings++;
      if (gap === "conversion") conversionGaps++;
    }
  }
  const otherGaps = balance.notInPreviewCount - missingReadings - conversionGaps - unresolvedSourceCount - manualOnlyGapCount(balance);
  const reasons: string[] = [];
  if (missingReadings) reasons.push(`${componentsHave(missingReadings)} records without a reading`);
  if (conversionGaps) {
    const components = reasons.length === 0 && conversionGaps === 1 ? "One component" : componentCountText(conversionGaps);
    reasons.push(`${components} cannot be converted`);
  }
  if (otherGaps) reasons.push(`${componentsHave(otherGaps, { first: reasons.length === 0 })} no preview`);
  pushManualEntryReasons(reasons, balance);
  return [
    reasons.length ? `${reasons.join(" and ")}.` : null,
    unresolvedSourceCount === 1 ? UNRESOLVED_SOURCE_REASON : null,
    unresolvedSourceCount > 1 ? `${componentCountText(unresolvedSourceCount)} have automatic sources that need review.` : null,
  ].filter(Boolean).join(" ");
}

/** The delivery trips sent on a component the template can no longer take them on, as a reason in the sentence. */
function displacedTripsReason(balance: Pick<Co2eBalance, "displacedTripGaps">, { first }: { first: boolean }): string | null {
  const trips = displacedTripCount(balance);
  if (trips === 0) return null;
  return trips === 1 ? `${first ? "One" : "1"} delivery trip is not in this preview` : `${trips} delivery trips are not in this preview`;
}

function displacedTripCount(balance: Pick<Co2eBalance, "displacedTripGaps">): number {
  return balance.displacedTripGaps.reduce((total, gap) => total + gap.tripCount, 0);
}

/** Nothing recorded and no sent trip left out: the empty state. A gap alone is not empty, though `countedLines` stays 0. */
export function isEmptyBalance(balance: Pick<Co2eBalance, "countedLines" | "displacedTripGaps">): boolean {
  return balance.countedLines === 0 && balance.displacedTripGaps.length === 0;
}

/** One sentence under the net figure: how it is made, in the batch's own numbers. */
export function balanceSentence(balance: Co2eBalance): string | null {
  if (isEmptyBalance(balance)) return "No emissions recorded yet.";
  if (!balance.hasPreview) return noPreviewSentence(balance);
  const emissions = emissionsText(balance);
  if (emissions === null) return null;
  const { unresolvedSourceCount } = balance;
  const noPreview = balance.notInPreviewCount - unresolvedSourceCount - manualOnlyGapCount(balance);
  const reasons = [
    noPreview > 0 ? `${componentsHave(noPreview)} no preview` : null,
    balance.missingReadingCount ? `${componentsHave(balance.missingReadingCount, { first: noPreview === 0 })} records without a reading` : null,
  ].filter((reason) => reason !== null);
  if (unresolvedSourceCount === 1) {
    reasons.push(`${reasons.length === 0 ? "One" : "1"} component's automatic source needs review`);
  } else if (unresolvedSourceCount > 1) {
    reasons.push(`${componentCountText(unresolvedSourceCount)} have automatic sources that need review`);
  }
  pushManualEntryReasons(reasons, balance);
  const trips = displacedTripsReason(balance, { first: reasons.length === 0 });
  if (trips) reasons.push(trips);
  const consequence = balance.storedKg === null ? "so emissions could be higher" : "so the net can only be lower";
  const bound = reasons.length ? ` ${reasons.join(" and ")}, ${consequence}.` : "";
  if (balance.storedKg === null) return `${componentCountText(balance.previewedLines)} with a preview.${bound}`;
  return `${co2eText(balance.storedKg)} stored, less ${emissions} from ${componentCountText(balance.previewedLines)}.${bound}`;
}

/** Additional detail for a component that sits in "Not in preview", or null when the label says it all. */
export function notInPreviewReason(line: EmissionLine): string | null {
  if (lineCo2eKg(line) !== null) return null;
  const { awaitingConfirmation, needsReentry, stoppedEntry, missingVehicle, unmappedTrips } = co2eFloorReasons(line);
  return [
    gapReason(line),
    missingVehicle && MISSING_VEHICLE_REASON,
    unmappedTrips && UNMAPPED_TRIP_REASON,
    awaitingConfirmation && "A manual entry awaits confirmation.",
    needsReentry && "A manual entry must be entered again.",
    stoppedEntry && "A manual entry no longer counts.",
  ].filter(Boolean).join(" ") || null;
}

function gapReason(line: EmissionLine): string | null {
  const gap = previewGap(line);
  if (gap === "unresolvedSource") return UNRESOLVED_SOURCE_REASON;
  if (gap === "missingReading") return "Its records have no reading yet.";
  if (line.co2eFactor && gap === "conversion") return "The activity could not be converted using the template's factor.";
  return null;
}
