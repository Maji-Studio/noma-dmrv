import type { db, DbTransaction } from "@/db";
import type { OrgContext } from "@/lib/auth/server";
import { readProductionSourceManifest } from "@/lib/certification/production-source-manifest";
import { ISOMETRIC_PROVIDER, REMOVAL_ENTITY_TYPE, REMOVAL_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import { getLatestSubmissionsForEntities } from "./certification";
import { productionRuns } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { feedstockTransportOwners } from "@/lib/certification/feedstock-transport-ownership";
import { requireOrgScope } from "./utils";

/** The archived tab can replay only failed runs listed for this batch in its sender's snapshot. */
export async function loadArchivedBatchFailedContributors(
  ctx: OrgContext, batches: readonly { id: string; productionEmissionsClaimedByRemovalId: string | null; archivedAt: Date | null }[],
  reader: typeof db | DbTransaction,
) {
  requireOrgScope(ctx);
  const claims = new Map(batches.flatMap(batch => batch.archivedAt && batch.productionEmissionsClaimedByRemovalId
    ? [[batch.id, batch.productionEmissionsClaimedByRemovalId] as const] : []));
  const owners = new Map<string, string>();
  if (!claims.size) return { runs: [], owners };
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
    for (const [id, owner] of feedstockTransportOwners(draws)) owners.set(id, owner);
    return manifest.failedContributors.filter(run => claims.get(run.creditBatchId) === removalId);
  });
  return { runs, owners };
}
