import { loadSentDeliveryComponents } from "./sent-delivery-components";
import { deliveryTripCountsForRemoval } from "@/lib/certification/delivery-vehicle-types";
import { db } from "@/db";
import { customerLocations, deliveries, facilities, orders, vehicles } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { deriveTransportLeg, resolveDeliveryTransportRoute } from "@/lib/calculations/transport-leg";
import { SafeError } from "@/lib/errors";
import { and, eq, inArray } from "drizzle-orm";
import type { TransportLegWithEvidence } from "./transport-legs";
import { transportEvidenceDocumentCount } from "./transport-evidence-projections";
import { requireOrgScope, type Executor } from "./utils";

/**
 * Project recorded whole loads onto delivery distances, optionally filtering by Removal claim. These rows are
 * read-model legs, identified by delivery, not persisted product transport legs.
 */
export async function loadBiocharDeliveryTransportLegs(
  ctx: OrgContext,
  scope: { deliveryIds: readonly string[]; removalId?: string | null } | { removalByDelivery: ReadonlyMap<string, string | null | undefined> },
  executor: Executor = db,
): Promise<(TransportLegWithEvidence & { countedComponentId?: string; transportClaimedByRemovalId?: string })[]> {
  requireOrgScope(ctx);
  const ids = [...new Set("deliveryIds" in scope ? scope.deliveryIds : scope.removalByDelivery.keys())].sort();
  if (!ids.length) return [];
  const rows = await executor.select({ delivery: deliveries, facility: {
      name: facilities.name,
      gpsLatitude: facilities.gpsLatitude,
      gpsLongitude: facilities.gpsLongitude,
    }, vehicleType: vehicles.vehicleType, location: customerLocations,
    transportEvidenceDocumentCount: transportEvidenceDocumentCount(ctx.organizationId, "delivery", "deliveryId"),
  })
    .from(deliveries)
    .innerJoin(facilities, and(eq(facilities.id, deliveries.facilityId), eq(facilities.organizationId, ctx.organizationId)))
    .leftJoin(vehicles, and(eq(vehicles.id, deliveries.vehicleId), eq(vehicles.organizationId, ctx.organizationId)))
    .leftJoin(orders, and(eq(orders.id, deliveries.orderId), eq(orders.organizationId, ctx.organizationId)))
    .leftJoin(customerLocations, and(eq(customerLocations.id, orders.customerLocationId), eq(customerLocations.organizationId, ctx.organizationId)))
    .where(and(inArray(deliveries.id, ids), eq(deliveries.organizationId, ctx.organizationId)));
  if (rows.length !== ids.length) throw new SafeError("A Removal delivery could not be loaded.");
  const counted = rows.filter(({ delivery }) => {
    const removalId = "deliveryIds" in scope ? scope.removalId : scope.removalByDelivery.get(delivery.id);
    return removalId === undefined || deliveryTripCountsForRemoval(delivery.transportClaimedByRemovalId, removalId);
  });
  const removalIds = "removalByDelivery" in scope
    ? [...scope.removalByDelivery.values()].filter((id): id is string => !!id)
    : [];
  const sentTrips = await loadSentDeliveryComponents(ctx, [...new Set([
    ...removalIds, ...counted.flatMap(({ delivery }) => delivery.transportClaimedByRemovalId ?? []),
  ])], executor);
  return counted.sort((a, b) => a.delivery.id.localeCompare(b.delivery.id)).map(({ delivery, facility, vehicleType, location, transportEvidenceDocumentCount }) => {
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
