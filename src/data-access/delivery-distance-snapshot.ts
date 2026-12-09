import { and, eq } from "drizzle-orm";
import type { DbTransaction } from "@/db";
import { customerLocationFacilityDistances } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import type { DistanceSourceValue } from "@/schemas/distance-source";
import { requireOrgScope } from "./utils";

/** Capture the route at delivery save time, independently of its optional override. */
export async function deliveryDistanceSnapshot(
  ctx: OrgContext, tx: DbTransaction,
  delivery: { customerLocationId: string; facilityId: string; distanceKmOverride: number | null; distanceSource: DistanceSourceValue | null },
) {
  requireOrgScope(ctx);
  const [pair] = await tx.select({
    distanceKm: customerLocationFacilityDistances.distanceKm,
    distanceSource: customerLocationFacilityDistances.distanceSource,
  }).from(customerLocationFacilityDistances).where(and(
    eq(customerLocationFacilityDistances.organizationId, ctx.organizationId),
    eq(customerLocationFacilityDistances.locationId, delivery.customerLocationId),
    eq(customerLocationFacilityDistances.facilityId, delivery.facilityId),
  ));
  return { recordedDistanceKm: pair?.distanceKm ?? null, recordedDistanceSource: pair?.distanceSource ?? null };
}
