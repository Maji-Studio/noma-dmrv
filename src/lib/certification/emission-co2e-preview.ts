import { factorEmissionKg, type Co2eFactor } from "@/lib/isometric/template-observations/factor-emission";
import type { deriveEmissionEntryFacts } from "./emission-entry-facts";
import type { BatchEmissionLine, CountedOnBatch, EmissionFigure, EmissionLineEntryFact, EmissionLineRecords } from "./emission-lines";

interface LineWithCo2eFactor extends Partial<Pick<BatchEmissionLine, "contract">> {
  co2eFactor: Co2eFactor | null;
}

interface BatchPreviewLine extends LineWithCo2eFactor, Pick<BatchEmissionLine, "componentId" | "total" | "automaticFigure" | "state" | "entryPolicy"> {
  entries: readonly (Pick<ReturnType<typeof deriveEmissionEntryFacts>[number], "kind" | "counts" | "canConfirm" | "total"> & { carriedFromBatchId?: string; waitingAfterClaim?: boolean; countedOn?: CountedOnBatch })[];
  records: Pick<EmissionLineRecords, "count" | "unownedDeliveryCounts" | "hasMissingReadings" | "calculatedBy" | "tripsCountedOn" | "notHeld" | "noEligibleRemoval" | "awaitingFirstSend"> & Partial<Pick<EmissionLineRecords, "source">> | null;
  removedFromTemplate?: boolean;
  hasUnresolvedAutomaticSource?: boolean;
}

function ownershipZero(entry: BatchPreviewLine["entries"][number]) {
  return !!entry.countedOn || !!entry.waitingAfterClaim;
}

/** Convert a records, entry, or total figure at the line's fixed factor. */
export function co2ePreviewKg(line: LineWithCo2eFactor, figure: EmissionFigure | null | undefined): number | null {
  return figure ? factorEmissionKg(figure, line.co2eFactor) : null;
}

/** When the activity has no single total, every counting source must convert. */
export function lineCo2eKg(line: BatchPreviewLine): number | null {
  if (line.hasUnresolvedAutomaticSource) return null;
  if (line.state === "confirmedZero") return 0;
  const records = line.records;
  const linkedDeliveriesOnly = records?.source === "deliveries" && records.count === 0 &&
    !!records.tripsCountedOn?.length && !records.notHeld?.length && !records.noEligibleRemoval?.length &&
    !records.awaitingFirstSend?.length && line.automaticFigure?.magnitude === "0";
  if ((line.entries.length || linkedDeliveriesOnly) && line.entries.every(ownershipZero) &&
    !line.records?.count && (!line.automaticFigure || line.automaticFigure.magnitude === "0") &&
    (!line.total || line.total.magnitude === "0") && !Object.values(co2eFloorReasons(line)).some(Boolean)) return 0;
  if (line.total) return co2ePreviewKg(line, line.total);

  const figures = [
    ...(line.automaticFigure ? [line.automaticFigure] : []),
    ...line.entries.filter((entry) => entry.counts && entry.kind === "value").map((entry) => entry.total),
  ];
  if (figures.length === 0) return null;
  let kg = 0;
  for (const figure of figures) {
    const preview = co2ePreviewKg(line, figure);
    if (preview === null) return null;
    kg += preview;
  }
  return Number.isFinite(kg) ? kg : null;
}

function outstandingValue(state: BatchPreviewLine["state"], entry: Pick<EmissionLineEntryFact, "kind" | "counts" | "carriedFromBatchId">) {
  return entry.kind === "value" && !entry.counts && (state === "needsReview" || !!entry.carriedFromBatchId);
}

export function hasValuesToReview(line: Pick<BatchPreviewLine, "state"> & { entries: readonly Pick<EmissionLineEntryFact, "kind" | "counts" | "carriedFromBatchId">[] }): boolean {
  return line.entries.some(entry => outstandingValue(line.state, entry));
}

export interface Co2eFloorReasons {
  unmappedTrips: boolean;
  missingVehicle: boolean;
  missingReading: boolean;
  awaitingConfirmation: boolean;
  needsReentry: boolean;
  stoppedEntry: boolean;
}

/** Reasons a line's known amount is only a floor. */
export function co2eFloorReasons(line: BatchPreviewLine): Co2eFloorReasons {
  const outstanding = line.entries.filter(entry => !ownershipZero(entry) && outstandingValue(line.state, entry));
  const hasNonConfirmableEntry = outstanding.some((entry) => !entry.canConfirm);
  return {
    unmappedTrips: !!line.records?.unownedDeliveryCounts?.unmappedType,
    missingVehicle: !!line.records?.unownedDeliveryCounts?.missingVehicle,
    missingReading: !!(line.records?.hasMissingReadings || (!line.automaticFigure && line.records?.count)),
    awaitingConfirmation: outstanding.some((entry) => entry.canConfirm),
    needsReentry: hasNonConfirmableEntry && line.entryPolicy !== "none",
    stoppedEntry: hasNonConfirmableEntry && line.entryPolicy === "none",
  };
}

/** Current lines with source activity or a confirmed zero belong in coverage. */
export function countsInBatchCo2ePreview(line: BatchPreviewLine): boolean {
  return !line.removedFromTemplate && line.records?.calculatedBy !== "isometric" && (
    line.state === "confirmedZero" || line.total !== null || line.automaticFigure !== null
    || !!line.records?.unownedDeliveryCounts?.missingVehicle || !!line.records?.unownedDeliveryCounts?.unmappedType
    || line.records?.hasMissingReadings || line.entries.some((entry) => entry.counts) || (line.records?.count ?? 0) > 0
    || line.hasUnresolvedAutomaticSource || hasValuesToReview({ state: line.state, entries: line.entries.filter(entry => !ownershipZero(entry)) })
  );
}

export function sumBatchCo2ePreview(lines: readonly BatchPreviewLine[]) {
  let kg = 0;
  let previewedLines = 0;
  const missing: string[] = [];
  const incomplete: string[] = [];
  for (const line of lines) {
    if (!countsInBatchCo2ePreview(line)) continue;
    const preview = lineCo2eKg(line);
    if (preview !== null) {
      kg += preview;
      previewedLines++;
      if (Object.values(co2eFloorReasons(line)).some(Boolean)) {
        incomplete.push(line.componentId);
      }
    } else {
      missing.push(line.componentId);
    }
  }
  return { kg, previewedLines, countedLines: previewedLines + missing.length, missing, incomplete };
}
