"use server";

import { z } from "zod";
import { getCreditBatchFailedContributorRuns } from "@/data-access/credit-batch-production-run-options";
import type { CreditBatchProductionRunOption } from "@/data-access/credit-batches";
import { withAction } from "./with-action";
import type { ActionResult } from "@/types/actions";

/** The Failed runs whose production inputs count in a credit batch (#1779). */
export async function getCreditBatchFailedContributorRunsFn(creditBatchId: string): Promise<ActionResult<CreditBatchProductionRunOption[]>> {
  return withAction(ctx => getCreditBatchFailedContributorRuns(ctx, z.uuid().parse(creditBatchId)), {
    fallbackMessage: "Failed to load the credit batch's failed runs",
    log: { message: "credit batch failed contributor runs read failed", context: { op: "credit-batch:failed-contributor-runs" } },
  });
}
