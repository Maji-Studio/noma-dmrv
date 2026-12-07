import { useQuery } from "@tanstack/react-query";
import { getCreditBatchFailedContributorRunsFn } from "@/fn/credit-batch-failed-contributor-runs";
import { unwrap } from "./types";
import { creditBatchKeys } from "./credit-batch-query-keys";

/** Failed runs that count in the batch, for the side sheet's claimed inputs (#1779). */
export function useCreditBatchFailedContributorRuns(creditBatchId: string, enabled = true) {
  return useQuery({
    queryKey: creditBatchKeys.failedContributorRuns(creditBatchId),
    queryFn: async () => unwrap(await getCreditBatchFailedContributorRunsFn(creditBatchId)),
    enabled: !!creditBatchId && enabled,
  });
}
