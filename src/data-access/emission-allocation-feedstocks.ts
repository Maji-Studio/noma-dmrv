import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { creditBatchProductionRuns, creditBatches, feedstocks, productionRunFeedstocks, productionRuns, storageLocations } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { formatFacilityDate, formatUtcDate } from "@/lib/date-utils";
import { CANCELLED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import type { AllocationFeedstockFact } from "@/lib/certification/emission-allocation-facts";
import { MASS_PRECISION_FACTOR } from "@/lib/feedstock-draw-replay";
import type { FeedstockDeliveryUsage } from "@/types/feedstock-delivery-usage";
import { getFeedstockDeliveryUsage } from "./feedstock-delivery-usage";
import { getFeedstockTransportOwners } from "./feedstock-transport-ownership";
import { getTransportLegsForEntities } from "./transport-legs";
import { requireOrgScope } from "./utils";

type Reader = Pick<typeof db, "select" | "selectDistinct">;

type Draw = { creditBatchId: string | null; wetKg: number; runId: string };

async function loadBatchCodes(ctx: OrgContext, ids: string[], reader: Reader): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await reader.select({ id: creditBatches.id, code: creditBatches.code }).from(creditBatches)
    .where(and(eq(creditBatches.organizationId, ctx.organizationId), inArray(creditBatches.id, ids)));
  return new Map(rows.map(row => [row.id, row.code]));
}

/**
 * Re-groups a delivery's draws by the emissions contributor map, so a failed run
 * counts in the batch whose window holds its end day, not under "no credit batch".
 */
export function regroupUsageByContributors(usage: FeedstockDeliveryUsage, draws: readonly Draw[], codes: ReadonlyMap<string, string>) {
  const round = (value: number) => Math.round(value * MASS_PRECISION_FACTOR) / MASS_PRECISION_FACTOR;
  usage.creditBatches = []; usage.unbatchedRunWetKg = 0;
  for (const draw of draws) {
    const code = draw.creditBatchId ? codes.get(draw.creditBatchId) : undefined;
    if (!draw.creditBatchId || code === undefined) { usage.unbatchedRunWetKg = round(usage.unbatchedRunWetKg + draw.wetKg); continue; }
    let batch = usage.creditBatches.find(row => row.creditBatchId === draw.creditBatchId);
    if (!batch) { batch = { creditBatchId: draw.creditBatchId, code, wetKg: 0 }; usage.creditBatches.push(batch); }
    batch.wetKg = round(batch.wetKg + draw.wetKg);
  }
}

/**
 * Every live feedstock delivery in the facility, so one no run drew from shows as
 * not yet allocated, plus any delivery a run links even if since archived.
 */
export async function loadAllocationFeedstocks(ctx: OrgContext, facilityId: string, runIds: string[], timezone: string, reader: Reader,
  batchByRun: ReadonlyMap<string, string>, transportOwner: (feedstockId: string, liveOwner?: string) => string | undefined) {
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
  const [usage, owners, legs, uses] = await Promise.all([
    getFeedstockDeliveryUsage(ctx, { feedstockIds: ids }, reader),
    getFeedstockTransportOwners(ctx, ids, reader),
    getTransportLegsForEntities(ctx, "feedstock", ids, reader),
    reader.select({ feedstockId: productionRunFeedstocks.feedstockId, runId: productionRuns.id, runCode: productionRuns.code,
      wetKg: productionRunFeedstocks.wetMassUsedKg, startTime: productionRuns.startTime, creditBatchId: creditBatches.id }).from(productionRunFeedstocks)
      .innerJoin(productionRuns, and(eq(productionRuns.organizationId, ctx.organizationId), eq(productionRuns.id, productionRunFeedstocks.productionRunId),
        ne(productionRuns.status, CANCELLED_PRODUCTION_RUN_STATUS)))
      .leftJoin(creditBatchProductionRuns, and(eq(creditBatchProductionRuns.organizationId, ctx.organizationId), eq(creditBatchProductionRuns.productionRunId, productionRuns.id)))
      .leftJoin(creditBatches, and(eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.id, creditBatchProductionRuns.creditBatchId)))
      .where(and(eq(productionRunFeedstocks.organizationId, ctx.organizationId), inArray(productionRunFeedstocks.feedstockId, ids))),
  ]);
  for (const use of uses) use.creditBatchId = batchByRun.get(use.runId) ?? use.creditBatchId;
  const batchCodes = await loadBatchCodes(ctx, [...new Set(uses.flatMap(use => use.creditBatchId ? [use.creditBatchId] : []))], reader);
  for (const row of usage) regroupUsageByContributors(row, uses.filter(use => use.feedstockId === row.id), batchCodes);
  const usageById = new Map(usage.map(row => [row.id, row]));
  return rows.map(({ stock, binName }): AllocationFeedstockFact => {
    const draws = uses.filter(row => row.feedstockId === stock.id);
    const owner = transportOwner(stock.id, owners.get(stock.id));
    const first = draws.find(row => row.runId === owner);
    const runsByBatch: Record<string, string[]> = {};
    for (const draw of draws) {
      if (!draw.creditBatchId) continue;
      const codes = runsByBatch[draw.creditBatchId] ?? [];
      if (!codes.includes(draw.runCode)) codes.push(draw.runCode);
      runsByBatch[draw.creditBatchId] = codes.sort();
    }
    return {
      id: stock.id, code: stock.code, date: formatUtcDate(stock.deliveryDate), binId: stock.storageLocationId, binName,
      usage: usageById.get(stock.id)!, runsByBatch,
      firstRun: first?.creditBatchId ? { id: first.runId, code: first.runCode,
        date: formatFacilityDate(first.startTime, timezone), creditBatchId: first.creditBatchId } : undefined,
      legs: legs.filter(leg => leg.entityId === stock.id).map(leg => ({ id: leg.id, oneWayKm: leg.distanceKm, loadKg: leg.loadMassKg })),
    };
  });
}
