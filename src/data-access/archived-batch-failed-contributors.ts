import type { EmissionContributor } from "./credit-batch-emission-contributors";
import type { db, DbTransaction } from "@/db";
import type { OrgContext } from "@/lib/auth/server";
import { readProductionSourceManifest, type ProductionSourceManifest } from "@/lib/certification/production-source-manifest";
import { readTransportFeedstockIds, TRANSPORT_FEEDSTOCK_IDS_KEY } from "@/lib/certification/removal-snapshot-readers";
import { ISOMETRIC_PROVIDER, REMOVAL_ENTITY_TYPE, REMOVAL_SUBMISSION_TYPE } from "@/lib/isometric/utils/constants";
import { getLatestSubmissionsForEntities } from "./certification";
import { certificationSubmissions, creditBatchProductionRuns, creditBatches, productionRunFeedstocks, productionRuns } from "@/db/schema";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { feedstockTransportOwners, type FeedstockTransportDraw } from "@/lib/certification/feedstock-transport-ownership";
import { COMPLETED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import type { CountedOnBatch } from "@/lib/certification/emission-lines";
import { requireOrgScope } from "./utils";

type BatchClaim = Pick<typeof creditBatches.$inferSelect, "id" | "facilityId" | "archivedAt" | "productionEmissionsClaimedByRemovalId">;
type BatchLineage = {
  batch: BatchClaim;
  lineageFacts: { runs: readonly { feedstocks: readonly { id: string }[] }[] };
};
type SentDraw = FeedstockTransportDraw & CountedOnBatch;
type ManifestByRemoval = { removalId: string; manifest: ProductionSourceManifest };
type Reader = typeof db | DbTransaction;

function readSubmittedRemovals(ctx: OrgContext, removalIds: string[], reader: Reader) {
  requireOrgScope(ctx);
  return getLatestSubmissionsForEntities(ctx, {
    provider: ISOMETRIC_PROVIDER, submissionType: REMOVAL_SUBMISSION_TYPE, localEntityType: REMOVAL_ENTITY_TYPE,
    localEntityIds: removalIds,
  }, undefined, reader, { submitted: "ledger" });
}

/** Drop fallback owners whose archived Removal snapshot omitted the trip. */
export async function pruneArchivedFeedstockTransportOwners(
  ctx: OrgContext, ownerBatches: Map<string, CountedOnBatch[]>,
  replayedOwners: ReadonlyMap<string, CountedOnBatch>, reader: Reader,
) {
  requireOrgScope(ctx);
  const fallbackOwners = [...ownerBatches].filter(([id]) => !replayedOwners.has(id));
  const batchIds = [...new Set(fallbackOwners.flatMap(([, owners]) => owners.map(owner => owner.creditBatchId)))];
  if (!batchIds.length) return;
  const claims = await reader.select({ id: creditBatches.id, removalId: creditBatches.productionEmissionsClaimedByRemovalId })
    .from(creditBatches).where(and(eq(creditBatches.organizationId, ctx.organizationId), inArray(creditBatches.id, batchIds),
      isNotNull(creditBatches.archivedAt), isNotNull(creditBatches.productionEmissionsClaimedByRemovalId)));
  const removalIds = [...new Set(claims.flatMap(({ removalId }) => removalId ? [removalId] : []))];
  if (!removalIds.length) return;
  const submissions = await readSubmittedRemovals(ctx, removalIds, reader);
  const sentIntakes = new Map<string, ReadonlySet<string>>();
  for (const [removalId, submission] of submissions) {
    const ids = readTransportFeedstockIds(submission.payloadSnapshot);
    if (ids !== undefined) sentIntakes.set(removalId, new Set(ids));
  }
  const removalsByBatch = new Map(claims.map(({ id, removalId }) => [id, removalId]));
  for (const [id, owners] of fallbackOwners) {
    const kept = owners.filter(({ creditBatchId }) => {
      const removalId = removalsByBatch.get(creditBatchId);
      const sentIds = removalId ? sentIntakes.get(removalId) : undefined;
      return sentIds?.has(id) ?? true;
    });
    if (kept.length) ownerBatches.set(id, kept);
    else ownerBatches.delete(id);
  }
}

/** Find sent carriers outside the batch view using the same ledger version as replay. */
async function listArchivedBatchClaims(ctx: OrgContext, facilityIds: string[], intakeIds: string[], reader: Reader) {
  requireOrgScope(ctx);
  if (!intakeIds.length || !facilityIds.length) return [];
  const latestCountedIds = reader.select({
    ids: sql`coalesce(${certificationSubmissions.payloadSnapshot}->${TRANSPORT_FEEDSTOCK_IDS_KEY},
      ${certificationSubmissions.payloadSnapshot}->'productionSourceManifest'->'countedTransportFeedstockIds')`,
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

function firstTransportDraws(draws: SentDraw[]): Map<string, SentDraw> {
  const owners = feedstockTransportOwners(draws);
  return new Map(draws.filter(draw => owners.get(draw.feedstockId) === draw.runId)
    .map(draw => [draw.feedstockId, draw]));
}

/** Resolve the snapshot's trips across all production batches claimed by its Removal. */
async function resolveSentTransportOwners(
  ctx: OrgContext, sentIntakesByRemoval: ReadonlyMap<string, ReadonlySet<string>>,
  manifests: ManifestByRemoval[], starts: ReadonlyMap<string, Date>, reader: Reader,
) {
  requireOrgScope(ctx);
  const removals = [...sentIntakesByRemoval].filter(([, ids]) => ids.size > 0);
  const intakeIds = [...new Set(removals.flatMap(([, ids]) => [...ids]))];
  if (!intakeIds.length) return new Map<string, Map<string, SentDraw>>();
  const batches = await reader.select({ id: creditBatches.id, code: creditBatches.code,
    removalId: creditBatches.productionEmissionsClaimedByRemovalId }).from(creditBatches)
    .where(and(eq(creditBatches.organizationId, ctx.organizationId),
      inArray(creditBatches.productionEmissionsClaimedByRemovalId, removals.map(([id]) => id))));
  if (!batches.length) return new Map<string, Map<string, SentDraw>>();
  const batchById = new Map(batches.map(batch => [batch.id, batch]));
  const completed = await reader.select({
    feedstockId: productionRunFeedstocks.feedstockId, runId: productionRuns.id,
    startTime: productionRuns.startTime, creditBatchId: creditBatchProductionRuns.creditBatchId,
  }).from(creditBatchProductionRuns)
    .innerJoin(productionRuns, and(eq(productionRuns.organizationId, ctx.organizationId),
      eq(productionRuns.id, creditBatchProductionRuns.productionRunId), eq(productionRuns.status, COMPLETED_PRODUCTION_RUN_STATUS)))
    .innerJoin(productionRunFeedstocks, and(eq(productionRunFeedstocks.organizationId, ctx.organizationId),
      eq(productionRunFeedstocks.productionRunId, productionRuns.id), inArray(productionRunFeedstocks.feedstockId, intakeIds)))
    .where(and(eq(creditBatchProductionRuns.organizationId, ctx.organizationId),
      inArray(creditBatchProductionRuns.creditBatchId, batches.map(batch => batch.id))));
  const drawsByRemoval = new Map<string, SentDraw[]>(removals.map(([id]) => [id, []]));
  for (const draw of completed) {
    const batch = batchById.get(draw.creditBatchId);
    if (batch?.removalId && sentIntakesByRemoval.get(batch.removalId)?.has(draw.feedstockId)) {
      drawsByRemoval.get(batch.removalId)!.push({ ...draw, code: batch.code, status: COMPLETED_PRODUCTION_RUN_STATUS });
    }
  }
  for (const { removalId, manifest } of manifests) {
    const sentIds = sentIntakesByRemoval.get(removalId);
    if (!sentIds?.size) continue;
    for (const run of manifest.failedContributors) {
      const startTime = starts.get(run.runId);
      const batch = batchById.get(run.creditBatchId);
      if (!startTime || batch?.removalId !== removalId) continue;
      for (const feedstockId of run.feedstockIds) {
        if (sentIds.has(feedstockId)) drawsByRemoval.get(removalId)!.push({
          feedstockId, runId: run.runId, startTime, creditBatchId: batch.id, code: batch.code,
          status: run.kind, failedEmissionAttached: true,
        });
      }
    }
  }
  return new Map([...drawsByRemoval].map(([id, draws]) => [id, firstTransportDraws(draws)]));
}

/** Replay the archived batch's sent failed runs and resolve its transport for both views. */
export async function replayArchivedBatchContributors(
  ctx: OrgContext, lineages: readonly BatchLineage[], live: EmissionContributor[],
  reader: Reader, findSiblingClaims = false,
) {
  requireOrgScope(ctx);
  const requestedClaims = new Map(lineages.flatMap(({ batch }) => batch.archivedAt && batch.productionEmissionsClaimedByRemovalId
    ? [[batch.id, batch.productionEmissionsClaimedByRemovalId] as const] : []));
  const claims = new Map(requestedClaims);
  const legacyFailedOwners = new Map<string, string>();
  const liveRuns = live.filter(run => !run.creditBatchId || !claims.has(run.creditBatchId));
  const ownerBatches = new Map<string, { creditBatchId: string; code: string }>();
  const sentIntakesByRemoval = new Map<string, ReadonlySet<string>>();
  const readSentSources = (submissions: Awaited<ReturnType<typeof readSubmittedRemovals>>) =>
    [...submissions].flatMap(([removalId, submission]) => {
      const ids = readTransportFeedstockIds(submission.payloadSnapshot);
      if (ids !== undefined) sentIntakesByRemoval.set(removalId, new Set(ids));
      const manifest = readProductionSourceManifest(submission.payloadSnapshot);
      return manifest ? [{ removalId, manifest }] : [];
    });
  const requestedRemovals = new Set(requestedClaims.values());
  const submissions: Awaited<ReturnType<typeof readSubmittedRemovals>> = requestedRemovals.size
    ? await readSubmittedRemovals(ctx, [...requestedRemovals], reader) : new Map();
  const manifests = readSentSources(submissions);
  const runs = manifests.flatMap(({ removalId, manifest }) =>
    manifest.failedContributors.filter(run => requestedClaims.get(run.creditBatchId) === removalId));
  const materialIntakes = ({ lineageFacts }: BatchLineage) => lineageFacts.runs.flatMap(run => run.feedstocks.map(stock => stock.id));
  if (findSiblingClaims) {
    const facilityIds = [...new Set(lineages.map(({ batch }) => batch.facilityId))];
    const linkedIds = new Set([...lineages.flatMap(materialIntakes), ...liveRuns.flatMap(run => run.feedstockIds), ...runs.flatMap(run => run.feedstockIds)]);
    const siblings = await listArchivedBatchClaims(ctx, facilityIds, [...linkedIds], reader);
    for (const sibling of siblings) {
      if (sibling.productionEmissionsClaimedByRemovalId) claims.set(sibling.id, sibling.productionEmissionsClaimedByRemovalId);
    }
    const siblingRemovals = [...new Set(claims.values())].filter(id => !requestedRemovals.has(id));
    const siblingManifests = siblingRemovals.length ? readSentSources(await readSubmittedRemovals(ctx, siblingRemovals, reader)) : [];
    for (const { removalId, manifest } of siblingManifests) {
      if (sentIntakesByRemoval.has(removalId)) {
        manifests.push({ removalId, manifest });
      } else {
        const countedTransportFeedstockIds = manifest.countedTransportFeedstockIds?.filter(id => linkedIds.has(id)) ?? [];
        const counted = new Set(countedTransportFeedstockIds);
        manifests.push({ removalId, manifest: { ...manifest, countedTransportFeedstockIds,
          failedContributors: manifest.failedContributors.filter(run => run.feedstockIds.some(id => counted.has(id))) } });
      }
    }
  }
  const ids = [...new Set(manifests.flatMap(({ manifest }) => manifest.failedContributors.map(run => run.runId)))];
  const times = ids.length ? await reader.select({ id: productionRuns.id, startTime: productionRuns.startTime })
    .from(productionRuns).where(and(eq(productionRuns.organizationId, ctx.organizationId), inArray(productionRuns.id, ids))) : [];
  const starts = new Map(times.map(row => [row.id, row.startTime]));
  for (const { removalId, manifest } of manifests) {
    if (sentIntakesByRemoval.has(removalId)) continue;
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
      legacyFailedOwners.set(id, owner);
      ownerBatches.set(id, { creditBatchId: run.creditBatchId, code: run.creditBatchCode });
    }
  }
  const sentOwnersByRemoval = await resolveSentTransportOwners(ctx, sentIntakesByRemoval, manifests, starts, reader);
  const sentOwners = firstTransportDraws([...sentOwnersByRemoval.values()].flatMap(owners => [...owners.values()]));
  for (const [id, { creditBatchId, code }] of sentOwners) ownerBatches.set(id, { creditBatchId, code });
  const transportOwner = (feedstockId: string, liveOwner?: string, batchId?: string) => {
    const claim = batchId && requestedClaims.get(batchId);
    if (claim && sentIntakesByRemoval.has(claim)) return sentOwnersByRemoval.get(claim)?.get(feedstockId)?.runId;
    return sentOwners.get(feedstockId)?.runId ?? legacyFailedOwners.get(feedstockId) ?? liveOwner;
  };
  return { runs: [...liveRuns, ...runs], liveRuns, transportOwner, ownerBatches };
}
