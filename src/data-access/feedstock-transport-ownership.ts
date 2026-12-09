import { COMPLETED_PRODUCTION_RUN_STATUS, EMISSION_SOURCE_RUN_STATUSES, FAILED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import { db, type DbTransaction } from "@/db";
import { creditBatchProductionRuns, creditBatches, feedstocks, productionRunFeedstocks, productionRuns } from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import type { CountedOnBatch } from "@/lib/certification/emission-lines";
import { feedstockTransportOwners } from "@/lib/certification/feedstock-transport-ownership";
import { loadRunEmissionContributors } from "./credit-batch-emission-contributors";
import { and, eq, inArray, isNull, isNotNull, or } from "drizzle-orm";
import { requireOrgScope } from "./utils";

async function loadEligibleDraws(
  ctx: OrgContext,
  ids: string[],
  executor: Pick<DbTransaction, "select" | "selectDistinct">,
  options: { includeArchived?: boolean } = {},
) {
  requireOrgScope(ctx);
  const draws = await executor.select({
    feedstockId: productionRunFeedstocks.feedstockId,
    feedstockArchivedAt: feedstocks.archivedAt,
    runId: productionRuns.id,
    creditBatchId: creditBatches.id,
    creditBatchCode: creditBatches.code,
    startTime: productionRuns.startTime,
    status: productionRuns.status,
  }).from(productionRunFeedstocks)
    .innerJoin(feedstocks, and(
      eq(feedstocks.id, productionRunFeedstocks.feedstockId),
      eq(feedstocks.organizationId, ctx.organizationId),
    ))
    .innerJoin(productionRuns, and(
      eq(productionRuns.id, productionRunFeedstocks.productionRunId),
      eq(productionRuns.organizationId, ctx.organizationId),
      inArray(productionRuns.status, [...EMISSION_SOURCE_RUN_STATUSES]),
      options.includeArchived ? undefined : or(isNull(productionRuns.archivedAt), isNotNull(feedstocks.archivedAt)),
    ))
    .leftJoin(creditBatchProductionRuns, and(
      eq(creditBatchProductionRuns.productionRunId, productionRuns.id),
      eq(creditBatchProductionRuns.organizationId, ctx.organizationId),
    ))
    .leftJoin(creditBatches, and(
      eq(creditBatches.id, creditBatchProductionRuns.creditBatchId),
      eq(creditBatches.organizationId, ctx.organizationId),
      options.includeArchived ? undefined : or(isNull(creditBatches.archivedAt), isNotNull(feedstocks.archivedAt)),
    ))
    .where(and(eq(productionRunFeedstocks.organizationId, ctx.organizationId),
      or(eq(productionRuns.status, FAILED_PRODUCTION_RUN_STATUS), isNotNull(creditBatches.id)),
      inArray(productionRunFeedstocks.feedstockId, ids)));
  const includesArchived = (draw: (typeof draws)[number]) => options.includeArchived || draw.feedstockArchivedAt !== null;
  const failedIds = new Set<string>();
  const archiveInclusiveFailedIds = new Set<string>();
  for (const draw of draws) {
    if (draw.status !== FAILED_PRODUCTION_RUN_STATUS) continue;
    const runIds = includesArchived(draw) ? archiveInclusiveFailedIds : failedIds;
    runIds.add(draw.runId);
  }
  const contributors = failedIds.size
    ? await loadRunEmissionContributors(ctx, [...failedIds], executor, options) : [];
  const archiveInclusiveContributors = archiveInclusiveFailedIds.size
    ? await loadRunEmissionContributors(ctx, [...archiveInclusiveFailedIds], executor, { includeArchived: true }) : [];
  const byRun = new Map(contributors.map(run => [run.runId, run]));
  const archiveInclusiveByRun = new Map(archiveInclusiveContributors.map(run => [run.runId, run]));
  return draws.flatMap(draw => {
    if (draw.status === COMPLETED_PRODUCTION_RUN_STATUS && draw.creditBatchId && draw.creditBatchCode)
      return [{ ...draw, failedEmissionAttached: false, creditBatchId: draw.creditBatchId, creditBatchCode: draw.creditBatchCode }];
    const contributor = (includesArchived(draw) ? archiveInclusiveByRun : byRun).get(draw.runId);
    return contributor?.creditBatchId ? [{ ...draw,
      failedEmissionAttached: contributor.kind === "failed",
      creditBatchId: contributor.creditBatchId, creditBatchCode: contributor.creditBatchCode!,
    }] : [];
  });
}

/**
 * Resolve across eligible batched organization runs, never only the requested batch.
 * By default a draw from an archived run or batch counts only when its feedstock is archived too,
 * so an archived facility keeps its owners (#1813).
 */
export async function getFeedstockTransportOwners(
  ctx: OrgContext,
  feedstockIds: string[],
  executor: Pick<DbTransaction, "select" | "selectDistinct"> = db,
  options: { includeArchived?: boolean } = {},
): Promise<Map<string, string>> {
  requireOrgScope(ctx);
  const ids = [...new Set(feedstockIds)];
  if (!ids.length) return new Map();
  return feedstockTransportOwners(await loadEligibleDraws(ctx, ids, executor, options));
}

/** The credit batches that count each feedstock record's transport, via the owning run. */
export async function getFeedstockTransportOwnerBatches(
  ctx: OrgContext,
  feedstockIds: string[],
  executor: Pick<DbTransaction, "select" | "selectDistinct"> = db,
  options: { includeArchived?: boolean } = {},
): Promise<Map<string, CountedOnBatch[]>> {
  requireOrgScope(ctx);
  const ids = [...new Set(feedstockIds)];
  if (!ids.length) return new Map();
  const draws = await loadEligibleDraws(ctx, ids, executor, options);
  const owners = feedstockTransportOwners(draws);
  const result = new Map<string, CountedOnBatch[]>();
  for (const [feedstockId, runId] of owners) {
    const batches = new Map<string, CountedOnBatch>();
    for (const draw of draws) {
      if (draw.feedstockId === feedstockId && draw.runId === runId)
        batches.set(draw.creditBatchId, { creditBatchId: draw.creditBatchId, code: draw.creditBatchCode });
    }
    result.set(feedstockId, [...batches.values()]);
  }
  return result;
}
