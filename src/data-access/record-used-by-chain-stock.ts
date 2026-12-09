import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { applications, deliveryLines, binMovements, outputStockAllocations } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { usedByEdge } from "@/lib/record-used-by-chain-graph";
import type { RecordUsedByEdge } from "@/lib/record-used-by-chain";
import { liveOutputDraw } from "./output-stock-active-movements";
import { requireOrgScope } from "./utils";

/** Live layer draws, aggregated before traversal so corrections cannot count twice. */
export async function readUsedByStockEdges(
  ctx: OrgContext, kind: "productionRun" | "biocharProduct" | "delivery", ids: string[],
): Promise<RecordUsedByEdge[]> {
  requireOrgScope(ctx);
  if (!ids.length) return [];
  const org = ctx.organizationId;
  const column = kind === "delivery" ? deliveryLines.deliveryId
    : kind === "productionRun" ? outputStockAllocations.productionRunId : outputStockAllocations.biocharProductId;
  const rows = await db.select({
    runId: outputStockAllocations.productionRunId, productId: outputStockAllocations.biocharProductId,
    deliveryId: deliveryLines.deliveryId, lineId: deliveryLines.id, orderId: deliveryLines.orderId,
  }).from(outputStockAllocations)
    .innerJoin(deliveryLines, and(eq(deliveryLines.id, outputStockAllocations.deliveryLineId), eq(deliveryLines.organizationId, org)))
    .innerJoin(binMovements, and(eq(binMovements.organizationId, org), eq(binMovements.id, outputStockAllocations.movementId)))
    .where(and(eq(outputStockAllocations.organizationId, org), inArray(column, ids),
      liveOutputDraw(ctx, db)))
    .groupBy(outputStockAllocations.productionRunId, outputStockAllocations.biocharProductId, deliveryLines.deliveryId, deliveryLines.id, deliveryLines.orderId)
    .having(or(gt(sql`sum(${outputStockAllocations.dryMassKg})`, 0), gt(sql`sum(${outputStockAllocations.wetMassKg})`, 0)));
  const draws = rows.flatMap(row => {
    if (!row.deliveryId) return [];
    const sourceKind = row.runId ? "productionRun" : "biocharProduct";
    const sourceId = row.runId ?? row.productId;
    if (!sourceId) return [];
    return [usedByEdge(sourceKind, sourceId, "delivery", row.deliveryId)];
  });
  if (kind === "delivery" || !rows.length) return draws;
  // Expand only the live draws reached from these material sources. A later
  // traversal branch can reach a different line of an already known trip.
  const applied = await db.select({ id: applications.id, lineId: applications.deliveryLineId })
    .from(applications).where(and(eq(applications.organizationId, org), inArray(applications.deliveryLineId, rows.map(row => row.lineId))));
  const tripByLine = new Map(rows.map(row => [row.lineId, row.deliveryId]));
  return [...draws, ...rows.map(row => usedByEdge("order", row.orderId, "delivery", row.deliveryId)),
    ...applied.map(row => usedByEdge("delivery", tripByLine.get(row.lineId)!, "application", row.id))];
}
