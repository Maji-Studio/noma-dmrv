import { db } from "@/db";
import { sumNumeric } from "@/db/aggregate";
import { deliveries, deliveryLines } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { and, countDistinct, eq, gte, lte, sql } from "drizzle-orm";
import { inDeliveryCreditBatchLineage } from "./credit-batch-lineage-filter";
import {
  activeDeliveriesCondition,
  getDeliveryColumnAvailability,
} from "./deliveries";
import { requireOrgScope } from "./utils";

export interface DeliveryStats {
  totalDeliveries: number;
  totalDeliveredWetMassKg: number;
  totalMassDryKg: number;
  deliveredCount: number;
}

export interface DeliveryStatsFilters {
  facilityId?: string;
  creditBatchId?: string;
  fromDate?: Date;
  toDate?: Date;
}

export async function getDeliveryStats(
  ctx: OrgContext,
  filters?: DeliveryStatsFilters,
): Promise<DeliveryStats> {
  requireOrgScope(ctx);
  const deliveryColumns = await getDeliveryColumnAvailability();
  const conditions = [
    ...activeDeliveriesCondition(deliveryColumns),
  ];

  if (filters?.facilityId) {
    conditions.push(eq(deliveries.facilityId, filters.facilityId));
  }
  if (filters?.creditBatchId) {
    conditions.push(
      inDeliveryCreditBatchLineage(
        ctx,
        filters.creditBatchId,
        deliveries.id,
        deliveryLines.id,
      ),
    );
  }
  if (filters?.fromDate) {
    conditions.push(gte(deliveries.deliveryDate, filters.fromDate));
  }
  if (filters?.toDate) {
    conditions.push(lte(deliveries.deliveryDate, filters.toDate));
  }

  const [stats] = await db
    .select({
      totalDeliveries: countDistinct(deliveries.id),
      deliveredCount: sql<number>`count(distinct ${deliveries.id}) filter (where ${deliveries.status} = 'delivered')`.mapWith(Number),
      totalDeliveredWetMassKg: sumNumeric(
        deliveryLines.deliveredWetMassKg,
        eq(deliveries.status, "delivered"),
      ),
      totalMassDryKg: sumNumeric(
        deliveryLines.massDryKg,
        eq(deliveries.status, "delivered"),
      ),
    })
    .from(deliveries)
    .innerJoin(deliveryLines, and(eq(deliveryLines.deliveryId, deliveries.id), eq(deliveryLines.organizationId, ctx.organizationId)))
    .where(and(eq(deliveries.organizationId, ctx.organizationId), ...conditions));

  return {
    totalDeliveries: Number(stats.totalDeliveries),
    totalDeliveredWetMassKg: stats.totalDeliveredWetMassKg || 0,
    totalMassDryKg: stats.totalMassDryKg || 0,
    deliveredCount: stats.deliveredCount,
  };
}
