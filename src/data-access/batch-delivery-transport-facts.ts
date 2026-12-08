import { loadRecordedDeliveryLegs } from "./biochar-delivery-transport";
import { formatFacilityDate } from "@/lib/date-utils";
import { and, eq, inArray } from "drizzle-orm";
import { creditBatchProductionRuns } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { deliveryCarryingBatch, type HeldDeliveryTrip } from "@/lib/certification/delivery-transport-ownership";
import { getDeliveryAllocationProvenance } from "./delivery-allocation-provenance";
import { loadDeliveryRemovalOwnership, loadDeliveryClaims } from "./delivery-removal-ownership";
import type { db, DbTransaction } from "@/db";
import { requireOrgScope } from "./utils";

/** Physical load membership comes from positive wet or dry run shares in saved provenance. */
export async function loadDeliveryBatchMemberships(ctx: OrgContext, deliveryIds: string[], reader: typeof db | DbTransaction) {
  requireOrgScope(ctx);
  const shares = await getDeliveryAllocationProvenance(ctx, deliveryIds, reader);
  const positive = shares.filter(share => share.wetMassKg > 0 || share.dryMassKg > 0);
  const runIds = [...new Set(positive.map(share => share.productionRunId))];
  const memberships = runIds.length ? await reader.select({ runId: creditBatchProductionRuns.productionRunId, batchId: creditBatchProductionRuns.creditBatchId })
    .from(creditBatchProductionRuns).where(and(eq(creditBatchProductionRuns.organizationId, ctx.organizationId), inArray(creditBatchProductionRuns.productionRunId, runIds))) : [];
  const batchByRun = new Map(memberships.map(row => [row.runId, row.batchId]));
  const batchesByDelivery = new Map<string, Set<string>>();
  for (const share of positive) {
    const batchId = batchByRun.get(share.productionRunId);
    if (!batchId) continue;
    const loaded = batchesByDelivery.get(share.deliveryId) ?? new Set<string>();
    loaded.add(batchId);
    batchesByDelivery.set(share.deliveryId, loaded);
  }
  return batchesByDelivery;
}

export async function loadBatchDeliveryTransportFacts(ctx: OrgContext, deliveryIds: string[], reader: typeof db | DbTransaction, removalId?: string | null) {
  requireOrgScope(ctx);
  const carriers = new Map<string, { removalId: string; creditBatchId: string; code: string; date: string }>();
  const heldElsewhere = new Map<string, HeldDeliveryTrip>();
  const unallocated = new Set<string>();
  const excluded = new Set<string>();
  const noEligibleRemoval = new Set<string>();
  const notHeld = new Set<string>();
  // Several draft Removals use the delivery and none has sent or reserved it yet.
  const awaiting = new Set<string>();
  if (!deliveryIds.length) return { carriers, notHeld, awaiting, noEligibleRemoval, unallocated, excluded, heldElsewhere, legs: [] };
  const [claims, batchesByDelivery] = await Promise.all([
    loadDeliveryClaims(ctx, deliveryIds, reader),
    loadDeliveryBatchMemberships(ctx, deliveryIds, reader),
  ]);
  const [ownership, legs] = await Promise.all([
    loadDeliveryRemovalOwnership(ctx, [...new Set(claims.map(({ row }) => row.facilityId))], reader),
    loadRecordedDeliveryLegs(ctx, claims, reader),
  ]);
  for (const { row, timezone, ...claim } of claims) {
    const decision = ownership.ownerFor({ id: row.id, code: row.code, facilityId: row.facilityId, ...claim }, removalId);
    if (decision.unallocated) unallocated.add(row.id);
    if (decision.excludedFromRemoval) excluded.add(row.id);
    if (decision.heldElsewhere) heldElsewhere.set(row.id, decision.heldElsewhere);
    if (decision.awaitingFirstSend) awaiting.add(row.id);
    if (decision.notHeld) notHeld.add(row.id);
    if (decision.noEligibleRemoval) noEligibleRemoval.add(row.id);
    const { owner } = decision;
    if (!owner) continue;
    const carrier = deliveryCarryingBatch(owner, batchesByDelivery.get(row.id) ?? new Set(), ownership.batchById);
    if (carrier) carriers.set(row.id, { removalId: owner.id, creditBatchId: carrier.id, code: carrier.code, date: formatFacilityDate(row.deliveryDate, timezone) });
  }
  return { carriers, notHeld, awaiting, noEligibleRemoval, unallocated, excluded, heldElsewhere, legs };
}
