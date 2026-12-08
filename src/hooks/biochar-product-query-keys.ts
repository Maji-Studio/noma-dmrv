import type { BiocharProductFilterData } from "@/schemas/biochar-products";

export const biocharProductKeys = {
  all: ["biocharProducts"] as const,
  lists: () => [...biocharProductKeys.all, "list"] as const,
  list: (filters?: Partial<BiocharProductFilterData>) =>
    [...biocharProductKeys.lists(), filters] as const,
  stats: (filters?: { facilityId?: string }) =>
    [...biocharProductKeys.all, "stats", filters] as const,
  statsPrefix: () => [...biocharProductKeys.all, "stats"] as const,
  details: () => [...biocharProductKeys.all, "detail"] as const,
  detail: (id: string) => [...biocharProductKeys.details(), id] as const,
  options: () => [...biocharProductKeys.all, "options"] as const,
  codeCheck: (code: string, excludeId?: string) =>
    [...biocharProductKeys.all, "codeCheck", code, excludeId] as const,
};
