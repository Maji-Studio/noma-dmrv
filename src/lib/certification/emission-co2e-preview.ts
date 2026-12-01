import { factorEmissionKg, type Co2eFactor } from "@/lib/isometric/template-observations/factor-emission";
import type { BatchEmissionLine, EmissionFigure, EmissionLineEntryFact, EmissionLineRecords } from "./emission-lines";

interface LineWithCo2eFactor {
  co2eFactor: Co2eFactor | null;
}

interface BatchPreviewLine extends LineWithCo2eFactor, Pick<BatchEmissionLine, "componentId" | "total" | "automaticFigure" | "state"> {
  entries: readonly Pick<EmissionLineEntryFact, "kind" | "counts" | "total">[];
  records: Pick<EmissionLineRecords, "count"> | null;
  removedFromTemplate?: boolean;
}

/** Convert a records, entry, or total figure at the line's fixed factor. */
export function co2ePreviewKg(line: LineWithCo2eFactor, figure: EmissionFigure | null | undefined): number | null {
  return figure ? factorEmissionKg(figure, line.co2eFactor) : null;
}

/** When the activity has no single total, every counting source must convert. */
export function lineCo2eKg(line: BatchPreviewLine): number | null {
  if (line.state === "confirmedZero") return 0;
  if (line.total) return co2ePreviewKg(line, line.total);
  if (!line.automaticFigure && line.records?.count) return null;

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

/** Current lines with source activity or a confirmed zero belong in coverage. */
export function countsInBatchCo2ePreview(line: BatchPreviewLine): boolean {
  return !line.removedFromTemplate && (
    line.state === "confirmedZero" || line.total !== null || line.automaticFigure !== null
    || line.entries.some((entry) => entry.counts) || (line.records?.count ?? 0) > 0
  );
}

export function sumBatchCo2ePreview(lines: readonly BatchPreviewLine[]) {
  let kg = 0;
  let previewedLines = 0;
  const missing: string[] = [];
  for (const line of lines) {
    if (!countsInBatchCo2ePreview(line)) continue;
    const preview = lineCo2eKg(line);
    if (preview !== null) {
      kg += preview;
      previewedLines++;
    } else {
      missing.push(line.componentId);
    }
  }
  return { kg, previewedLines, countedLines: previewedLines + missing.length, missing };
}
