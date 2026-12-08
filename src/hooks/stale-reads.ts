/**
 * Home for "this kind of change makes these reads stale". Each exported
 * function names one kind of change and refreshes every cached read it can
 * affect. Add new kinds here rather than hand-listing keys in a mutation hook.
 */
import type { QueryClient } from "@tanstack/react-query";
import { activityKeys } from "./activity-query-keys";
import { certificationKeys } from "./certification-query-keys";
import { creditBatchKeys } from "./credit-batch-query-keys";
import { dashboardOverviewKeys } from "./dashboard-overview-query-keys";
import { energyKeys } from "./energy-query-keys";

/** Refresh reads affected by GHG Statement updates recorded during a project switch. */
export function invalidateGhgStatementRefreshReads(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: certificationKeys.all }),
    queryClient.invalidateQueries({ queryKey: activityKeys.all }),
  ]);
}

/** One facility's Emissions reads: every batch's lines and the overview totals. */
export function invalidateFacilityEmissions(queryClient: QueryClient, facilityId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: creditBatchKeys.emissionLinesForFacility(facilityId) }),
    queryClient.invalidateQueries({ queryKey: creditBatchKeys.emissionsOverview(facilityId) }),
  ]).then(() => undefined);
}

/** Refresh cached readiness and activity and, when relevant, derived CO₂e previews. */
export function invalidateCertificationReadiness(
  queryClient: QueryClient,
  options?: { creditBatchPreviews?: boolean; removalFacilityId?: string },
) {
  const invalidations = [
    queryClient.invalidateQueries({ queryKey: creditBatchKeys.emissionAllocationPrefix() }),
    queryClient.invalidateQueries({ queryKey: creditBatchKeys.details() }),
    // Removal codes and the not-in-a-Removal mass on the timeline's hover cards.
    queryClient.invalidateQueries({ queryKey: creditBatchKeys.timelineFactsPrefix() }),
    // Readiness-affecting mutations also change the batch activity history.
    queryClient.invalidateQueries({ queryKey: activityKeys.all }),
    queryClient.invalidateQueries({ queryKey: certificationKeys.all }),
    // The dashboard's Needs attention counts draft Removals ("N to fix") from the same readiness.
    queryClient.invalidateQueries({ queryKey: dashboardOverviewKeys.all }),
  ];
  if (options?.removalFacilityId) {
    invalidations.push(invalidateFacilityEmissions(queryClient, options.removalFacilityId));
  }
  if (options?.creditBatchPreviews) {
    invalidations.push(
      queryClient.invalidateQueries({
        queryKey: creditBatchKeys.previewsPrefix(),
      }),
    );
  }
  return Promise.all(invalidations);
}

/** Kind of change: an emission entry was written, or a file on one was. Everything that reads emission entries. */
export function invalidateEmissionEntryReads(
  queryClient: QueryClient,
  scope: { facilityId: string; creditBatchId: string },
) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: energyKeys.all }),
    // Batch health, batch-health summaries, the certification overview, removal preflight,
    // activity and the emission allocation previews.
    invalidateCertificationReadiness(queryClient, { removalFacilityId: scope.facilityId }),
  ]);
}
