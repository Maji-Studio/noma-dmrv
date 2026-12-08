import type { HeldDeliveryTrip } from "./delivery-transport-ownership";
import type { UnownedDeliveryCounts } from "@/lib/certification/delivery-vehicle-types";
import { lookupDeliveryComponentFromFigures, type DeliveryComponentFigure, type DeliveryComponentFigures } from "./delivery-component-figures";
import { LINE_FILE_MISSING_INSTRUCTION, EMPTY_REMOVAL_LINE, REENTER_EMISSION_ENTRY, ENTRY_FILE_MISSING_INSTRUCTION } from "@/lib/certification/emission-entry-messages";
import { sumFigures, SOURCE_UNITS, UNIT_MISMATCH_COPY, UNIT_MISMATCH_MESSAGE, type EmissionFigure } from "./emission-figures";
import { ownValue } from "@/lib/isometric/semantic-binding-catalog";
import type { AutomaticSourceId } from "@/lib/isometric/template-observations/catalog-sources";
import { effectiveFilePolicy, recordsNeedFile, type FilePolicy } from "@/lib/isometric/template-observations/file-policies";
import { effectiveContract, validateLineSources, type LineContract, type LineSources, type LineSourceProblem } from "@/lib/isometric/template-observations/line-sources";
import type { TemplateDefinition } from "@/lib/isometric/template-observations/types";
import type { EntryCarryDisposition, EntryCarryDestination, EntryRevisionDestination } from "./emission-entry-carry";
import { localEntryFileMissing } from "./emission-entry-evidence";
import { emissionLineBindingDecision } from "./emission-line-binding";
import type { BlockerCopy } from "./removal-template-blockers";
import type { RemovalBlocker } from "./removal-blockers";

export const EMISSION_LINE_STATE_LABELS = {
  filled: "Recorded", empty: "Not recorded", missingEvidence: "File missing",
  needsReview: "Check entry", needsSetup: "Not set up", confirmedZero: "Recorded as zero",
} as const;
export type EmissionLineState = keyof typeof EMISSION_LINE_STATE_LABELS;
export { sumFigures, type EmissionFigure } from "./emission-figures";
export type EmissionRecordSource = "productionRuns" | "transportLegs" | "deliveries" | "applications";
export interface EmissionLineRecords {
  source: EmissionRecordSource;
  count: number;
  /** The production runs counted (production run sources only), so the link lists exactly them. */
  runIds?: readonly string[];
  /** Failed runs among them: counted in the line though they are not batch members. */
  failedRunCount?: number;
  figure: EmissionFigure | null;
  producedDryMass?: EmissionFigure | null;
  hasMissingReadings?: boolean;
  unownedDeliveryCounts?: UnownedDeliveryCounts;
  /** The Emissions filter reads this to hide handled sequestration calculated by Isometric. */
  calculatedBy?: "isometric";
  heldDeliveryTrips?: readonly HeldDeliveryTrip[];
  tripsCountedOn?: readonly CountedOnTrip[];
  /** Delivery trips already sent on this component that the preview leaves out: with a count of 0, the row says so instead of "No deliveries yet". */
  displacedTrips?: boolean;
  /** Records no Removal holds yet, so the row does not count them. */
  notHeld?: readonly string[];
  /** Deliveries with member Removals, none eligible to send their unclaimed trip. */
  noEligibleRemoval?: readonly string[];
  /** Not-held deliveries that several draft Removals use: the first one sent carries the trip. */
  awaitingFirstSend?: readonly string[];
  /** Other credit batches carrying records this batch links; with a count of 0, linked in place of the count. */
  countedOn?: readonly CountedOnBatch[];
}
export interface CountedOnTrip extends CountedOnBatch {
  key: string;
  figure: EmissionFigure;
  recordId: string;
  recordKind: "delivery" | "feedstock";
  label: string;
  date: string;
}
export interface CountedOnBatch { creditBatchId: string; code: string }
const RECORD_SOURCES: Record<AutomaticSourceId, EmissionRecordSource> = {
  "run-genset-diesel": "productionRuns", "run-startup-diesel": "productionRuns",
  "run-electricity": "productionRuns", "feedstock-dry-mass": "productionRuns",
  "biochar-dry-mass": "applications", "safety-margin": "applications",
  "feedstock-transport": "transportLegs", "sample-transport": "transportLegs",
  "delivery-transport": "deliveries", sequestration: "applications",
};
export type EntryOrigin =
  | { carriedFromBatchId: string; carriedFromBatchCode: string }
  | { carriedFromBatchId?: never; carriedFromBatchCode?: never };
export type EmissionLineEntryFact = EntryOrigin & {
  carry?: EntryCarryDisposition;
  reportedIn?: EntryCarryDestination | null;
  revisionOf?: EntryRevisionDestination | null;
  /** The Removal of the entry's own batch that was already sent when the entry was recorded. */
  recordedAfter?: { removalId: string; removalCode: string } | null;
  /** Present on stored entries; the submit step's component table reads them. */
  id?: string;
  /** The day the entry's use happened (YYYY-MM-DD). */
  occurredOn?: string;
  documentCount?: number;
  componentId: string; kind: "value" | "zero"; hasEvidence: boolean;
  isZero?: boolean;
  confirmedForRemovalId?: string | null;
  total: EmissionFigure | null; counts: boolean; reason?: string | null; unitMismatch?: boolean;
}
export interface BatchEmissionAutomaticFacts {
  sentDeliveryTrips?: { code: string; componentId: string }[];
  unownedDeliveryCounts?: UnownedDeliveryCounts;
  deliveryComponentFigures?: DeliveryComponentFigures;
  deliveryComponentById?: Record<string, string>;
  automaticFigures: Partial<Record<AutomaticSourceId, EmissionFigure | null>>;
  /** The other batches counting linked feedstock trips. */
  feedstockTransportCountedOn?: readonly CountedOnBatch[];
  applicationNotHeld?: readonly string[];
  heldDeliveryTrips?: readonly HeldDeliveryTrip[];
  deliveryNoEligibleRemoval?: readonly string[];
  deliveryNotHeld?: readonly string[];
  deliveryAwaitingFirstSend?: readonly string[];
  deliveryTransportCountedOn?: readonly (CountedOnTrip & { deliveryId: string })[];
  feedstockTripsCountedOn?: readonly (CountedOnTrip & { feedstockId: string })[];
  producedDryMass?: EmissionFigure | null;
  automaticSourcesWithMissingReadings?: readonly AutomaticSourceId[];
  automaticRecordCounts?: Partial<Record<AutomaticSourceId, number>>;
  /** Every run the batch's emissions count: members plus failed contributors. */
  emissionRunIds?: readonly string[];
  failedRunCount?: number;
}
export interface BatchEmissionLineFacts extends BatchEmissionAutomaticFacts {
  definition: TemplateDefinition; lineSources: LineSources; problems: readonly LineSourceProblem[];
  enrichmentComplete: boolean;
  entriesCanSubmit?: boolean;
  recordsFileLocked?: boolean;
  recordsFileReplaceable?: boolean;
  lineFiles?: readonly { anchor: { id: string; componentId: string; version: number; retiredAt?: Date | null }; documents: { id: string; fileName: string; version: number }[] }[];
  omittedAutomaticSources?: readonly AutomaticSourceId[];
  entries: readonly EmissionLineEntryFact[];
}

export function componentAutomaticFigure(
  facts: Pick<BatchEmissionLineFacts, "automaticFigures" | "deliveryComponentFigures" | "omittedAutomaticSources">,
  componentId: string, contract: LineContract | undefined,
) {
  const { figure: filteredDelivery } = lookupDeliveryComponentFromFigures(componentId, contract, facts.deliveryComponentFigures);
  return { filteredDelivery, automaticFigure: automaticFigureFor(facts, contract, filteredDelivery) };
}

function automaticFigureFor(
  facts: Pick<BatchEmissionLineFacts, "automaticFigures" | "omittedAutomaticSources">,
  contract: LineContract | undefined, filteredDelivery: DeliveryComponentFigure | undefined,
) {
  return filteredDelivery || contract?.vehicleTypes
    ? filteredDelivery?.magnitude == null ? null : { magnitude: String(filteredDelivery.magnitude), unit: SOURCE_UNITS["delivery-transport"] }
    : contract?.automaticSource && !facts.omittedAutomaticSources?.includes(contract.automaticSource) ? ownValue(facts.automaticFigures, contract.automaticSource) ?? null : null;
}

function deliveryRecordLinks(facts: BatchEmissionAutomaticFacts, componentId: string) {
  const belongs = (id: string) => !facts.deliveryComponentById || ownValue(facts.deliveryComponentById, id) === componentId;
  const trips = facts.deliveryTransportCountedOn?.filter(trip => belongs(trip.deliveryId));
  const heldDeliveryTrips = facts.heldDeliveryTrips?.filter(trip => belongs(trip.deliveryId));
  const notHeld = facts.deliveryNotHeld?.filter(belongs);
  const noEligibleRemoval = facts.deliveryNoEligibleRemoval?.filter(belongs);
  const awaitingFirstSend = facts.deliveryAwaitingFirstSend?.filter(belongs);
  return {
    ...(heldDeliveryTrips?.length ? { heldDeliveryTrips } : {}),
    ...(trips?.length ? { tripsCountedOn: trips, countedOn: [...new Map(trips.map(trip => [trip.creditBatchId, trip])).values()] } : {}),
    ...(notHeld?.length ? { notHeld } : {}),
    ...(noEligibleRemoval?.length ? { noEligibleRemoval } : {}),
    ...(awaitingFirstSend?.length ? { awaitingFirstSend } : {}),
  };
}

export function deriveBatchEmissionLines(facts: BatchEmissionLineFacts) {
  // Revalidate as well as accepting observation problems: callers cannot hide an invalid contract.
  const problems = [...facts.problems, ...validateLineSources(facts.definition, facts.lineSources)];
  const fallbackGroupOffset = Math.max(-1, ...Object.values(facts.lineSources).map((source) => source.templateOrder?.groupPosition ?? -1)) + 1;
  return facts.definition.groups.flatMap((group, groupIndex) => group.components.map((component, componentIndex) => {
    const stored = ownValue(facts.lineSources, component.id);
    const contract = stored ? effectiveContract(stored) : undefined;
    const delivery = lookupDeliveryComponentFromFigures(component.id, stored, facts.deliveryComponentFigures);
    const filePolicy: FilePolicy = contract ? effectiveFilePolicy(contract) : "entryFiles";
    const decision = emissionLineBindingDecision({ component, groupKey: group.key, contract: delivery.contract, problems, enrichmentComplete: facts.enrichmentComplete, entriesCanSubmit: facts.entriesCanSubmit });
    const entries = facts.entries.filter((entry) => entry.componentId === component.id);
    const counting = entries.filter((entry) => entry.counts);
    const values = counting.filter((entry) => entry.kind === "value");
    const { figure: filteredDelivery } = delivery;
    const hasUnownedTrips = delivery.carriesDeliveryTrips &&
      !!(facts.unownedDeliveryCounts?.missingVehicle || facts.unownedDeliveryCounts?.unmappedType);
    const deliveryLinks = contract?.automaticSource === "delivery-transport" || filteredDelivery
      ? deliveryRecordLinks(facts, component.id) : {};
    const hasLinkedTrips = deliveryLinks.heldDeliveryTrips || deliveryLinks.tripsCountedOn || deliveryLinks.notHeld || deliveryLinks.noEligibleRemoval || deliveryLinks.awaitingFirstSend;
    const automaticFigure = hasUnownedTrips && !filteredDelivery?.count && !hasLinkedTrips ? null : automaticFigureFor(facts, contract, filteredDelivery);
    const calculatedByIsometric = contract?.automaticSource === "sequestration" && (facts.automaticRecordCounts?.sequestration ?? 0) > 0;
    const recordSource = contract?.automaticSource ?? (filteredDelivery || hasUnownedTrips ? "delivery-transport" : undefined);
    const records: EmissionLineRecords | null = recordSource ? {
      source: RECORD_SOURCES[recordSource],
      count: filteredDelivery?.count ?? (hasUnownedTrips ? 0 : facts.automaticRecordCounts?.[recordSource] ?? 0),
      figure: automaticFigure,
      ...(RECORD_SOURCES[recordSource] === "productionRuns" && facts.emissionRunIds ? { runIds: facts.emissionRunIds, failedRunCount: facts.failedRunCount ?? 0 } : {}),
      ...(recordSource === "safety-margin" || recordSource === "biochar-dry-mass" ? {
        producedDryMass: facts.producedDryMass ?? null,
      } : {}),
      ...(facts.automaticSourcesWithMissingReadings?.includes(recordSource) &&
        !facts.omittedAutomaticSources?.includes(recordSource) ? { hasMissingReadings: true } : {}),
      ...((recordSource === "safety-margin" || recordSource === "biochar-dry-mass") && facts.applicationNotHeld?.length ? { notHeld: facts.applicationNotHeld } : {}),
      ...(hasUnownedTrips ? { unownedDeliveryCounts: facts.unownedDeliveryCounts } : {}),
      ...deliveryLinks,
      ...(calculatedByIsometric ? { calculatedBy: "isometric" as const } : {}),
      ...(recordSource === "feedstock-transport" && facts.feedstockTransportCountedOn?.length
        ? { countedOn: facts.feedstockTransportCountedOn, tripsCountedOn: facts.feedstockTripsCountedOn } : {}),
    } : null;
    let state: EmissionLineState;
    let blocker: (RemovalBlocker & { copy?: BlockerCopy }) | undefined = decision?.blocker;
    if (decision && decision.state !== "empty") { state = decision.state; blocker = decision.blocker; }
    else if (values.some((entry) => localEntryFileMissing(filePolicy, entry))) {
      state = "missingEvidence";
      blocker = { code: "entryMissingEvidence", message: ENTRY_FILE_MISSING_INSTRUCTION, copy: { instruction: ENTRY_FILE_MISSING_INSTRUCTION }, fixTarget: "emissions", lineRef: { componentId: component.id, displayName: component.displayName } };
    } else if (recordsNeedFile(filePolicy, automaticFigure?.magnitude ?? "0") &&
      !facts.recordsFileLocked &&
      !facts.lineFiles?.some(({ anchor, documents }) => !anchor.retiredAt && anchor.componentId === component.id && documents.length > 0)) {
      state = "missingEvidence";
      const instruction = LINE_FILE_MISSING_INSTRUCTION;
      blocker = { code: "lineMissingEvidence", message: instruction, copy: { instruction }, fixTarget: "emissions",
        lineRef: { componentId: component.id, displayName: component.displayName } };
    } else if (hasUnownedTrips && (automaticFigure || counting.length)) state = "needsReview";
    else if (automaticFigure || values.length) state = "filled";
    else if (counting.some((entry) => entry.kind === "zero")) state = "confirmedZero";
    // Display completeness only: preserve the binding decision's submission blocker.
    else if (calculatedByIsometric) state = "filled";
    else if (contract?.automaticSource && facts.omittedAutomaticSources?.includes(contract.automaticSource)) { state = "filled"; blocker = undefined; }
    else { state = "empty"; blocker = decision?.blocker;
      if (facts.entriesCanSubmit && contract?.scope === "operating" && contract.entryPolicy !== "none") {
        blocker = { code: "lineHasNoSource", message: EMPTY_REMOVAL_LINE, fixTarget: "emissions", lineRef: { componentId: component.id, displayName: component.displayName } };
      }
    }
    // A paired-input value has no scalar total. Do not show a partial sum.
    const figures = [
      ...(automaticFigure ? [automaticFigure] : []), ...values.flatMap((entry) => entry.total ? [entry.total] : []),
    ];
    const localEntries = entries.filter(entry => !entry.carriedFromBatchId);
    const unitMismatch = entries.some(entry => entry.unitMismatch && (entry.counts || !entry.carriedFromBatchId)) || figures.some(figure => figure.unit !== figures[0]?.unit);
    const localFigures = [...(automaticFigure ? [automaticFigure] : []), ...localEntries.flatMap(entry =>
      entry.counts && entry.kind === "value" && entry.total ? [entry.total] : [])];
    if (localEntries.some(entry => entry.unitMismatch) || localFigures.some(figure => figure.unit !== localFigures[0]?.unit)) {
      state = "needsReview";
      blocker = { code: "lineNeedsReview", message: UNIT_MISMATCH_MESSAGE, copy: UNIT_MISMATCH_COPY, fixTarget: "emissions", lineRef: { componentId: component.id, displayName: component.displayName } };
    }
    const stale = localEntries.find((entry) => !entry.counts);
    if (stale) {
      state = "needsReview";
      blocker = { code: "lineNeedsReview", message: stale.reason ?? REENTER_EMISSION_ENTRY, ...(stale.reason == null ? { copy: { instruction: REENTER_EMISSION_ENTRY } } : {}), fixTarget: "emissions", lineRef: { componentId: component.id, displayName: component.displayName } };
    }
    const total = unitMismatch || values.some((entry) => entry.total === null) ? null : sumFigures(figures);
    // The files of the From records amount, for the review's file counts: only when that amount is sent with a file
    // (not claimed by another Removal, not 0), the same rule as deriveLineFileEvidence.
    const lineFileDocuments = recordsNeedFile(filePolicy, automaticFigure?.magnitude ?? "0")
      ? (facts.lineFiles ?? []).filter(({ anchor }) => !anchor.retiredAt && anchor.componentId === component.id).flatMap(({ documents }) => documents.map(({ id, fileName }) => ({ id, fileName })))
      : [];
    return { componentId: component.id, displayName: component.displayName, groupKey: group.key,
      groupName: group.displayName,
      groupPosition: stored?.templateOrder?.groupPosition ?? fallbackGroupOffset + groupIndex,
      position: stored?.templateOrder?.position ?? componentIndex,
      blueprintKey: component.blueprintKey, description: component.description,
      entryPolicy: contract?.entryPolicy ?? "none", filePolicy, ...(lineFileDocuments.length ? { lineFileDocuments } : {}), records, contract, state, automaticFigure, entries, total, ...(blocker ? { blocker } : {}) };
  })).sort((a, b) => a.groupPosition - b.groupPosition || a.position - b.position);
}
export type BatchEmissionLine = ReturnType<typeof deriveBatchEmissionLines>[number];

/**
 * Display surfaces (the Emissions tab, its counts, the facility overview) hide handled
 * sequestration calculated by Isometric, keeping open states and blockers visible.
 * Submission, readiness and payloads read the full list from deriveBatchEmissionLines.
 */
export function withoutRegistryCalculatedLines<T extends {
  contract?: { automaticSource?: AutomaticSourceId } | null;
  records?: Pick<EmissionLineRecords, "calculatedBy"> | null;
  state: EmissionLineState;
  blocker?: RemovalBlocker | null;
  entries?: readonly unknown[];
  comment?: unknown;
}>(lines: readonly T[]): T[] {
  // A line with entries or a comment stays visible so the operator can still see and edit them.
  return lines.filter((line) => !(line.contract?.automaticSource === "sequestration"
    && line.records?.calculatedBy === "isometric" && line.state === "filled" && !line.blocker
    && !line.entries?.length && !line.comment));
}
