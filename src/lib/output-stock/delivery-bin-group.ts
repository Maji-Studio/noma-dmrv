import { SafeError } from "@/lib/errors";

/**
 * The lines of one save that draw from a bin, and where one of them sits among
 * them. A delivery save plans the lines on a bin in list order, so a preview of
 * one line is planned after the lines above it on that bin.
 */
export function deliveryBinGroup<Line extends { storageLocationId: string }>(
  lines: readonly Line[],
  storageLocationId: string,
  position: number,
): { sameBin: Line[]; binPosition: number } {
  const sameBin = lines.filter(line => line.storageLocationId === storageLocationId);
  const binPosition = sameBin.indexOf(lines[position]);
  if (binPosition < 0) throw new SafeError("Choose a line from the selected bin.");
  return { sameBin, binPosition };
}
