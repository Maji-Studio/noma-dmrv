import type { SampleFilterData } from "@/schemas/samples";

export const sampleKeys = {
  all: ["samples"] as const,
  lists: () => [...sampleKeys.all, "list"] as const,
  list: (filters?: Partial<SampleFilterData>) =>
    [...sampleKeys.lists(), filters] as const,
  details: () => [...sampleKeys.all, "detail"] as const,
  detail: (id: string) => [...sampleKeys.details(), id] as const,
  stats: (creditBatchId?: string, facilityId?: string) =>
    [...sampleKeys.all, "stats", creditBatchId, facilityId] as const,
  codeCheck: (code: string, excludeId?: string) =>
    [...sampleKeys.all, "codeCheck", code, excludeId] as const,
  nextCode: () => [...sampleKeys.all, "nextCode"] as const,
};
