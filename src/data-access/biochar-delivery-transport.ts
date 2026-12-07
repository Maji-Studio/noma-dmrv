import { deliveryOwnership } from "@/lib/certification/delivery-transport-ownership";
import { loadSentDeliveryComponents } from "./sent-delivery-components";
import { loadDeliveryClaims, loadDeliveryRemovalOwnership } from "./delivery-removal-ownership";
import { db, type DbTransaction } from "@/db";
import type { OrgContext } from "@/lib/auth/server";
import { deriveTransportLeg, resolveDeliveryTransportRoute } from "@/lib/calculations/transport-leg";
import { SafeError } from "@/lib/errors";
import { requireOrgScope } from "./utils";

/** Project whole recorded loads and their sent component identities in one batch. */
export async function loadRecordedDeliveryLegs(
  ctx: OrgContext, claims: Awaited<ReturnType<typeof loadDeliveryClaims>>, executor: typeof db | DbTransaction,
) {
  requireOrgScope(ctx);
  if (claims.some(({ row }) => row.organizationId !== ctx.organizationId)) throw new SafeError("A Removal delivery could not be loaded.");
  const removalIds = [...new Set(claims.flatMap(({ claimedBy }) => claimedBy ?? []))];
  const sentTrips = await loadSentDeliveryComponents(ctx, removalIds, executor);
  return claims.map(({ row: delivery, facility, vehicleType, location, transportEvidenceDocumentCount }) => {
    const route = resolveDeliveryTransportRoute({ ...delivery, location: location ? { ...location, distanceKm: delivery.recordedDistanceKm, distanceSource: delivery.recordedDistanceSource } : null });
    const derived = deriveTransportLeg({
      origin: facility, destination: {
        name: route.locationName,
        gpsLatitude: route.locationGpsLatitude,
        gpsLongitude: route.locationGpsLongitude,
      }, vehicle: { vehicleType },
      loadMassKg: delivery.deliveredWetMassKg,
      storedDistanceKm: route.distanceKm,
      storedDistanceSource: route.distanceSource,
    });
    const sent = delivery.transportClaimedByRemovalId && sentTrips.get(delivery.id);
    return {
      ...(delivery.transportClaimedByRemovalId && { transportClaimedByRemovalId: delivery.transportClaimedByRemovalId }),
      ...(sent && { countedComponentId: sent.componentId }),
      originGpsLatitude: derived.originGpsLatitude,
      originGpsLongitude: derived.originGpsLongitude,
      destinationGpsLatitude: derived.destinationGpsLatitude,
      destinationGpsLongitude: derived.destinationGpsLongitude,
      distanceSource: derived.distanceSource,
      transportMethodType: derived.transportMethodType,
      calculationMethodType: derived.calculationMethodType,
      vehicleType: sent && sent.vehicleType !== undefined ? sent.vehicleType : derived.vehicleType,
      modelYear: derived.modelYear,
      loadMassKg: derived.loadMassKg,
      // Keep incomplete routes visible to readiness and aggregation; never drop a delivery.
      distanceKm: derived.distanceKm ?? 0,
      id: delivery.id, entityId: delivery.id, entityType: "biochar" as const,
      organizationId: ctx.organizationId, version: delivery.version, isDerived: true,
      originName: facility.name,
      destinationName: `${delivery.code}: ${route.locationName ?? "Customer location not set"}`,
      createdAt: delivery.createdAt, updatedAt: delivery.updatedAt,
      transportEvidenceDocumentCount,
    };
  });
}

/** An omitted perspective requests the raw delivery records for physical accounting. */
export async function loadBiocharDeliveryTransportLegs(
  ctx: OrgContext,
  scope: { deliveryIds: readonly string[]; removalId?: string | null; includeExcluded?: boolean },
  executor: typeof db | DbTransaction = db,
) {
  requireOrgScope(ctx);
  const ids = [...new Set(scope.deliveryIds)].sort();
  if (!ids.length) return [];
  const claims = await loadDeliveryClaims(ctx, ids, executor);
  if (claims.length !== ids.length) throw new SafeError("A Removal delivery could not be loaded.");
  const [legs, ownership] = await Promise.all([
    loadRecordedDeliveryLegs(ctx, claims, executor),
    !scope.removalId ? undefined : loadDeliveryRemovalOwnership(ctx, [...new Set(claims.map(({ row }) => row.facilityId))], executor),
  ]);
  return legs.flatMap((leg, index) => {
    const { row, claimedBy, reservedBy, hasReservation, vehicleType } = claims[index];
    const claim = { id: row.id, code: row.code, facilityId: row.facilityId, claimedBy, reservedBy, hasReservation, vehicleType };
    const decision = ownership?.ownerFor(claim, scope.removalId) ??
      { ...deliveryOwnership(claim, [], new Set(), scope.removalId), heldElsewhere: undefined };
    if (decision.excludedFromRemoval && !scope.includeExcluded) return [];
    return [{ ...leg, excludedFromRemoval: decision.excludedFromRemoval, heldElsewhere: decision.heldElsewhere,
      diagnostic: decision.diagnostic, knownZero: decision.knownZero }];
  });
}
