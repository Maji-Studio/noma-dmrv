import type { db, DbTransaction } from "@/db";
import type { OrgContext } from "@/lib/auth/server";
import { readProductionSourceManifest } from "@/lib/certification/production-source-manifest";
import { ISOMETRIC_PROVIDER, REMOVAL_ENTITY_TYPE, REMOVAL_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import { getLatestSubmissionsForEntities } from "./certification";
import { getFeedstockTransportOwners } from "./feedstock-transport-ownership";
import { requireOrgScope } from "./utils";

/** The archived tab can replay only failed runs listed for this batch in its sender's snapshot. */
export async function loadArchivedBatchFailedContributors(
  ctx: OrgContext, batches: readonly { id: string; productionEmissionsClaimedByRemovalId: string | null; archivedAt: Date | null }[],
  reader: typeof db | DbTransaction,
) {
  requireOrgScope(ctx);
  const claims = new Map(batches.flatMap(batch => batch.archivedAt && batch.productionEmissionsClaimedByRemovalId
    ? [[batch.id, batch.productionEmissionsClaimedByRemovalId] as const] : []));
  const submissions = await getLatestSubmissionsForEntities(ctx, {
    provider: ISOMETRIC_PROVIDER, submissionType: REMOVAL_SUBMISSION_TYPE, localEntityType: REMOVAL_ENTITY_TYPE,
    localEntityIds: [...new Set(claims.values())],
  }, undefined, reader, { submitted: "ledger" });
  const runs = [...submissions].flatMap(([removalId, submission]) => {
    const manifest = readProductionSourceManifest(submission.payloadSnapshot);
    const counted = new Set(manifest?.countedTransportFeedstockIds);
    return (manifest?.failedContributors ?? []).filter(run => claims.get(run.creditBatchId) === removalId)
      .map(run => ({ ...run, countedFeedstocks: run.feedstockIds.filter(id => counted.has(id)) }));
  });
  // A counted intake can be linked to several frozen runs. Its owner is frozen at Sent.
  const owners = await getFeedstockTransportOwners(ctx, [...new Set(runs.flatMap(run => run.countedFeedstocks))], reader, { includeArchived: true });
  return { runs, owners };
}
