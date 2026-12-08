import type { StorageLocationFilterData } from "@/schemas/storage-locations";

export const storageLocationKeys = {
  all: ["storageLocations"] as const,
  lists: () => [...storageLocationKeys.all, "list"] as const,
  list: (filters?: Partial<StorageLocationFilterData>) =>
    [...storageLocationKeys.lists(), filters] as const,
  details: () => [...storageLocationKeys.all, "detail"] as const,
  detail: (id: string) => [...storageLocationKeys.details(), id] as const,
  detailWithFacility: (id: string) =>
    [...storageLocationKeys.details(), id, "facility"] as const,
  byFacility: (facilityId: string) =>
    [...storageLocationKeys.all, "byFacility", facilityId] as const,
  codeCheck: (code: string, excludeId?: string) =>
    [...storageLocationKeys.all, "codeCheck", code, excludeId] as const,
};
