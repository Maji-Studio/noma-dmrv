import { db } from "@/db";
import { sumNumeric } from "@/db/aggregate";
import { deliveryLines, deliveries, orders } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { and, count, countDistinct, eq, isNull, sql } from "drizzle-orm";
import { requireOrgScope } from "./utils";

export interface OrderStats {
  totalOrders: number;
  totalDeliveries: number;
  totalQuantityKg: number;
}

export interface OrderStatsFilters {
  facilityId?: string;
}

export async function getOrderStats(
  ctx: OrgContext,
  filters?: OrderStatsFilters,
): Promise<OrderStats> {
  requireOrgScope(ctx);
  const conditions = [isNull(orders.archivedAt)];
  if (filters?.facilityId) {
    conditions.push(eq(orders.facilityId, filters.facilityId));
  }

  const [[orderStats], [deliveryStats]] = await Promise.all([
    db.select({
      totalOrders: count(),
      totalQuantityKg: sumNumeric(sql`${orders.quantityKg}::numeric`),
    })
      .from(orders)
      .where(and(eq(orders.organizationId, ctx.organizationId), ...conditions)),
    db.select({ totalDeliveries: countDistinct(deliveries.id) })
      .from(deliveries)
    .innerJoin(deliveryLines, and(eq(deliveryLines.deliveryId, deliveries.id), eq(deliveryLines.organizationId, ctx.organizationId)))
      .innerJoin(orders, and(
        eq(deliveryLines.orderId, orders.id),
        eq(orders.organizationId, ctx.organizationId),
      ))
      .where(and(
        ...conditions,
        eq(deliveries.organizationId, ctx.organizationId),
        isNull(deliveries.archivedAt),
      )),
  ]);

  return {
    totalOrders: Number(orderStats.totalOrders),
    totalDeliveries: Number(deliveryStats.totalDeliveries),
    totalQuantityKg: orderStats.totalQuantityKg,
  };
}
