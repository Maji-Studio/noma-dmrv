import type { ProductionRunFilterData } from "@/schemas/production-runs";

export const productionRunKeys = {
  all: ["productionRuns"] as const,
  lists: () => [...productionRunKeys.all, "list"] as const,
  list: (filters?: Partial<ProductionRunFilterData>) =>
    [...productionRunKeys.lists(), filters] as const,
  details: () => [...productionRunKeys.all, "detail"] as const,
  detail: (id: string) => [...productionRunKeys.details(), id] as const,
  linkedDetail: (id: string) => [...productionRunKeys.all, "linked-detail", id] as const,
  stats: (facilityId?: string) =>
    [...productionRunKeys.all, "stats", facilityId] as const,
  // Prefix that matches every stats variant regardless of facilityId — use for
  // invalidation so a facility-scoped stats query is refetched.
  statsPrefix: () => [...productionRunKeys.all, "stats"] as const,
  codeCheck: (code: string, excludeId?: string) =>
    [...productionRunKeys.all, "codeCheck", code, excludeId] as const,
};
