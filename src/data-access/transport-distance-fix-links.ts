import { customerLocationDistanceLink, supplierLocationDistanceLink } from "@/lib/location-distance-links";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { deliveries, feedstocks, customerLocations, supplierLocations } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { requireOrgScope } from "./utils";

export async function getTransportDistanceFixLinks(
  ctx: OrgContext, feedstockIds: string[], deliveryIds: string[],
): Promise<Map<string, string>> {
  requireOrgScope(ctx);
  const links = new Map<string, string>();
  if (feedstockIds.length) {
    const rows = await db.select({ id: feedstocks.id, facilityId: feedstocks.facilityId, supplierId: feedstocks.supplierId, locationId: supplierLocations.id })
      .from(feedstocks).leftJoin(supplierLocations, and(eq(supplierLocations.organizationId, ctx.organizationId), eq(supplierLocations.supplierId, feedstocks.supplierId), eq(supplierLocations.isDefault, true)))
      .where(and(eq(feedstocks.organizationId, ctx.organizationId), inArray(feedstocks.id, feedstockIds)));
    for (const row of rows) links.set(row.id, supplierLocationDistanceLink({ facilityId: row.facilityId, partyId: row.supplierId, locationId: row.locationId }));
  }
  if (deliveryIds.length) {
    const rows = await db.select({ id: deliveries.id, facilityId: deliveries.facilityId, customerId: customerLocations.customerId, locationId: deliveries.customerLocationId })
      .from(deliveries).innerJoin(customerLocations, and(eq(customerLocations.organizationId, ctx.organizationId), eq(customerLocations.id, deliveries.customerLocationId)))
      .where(and(eq(deliveries.organizationId, ctx.organizationId), inArray(deliveries.id, deliveryIds)));
    for (const row of rows) links.set(row.id, customerLocationDistanceLink({ facilityId: row.facilityId, partyId: row.customerId, locationId: row.locationId }));
  }
  return links;
}
