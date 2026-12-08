import type { FacilityFilterData } from "@/schemas/facilities";

export const facilityKeys = {
  all: ["facilities"] as const,
  lists: () => [...facilityKeys.all, "list"] as const,
  list: (filters?: Partial<FacilityFilterData>) =>
    [...facilityKeys.lists(), filters] as const,
  stats: (filters?: { archived?: boolean }) =>
    [...facilityKeys.all, "stats", filters] as const,
  statsPrefix: () => [...facilityKeys.all, "stats"] as const,
  details: () => [...facilityKeys.all, "detail"] as const,
  detail: (id: string) => [...facilityKeys.details(), id] as const,
  detailWithRelations: (id: string) =>
    [...facilityKeys.details(), id, "relations"] as const,
  reactors: (id: string) => [...facilityKeys.all, id, "reactors"] as const,
  storageLocations: (id: string) =>
    [...facilityKeys.all, id, "storageLocations"] as const,
  countriesPrefix: () => [...facilityKeys.all, "countries"] as const,
  countries: (archived: boolean) =>
    [...facilityKeys.all, "countries", archived] as const,
  codeCheck: (code: string, excludeId?: string) =>
    [...facilityKeys.all, "codeCheck", code, excludeId] as const,
  archiveImpact: (id: string) =>
    [...facilityKeys.all, "archiveImpact", id] as const,
  outputStock: (id: string) =>
    [...facilityKeys.all, "outputStock", id] as const,
};
