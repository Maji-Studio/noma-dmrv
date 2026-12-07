import type { Delivery } from "@/db/schema";

// All persisted fields other than the fill's distance, provenance, version and timestamp.
const UNCHANGED_FIELDS = [
  "id", "organizationId", "code", "facilityId", "customerLocationId", "deliveryDate",
  "status", "distanceKmOverride", "distanceSource", "distanceNote",
  "transportClaimedByRemovalId", "transportReservedBySubmissionId", "driverId", "vehicleId", "archivedAt", "createdAt",
] as const satisfies readonly (keyof Delivery)[];

/** Accept exactly one fill-only write, never silently advance past another edit. */
export function deliveryAfterDistanceFill<T extends Delivery & { lines: { id: string; version: number }[] }>(opened: T, refreshed?: T): T {
  if (!refreshed || opened.recordedDistanceKm != null || refreshed.recordedDistanceKm == null ||
      refreshed.version !== opened.version + 1 ||
      opened.lines.length !== refreshed.lines.length ||
      !opened.lines.every((line, i) => line.id === refreshed.lines[i].id && line.version === refreshed.lines[i].version) ||
      !UNCHANGED_FIELDS.every(key => JSON.stringify(opened[key]) === JSON.stringify(refreshed[key]))) {
    return opened;
  }
  return { ...opened, recordedDistanceKm: refreshed.recordedDistanceKm,
    recordedDistanceSource: refreshed.recordedDistanceSource, version: refreshed.version,
    updatedAt: refreshed.updatedAt };
}
