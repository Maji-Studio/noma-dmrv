/** Chain of custody query keys. Kept out of the hook so key users do not load its server actions. */

export const chainOfCustodyKeys = {
  all: ["chain-of-custody"] as const,
  detail: (applicationId: string) =>
    [...chainOfCustodyKeys.all, applicationId] as const,
  geo: (applicationId: string) =>
    [...chainOfCustodyKeys.all, "geo", applicationId] as const,
  trail: (applicationId: string) =>
    [...chainOfCustodyKeys.all, "trail", applicationId] as const,
  batch: (creditBatchId: string) =>
    [...chainOfCustodyKeys.all, "batch", creditBatchId] as const,
  batchGeo: (creditBatchId: string, productionRunId: string | null = null) =>
    [
      ...chainOfCustodyKeys.all,
      "batch-geo",
      creditBatchId,
      productionRunId,
    ] as const,
};
