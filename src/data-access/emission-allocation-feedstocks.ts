import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { creditBatchProductionRuns, creditBatches, feedstocks, productionRunFeedstocks, productionRuns, storageLocations } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { formatFacilityDate, formatUtcDate } from "@/lib/date-utils";
import { CANCELLED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import type { AllocationFeedstockFact } from "@/lib/certification/emission-allocation-facts";
import { getTransportFeedstockSnapshotOwners } from "./certification-lineage-guards";
import { getFeedstockTransportOwners } from "./feedstock-transport-ownership";
import { getFeedstockDeliveryUsage } from "./feedstock-delivery-usage";
import { getTransportLegsForEntities } from "./transport-legs";
import { requireOrgScope } from "./utils";

type Reader = Pick<typeof db, "select" | "selectDistinct">;

/**
 * Every live feedstock delivery in the facility, so one no run drew from shows as
 * not yet allocated, plus any delivery a run links even if since archived.
 */
export async function loadAllocationFeedstocks(ctx: OrgContext, facilityId: string, runIds: string[], timezone: string, reader: Reader,
  batchByRun: ReadonlyMap<string, string>, relativeRemovals: ReadonlyMap<string, string | null>,
  visibleRemovalIds: ReadonlySet<string>, transportOwner: (feedstockId: string) => string | undefined) {
  requireOrgScope(ctx);
  const links = runIds.length ? await reader.select({ feedstockId: productionRunFeedstocks.feedstockId }).from(productionRunFeedstocks)
    .where(and(eq(productionRunFeedstocks.organizationId, ctx.organizationId), inArray(productionRunFeedstocks.productionRunId, runIds))) : [];
  const linkedIds = [...new Set(links.map(row => row.feedstockId))];
  const rows = await reader.select({ stock: feedstocks, binName: storageLocations.name }).from(feedstocks)
    .innerJoin(storageLocations, and(eq(storageLocations.organizationId, ctx.organizationId), eq(storageLocations.id, feedstocks.storageLocationId)))
    .where(and(eq(feedstocks.organizationId, ctx.organizationId), eq(feedstocks.facilityId, facilityId),
      or(isNull(feedstocks.archivedAt), linkedIds.length ? inArray(feedstocks.id, linkedIds) : undefined)));
  const ids = rows.map(row => row.stock.id);
  if (!ids.length) return [];
  const [countedRemovals, usage, legs, uses] = await Promise.all([
    getTransportFeedstockSnapshotOwners(ctx, ids, reader),
    getFeedstockDeliveryUsage(ctx, { feedstockIds: ids }, batchByRun, reader),
    getTransportLegsForEntities(ctx, "feedstock", ids, reader),
    reader.select({ feedstockId: productionRunFeedstocks.feedstockId, runId: productionRuns.id, runCode: productionRuns.code,
      startTime: productionRuns.startTime, creditBatchId: creditBatches.id }).from(productionRunFeedstocks)
      .innerJoin(productionRuns, and(eq(productionRuns.organizationId, ctx.organizationId), eq(productionRuns.id, productionRunFeedstocks.productionRunId),
        ne(productionRuns.status, CANCELLED_PRODUCTION_RUN_STATUS)))
      .leftJoin(creditBatchProductionRuns, and(eq(creditBatchProductionRuns.organizationId, ctx.organizationId), eq(creditBatchProductionRuns.productionRunId, productionRuns.id)))
      .leftJoin(creditBatches, and(eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.id, creditBatchProductionRuns.creditBatchId)))
      .where(and(eq(productionRunFeedstocks.organizationId, ctx.organizationId), inArray(productionRunFeedstocks.feedstockId, ids))),
  ]);
  // Competing snapshots can exclude a failed run from the counted owners. Use its
  // physical transport ownership to find the reservation without reallocating batch figures.
  const competingIds = [...countedRemovals].filter(([id, owners]) => owners.size > 1 && !transportOwner(id)).map(([id]) => id);
  const physicalOwners = await getFeedstockTransportOwners(ctx, competingIds, reader);
  for (const use of uses) use.creditBatchId = batchByRun.get(use.runId) ?? use.creditBatchId;
  const usageById = new Map(usage.map(row => [row.id, row]));
  return rows.map(({ stock, binName }): AllocationFeedstockFact => {
    const draws = uses.filter(row => row.feedstockId === stock.id);
    const owner = transportOwner(stock.id);
    const first = draws.find(row => row.runId === owner);
    const relativeDraw = first ?? draws.find(row => row.runId === physicalOwners.get(stock.id));
    const relativeBatch = relativeDraw?.creditBatchId;
    const candidates = countedRemovals.get(stock.id);
    const snapshots = [...(candidates?.values() ?? [])].filter(snapshot => visibleRemovalIds.has(snapshot.removalId));
    const sent = snapshots.filter(snapshot => !snapshot.pending).sort((a, b) => a.removalId.localeCompare(b.removalId));
    const relative = relativeBatch && relativeRemovals.get(relativeBatch);
    const countedOwner = candidates?.size && !snapshots.length ? null
      : sent.find(snapshot => snapshot.removalId === relative) ?? sent[0]
        ?? snapshots.find(snapshot => snapshot.removalId === relative) ?? (snapshots.length === 1 ? snapshots[0] : undefined);
    const runsByBatch: Record<string, string[]> = {};
    for (const draw of draws) {
      if (!draw.creditBatchId) continue;
      const codes = runsByBatch[draw.creditBatchId] ?? [];
      if (!codes.includes(draw.runCode)) codes.push(draw.runCode);
      runsByBatch[draw.creditBatchId] = codes.sort();
    }
    return {
      id: stock.id, code: stock.code, date: formatUtcDate(stock.deliveryDate), binId: stock.storageLocationId, binName,
      countedOwner,
      usage: usageById.get(stock.id)!, runsByBatch,
      firstRun: first?.creditBatchId ? { id: first.runId, code: first.runCode,
        date: formatFacilityDate(first.startTime, timezone), creditBatchId: first.creditBatchId } : undefined,
      legs: legs.filter(leg => leg.entityId === stock.id).map(leg => ({ id: leg.id, oneWayKm: leg.distanceKm, loadKg: leg.loadMassKg })),
    };
  });
}
