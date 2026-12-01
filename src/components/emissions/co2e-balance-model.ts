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
import { carbonEstimateGap } from "@/lib/certification/carbon-estimate-gap";
import { activityUsesUnappliedMass, countsInBatchCo2ePreview, lineCo2eKg, sumBatchCo2ePreview } from "@/lib/certification/emission-co2e-preview";
import { CO2E_PREVIEW_KG_FRACTION_DIGITS, CO2E_TONNES_MAX_FRACTION_DIGITS, formatCo2ePreview } from "@/lib/format-utils";
import { countingValueEntryCount, type EmissionLine } from "./emission-line-display";

const KG_PER_TONNE = 1000;
const KG_DISPLAY_INCREMENT = 10 ** -CO2E_PREVIEW_KG_FRACTION_DIGITS;
const TONNE_DISPLAY_INCREMENT_KG = KG_PER_TONNE / 10 ** CO2E_TONNES_MAX_FRACTION_DIGITS;
const PERCENT = 100;
export const NOT_IN_PREVIEW_LABEL = "Not in preview";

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

export interface Co2eLineStep {
  componentId: string;
  label: string;
  line: EmissionLine;
  /** The line's CO₂e preview, or null when recorded activity cannot be previewed. */
  kg: number | null;
  incomplete: boolean;
  /** Why the amount is a floor: records without a reading. */
  missingReading: boolean;
  /** Why the amount is a floor: a manual entry waits for confirmation. */
  awaitingConfirmation: boolean;
}

export interface Co2eGroupStep {
  key: string;
  label: string;
  /** Sum of the group's previewed lines. */
  kg: number;
  incomplete: boolean;
  missingReading: boolean;
  awaitingConfirmation: boolean;
  /** Lines with a preview, in template order. */
  lines: Co2eLineStep[];
  /** Lines with recorded activity and no preview. */
  notInPreview: Co2eLineStep[];
}

export interface Co2eBalance {
  storedKg: number | null;
  storedGap: string | null;
  groups: Co2eGroupStep[];
  emissionsKg: number;
  previewedLines: number;
  hasPreview: boolean;
  /** Previewed lines plus lines with activity that could not be previewed. */
  countedLines: number;
  notInPreviewCount: number;
  /** Previewed lines with a known amount and readings or entries still outstanding. */
  incompleteCount: number;
  /** Of those, the lines with records without a reading, and the lines with a manual entry awaiting confirmation (a line can be both). */
  missingReadingCount: number;
  awaitingConfirmationCount: number;
  /** Stored less the previewed emissions; null without a stored figure or without any previewed emission line. */
  netKg: number | null;
  /** True when a recorded line has an incomplete or missing preview: the net can only be lower. */
  netIsUpperBound: boolean;
}

/** Why a previewed line's amount is only a floor; mirrors the floor rule in `sumBatchCo2ePreview`. */
function floorReasons(line: EmissionLine, incomplete: boolean): { missingReading: boolean; awaitingConfirmation: boolean } {
  if (!incomplete) return { missingReading: false, awaitingConfirmation: false };
  const awaitingConfirmation = line.state === "needsReview" && line.entries.some((entry) => entry.kind === "value" && !entry.counts);
  const unread = !!(line.records?.hasMissingReadings || (!line.automaticFigure && line.records?.count));
  // A floor with no other reason still comes from its records.
  return { missingReading: unread || !awaitingConfirmation, awaitingConfirmation };
}

export function buildCo2eBalance(lines: readonly EmissionLine[], stored: Co2eStored): Co2eBalance {
  const sum = sumBatchCo2ePreview(lines);
  const incompleteIds = new Set(sum.incomplete);
  const groups = new Map<string, Co2eGroupStep>();
  let missingReadingCount = 0;
  let awaitingConfirmationCount = 0;
  for (const line of lines) {
    if (!countsInBatchCo2ePreview(line)) continue;
    const kg = lineCo2eKg(line);
    const incomplete = incompleteIds.has(line.componentId);
    // A complete zero needs no step. Keep a recorded zero when it is only a floor.
    if (kg === 0 && !incomplete) continue;
    const group = groups.get(line.groupKey) ?? { key: line.groupKey, label: line.groupName, kg: 0, incomplete: false, missingReading: false, awaitingConfirmation: false, lines: [], notInPreview: [] };
    const reasons = floorReasons(line, incomplete);
    const step: Co2eLineStep = { componentId: line.componentId, label: line.displayName, line, kg, incomplete, ...reasons };
    group.incomplete ||= incomplete;
    group.missingReading ||= reasons.missingReading;
    group.awaitingConfirmation ||= reasons.awaitingConfirmation;
    if (reasons.missingReading) missingReadingCount++;
    if (reasons.awaitingConfirmation) awaitingConfirmationCount++;
    if (kg === null) group.notInPreview.push(step);
    else {
      group.lines.push(step);
      group.kg += kg;
    }
    groups.set(line.groupKey, group);
  }
  const storedKg = stored.tonnes === null ? null : stored.tonnes * KG_PER_TONNE;
  const hasPreview = sum.previewedLines > 0;
  return {
    storedKg,
    storedGap: storedKg === null ? stored.gap : null,
    groups: [...groups.values()],
    emissionsKg: sum.kg,
    previewedLines: sum.previewedLines,
    hasPreview,
    countedLines: sum.countedLines,
    notInPreviewCount: sum.missing.length,
    incompleteCount: sum.incomplete.length,
    missingReadingCount,
    awaitingConfirmationCount,
    netKg: storedKg === null || !hasPreview ? null : storedKg - sum.kg,
    netIsUpperBound: sum.missing.length > 0 || sum.incomplete.length > 0,
  };
}

/** A group's amount is a floor when a line has records without a reading or a component is left out of the preview. */
export function groupIsPartial(group: Pick<Co2eGroupStep, "incomplete" | "notInPreview">): boolean {
  return group.incomplete || group.notInPreview.length > 0;
}

export function stepNote(step: Co2eLineStep | Co2eGroupStep): string | null {
  if (!step.incomplete) return null;
  if (step.missingReading && step.awaitingConfirmation) return "Some records have no reading and a manual entry awaits confirmation, so this is a partial amount.";
  if (step.awaitingConfirmation) return "A manual entry awaits confirmation, so this is a partial amount.";
  return "Some records have no reading, so this is a partial amount.";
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
export function netPreviewLine(balance: Pick<Co2eBalance, "netKg" | "netIsUpperBound" | "emissionsKg" | "hasPreview">): string | null {
  if (!balance.hasPreview) return null;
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

function previewGap(line: EmissionLine): "missingReading" | "conversion" | "noPreview" {
  const { records } = line;
  if (records && !records.figure && (records.count > 0 || records.hasMissingReadings)) return "missingReading";
  if (!activityUsesUnappliedMass(line) && (line.total || line.automaticFigure || countingValueEntryCount(line) > 0)) {
    return "conversion";
  }
  return "noPreview";
}

function noPreviewSentence(balance: Co2eBalance): string {
  let missingReadings = 0;
  let conversionGaps = 0;
  for (const group of balance.groups) {
    for (const { line } of group.notInPreview) {
      const gap = previewGap(line);
      if (gap === "missingReading") missingReadings++;
      if (gap === "conversion") conversionGaps++;
    }
  }
  const otherGaps = balance.notInPreviewCount - missingReadings - conversionGaps;
  const reasons: string[] = [];
  if (missingReadings) reasons.push(`${componentsHave(missingReadings)} records without a reading`);
  if (conversionGaps) {
    const components = reasons.length === 0 && conversionGaps === 1 ? "One component" : componentCountText(conversionGaps);
    reasons.push(`${components} cannot be converted`);
  }
  if (otherGaps) reasons.push(`${componentsHave(otherGaps, { first: reasons.length === 0 })} no preview`);
  return `${reasons.join(" and ")}.`;
}

/** One sentence under the net figure: how it is made, in the batch's own numbers. */
export function balanceSentence(balance: Co2eBalance): string | null {
  if (balance.countedLines === 0) return "No emissions recorded yet.";
  if (!balance.hasPreview) return noPreviewSentence(balance);
  const emissions = emissionsText(balance);
  if (emissions === null) return null;
  const reasons = [
    balance.notInPreviewCount ? `${componentsHave(balance.notInPreviewCount)} no preview` : null,
    balance.missingReadingCount ? `${componentsHave(balance.missingReadingCount, { first: balance.notInPreviewCount === 0 })} records without a reading` : null,
    balance.awaitingConfirmationCount
      ? `${componentsHave(balance.awaitingConfirmationCount, { first: balance.notInPreviewCount === 0 && balance.missingReadingCount === 0 })} ${balance.awaitingConfirmationCount === 1 ? "a manual entry" : "manual entries"} awaiting confirmation`
      : null,
  ].filter((reason) => reason !== null);
  const consequence = balance.storedKg === null ? "so emissions could be higher" : "so the net can only be lower";
  const bound = reasons.length ? ` ${reasons.join(" and ")}, ${consequence}.` : "";
  if (balance.storedKg === null) return `${componentCountText(balance.previewedLines)} with a preview.${bound}`;
  return `${co2eText(balance.storedKg)} stored, less ${emissions} from ${componentCountText(balance.previewedLines)}.${bound}`;
}

/** Additional detail for a component that sits in "Not in preview", or null when the label says it all. */
export function notInPreviewReason(line: EmissionLine): string | null {
  if (line.contract?.automaticSource === "safety-margin") {
    return "The tab shows the produced dry mass, but Isometric applies the factor to the applied mass.";
  }
  if (line.contract?.automaticSource === "delivery-transport") {
    return "The tab shows the delivered load, but Isometric counts the applied load.";
  }
  const gap = previewGap(line);
  if (gap === "missingReading") return "Its records have no reading yet.";
  if (line.co2eFactor && gap === "conversion") return "The activity could not be converted using the template's factor.";
  return null;
}
