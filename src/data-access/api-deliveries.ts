import { and, desc, eq, exists, getTableColumns, gt, gte, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { deliveries, deliveryLines, customerLocations } from "@/db/schema";
import type { DeliveryRepresentation } from "@/lib/representations/deliveries";
import type { OrgContext } from "@/lib/auth/server";
import { DomainError } from "@/lib/domain-errors";
import { requireOrgScope, type Executor } from "./utils";
import { findApiOrder } from "./api-orders";
import { findApiStorageLocation } from "./api-storage-locations";
import { deliveryApplicationBalanceFields } from "./delivery-application-balance";
import { lookupCursorCreatedAt, lookupPosition, lookupSearch, requireApiLookupFacility, type ApiLookupIdentifier, type ApiLookupPosition } from "./api-lookup-filters";

export interface ApiDeliveryFilters {
  customerLocationId?: string; q?: string; code?: string; facilityId?: string; orderId?: string; storageLocationId?: string; deliveredFrom?: string; deliveredBefore?: string; hasRemainingMass?: "true" | "false";
}

/** Read every line with its trip version, even when filtering the list by one order. */
function deliveryFields(ctx: OrgContext) {
  requireOrgScope(ctx);
  return { ...getTableColumns(deliveries), lines: sql<DeliveryRepresentation["lines"]>`(
    select coalesce(json_agg(json_build_object(
      'id', line.id, 'position', line.position, 'orderId', line.order_id, 'storageLocationId', line.storage_location_id,
      'deliveredWetMassKg', line.delivered_wet_mass_kg, 'moisturePercent', line.moisture_content_percent,
      'massDryKg', line.mass_dry_kg
    ) order by line.position), '[]'::json)
    from delivery_lines line
    where line.organization_id = ${ctx.organizationId} and line.delivery_id = "deliveries"."id"
  )` };
}

/** Archived deliveries remain readable by id or code. */
export async function findApiDelivery(ctx: OrgContext, identifier: ApiLookupIdentifier, executor: Executor = db) {
  requireOrgScope(ctx);
  const [row] = await executor.select(deliveryFields(ctx)).from(deliveries).where(and(
    eq(deliveries.organizationId, ctx.organizationId),
    "id" in identifier ? eq(deliveries.id, identifier.id) : eq(deliveries.code, identifier.code),
  )).limit(1);
  if (!row) throw new DomainError("not_found", "Delivery was not found.", {
    issues: [{ path: ["deliveryId"], code: "not_found", message: "Delivery was not found." }],
  });
  return row;
}

export async function listApiDeliveries(ctx: OrgContext, filters: ApiDeliveryFilters, limit: number, cursor?: ApiLookupPosition) {
  requireOrgScope(ctx);
  await requireApiLookupFacility(ctx, filters.facilityId);
  if (filters.orderId) await findApiOrder(ctx, { id: filters.orderId });
  if (filters.storageLocationId) await findApiStorageLocation(ctx, { id: filters.storageLocationId });
  if (filters.customerLocationId) {
    const [location] = await db.select({ id: customerLocations.id }).from(customerLocations).where(and(
      eq(customerLocations.organizationId, ctx.organizationId), eq(customerLocations.id, filters.customerLocationId)));
    if (!location) throw new DomainError("not_found", "Customer location was not found.", {
      issues: [{ path: ["customerLocationId"], code: "not_found", message: "Customer location was not found." }],
    });
  }
  const matchingLine = !filters.orderId && !filters.storageLocationId ? undefined : exists(
    db.select({ id: deliveryLines.id }).from(deliveryLines).where(and(
      eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.deliveryId, deliveries.id),
      filters.orderId ? eq(deliveryLines.orderId, filters.orderId) : undefined,
      filters.storageLocationId ? eq(deliveryLines.storageLocationId, filters.storageLocationId) : undefined,
    )),
  );
  return db.select({ ...deliveryFields(ctx), cursorCreatedAt: lookupCursorCreatedAt(deliveries.createdAt) }).from(deliveries).where(and(
    eq(deliveries.organizationId, ctx.organizationId), isNull(deliveries.archivedAt),
    filters.facilityId === undefined ? undefined : eq(deliveries.facilityId, filters.facilityId),
    filters.customerLocationId ? eq(deliveries.customerLocationId, filters.customerLocationId) : undefined, matchingLine,
    filters.hasRemainingMass === undefined ? undefined : filters.hasRemainingMass === "true"
      ? gt(deliveryApplicationBalanceFields(ctx).remainingWetMassKg, 0) : eq(deliveryApplicationBalanceFields(ctx).remainingWetMassKg, 0),
    filters.code === undefined ? undefined : eq(deliveries.code, filters.code),
    filters.deliveredFrom === undefined ? undefined : gte(deliveries.deliveryDate, new Date(filters.deliveredFrom)),
    filters.deliveredBefore === undefined ? undefined : lt(deliveries.deliveryDate, new Date(filters.deliveredBefore)),
    lookupSearch({ name: deliveries.code }, filters.q), lookupPosition(deliveries, cursor),
  )).orderBy(desc(deliveries.createdAt), desc(deliveries.id)).limit(limit + 1);
}
