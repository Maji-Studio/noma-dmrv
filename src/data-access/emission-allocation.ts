import { loadBatchProductionRelativeRemovals } from "./batch-production-relative-removals";
import { loadCountedFailedTransportOwners } from "./production-source-manifest";
import { replayArchivedBatchContributors } from "./archived-batch-failed-contributors";
import { deliveryCarryingBatch } from "@/lib/certification/delivery-transport-ownership";
import { loadDeliveryBatchMemberships } from "./batch-delivery-carriers";
import { loadRunEmissionContributors } from "./credit-batch-emission-contributors";
import { loadAllocationProductionClaims } from "./emission-allocation-production";
import { and, asc, eq } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import { certifierRemovals, creditBatches, facilities, productionRuns, reactors } from "@/db/schema";
import { buildEmissionAllocation } from "@/lib/certification/emission-allocation";
import { formatFacilityDate } from "@/lib/date-utils";
import { COMPLETED_PRODUCTION_RUN_STATUS, FAILED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import { SafeError } from "@/lib/errors";
import { loadCreditBatchRollups } from "./credit-batch-accounting";
import { loadAllocationFeedstocks } from "./emission-allocation-feedstocks";
import { loadAllocationDeliveries, loadAllocationManualEntries } from "./emission-allocation-sources";
import { requireOrgScope } from "./utils";
import type { OrgContext } from "@/lib/auth/server";
import type { EmissionAllocation, EmissionAllocationInput } from "@/types/emission-allocation";
import { loadDeliveryRemovalOwnership } from "./delivery-removal-ownership";

/** Facility-wide preview, read consistently with the same saved lineage as Emissions. */
export async function getEmissionAllocation(ctx: OrgContext, input: EmissionAllocationInput,
  executor: DbTransaction | typeof db = db,
): Promise<EmissionAllocation> {
  requireOrgScope(ctx);
  if (executor === db) return db.transaction(tx => getEmissionAllocation(ctx, input, tx), {
    isolationLevel: "repeatable read", accessMode: "read only",
  });
  const anchorTable = "creditBatchId" in input ? creditBatches : certifierRemovals;
  const anchorId = "creditBatchId" in input ? input.creditBatchId : input.removalId;
  const [anchor] = await executor.select({ facilityId: anchorTable.facilityId }).from(anchorTable)
    .where(and(eq(anchorTable.organizationId, ctx.organizationId), eq(anchorTable.id, anchorId)));
  if (!anchor) throw new SafeError("Credit batch or Removal was not found.");
  const { facilityId } = anchor;
  const [facility] = await executor.select({ timezone: facilities.timezone }).from(facilities)
    .where(and(eq(facilities.organizationId, ctx.organizationId), eq(facilities.id, facilityId)));
  if (!facility) throw new SafeError("Facility was not found.");
  const batches = await executor.select({ id: creditBatches.id, code: creditBatches.code, startDate: creditBatches.startDate, endDate: creditBatches.endDate })
    .from(creditBatches).where(and(eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.facilityId, facilityId)))
    .orderBy(asc(creditBatches.startDate), asc(creditBatches.code), asc(creditBatches.id));
  const batchIds = batches.map(batch => batch.id);
  const rollups = await loadCreditBatchRollups(ctx, batchIds, { includeRunForwards: true }, executor);
  const batchByRun = new Map(Object.values(rollups).flatMap(rollup => rollup.lineageFacts.runs.map(run => [run.id, rollup.batch.id] as const)));
  const [runRows, ownership] = await Promise.all([
    executor.select({ run: productionRuns, reactorCode: reactors.code }).from(productionRuns)
      .leftJoin(reactors, and(eq(reactors.organizationId, ctx.organizationId), eq(reactors.id, productionRuns.reactorId)))
      .where(and(eq(productionRuns.organizationId, ctx.organizationId), eq(productionRuns.facilityId, facilityId))),
    loadDeliveryRemovalOwnership(ctx, facilityId, executor),
  ]);
  const live = await loadRunEmissionContributors(ctx, runRows.map(({ run }) => run.id), executor);
  const batchRows = Object.values(rollups).map(({ batch }) => batch);
  const replay = await replayArchivedBatchContributors(ctx, Object.values(rollups), live, executor);
  const relativeRemovals = await loadBatchProductionRelativeRemovals(ctx, batchRows, executor);
  // Call loadCountedFailedTransportOwners directly so Allocation can reuse the relative-Removal map for snapshot resolution.
  const owners = await loadCountedFailedTransportOwners(ctx, replay.liveRuns.filter(run => run.kind === "failed"), executor, relativeRemovals);
  for (const { lineageFacts } of Object.values(rollups)) {
    for (const run of lineageFacts.runs) {
      for (const stock of run.feedstocks) {
        if (stock.ownsTransport) owners.set(stock.id, run.id);
      }
    }
  }
  for (const contributor of replay.runs) {
    if (contributor.creditBatchId) batchByRun.set(contributor.runId, contributor.creditBatchId);
  }
  // Include unbatched complete and failed runs so their recorded activity has a not-yet column.
  // Members follow the exact lineage selection, including incomplete member runs.
  const runs = runRows.filter(({ run }) => batchByRun.has(run.id) || ((run.status === COMPLETED_PRODUCTION_RUN_STATUS || run.status === FAILED_PRODUCTION_RUN_STATUS) && !run.archivedAt));
  const { removals, deliveryMemberships } = ownership;
  const visibleRemovalIds = new Set(removals.map(removal => removal.id));
  const [production, feedstocks, deliveries, manual] = await Promise.all([
    loadAllocationProductionClaims(ctx, batchRows, executor),
    loadAllocationFeedstocks(ctx, facilityId, runs.map(({ run }) => run.id), facility.timezone, executor, batchByRun, relativeRemovals,
      visibleRemovalIds, id => replay.transportOwner(id, owners.get(id))),
    loadAllocationDeliveries(ctx, batches.map(batch => ({ ...batch, lineageFacts: rollups[batch.id].lineageFacts })), executor, facility.timezone,
      deliveryMemberships.flatMap(row => row.deliveryId ?? [])),
    loadAllocationManualEntries(ctx, batchRows, facilityId, executor),
  ]);
  const batchesByDelivery = await loadDeliveryBatchMemberships(ctx, deliveries.map(delivery => delivery.id), executor);
  return buildEmissionAllocation({ facilityId, batches, ...production, removals,
    productionClaims: Object.fromEntries(Object.values(rollups).map(({ batch }) => [batch.id, batch.productionEmissionsClaimedByRemovalId])),
    feedstocks, deliveries: deliveries.map(delivery => {
      const { owner, reason } = ownership.ownerFor({ ...delivery, facilityId });
      return { ...delivery, carryingBatchId: deliveryCarryingBatch(owner, batchesByDelivery.get(delivery.id) ?? new Set(), ownership.batchById)?.id, awaitingFirstSend: reason === "awaitingFirstSend", removalLoads: owner ? [{ removalId: owner.id, code: owner.code,
        kg: delivery.wetKg, pending: !delivery.claimedBy }] : [] };
    }), manual,
    runs: runs.map(({ run, reactorCode }) => ({ id: run.id, code: run.code, date: formatFacilityDate(run.startTime, facility.timezone),
      creditBatchId: batchByRun.get(run.id) ?? null, reactorId: run.reactorId, reactorCode,
      dieselOperationLiters: run.dieselOperationLiters, dieselGensetLiters: run.dieselGensetLiters,
      preprocessingFuelLiters: run.preprocessingFuelLiters, electricityKwh: run.electricityKwh })),
  });
}
