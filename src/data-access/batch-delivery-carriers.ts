import { and, eq, inArray } from "drizzle-orm";
import { creditBatchProductionRuns } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { compareCarryingBatches } from "@/lib/certification/delivery-transport-ownership";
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
  if (!runIds.length) return { carriers, awaiting };
  const memberships = await reader.select({ runId: creditBatchProductionRuns.productionRunId, batchId: creditBatchProductionRuns.creditBatchId })
    .from(creditBatchProductionRuns).where(and(eq(creditBatchProductionRuns.organizationId, ctx.organizationId), inArray(creditBatchProductionRuns.productionRunId, runIds)));
  const batchByRun = new Map(memberships.map(row => [row.runId, row.batchId]));
  for (const facilityId of new Set(claims.map(({ row }) => row.facilityId))) {
    const ownership = await loadDeliveryRemovalOwnership(ctx, facilityId, reader);
    for (const { row, ...claim } of claims.filter(({ row }) => row.facilityId === facilityId)) {
      const { owner, awaitingFirstSend } = ownership.ownerFor({ id: row.id, ...claim });
      if (!owner) {
        if (awaitingFirstSend) awaiting.add(row.id);
        continue;
      }
      const loaded = new Set(positive.filter(share => share.deliveryId === row.id).map(share => batchByRun.get(share.productionRunId)));
      const carrier = owner.creditBatchIds.filter(id => loaded.has(id)).flatMap(id => ownership.batchById.get(id) ?? []).sort(compareCarryingBatches)[0];
      if (carrier) carriers.set(row.id, { removalId: owner.id, creditBatchId: carrier.id, code: carrier.code });
    }
  }
  return { carriers, awaiting };
}
