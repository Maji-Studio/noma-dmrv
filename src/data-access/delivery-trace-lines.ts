import { and, eq, inArray } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import { deliveryLines, orders } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { requireOrgScope } from "./utils";

export async function readDeliveryTraceLines(ctx: OrgContext, deliveryIds: string[], executor: typeof db | DbTransaction = db) {
  requireOrgScope(ctx);
  if (!deliveryIds.length) return [];
  return executor.select({ id: deliveryLines.id, deliveryId: deliveryLines.deliveryId, binId: deliveryLines.storageLocationId,
    wetKg: deliveryLines.deliveredWetMassKg, dryKg: deliveryLines.massDryKg,
    order: { id: orders.id, code: orders.code, orderDate: orders.orderDate, quantityKg: orders.quantityKg } })
    .from(deliveryLines)
    .innerJoin(orders, and(eq(deliveryLines.orderId, orders.id), eq(orders.organizationId, ctx.organizationId)))
    .where(and(inArray(deliveryLines.deliveryId, deliveryIds), eq(deliveryLines.organizationId, ctx.organizationId)))
    .orderBy(deliveryLines.deliveryId, deliveryLines.position);
}
