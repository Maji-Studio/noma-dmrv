import type { ProductionRunCreditBatchPreviewInput } from "@/schemas/production-run-credit-batch-preview";
import type { RecordCreditBatchPreviewInput, RecordCreditBatchesInput } from "@/schemas/record-credit-batches";
import type { EmissionAllocationInput } from "@/types/emission-allocation";

export const creditBatchKeys = {
  emissionAllocationPrefix: () => ["creditBatches", "emissionAllocation"] as const,
  emissionAllocation: (input: EmissionAllocationInput | null) => [...creditBatchKeys.emissionAllocationPrefix(), input] as const,
  emissionLinesForFacility: (facilityId: string) => ["creditBatches", "emissionLines", facilityId] as const,
  emissionsOverview: (facilityId: string) => ["creditBatches", "emissionsOverview", facilityId] as const,
  emissionLines: (facilityId: string, creditBatchId: string) => [...creditBatchKeys.emissionLinesForFacility(facilityId), creditBatchId] as const,
  all: ["creditBatches"] as const,
  recordPrefix: () => [...creditBatchKeys.all, "record"] as const,
  record: (kind: RecordCreditBatchesInput["kind"], id?: string | null) =>
    [...creditBatchKeys.recordPrefix(), kind, id ?? null] as const,
  recordPreviewPrefix: () => [...creditBatchKeys.all, "recordPreview"] as const,
  recordPreview: (input: RecordCreditBatchPreviewInput | null) =>
    [...creditBatchKeys.recordPreviewPrefix(), input] as const,
  // Run and credit batch mutations invalidate runPreviewPrefix, refreshing these facility to-dos too.
  failedRunEmissionTodos: (facilityId: string) => [...creditBatchKeys.runPreviewPrefix(), "failed-run-emission-todos", facilityId] as const,
  // Under runPreviewPrefix so run and credit batch mutations refresh the side sheet's claimed inputs.
  failedContributorRuns: (creditBatchId: string) => [...creditBatchKeys.runPreviewPrefix(), "failed-contributor-runs", creditBatchId] as const,
  runPreviewPrefix: () => [...creditBatchKeys.all, "runPreview"] as const,
  runPreview: (input: ProductionRunCreditBatchPreviewInput | null) =>
    [...creditBatchKeys.runPreviewPrefix(), input] as const,
  lists: () => [...creditBatchKeys.all, "list"] as const,
  list: (filters?: Record<string, unknown>) =>
    [...creditBatchKeys.lists(), filters] as const,
  // List invalidations after create and delete also refresh the next code.
  nextCode: () => [...creditBatchKeys.lists(), "nextCode"] as const,
  details: () => [...creditBatchKeys.all, "detail"] as const,
  detail: (id: string) => [...creditBatchKeys.details(), id] as const,
  pageModel: (id: string) => [...creditBatchKeys.detail(id), "pageModel"] as const,
  timelineFactsPrefix: () => [...creditBatchKeys.all, "timelineFacts"] as const,
  timelineFacts: (facilityId: string, ids: string[]) =>
    [...creditBatchKeys.timelineFactsPrefix(), facilityId, ids] as const,
  previewsPrefix: () => [...creditBatchKeys.all, "previews"] as const,
  previews: (ids: string[]) => [...creditBatchKeys.previewsPrefix(), ids] as const,
  productionRunOptionsPrefix: () =>
    [...creditBatchKeys.all, "productionRunOptions"] as const,
  productionRunOptions: (
    facilityId?: string,
    startDate?: string,
    endDate?: string,
    includeCreditBatchId?: string,
  ) =>
    [
      ...creditBatchKeys.productionRunOptionsPrefix(),
      facilityId,
      startDate,
      endDate,
      includeCreditBatchId,
    ] as const,
};
