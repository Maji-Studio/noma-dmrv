import type { TransportEntityTypeValue } from "@/schemas/transport-legs";

export const transportLegKeys = {
  all: ["transportLegs"] as const,
  byEntity: (entityType: TransportEntityTypeValue, entityId: string) =>
    [...transportLegKeys.all, entityType, entityId] as const,
};
