import type { ReactorFilterData } from "@/schemas/reactors";

export const reactorKeys = {
  all: ["reactors"] as const,
  lists: () => [...reactorKeys.all, "list"] as const,
  list: (filters?: Partial<ReactorFilterData>) =>
    [...reactorKeys.lists(), filters] as const,
  stats: (filters?: { facilityId?: string }) =>
    [...reactorKeys.all, "stats", filters] as const,
  statsPrefix: () => [...reactorKeys.all, "stats"] as const,
  details: () => [...reactorKeys.all, "detail"] as const,
  detail: (id: string) => [...reactorKeys.details(), id] as const,
  byFacility: (facilityId: string) =>
    [...reactorKeys.all, "byFacility", facilityId] as const,
  types: () => [...reactorKeys.all, "types"] as const,
  codeCheck: (code: string, excludeId?: string) =>
    [...reactorKeys.all, "codeCheck", code, excludeId] as const,
};
