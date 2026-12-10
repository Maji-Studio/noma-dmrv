import { orderFulfillmentExpression } from "./order-fulfillment-sql";
import { db, type DbTransaction } from "@/db";
import { sumNumeric } from "@/db/aggregate";
import { deliveryLines, deliveries, orders } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { deliveryBalanceExceeded, deliveryReferenceNotFound } from "@/lib/delivery-domain-errors";
import { publishOrderBalanceKg } from "@/lib/delivery-order-balance";
import { decimal, subtract } from "@/lib/output-stock/exact";
import { orderQuantityBelowAllocated } from "@/lib/order-domain-errors";
import { isStockOverdraw } from "@/lib/stock-overdraw";
import { and, count, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import { requireOrgScope } from "./utils";

type QueryExecutor = typeof db | DbTransaction;

interface AllocationOptions { excludeDeliveryId?: string; includeArchived?: boolean }

/** The order-balance rule: the lines of delivered (and, by default, unarchived) deliveries count against an order. */
function allocatedLineConditions(ctx: OrgContext, { excludeDeliveryId, includeArchived = false }: AllocationOptions): SQL[] {
  const conditions = [eq(deliveries.status, "delivered"), eq(deliveries.organizationId, ctx.organizationId)];
  if (!includeArchived) conditions.push(isNull(deliveries.archivedAt));
  if (excludeDeliveryId) conditions.push(ne(deliveries.id, excludeDeliveryId));
  return conditions;
}

/**
 * Wet mass each order has had delivered, by the same rule the save enforces, as
 * a subquery to left join on `orderId`; an order with no delivered line has no row.
 */
export function deliveredWetKgByOrder(ctx: OrgContext, options: AllocationOptions = {}) {
  requireOrgScope(ctx);
  return db
    .select({ orderId: deliveryLines.orderId, allocatedWetKg: sumNumeric(deliveryLines.deliveredWetMassKg).as("allocated_wet_kg") })
    .from(deliveries)
    .innerJoin(deliveryLines, and(eq(deliveryLines.deliveryId, deliveries.id), eq(deliveryLines.organizationId, ctx.organizationId)))
    .where(and(...allocatedLineConditions(ctx, options)))
    .groupBy(deliveryLines.orderId)
    .as("delivered_by_order");
}

export async function readDeliveryOrderAllocation(
  ctx: OrgContext,
  dbOrTx: QueryExecutor,
  orderId: string,
  options: AllocationOptions & { orderQuantityKg?: number } = {},
) {
  requireOrgScope(ctx);
  const { orderQuantityKg } = options;
  const conditions = [eq(deliveryLines.orderId, orderId), ...allocatedLineConditions(ctx, options)];

  const [row] = await dbOrTx
    .select({ allocatedWetKg: sumNumeric(deliveryLines.deliveredWetMassKg), deliveryCount: count(),
      // Cast back through real, exactly as the app's stored order column is
      // cast to numeric. Never compute the fulfillment boundary in JS floats.
      fulfillmentStatus: orderQuantityKg === undefined ? sql<null>`null` : orderFulfillmentExpression(sql`${orderQuantityKg}::real`, count(), sumNumeric(deliveryLines.deliveredWetMassKg)), })
    .from(deliveries)
    .innerJoin(deliveryLines, and(eq(deliveryLines.deliveryId, deliveries.id), eq(deliveryLines.organizationId, ctx.organizationId)))
    .where(and(...conditions));

  return { allocatedWetKg: Number(row?.allocatedWetKg ?? 0), deliveryCount: row?.deliveryCount ?? 0, fulfillmentStatus: row?.fulfillmentStatus ?? null };
}

async function deriveAllocatedWetKg(ctx: OrgContext, dbOrTx: QueryExecutor, orderId: string, excludeDeliveryId?: string): Promise<number> {
  return (await readDeliveryOrderAllocation(ctx, dbOrTx, orderId, { excludeDeliveryId })).allocatedWetKg;
}

export async function assertOrderQuantityCoversAllocations(
  ctx: OrgContext,
  tx: DbTransaction,
  params: { orderId: string; orderQuantityKg: number },
): Promise<void> {
  requireOrgScope(ctx);
  const allocatedWetKg = await deriveAllocatedWetKg(
    ctx,
    tx,
    params.orderId,
  );
  if (isStockOverdraw(allocatedWetKg, params.orderQuantityKg)) {
    throw orderQuantityBelowAllocated(allocatedWetKg);
  }
}

export async function deriveDeliveryOrderAvailableKg(
  ctx: OrgContext,
  dbOrTx: QueryExecutor,
  params: {
    orderId: string;
    orderQuantityKg: number;
    excludeDeliveryId?: string;
  },
): Promise<number> {
  requireOrgScope(ctx);
  const allocatedWetKg = await deriveAllocatedWetKg(
    ctx,
    dbOrTx,
    params.orderId,
    params.excludeDeliveryId,
  );
  return Math.max(0, Number(params.orderQuantityKg) - allocatedWetKg);
}

export async function assertDeliveryWithinOrderBalance(
  ctx: OrgContext,
  tx: DbTransaction,
  params: {
    orderId: string;
    orderQuantityKg: number;
    requestedWetKg: number | null | undefined;
    linePosition?: number;
    excludeDeliveryId?: string;
  },
): Promise<void> {
  requireOrgScope(ctx);
  if (params.requestedWetKg == null) return;

  const allocatedWetKg = await deriveAllocatedWetKg(
    ctx,
    tx,
    params.orderId,
    params.excludeDeliveryId,
  );
  const availableKg = Math.max(
    0,
    Number(params.orderQuantityKg) - allocatedWetKg,
  );
  if (isStockOverdraw(params.requestedWetKg, availableKg)) {
    throw deliveryBalanceExceeded(publishOrderBalanceKg(subtract(decimal(params.orderQuantityKg), decimal(allocatedWetKg))), params.requestedWetKg,
      params.linePosition === undefined ? undefined : ["lines", params.linePosition, "deliveredWetMassKg"]);
  }
}

/** Lock the order before deriving its allocated delivery mass. */
export async function lockDeliveryOrderAndAssertBalance(
  ctx: OrgContext,
  tx: DbTransaction,
  params: {
    orderId: string;
    requestedWetKg: number | null | undefined;
    linePosition?: number;
    excludeDeliveryId?: string;
  },
): Promise<void> {
  requireOrgScope(ctx);
  const [order] = await tx
    .select({ quantityKg: orders.quantityKg })
    .from(orders)
    .where(and(
      eq(orders.id, params.orderId),
      eq(orders.organizationId, ctx.organizationId),
    ))
    .for("update");
  if (!order) throw deliveryReferenceNotFound(["orderId"], "Order");

  await assertDeliveryWithinOrderBalance(ctx, tx, {
    ...params,
    orderQuantityKg: order.quantityKg,
  });
}
