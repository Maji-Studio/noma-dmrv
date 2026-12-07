import type { EmissionContributor } from "./credit-batch-emission-contributors";
import type { db, DbTransaction } from "@/db";
import type { OrgContext } from "@/lib/auth/server";
import { readProductionSourceManifest } from "@/lib/certification/production-source-manifest";
import { ISOMETRIC_PROVIDER, REMOVAL_ENTITY_TYPE, REMOVAL_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import { getLatestSubmissionsForEntities } from "./certification";
import { certificationSubmissions, creditBatches, productionRuns } from "@/db/schema";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { feedstockTransportOwners } from "@/lib/certification/feedstock-transport-ownership";
import { requireOrgScope } from "./utils";

type BatchClaim = Pick<typeof creditBatches.$inferSelect, "id" | "archivedAt" | "productionEmissionsClaimedByRemovalId">;
const transportSnapshotSchema = z.object({ transportFeedstockIds: z.array(z.string()) });

/** Test the latest submitted manifest, matching the snapshot selected for replay. */
async function listArchivedBatchClaims(ctx: OrgContext, facilityIds: string[], intakeIds: string[], reader: typeof db | DbTransaction) {
  requireOrgScope(ctx);
  if (!intakeIds.length || !facilityIds.length) return [];
  const latestCountedIds = reader.select({
    ids: sql`${certificationSubmissions.payloadSnapshot}->'productionSourceManifest'->'countedTransportFeedstockIds'`,
  }).from(certificationSubmissions).where(and(
    eq(certificationSubmissions.organizationId, ctx.organizationId),
    eq(certificationSubmissions.localEntityId, creditBatches.productionEmissionsClaimedByRemovalId),
    eq(certificationSubmissions.provider, ISOMETRIC_PROVIDER),
    eq(certificationSubmissions.submissionType, REMOVAL_SUBMISSION_TYPE),
    eq(certificationSubmissions.localEntityType, REMOVAL_ENTITY_TYPE),
    isNotNull(certificationSubmissions.submittedAt),
  )).orderBy(desc(certificationSubmissions.version)).limit(1);
  return reader.select({ id: creditBatches.id,
    productionEmissionsClaimedByRemovalId: creditBatches.productionEmissionsClaimedByRemovalId }).from(creditBatches)
    .where(and(eq(creditBatches.organizationId, ctx.organizationId), inArray(creditBatches.facilityId, facilityIds),
      isNotNull(creditBatches.archivedAt),
      isNotNull(creditBatches.productionEmissionsClaimedByRemovalId),
      sql`(${latestCountedIds}) ?| ARRAY[${sql.join(intakeIds.map(id => sql`${id}`), sql`, `)}]::text[]`));
}

/** Replay failed runs from the archived batch's sender and expose its sent transport scope. */
export async function replayArchivedBatchContributors(
  ctx: OrgContext, batches: readonly BatchClaim[], live: EmissionContributor[],
  reader: typeof db | DbTransaction, siblingScope?: { facilityIds: string[]; materialIntakeIds: string[] },
) {
  requireOrgScope(ctx);
  const claims = new Map(batches.flatMap(batch => batch.archivedAt && batch.productionEmissionsClaimedByRemovalId
    ? [[batch.id, batch.productionEmissionsClaimedByRemovalId] as const] : []));
  const owners = new Map<string, string>();
  const transportOwner = (feedstockId: string, liveOwner?: string) => owners.get(feedstockId) ?? liveOwner;
  const liveRuns = live.filter(run => !run.creditBatchId || !claims.has(run.creditBatchId));
  const ownerBatches = new Map<string, { creditBatchId: string; code: string }>();
  const readSubmissions = (removalIds: string[]) => getLatestSubmissionsForEntities(ctx, {
    provider: ISOMETRIC_PROVIDER, submissionType: REMOVAL_SUBMISSION_TYPE, localEntityType: REMOVAL_ENTITY_TYPE,
    localEntityIds: removalIds,
  }, undefined, reader, { submitted: "ledger" });
  const readManifests = (submissions: Awaited<ReturnType<typeof readSubmissions>>) =>
    [...submissions].flatMap(([removalId, submission]) => {
      const manifest = readProductionSourceManifest(submission.payloadSnapshot);
      return manifest ? [{ removalId, manifest }] : [];
    });
  const requestedRemovals = new Set(claims.values());
  const submissions: Awaited<ReturnType<typeof readSubmissions>> = requestedRemovals.size
    ? await readSubmissions([...requestedRemovals]) : new Map();
  const sentTransport = new Map([...claims].flatMap(([batchId, claim]) => {
    const submission = submissions.get(claim);
    if (!submission?.submittedAt) return [];
    const snapshot = transportSnapshotSchema.safeParse(submission.payloadSnapshot);
    return [[batchId, { submittedAt: submission.submittedAt,
      feedstockIds: snapshot.success ? new Set(snapshot.data.transportFeedstockIds) : undefined }] as const];
  }));
  const manifests = readManifests(submissions);
  const runs = manifests.flatMap(({ removalId, manifest }) =>
    manifest.failedContributors.filter(run => claims.get(run.creditBatchId) === removalId));
  if (siblingScope) {
    const linkedIds = new Set([...siblingScope.materialIntakeIds, ...liveRuns.flatMap(run => run.feedstockIds), ...runs.flatMap(run => run.feedstockIds)]);
    const siblings = await listArchivedBatchClaims(ctx, siblingScope.facilityIds, [...linkedIds], reader);
    for (const sibling of siblings) {
      if (sibling.productionEmissionsClaimedByRemovalId) claims.set(sibling.id, sibling.productionEmissionsClaimedByRemovalId);
    }
    const siblingRemovals = [...new Set(claims.values())].filter(id => !requestedRemovals.has(id));
    const siblingManifests = siblingRemovals.length ? readManifests(await readSubmissions(siblingRemovals)) : [];
    for (const { removalId, manifest } of siblingManifests) {
      const countedTransportFeedstockIds = manifest.countedTransportFeedstockIds?.filter(id => linkedIds.has(id)) ?? [];
      const counted = new Set(countedTransportFeedstockIds);
      manifests.push({ removalId, manifest: { ...manifest, countedTransportFeedstockIds,
        failedContributors: manifest.failedContributors.filter(run => run.feedstockIds.some(id => counted.has(id))) } });
    }
  }
  const ids = [...new Set(manifests.flatMap(({ manifest }) => manifest.failedContributors.map(run => run.runId)))];
  const times = ids.length ? await reader.select({ id: productionRuns.id, startTime: productionRuns.startTime })
    .from(productionRuns).where(and(eq(productionRuns.organizationId, ctx.organizationId), inArray(productionRuns.id, ids))) : [];
  const starts = new Map(times.map(row => [row.id, row.startTime]));
  for (const { removalId, manifest } of manifests) {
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
  }
  return { runs: [...liveRuns, ...runs], liveRuns, transportOwner, ownerBatches, sentTransport };
}
