import { canTransferProductionReservation, type ProductionReservation } from "./production-reservation-policy";

/** A sent delivery can acquire its first vehicle while no claim or live reservation owns its trip. */
export function canAssignSentDeliveryVehicle(
  delivery: { vehicleId: string | null; transportClaimedByRemovalId: string | null; transportReservedBySubmissionId: string | null },
  reservation: ProductionReservation | null | undefined,
) {
  return delivery.vehicleId === null && delivery.transportClaimedByRemovalId === null &&
    (!delivery.transportReservedBySubmissionId || canTransferProductionReservation(reservation ?? undefined, Date.now()));
}
