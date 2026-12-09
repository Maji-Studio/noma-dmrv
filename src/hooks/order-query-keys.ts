import type { OrderFilterData } from "@/schemas/orders";

export const orderKeys = {
  all: ["orders"] as const,
  lists: () => [...orderKeys.all, "list"] as const,
  list: (filters?: Partial<OrderFilterData>) =>
    [...orderKeys.lists(), filters] as const,
  stats: (filters?: { facilityId?: string }) =>
    [...orderKeys.all, "stats", filters] as const,
  statsPrefix: () => [...orderKeys.all, "stats"] as const,
  details: () => [...orderKeys.all, "detail"] as const,
  detail: (id: string) => [...orderKeys.details(), id] as const,
  detailWithRelations: (id: string) =>
    [...orderKeys.details(), id, "relations"] as const,
  selects: () => [...orderKeys.all, "select"] as const,
  select: (facilityId?: string, excludeDeliveryId?: string) =>
    excludeDeliveryId
      ? ([...orderKeys.selects(), facilityId, excludeDeliveryId] as const)
      : ([...orderKeys.selects(), facilityId] as const),
  codeCheck: (code: string, excludeId?: string) =>
    [...orderKeys.all, "codeCheck", code, excludeId] as const,
};
