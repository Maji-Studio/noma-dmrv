import type { DeliveryFilterData } from "@/schemas/deliveries";

export const deliveryKeys = {
  all: ["deliveries"] as const,
  lists: () => [...deliveryKeys.all, "list"] as const,
  list: (filters?: Partial<DeliveryFilterData>) =>
    [...deliveryKeys.lists(), filters] as const,
  details: () => [...deliveryKeys.all, "detail"] as const,
  detail: (id: string) => [...deliveryKeys.details(), id] as const,
  detailWithRelations: (id: string) =>
    [...deliveryKeys.details(), id, "relations"] as const,
  select: (orderId?: string) =>
    [...deliveryKeys.all, "select", orderId] as const,
  stats: (filters?: {
    facilityId?: string;
    creditBatchId?: string;
    fromDate?: Date;
    toDate?: Date;
  }) =>
    [...deliveryKeys.all, "stats", filters] as const,
  // Prefix that matches every stats variant regardless of filters — use for
  // invalidation so a filtered stats query (e.g. {facilityId}) is refetched.
  statsPrefix: () => [...deliveryKeys.all, "stats"] as const,
  codeCheck: (code: string, excludeId?: string) =>
    [...deliveryKeys.all, "codeCheck", code, excludeId] as const,
};
