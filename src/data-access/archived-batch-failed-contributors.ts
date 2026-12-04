import type { EmissionContributor } from "./credit-batch-emission-contributors";
import type { db, DbTransaction } from "@/db";
import type { OrgContext } from "@/lib/auth/server";
import { readProductionSourceManifest } from "@/lib/certification/production-source-manifest";
import { ISOMETRIC_PROVIDER, REMOVAL_ENTITY_TYPE, REMOVAL_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import { getLatestSubmissionsForEntities } from "./certification";
import { creditBatches, productionRuns } from "@/db/schema";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { feedstockTransportOwners } from "@/lib/certification/feedstock-transport-ownership";
import { requireOrgScope } from "./utils";

type BatchClaim = Pick<typeof creditBatches.$inferSelect, "id" | "archivedAt" | "productionEmissionsClaimedByRemovalId">;

/** A single-batch read can share an intake with an archived sender elsewhere in its facility. */
export async function listArchivedBatchClaims(ctx: OrgContext, facilityIds: string[], reader: typeof db | DbTransaction) {
  requireOrgScope(ctx);
  if (!facilityIds.length) return [];
  return reader.select({ id: creditBatches.id, archivedAt: creditBatches.archivedAt,
    productionEmissionsClaimedByRemovalId: creditBatches.productionEmissionsClaimedByRemovalId }).from(creditBatches)
    .where(and(eq(creditBatches.organizationId, ctx.organizationId), inArray(creditBatches.facilityId, facilityIds),
      isNotNull(creditBatches.archivedAt), isNotNull(creditBatches.productionEmissionsClaimedByRemovalId)));
}

/** The archived tab can replay only failed runs listed for this batch in its sender's snapshot. */
export async function replayArchivedBatchContributors(
  ctx: OrgContext, batches: readonly BatchClaim[], live: EmissionContributor[],
  reader: typeof db | DbTransaction,
) {
  requireOrgScope(ctx);
  const claims = new Map(batches.flatMap(batch => batch.archivedAt && batch.productionEmissionsClaimedByRemovalId
    ? [[batch.id, batch.productionEmissionsClaimedByRemovalId] as const] : []));
  const owners = new Map<string, string>();
  const transportOwner = (feedstockId: string, liveOwner?: string) => owners.get(feedstockId) ?? liveOwner;
  const liveRuns = live.filter(run => !run.creditBatchId || !claims.has(run.creditBatchId));
  const ownerBatches = new Map<string, { creditBatchId: string; code: string }>();
  if (!claims.size) return { runs: liveRuns, liveRuns, transportOwner, ownerBatches };
  const submissions = await getLatestSubmissionsForEntities(ctx, {
    provider: ISOMETRIC_PROVIDER, submissionType: REMOVAL_SUBMISSION_TYPE, localEntityType: REMOVAL_ENTITY_TYPE,
    localEntityIds: [...new Set(claims.values())],
  }, undefined, reader, { submitted: "ledger" });
  const manifests = [...submissions].flatMap(([removalId, submission]) => {
    const manifest = readProductionSourceManifest(submission.payloadSnapshot);
    return manifest ? [{ removalId, manifest }] : [];
  });
  const ids = [...new Set(manifests.flatMap(({ manifest }) => manifest.failedContributors.map(run => run.runId)))];
  const times = ids.length ? await reader.select({ id: productionRuns.id, startTime: productionRuns.startTime })
    .from(productionRuns).where(and(eq(productionRuns.organizationId, ctx.organizationId), inArray(productionRuns.id, ids))) : [];
  const starts = new Map(times.map(row => [row.id, row.startTime]));
  const runs = manifests.flatMap(({ removalId, manifest }) => {
    const counted = new Set(manifest.countedTransportFeedstockIds);
    const draws = manifest.failedContributors.flatMap(run => {
      const startTime = starts.get(run.runId);
      return startTime ? run.feedstockIds.filter(id => counted.has(id)).map(feedstockId => ({
        feedstockId, runId: run.runId, startTime, status: run.kind, failedEmissionAttached: true,
      })) : [];
    });
    const byRun = new Map(manifest.failedContributors.map(run => [run.runId, run]));
    for (const [id, owner] of feedstockTransportOwners(draws)) {
      const run = byRun.get(owner)!;
      if (claims.get(run.creditBatchId) !== removalId) continue;
      owners.set(id, owner);
      ownerBatches.set(id, { creditBatchId: run.creditBatchId, code: run.creditBatchCode });
    }
    return manifest.failedContributors.filter(run => claims.get(run.creditBatchId) === removalId);
  });
  return { runs: [...liveRuns, ...runs], liveRuns, transportOwner, ownerBatches };
}
