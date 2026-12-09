import type { DeliveryLine } from "@/db/schema";

/** Keep the saved identity, source and reading when changing one field on a line. */
export function savedLineInput(line: DeliveryLine) {
  return { id: line.id, orderId: line.orderId, storageLocationId: line.storageLocationId,
    deliveredWetMassKg: line.deliveredWetMassKg, moisturePercent: line.moistureContentPercent ?? undefined };
}
