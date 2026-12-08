import type { QueryClient } from "@tanstack/react-query";
import { activityKeys } from "./activity-query-keys";
import { creditBatchKeys } from "./credit-batch-query-keys";
import { chainOfCustodyKeys } from "./chain-of-custody-query-keys";
import { certificationKeys } from "./certification-query-keys";
import { dashboardOverviewKeys } from "./dashboard-overview-query-keys";
import { productionRunKeys } from "./production-runs-query-keys";

/**
 * A feedstock bin's stock changed (intake, lost mass, stock count, loss correction, product ingredient).
 * Later runs in the bin are re-planned, so their delivery shares and the credit batch transport they carry
 * change. Refresh every cached view that shows those figures.
 */
export function invalidateAfterFeedstockReplan(queryClient: QueryClient) {
  for (const queryKey of [
    productionRunKeys.all,
    creditBatchKeys.all,
    chainOfCustodyKeys.all,
    certificationKeys.all,
    dashboardOverviewKeys.all,
    activityKeys.all,
  ]) {
    void queryClient.invalidateQueries({ queryKey });
  }
}
