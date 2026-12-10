import type { CreditBatchWithRelations } from "@/data-access/credit-batches";
import type { BatchHealthState } from "@/lib/certification/batch-health";
import type { CreditBatchReadinessFilter } from "./credit-batch-filters";

export interface CreditBatchFilterValues {
  search?: string;
  startDate: string;
  endDate: string;
  feedstockTypeIds: string[];
  readiness: CreditBatchReadinessFilter;
}

export function readinessErrorWithholdsResults(
  readiness: CreditBatchReadinessFilter,
  error: Error | null,
): boolean {
  // Certified reads the batch's own mark, so it never waits on the readiness read.
  return (readiness === "ready" || readiness === "needs_attention") && error !== null;
}

/** The missing-status warning: not while Certified is selected, which reads the batch's own mark. */
export function readinessWarningShown(readiness: CreditBatchReadinessFilter, error: Error | null): boolean {
  return error !== null && readiness !== "certified";
}

export function readinessErrorMessage(
  readiness: CreditBatchReadinessFilter,
): string {
  return readiness === "all" || readiness === "certified"
    ? "Certification progress could not be loaded. Batches are still shown without lifecycle status."
    : "Certification data status could not be loaded. Clear the data-status filter to view batches.";
}

/**
 * Applies the list's operator filters. Date bounds use production-window
 * overlap, so a batch remains visible whenever any part of its period falls
 * inside the selected range.
 */
export function filterCreditBatches(
  batches: CreditBatchWithRelations[],
  healthStates: Record<string, BatchHealthState | null | undefined>,
  filters: CreditBatchFilterValues,
): CreditBatchWithRelations[] {
  const selectedFeedstocks = new Set(filters.feedstockTypeIds);
  const search = filters.search?.trim().toLocaleLowerCase() ?? "";

  return batches.filter((batch) => {
    const matchesSearch =
      !search ||
      batch.code.toLocaleLowerCase().includes(search) ||
      batch.name?.toLocaleLowerCase().includes(search) ||
      batch.feedstockTypeName?.toLocaleLowerCase().includes(search);
    const overlapsDateRange =
      (!filters.startDate || batch.endDate >= filters.startDate) &&
      (!filters.endDate || batch.startDate <= filters.endDate);
    const matchesFeedstock =
      selectedFeedstocks.size === 0 ||
      selectedFeedstocks.has(batch.feedstockTypeId);
    const healthState = healthStates[batch.id];
    // A marked batch has one state: a stale summary never makes it Ready or Needs attention.
    const marked = batch.certifiedAt != null;
    const matchesReadiness =
      filters.readiness === "all" ||
      (filters.readiness === "ready" && !marked && healthState === "ready") ||
      (filters.readiness === "needs_attention" && !marked && healthState === "incomplete") ||
      (filters.readiness === "certified" && marked);

    return (
      matchesSearch &&
      overlapsDateRange &&
      matchesFeedstock &&
      matchesReadiness
    );
  });
}
