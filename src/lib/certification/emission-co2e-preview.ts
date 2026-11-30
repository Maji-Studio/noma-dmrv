import { factorEmissionKg, type Co2eFactor } from "@/lib/isometric/template-observations/factor-emission";
import type { EmissionFigure } from "./emission-lines";

interface LineWithCo2eFactor {
  total: EmissionFigure | null;
  co2eFactor: Co2eFactor | null;
}

interface BatchPreviewLine extends LineWithCo2eFactor {
  componentId: string;
  entries: readonly unknown[];
}

/** Defaults to the line total. Pass a records or entry figure to preview it on its own. */
export function lineCo2eKg(line: LineWithCo2eFactor, figure: EmissionFigure | null = line.total): number | null {
  return figure ? factorEmissionKg(figure, line.co2eFactor) : null;
}

/** Coverage includes every line with a total or at least one entry. */
export function sumBatchCo2ePreview(lines: readonly BatchPreviewLine[]) {
  let kg = 0;
  let previewedLines = 0;
  const missing: string[] = [];
  for (const line of lines) {
    const preview = lineCo2eKg(line);
    if (preview !== null) {
      kg += preview;
      previewedLines++;
    } else if (line.total !== null || line.entries.length > 0) {
      missing.push(line.componentId);
    }
  }
  return { kg, previewedLines, countedLines: previewedLines + missing.length, missing };
}
