import { factorEmissionKg, type Co2eFactor } from "@/lib/isometric/template-observations/factor-emission";
import type { deriveEmissionEntryFacts } from "./emission-entry-facts";
import type { BatchEmissionLine, EmissionFigure, EmissionLineEntryFact, EmissionLineRecords } from "./emission-lines";

interface LineWithCo2eFactor extends Partial<Pick<BatchEmissionLine, "contract">> {
  co2eFactor: Co2eFactor | null;
}

interface BatchPreviewLine extends LineWithCo2eFactor, Pick<BatchEmissionLine, "componentId" | "total" | "automaticFigure" | "state"> {
  entries: readonly Pick<ReturnType<typeof deriveEmissionEntryFacts>[number], "kind" | "counts" | "canConfirm" | "total">[];
  records: Pick<EmissionLineRecords, "count" | "hasMissingReadings" | "calculatedBy"> | null;
  removedFromTemplate?: boolean;
  hasUnresolvedAutomaticSource?: boolean;
}

export function activityUsesUnappliedMass(line: LineWithCo2eFactor): boolean {
  const source = line.contract?.automaticSource;
  // The tab shows produced or delivered mass. Isometric uses the applied share (ADR 0020).
  return source === "safety-margin" || source === "delivery-transport";
}

/** Convert a records, entry, or total figure at the line's fixed factor. */
export function co2ePreviewKg(line: LineWithCo2eFactor, figure: EmissionFigure | null | undefined): number | null {
  return figure && !activityUsesUnappliedMass(line) ? factorEmissionKg(figure, line.co2eFactor) : null;
}

/** When the activity has no single total, every counting source must convert. */
export function lineCo2eKg(line: BatchPreviewLine): number | null {
  if (activityUsesUnappliedMass(line)) return null;
  if (line.state === "confirmedZero") return 0;
  // The effective contract leaves a pending source out of the total and automatic figure.
  if (line.total && !(line.hasUnresolvedAutomaticSource && line.automaticFigure)) return co2ePreviewKg(line, line.total);
  const automaticFigure = line.hasUnresolvedAutomaticSource ? null : line.automaticFigure;

  const figures = [
    ...(automaticFigure ? [automaticFigure] : []),
    ...line.entries.filter((entry) => entry.counts && entry.kind === "value").map((entry) => entry.total),
  ];
  if (figures.length === 0) {
    return line.hasUnresolvedAutomaticSource && line.entries.some((entry) => entry.counts && entry.kind === "zero") ? 0 : null;
  }
  let kg = 0;
  for (const figure of figures) {
    const preview = co2ePreviewKg(line, figure);
    if (preview === null) return null;
    kg += preview;
  }
  return Number.isFinite(kg) ? kg : null;
}

export function hasValuesToReview(line: Pick<BatchPreviewLine, "state"> & { entries: readonly Pick<EmissionLineEntryFact, "kind" | "counts">[] }): boolean {
  return line.state === "needsReview" && line.entries.some((entry) => entry.kind === "value" && !entry.counts);
}

export interface Co2eFloorReasons {
  missingReading: boolean;
  awaitingConfirmation: boolean;
  needsReentry: boolean;
  unresolvedSource: boolean;
}

/** Reasons a line's known amount is only a floor. */
export function co2eFloorReasons(line: BatchPreviewLine): Co2eFloorReasons {
  const outstanding = line.state === "needsReview"
    ? line.entries.filter((entry) => entry.kind === "value" && !entry.counts)
    : [];
  return {
    missingReading: !!(line.records?.hasMissingReadings || (!line.automaticFigure && line.records?.count)),
    awaitingConfirmation: outstanding.some((entry) => entry.canConfirm),
    needsReentry: outstanding.some((entry) => !entry.canConfirm),
    unresolvedSource: !!line.hasUnresolvedAutomaticSource,
  };
}

/** Current lines with source activity or a confirmed zero belong in coverage. */
export function countsInBatchCo2ePreview(line: BatchPreviewLine): boolean {
  return !line.removedFromTemplate && line.records?.calculatedBy !== "isometric" && (
    line.state === "confirmedZero" || line.total !== null || line.automaticFigure !== null
    || line.records?.hasMissingReadings || line.entries.some((entry) => entry.counts) || (line.records?.count ?? 0) > 0
    || line.hasUnresolvedAutomaticSource || hasValuesToReview(line)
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
