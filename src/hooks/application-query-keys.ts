import type { ApplicationListOptions } from "@/data-access/applications";

/**
 * Query key factory for applications
 */
export const applicationKeys = {
  all: ["applications"] as const,
  lists: () => [...applicationKeys.all, "list"] as const,
  list: (filters?: ApplicationListOptions) =>
    [...applicationKeys.lists(), filters] as const,
  stats: (filters?: { facilityId?: string }) =>
    [...applicationKeys.all, "stats", filters] as const,
  statsPrefix: () => [...applicationKeys.all, "stats"] as const,
  deliveryOptions: (facilityId?: string) =>
    [...applicationKeys.all, "deliveryOptions", facilityId] as const,
  linkedDelivery: (id: string) => [...applicationKeys.all, "linked-delivery", id] as const,
  details: () => [...applicationKeys.all, "detail"] as const,
  detail: (id: string) => [...applicationKeys.details(), id] as const,
};
