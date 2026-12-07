/**
 * Pure: a credit batch's CO₂e balance for the waterfall (#1723).
 * CO₂e stored from the batch's stored preview, less each emission line's
 * CO₂e preview at the template's fixed factor (`lineCo2eKg`,
 * `sumBatchCo2ePreview`), gives the net preview. Nothing is estimated here:
 * a line with recorded activity that cannot be converted is named "not in preview" in
 * its group. Missing, incomplete or blank components make the emissions a
 * floor and the net an upper bound; figures stay plain and the one reason
 * line (`balanceSentence`) says what is missing.
 */
import type { ApplicationCo2eStoredPreview, CreditBatchCo2eStoredPreview } from "@/data-access/credit-batch-accounting-types";
import type { DisplacedTripGap as ReadModelDisplacedTripGap } from "@/lib/read-models/batches-emission-lines";
import { carbonEstimateGap } from "@/lib/certification/carbon-estimate-gap";
import { co2eFloorReasons, countsInBatchCo2ePreview, lineCo2eKg, sumBatchCo2ePreview, type Co2eFloorReasons } from "@/lib/certification/emission-co2e-preview";
import { formatCo2ePreview } from "@/lib/format-utils";
import { countingValueEntryCount, NOT_HELD, NOT_HELD_READ_ONLY, type EmissionLine } from "./emission-line-display";

const KG_PER_TONNE = 1000;
const PERCENT = 100;
export const NOT_IN_PREVIEW_LABEL = "Not in preview";
const UNRESOLVED_SOURCE_REASON = "The component's automatic source needs review.";
const MISSING_VEHICLE_REASON = "A delivery has no vehicle. Select one on the delivery.";
const UNMAPPED_TRIP_REASON = "A delivery's vehicle type has no component. Map it in the Removal template setup.";
const NO_FLOOR_REASONS: Co2eFloorReasons = {
  missingVehicle: false, unmappedTrips: false, missingReading: false, awaitingConfirmation: false, needsReentry: false, stoppedEntry: false,
};

/**
 * A current component the Removal needs that has nothing recorded. Mirrors the
 * rule in `deriveBatchEmissionLines` without its `entriesCanSubmit` gate, which
 * the batch tab may not have: the blocker alone would miss an empty component
 * with an automatic source (delivery transport with no trips).
 */
export function isBlankRequiredLine(line: Pick<EmissionLine, "state" | "contract" | "blocker"> & { removedFromTemplate?: boolean }): boolean {
  return !line.removedFromTemplate && line.state === "empty"
    && (line.blocker?.code === "lineHasNoSource" || (line.contract?.scope === "operating" && line.contract.entryPolicy !== "none"));
}

/** A delivery line kept only because its sent trips are left out of the preview, with no records or entries of its own: the warning names those trips, so the line is a trip cause. */
function isRetainedDisplacedLine(line: EmissionLine): boolean {
  const { records } = line;
  return records?.source === "deliveries" && records.displacedTrips === true && records.count === 0
    && !records.countedOn?.length && countingValueEntryCount(line) === 0;
}

/** Applications no Removal holds yet: CO₂e stored counts them, the net does not (#1779). */
export interface NotInRemoval {
  applicationIds: readonly string[];
  /** Their CO₂e stored, or null when it is not known. */
  tonnes: number | null;
  /** A read-only batch says "not in any Removal": no Removal can take them. */
  readOnly: boolean;
  /** No Removal holds any application: there is no stored side, so no net. */
  allOutside: boolean;
}

/** What the batch page knows about the stored side of the net: the figure, or why there is none. */
export interface Co2eStored {
  /** CO₂e stored of the applications a Removal holds: what the Removals send. */
  tonnes: number | null;
  /** The existing missing-value wording when there is no figure ("Missing: ..."). */
  gap: string | null;
  /** Null when every application is in a Removal. */
  notInRemoval?: NotInRemoval | null;
}

/**
 * The stored side of the net: only applications a Removal holds (#1779). With
 * none held there is no stored side: a 0 kg column would make a negative net
 * the rest state of every new batch, so the balance shows the emissions alone.
 * The gap names the held applications' missing inputs; a batch-wide gate (no
 * per-application results) keeps the batch's own list.
 */
export function co2eStoredOf(batch: {
  co2eStoredPreview?: Pick<CreditBatchCo2eStoredPreview, "missingInputs" | "heldCo2eStoredTonnes" | "notInRemoval">
    & { applicationResults?: readonly Pick<ApplicationCo2eStoredPreview, "applicationId" | "missingInputs">[] } | null;
}, { readOnly = false }: { readOnly?: boolean } = {}): Co2eStored {
  const preview = batch.co2eStoredPreview;
  const outside = preview?.notInRemoval;
  const outsideIds = new Set(outside?.applicationIds ?? []);
  const results = preview?.applicationResults ?? [];
  const held = results.filter((result) => !outsideIds.has(result.applicationId));
  // Also behind a batch-wide gate: with nothing held there is no stored side to wait for.
  const allOutside = outside?.allOutside ?? false;
  const missing = results.length === 0 ? preview?.missingInputs ?? [] : [...new Set(held.flatMap((result) => result.missingInputs))];
  return {
    tonnes: allOutside ? null : preview?.heldCo2eStoredTonnes ?? null,
    gap: allOutside ? null : carbonEstimateGap(missing),
    notInRemoval: outside && outside.applicationIds.length > 0
      ? { applicationIds: outside.applicationIds, tonnes: outside.co2eStoredTonnes, readOnly, allOutside }
      : null,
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
  /** CO₂e stored of the applications a Removal holds: the stored side of the net. */
  storedKg: number | null;
  storedGap: string | null;
  /** Applications outside any Removal, left out of `storedKg` (#1779). */
  notInRemoval: NotInRemoval | null;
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
  /** Current, non-removed lines the Removal needs that have nothing recorded: a blank component, not a confirmed zero. */
  blankCount: number;
  /** Sent delivery trips with no vehicle, and trips whose vehicle type has no component. Each trip counts once. */
  unownedTrips: { missingVehicle: number; unmappedType: number };
  /** Stored less the previewed emissions; null without a stored figure or without any previewed emission line. */
  netKg: number | null;
  /** Why the net can only be lower: components without figures, delivery trips the preview cannot place, or both. */
  netLowerCauses: { components: boolean; trips: boolean };
  /** True when a recorded line has an incomplete or missing preview, a required component is blank, or a sent delivery trip is left out: the net can only be lower. Always `netLowerCauses.components || netLowerCauses.trips`. */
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
  let blankCount = 0;
  const unownedTrips = { missingVehicle: 0, unmappedType: 0 };
  for (const line of lines) {
    // A line with records (even without readings) is a preview gap, not a blank component.
    if (!countsInBatchCo2ePreview(line)) {
      if (isBlankRequiredLine(line) && !isRetainedDisplacedLine(line)) blankCount++;
      continue;
    }
    // The same trips are counted on every delivery component, so take the largest count, not the sum.
    unownedTrips.missingVehicle = Math.max(unownedTrips.missingVehicle, line.records?.unownedDeliveryCounts?.missingVehicle ?? 0);
    unownedTrips.unmappedType = Math.max(unownedTrips.unmappedType, line.records?.unownedDeliveryCounts?.unmappedType ?? 0);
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
  const trips = displacedTripGaps.length > 0 || unownedTrips.missingVehicle > 0 || unownedTrips.unmappedType > 0;
  const gapSteps = [...groups.values()].flatMap((group) => [...group.lines.filter((step) => step.incomplete), ...group.notInPreview]);
  const netLowerCauses = { components: blankCount > 0 || gapSteps.some(stepHasComponentCause), trips };
  const storedKg = stored.tonnes === null ? null : stored.tonnes * KG_PER_TONNE;
  const hasPreview = sum.previewedLines > 0;
  return {
    displacedTripGaps,
    storedKg,
    storedGap: storedKg === null ? stored.gap : null,
    notInRemoval: stored.notInRemoval ?? null,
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
    blankCount,
    unownedTrips,
    netKg: storedKg === null || !hasPreview ? null : storedKg - sum.kg,
    netLowerCauses,
    netIsUpperBound: netLowerCauses.components || netLowerCauses.trips,
  };
}

/**
 * A line whose only reason is a delivery trip with no vehicle or no component:
 * a trip cause, not a component one. A manual-entry or reading reason, or any
 * preview gap beyond plain "no preview" (conversion, reading, source), is a
 * component cause that assigning the vehicle would not clear.
 */
function isTripOnlyGap(step: Co2eLineStep): boolean {
  const retained = isRetainedDisplacedLine(step.line);
  if (!(step.missingVehicle || step.unmappedTrips || retained)) return false;
  if (step.missingReading || step.awaitingConfirmation || step.needsReentry || step.stoppedEntry) return false;
  return retained || step.kg !== null || previewGap(step.line) === "noPreview";
}

const stepHasComponentCause = (step: Co2eLineStep) => !isTripOnlyGap(step);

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

/** " in Removals" while some applications are left out of the stored side, else "": one check for every place that names it. */
export function storedQualifier(balance: Pick<Co2eBalance, "notInRemoval">): string {
  return balance.notInRemoval ? " in Removals" : "";
}

/** The stored column's name: "CO₂e stored in Removals" once some applications are left out of it. */
export function storedLabel(balance: Pick<Co2eBalance, "notInRemoval">): string {
  return `CO₂e stored${storedQualifier(balance)}`;
}

/**
 * The one line naming applications the stored side leaves out because no
 * Removal holds them: "1 application (182.2 kg CO₂e stored) is not in a Removal
 * yet." Read-only batches say "is not in any Removal." The amount is left out
 * when it is not known or when no application is in a Removal. Null when every application is in a Removal.
 */
export function notInRemovalLine(balance: Pick<Co2eBalance, "notInRemoval">): string | null {
  const outside = balance.notInRemoval;
  if (!outside || outside.applicationIds.length === 0) return null;
  const count = outside.applicationIds.length;
  const one = count === 1;
  // With every application left out the amount is the whole batch's, which the key number already shows.
  const stored = outside.tonnes === null || outside.allOutside ? "" : ` (${co2eText(outside.tonnes * KG_PER_TONNE)} stored)`;
  const where = outside.readOnly ? NOT_HELD_READ_ONLY : NOT_HELD;
  return `${count} ${one ? "application" : "applications"}${stored} ${one ? "is" : "are"} ${where[0].toLowerCase()}${where.slice(1)}.`;
}

/** Format a preview amount at the displayed precision. */
export function co2eText(kg: number): string {
  return formatCo2ePreview(kg);
}

/** The figure without its unit label: "4.278 t", "302.3 kg". */
export function co2eAmount(kg: number): string {
  return co2eText(kg).replace(" CO₂e", "");
}

/**
 * The signed contribution of a component or group in the balance's direction.
 * A partial amount reads like any other; the reason line says it is partial.
 */
export function co2eContributionText(
  kg: number,
  balance: Pick<Co2eBalance, "storedKg">,
  { short = false }: { short?: boolean } = {},
): string {
  const contribution = balance.storedKg === null ? kg : -kg;
  const amount = (short ? co2eAmount : co2eText)(Math.abs(contribution));
  return contribution < 0 ? `−${amount}` : amount;
}

/**
 * The second line under CO₂e stored in the credit batch's key numbers:
 * the net after emissions, or the emissions alone when there is no stored
 * figure. Null when no component has a preview yet (nothing to say).
 */
export function netPreviewLine(balance: Pick<Co2eBalance, "netKg" | "emissionsKg" | "hasPreview" | "displacedTripGaps" | "notInRemoval">): string | null {
  if (!balance.hasPreview) {
    const trips = displacedTripCount(balance);
    if (trips === 0) return null;
    return trips === 1 ? "One sent delivery trip is not in the preview" : `${trips} sent delivery trips are not in the preview`;
  }
  const figure = netText(balance) ?? emissionsText(balance);
  // While applications are left out, the net names its basis so it does not read as the whole batch's.
  const basis = balance.netKg === null ? "emissions" : `${storedQualifier(balance)} after emissions`.trimStart();
  return figure === null ? null : `${figure.replace(" CO₂e", "")} ${basis} (preview)`;
}

/** The net figure: "4.278 t CO₂e". Plain even when lines are left out; `balanceSentence` says what is missing. */
export function netText(balance: Pick<Co2eBalance, "netKg">): string | null {
  return balance.netKg === null ? null : co2eText(balance.netKg);
}

/** The previewed emissions: "302.3 kg CO₂e". Plain even when lines are left out. */
export function emissionsText(balance: Pick<Co2eBalance, "emissionsKg" | "hasPreview">): string | null {
  return balance.hasPreview ? co2eText(balance.emissionsKg) : null;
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

/** Lines left out of the preview whose only reason is an unowned delivery trip: the sentence names them as trips. */
function tripOnlyGapCount(balance: Pick<Co2eBalance, "groups">): number {
  return balance.groups.reduce((total, group) => total + group.notInPreview.filter(isTripOnlyGap).length, 0);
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

/** Blank required components, in the sentence's "N components have ..." form. */
function pushBlankReason(reasons: string[], balance: Pick<Co2eBalance, "blankCount">): void {
  if (balance.blankCount) reasons.push(`${componentsHave(balance.blankCount, { first: reasons.length === 0 })} nothing recorded yet`);
}

/** Trips left out because no vehicle or no component takes them, as "N delivery trips have ..." reasons. */
function pushUnownedTripReasons(reasons: string[], balance: Pick<Co2eBalance, "unownedTrips">): void {
  for (const [count, what] of [
    [balance.unownedTrips.missingVehicle, "no vehicle"],
    [balance.unownedTrips.unmappedType, "a vehicle type with no component"],
  ] as const) {
    if (!count) continue;
    const first = reasons.length === 0;
    reasons.push(count === 1 ? `${first ? "One" : "1"} delivery trip has ${what}` : `${count} delivery trips have ${what}`);
  }
}

function noPreviewSentence(balance: Co2eBalance): string {
  let missingReadings = 0;
  let conversionGaps = 0;
  const { unresolvedSourceCount } = balance;
  for (const group of balance.groups) {
    for (const step of group.notInPreview) {
      // Trip-only gaps are counted once, as trips, below.
      if (isTripOnlyGap(step)) continue;
      const gap = previewGap(step.line);
      if (gap === "missingReading") missingReadings++;
      if (gap === "conversion") conversionGaps++;
    }
  }
  const otherGaps = balance.notInPreviewCount - missingReadings - conversionGaps - unresolvedSourceCount - manualOnlyGapCount(balance) - tripOnlyGapCount(balance);
  const reasons: string[] = [];
  if (missingReadings) reasons.push(`${componentsHave(missingReadings)} records without a reading`);
  if (conversionGaps) {
    const components = reasons.length === 0 && conversionGaps === 1 ? "One component" : componentCountText(conversionGaps);
    reasons.push(`${components} cannot be converted`);
  }
  if (otherGaps) reasons.push(`${componentsHave(otherGaps, { first: reasons.length === 0 })} no preview`);
  pushManualEntryReasons(reasons, balance);
  pushBlankReason(reasons, balance);
  pushUnownedTripReasons(reasons, balance);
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

/** One sentence under the net figure: how it is made, in the batch's own numbers, then the applications it leaves out. */
export function balanceSentence(balance: Co2eBalance): string | null {
  const outside = notInRemovalLine(balance);
  const sentence = howTheNetIsMade(balance);
  return outside ? [sentence, outside].filter(Boolean).join(" ") : sentence;
}

function howTheNetIsMade(balance: Co2eBalance): string | null {
  if (isEmptyBalance(balance)) return "No emissions recorded yet.";
  if (!balance.hasPreview) return noPreviewSentence(balance);
  const emissions = emissionsText(balance);
  if (emissions === null) return null;
  const { unresolvedSourceCount } = balance;
  const noPreview = balance.notInPreviewCount - unresolvedSourceCount - manualOnlyGapCount(balance) - tripOnlyGapCount(balance);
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
  pushBlankReason(reasons, balance);
  pushUnownedTripReasons(reasons, balance);
  const trips = displacedTripsReason(balance, { first: reasons.length === 0 });
  if (trips) reasons.push(trips);
  const consequence = balance.storedKg === null ? "so emissions could be higher" : "so the net can only be lower";
  const bound = reasons.length ? ` ${reasons.join(" and ")}, ${consequence}.` : "";
  if (balance.storedKg === null) return `${componentCountText(balance.previewedLines)} with a preview.${bound}`;
  return `${co2eText(balance.storedKg)} stored${storedQualifier(balance)}, less ${emissions} from ${componentCountText(balance.previewedLines)}.${bound}`;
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
