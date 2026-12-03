import { and, eq, inArray } from "drizzle-orm";
import { creditBatchProductionRuns } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { deliveryCarryingBatch } from "@/lib/certification/delivery-transport-ownership";
import { getDeliveryAllocationProvenance } from "./delivery-allocation-provenance";
import { loadDeliveryRemovalOwnership, loadDeliveryClaims } from "./delivery-removal-ownership";
import type { db, DbTransaction } from "@/db";
import { requireOrgScope } from "./utils";

export async function loadBatchDeliveryCarriers(ctx: OrgContext, deliveryIds: string[], reader: typeof db | DbTransaction) {
  requireOrgScope(ctx);
  const carriers = new Map<string, { removalId: string; creditBatchId: string; code: string }>();
  // Several draft Removals use the delivery and none has sent or reserved it yet.
  const awaiting = new Set<string>();
  if (!deliveryIds.length) return { carriers, awaiting };
  const [claims, shares] = await Promise.all([
    loadDeliveryClaims(ctx, deliveryIds, reader),
    getDeliveryAllocationProvenance(ctx, deliveryIds, reader),
  ]);
  const positive = shares.filter(share => share.wetMassKg > 0 || share.dryMassKg > 0);
  const runIds = [...new Set(positive.map(share => share.productionRunId))];
  const memberships = runIds.length ? await reader.select({ runId: creditBatchProductionRuns.productionRunId, batchId: creditBatchProductionRuns.creditBatchId })
    .from(creditBatchProductionRuns).where(and(eq(creditBatchProductionRuns.organizationId, ctx.organizationId), inArray(creditBatchProductionRuns.productionRunId, runIds))) : [];
  const batchByRun = new Map(memberships.map(row => [row.runId, row.batchId]));
  const ownership = await loadDeliveryRemovalOwnership(ctx, [...new Set(claims.map(({ row }) => row.facilityId))], reader);
  for (const { row, ...claim } of claims) {
    const { owner, awaitingFirstSend } = ownership.ownerFor({ id: row.id, facilityId: row.facilityId, ...claim });
    if (!owner) {
      if (awaitingFirstSend) awaiting.add(row.id);
      continue;
    }
    const loaded = new Set(positive.filter(share => share.deliveryId === row.id).flatMap(share => batchByRun.get(share.productionRunId) ?? []));
    const carrier = deliveryCarryingBatch(owner, loaded, ownership.batchById);
    if (carrier) carriers.set(row.id, { removalId: owner.id, creditBatchId: carrier.id, code: carrier.code });
  }
  return { carriers, awaiting };
}
