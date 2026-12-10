import { assertBatchCanJoinRemoval } from "@/lib/credit-batches/certified-mark";
import { releaseDeletedRemovalEntries } from "./emission-entry-deletion";
import { CODE_CONFLICT_MESSAGES, withAutoCodes } from "./code-generator";
import { recordActivityChange } from "./activity-events";
import { toActivityEntityType } from "@/lib/activity-entity-type";
import { hasFreshRemovalDeletionLease } from "@/lib/certification/removal-deletion-lease";
import { removalSplitsApplicationsByBatch } from "@/lib/certification/removal-application-policy";
import { REMOVAL_DELETE_ALREADY_DELETING_ERROR } from "./certifier-removal-deletion";
import { assertNoRemovalBatchDeletion } from "./removal-production-batch-deletion";
import { and, asc, desc, eq, exists, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  REMOVAL_EXTERNAL_MUTATION_POSSIBLE_KEY,
  removalMayHaveExternalMutation,
} from "@/lib/certification/removal-external-mutation";
import { db, type DbTransaction } from "@/db";
import { applications } from "@/db/schema/application";
import {
  certifierRemovals,
  certificationSubmissions,
} from "@/db/schema/certification";
import {
  creditBatchApplications,
  creditBatches,
} from "@/db/schema/credits";
import { deliveries } from "@/db/schema/logistics";
import { facilities } from "@/db/schema/facilities";
import {
  DURABILITY_TIER_FALLBACK,
  type DurabilityOption,
} from "@/schemas/credit-batches";
import { acquireCertificationArtifactLocksSorted } from "@/lib/certification/submission-lock";
import type { StoredSourceBindingVerification } from "@/lib/certification/removal-evidence-health";
import { SafeError } from "@/lib/errors";
import { logger } from "@/lib/log";
import type { OrgContext } from "@/lib/auth/server";
import { LOCK_TTL_MS } from "@/lib/isometric/utils/lock";
import { requireOrgScope } from "./utils";
import { reconcileUnassignedCreditBatchApplicationSlices } from "./credit-batch-application-slices";

export type CertifierRemovalRow = typeof certifierRemovals.$inferSelect;
type CreditBatchRow = typeof creditBatches.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const AUTO_CODE_COUNT = 1;
export const REMOVAL_CODE_PREFIX = "RM";
const ISOMETRIC = "isometric" as const;
const THOUSAND_YEAR_REMOVAL_BATCH_LIMIT = 1;
const THOUSAND_YEAR_REMOVAL_ERROR =
  "A 1000-year Removal can contain one credit batch. Create a separate Removal for each credit batch.";
const DISCARD_REMOVAL_ERROR =
  "This Removal cannot be discarded because it may have registry history. Refresh the page and review its status.";
const REMOVAL_EXTERNAL_MUTATION_POSSIBLE_PATCH = JSON.stringify({
  [REMOVAL_EXTERNAL_MUTATION_POSSIBLE_KEY]: true,
});

export interface ProductionClaimDraftContender {
  creditBatchId: string;
  removalId: string;
  submissionId: string;
  createdAt: Date;
}

export async function listProductionClaimDraftContenders(
  ctx: OrgContext,
  creditBatchIds: string[],
  executor: typeof db | DbTransaction = db,
): Promise<ProductionClaimDraftContender[]> {
  requireOrgScope(ctx);
  if (creditBatchIds.length === 0) return [];
  const removalSlices = alias(
    creditBatchApplications,
    "production_claim_removal_slices",
  );
  const removalApplications = alias(
    applications,
    "production_claim_removal_applications",
  );
  return executor
    .select({
      creditBatchId: creditBatchApplications.creditBatchId,
      removalId: certificationSubmissions.localEntityId,
      submissionId: certificationSubmissions.id,
      createdAt: certificationSubmissions.createdAt,
    })
    .from(creditBatchApplications)
    .innerJoin(
      certificationSubmissions,
      and(
        eq(
          certificationSubmissions.localEntityId,
          creditBatchApplications.removalId,
        ),
        eq(
          certificationSubmissions.organizationId,
          creditBatchApplications.organizationId,
        ),
      ),
    )
    .innerJoin(
      removalSlices,
      and(
        eq(
          removalSlices.removalId,
          certificationSubmissions.localEntityId,
        ),
        eq(
          removalSlices.organizationId,
          certificationSubmissions.organizationId,
        ),
      ),
    )
    .innerJoin(
      removalApplications,
      and(
        eq(removalApplications.id, removalSlices.applicationId),
        eq(
          removalApplications.organizationId,
          certificationSubmissions.organizationId,
        ),
      ),
    )
    .where(
      and(
        inArray(creditBatchApplications.creditBatchId, creditBatchIds),
        eq(creditBatchApplications.organizationId, ctx.organizationId),
        eq(certificationSubmissions.organizationId, ctx.organizationId),
        eq(certificationSubmissions.provider, ISOMETRIC),
        eq(certificationSubmissions.submissionType, "removal"),
        eq(certificationSubmissions.localEntityType, "removal"),
        eq(certificationSubmissions.status, "draft"),
        gte(
          certificationSubmissions.lockedAt,
          new Date(Date.now() - LOCK_TTL_MS),
        ),
      ),
    )
    .groupBy(
      creditBatchApplications.creditBatchId,
      certificationSubmissions.localEntityId,
      certificationSubmissions.id,
      certificationSubmissions.createdAt,
    )
    .orderBy(
      asc(creditBatchApplications.creditBatchId),
      // §8.6.2 assigns the production bucket to the earliest reporting
      // quarter, not whichever operator happened to click Submit first. A
      // Removal completes on its latest member Application, so derive the
      // quarter from every frozen slice owned by the contender.
      asc(sql`date_trunc('quarter', max(${removalApplications.applicationDate}))`),
      asc(certificationSubmissions.createdAt),
      asc(certificationSubmissions.id),
    );
}

// Deletes a removal that has become an empty shell — no member credit
// batches and no submission history. Locks the removal row FOR UPDATE first
// so a concurrent regroup or submit cannot race the emptiness check. A
// removal with ledger history or an opened registry boundary is kept even
// after its last credit batch leaves, so only role-gated Removal deletion
// can remove it.
export async function gcRemovalIfOrphaned(
  ctx: OrgContext,
  tx: Tx,
  removalId: string,
): Promise<void> {
  requireOrgScope(ctx);
  const [removal] = await tx
    .select({ id: certifierRemovals.id, metadata: certifierRemovals.metadata })
    .from(certifierRemovals)
    .where(and(eq(certifierRemovals.id, removalId), eq(certifierRemovals.organizationId, ctx.organizationId)))
    .for("update")
    .limit(1);
  if (!removal) return;
  if (removalMayHaveExternalMutation(removal.metadata)) return;

  const [remaining] = await tx
    .select({ id: creditBatchApplications.applicationId })
    .from(creditBatchApplications)
    .where(and(eq(creditBatchApplications.removalId, removalId), eq(creditBatchApplications.organizationId, ctx.organizationId)))
    .limit(1);
  if (remaining) return;

  const [anySubmission] = await tx
    .select({ id: certificationSubmissions.id })
    .from(certificationSubmissions)
    .where(
      and(
        eq(certificationSubmissions.localEntityType, "removal"),
        eq(certificationSubmissions.localEntityId, removalId),
        eq(certificationSubmissions.organizationId, ctx.organizationId),
      ),
    )
    .limit(1);
  if (anySubmission) return;

  await releaseDeletedRemovalEntries(ctx, tx, removalId, []);
  await tx.delete(certifierRemovals).where(and(eq(certifierRemovals.id, removalId), eq(certifierRemovals.organizationId, ctx.organizationId)));
  logger.info({ removalId }, "orphan certifier removal deleted");
}

export async function getCertifierRemovalById(
  ctx: OrgContext,
  id: string,
): Promise<CertifierRemovalRow | null> {
  requireOrgScope(ctx);
  const [row] = await db
    .select()
    .from(certifierRemovals)
    .where(and(eq(certifierRemovals.id, id), eq(certifierRemovals.organizationId, ctx.organizationId)))
    .limit(1);
  return row ?? null;
}

export async function listRemovalsForFacility(
  ctx: OrgContext,
  facilityId: string,
): Promise<CertifierRemovalRow[]> {
  requireOrgScope(ctx);
  return db
    .select()
    .from(certifierRemovals)
    .where(and(eq(certifierRemovals.facilityId, facilityId), eq(certifierRemovals.organizationId, ctx.organizationId)))
    .orderBy(desc(certifierRemovals.createdAt), desc(certifierRemovals.code), desc(certifierRemovals.id));
}

// A credit batch row with its durability tier join-derived from the facility
// (ADR 0021) — the tier is no longer a batch column, so it is re-attached here
// for the ~few callers (removal breakdown, certify context) that branch on it.
export type CreditBatchRowWithTier = CreditBatchRow & {
  durabilityOption: DurabilityOption;
};

export async function getCreditBatchesByRemovalId(
  ctx: OrgContext,
  removalId: string,
): Promise<CreditBatchRowWithTier[]> {
  requireOrgScope(ctx);
  const rows = await db
    .selectDistinct({
      creditBatch: creditBatches,
      facilityDurabilityOption: facilities.durabilityOption,
    })
    .from(creditBatches)
    .innerJoin(
      creditBatchApplications,
      and(
        eq(creditBatchApplications.creditBatchId, creditBatches.id),
        eq(creditBatchApplications.removalId, removalId),
        eq(creditBatchApplications.organizationId, ctx.organizationId),
      ),
    )
    .leftJoin(facilities, and(eq(creditBatches.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
    .where(eq(creditBatches.organizationId, ctx.organizationId));
  return rows.map((row) => ({
    ...row.creditBatch,
    durabilityOption: row.facilityDurabilityOption ?? DURABILITY_TIER_FALLBACK,
  }));
}

// A credit batch summarised for the GHG-statement cross-link accordion: the
// few fields an operator needs to recognise a batch (code, crediting
// window) without opening it.
export interface RemovalCreditBatchSummary {
  id: string;
  code: string;
  startDate: string;
  endDate: string;
}

// Batched credit-batch summaries for a set of removals — one grouped query
// instead of one getCreditBatchesByRemovalId per removal (the GHG-statement
// preview and detail views render many removals at once). Returns a
// removalId → summaries map ordered by batch code; removals with no batches
// are simply absent.
export async function getCreditBatchSummariesByRemovalIds(
  ctx: OrgContext,
  removalIds: string[],
): Promise<Map<string, RemovalCreditBatchSummary[]>> {
  requireOrgScope(ctx);
  const result = new Map<string, RemovalCreditBatchSummary[]>();
  if (removalIds.length === 0) return result;

  const rows = await db
    .selectDistinct({
      removalId: creditBatchApplications.removalId,
      id: creditBatches.id,
      code: creditBatches.code,
      startDate: creditBatches.startDate,
      endDate: creditBatches.endDate,
    })
    .from(creditBatches)
    .innerJoin(
      creditBatchApplications,
      and(
        eq(creditBatchApplications.creditBatchId, creditBatches.id),
        inArray(creditBatchApplications.removalId, removalIds),
        eq(creditBatchApplications.organizationId, ctx.organizationId),
      ),
    )
    .where(eq(creditBatches.organizationId, ctx.organizationId))
    .orderBy(creditBatches.code);

  for (const row of rows) {
    if (!row.removalId) continue;
    const summary: RemovalCreditBatchSummary = {
      id: row.id,
      code: row.code,
      startDate: row.startDate,
      endDate: row.endDate,
    };
    const existing = result.get(row.removalId);
    if (existing) existing.push(summary);
    else result.set(row.removalId, [summary]);
  }
  return result;
}

// A credit batch not yet grouped into a removal, with the display fields the
// New-Removal wizard's selection cards render (code, crediting window,
// durability). Applied weight is derived per batch by the wizard (issue #285);
// carbon is intentionally absent because Isometric is the Removal authority.
export interface UngroupedCreditBatchRow {
  id: string;
  code: string;
  startDate: string;
  endDate: string;
  /** Join-derived from the batch's facility (ADR 0021), not a batch column. */
  durabilityOption: DurabilityOption;
}

// Credit batches with newly applied mass not yet assigned to any Removal.
export async function listUngroupedCreditBatches(
  ctx: OrgContext,
  facilityId: string,
): Promise<UngroupedCreditBatchRow[]> {
  requireOrgScope(ctx);
  const rows = await db
    .select({
      id: creditBatches.id,
      code: creditBatches.code,
      startDate: creditBatches.startDate,
      endDate: creditBatches.endDate,
      // Tier inherited from the facility (ADR 0021); this list is facility-scoped.
      durabilityOption: facilities.durabilityOption,
    })
    .from(creditBatches)
    .leftJoin(facilities, and(eq(creditBatches.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
    .where(
      and(
        eq(creditBatches.facilityId, facilityId),
        isNull(creditBatches.certifiedAt),
        exists(
          db
            .select({ value: sql`1` })
            .from(creditBatchApplications)
            .where(
              and(
                eq(creditBatchApplications.creditBatchId, creditBatches.id),
                isNull(creditBatchApplications.removalId),
                eq(creditBatchApplications.organizationId, ctx.organizationId),
              ),
            ),
        ),
        eq(creditBatches.organizationId, ctx.organizationId),
      ),
    )
    .orderBy(desc(creditBatches.createdAt));
  return rows.map((row) => ({
    ...row,
    durabilityOption: row.durabilityOption ?? DURABILITY_TIER_FALLBACK,
  }));
}

// Creates a Removal and atomically assigns the selected Application slices.
// A 200-year Removal owns every sibling slice for each selected Application;
// a 1000-year Removal owns only its single selected credit-batch slice because
// each Production Batch must be submitted through a separate Removal.
export async function createRemovalWithCreditBatches(
  ctx: OrgContext,
  facilityId: string,
  creditBatchIds: string[],
): Promise<string> {
  requireOrgScope(ctx);
  const uniqueIds = Array.from(new Set(creditBatchIds));
  if (uniqueIds.length === 0) {
    throw new SafeError("Select at least one credit batch.");
  }

  return db.transaction(async (tx) => {
    const [facility] = await tx
      .select({ durabilityOption: facilities.durabilityOption })
      .from(facilities)
      .where(
        and(
          eq(facilities.id, facilityId),
          eq(facilities.organizationId, ctx.organizationId),
        ),
      )
      .for("update")
      .limit(1);
    if (!facility) {
      throw new SafeError("Facility not found.");
    }
    const splitsApplicationsByBatch = removalSplitsApplicationsByBatch(facility.durabilityOption);
    if (
      splitsApplicationsByBatch &&
      uniqueIds.length > THOUSAND_YEAR_REMOVAL_BATCH_LIMIT
    ) {
      throw new SafeError(THOUSAND_YEAR_REMOVAL_ERROR);
    }
    const batches = await tx
      .select({
        id: creditBatches.id,
        facilityId: creditBatches.facilityId,
        certifiedAt: creditBatches.certifiedAt,
        code: creditBatches.code,
      })
      .from(creditBatches)
      .where(and(inArray(creditBatches.id, uniqueIds), eq(creditBatches.organizationId, ctx.organizationId)))
      .orderBy(creditBatches.id)
      .for("update");

    await assertNoRemovalBatchDeletion(ctx, uniqueIds, tx);

    if (batches.length !== uniqueIds.length) {
      throw new SafeError("One or more selected credit batches no longer exist.");
    }
    for (const batch of batches) {
      assertBatchCanJoinRemoval(batch);
      if (batch.facilityId !== facilityId) {
        throw new SafeError(
          "A credit batch can only join a Removal in the same facility.",
        );
      }
    }

    await reconcileUnassignedCreditBatchApplicationSlices(ctx, tx, {
      creditBatchIds: uniqueIds,
    });
    const slices = await tx
      .select({
        creditBatchId: creditBatchApplications.creditBatchId,
        applicationId: creditBatchApplications.applicationId,
        removalId: creditBatchApplications.removalId,
      })
      .from(creditBatchApplications)
      .where(
        and(
          inArray(creditBatchApplications.creditBatchId, uniqueIds),
          isNull(creditBatchApplications.removalId),
          eq(creditBatchApplications.organizationId, ctx.organizationId),
        ),
      )
      .orderBy(
        creditBatchApplications.creditBatchId,
        creditBatchApplications.applicationId,
      )
      .for("update");
    const batchesWithSlices = new Set(slices.map((slice) => slice.creditBatchId));
    if (uniqueIds.some((id) => !batchesWithSlices.has(id))) {
      throw new SafeError(
        "A selected credit batch has no new unassigned applied mass. Refresh and select it again after another Application is recorded.",
      );
    }

    const selectedApplicationIds = [
      ...new Set(slices.map((slice) => slice.applicationId)),
    ];
    // Reconcile by Application as well as by the selected batches so legacy
    // or concurrently-created sibling slices cannot stay invisible. A single
    // physical Application must be captured completely by one Removal.
    await reconcileUnassignedCreditBatchApplicationSlices(ctx, tx, {
      applicationIds: selectedApplicationIds,
    });
    const siblingSlices = await tx
      .select({
        batchCode: creditBatches.code,
        certifiedAt: creditBatches.certifiedAt,
        creditBatchId: creditBatchApplications.creditBatchId,
        applicationId: creditBatchApplications.applicationId,
        removalId: creditBatchApplications.removalId,
      })
      .from(creditBatchApplications)
      .innerJoin(creditBatches, and(eq(creditBatches.id, creditBatchApplications.creditBatchId),
        eq(creditBatches.organizationId, ctx.organizationId)))
      .where(
        and(
          inArray(
            creditBatchApplications.applicationId,
            selectedApplicationIds,
          ),
          eq(creditBatchApplications.organizationId, ctx.organizationId),
        ),
      )
      .orderBy(
        creditBatchApplications.applicationId,
        creditBatchApplications.creditBatchId,
      )
      .for("update", { of: creditBatchApplications });
    if (
      !splitsApplicationsByBatch &&
      siblingSlices.some((slice) => slice.removalId != null)
    ) {
      throw new SafeError(
        "A selected Application is already partly assigned to another Removal. Keep all of that Application's credit-batch slices with its existing Removal.",
      );
    }
    const unassignedSiblingSlices = siblingSlices.filter(
      (slice) => slice.removalId == null,
    );
    const selectedIdSet = new Set(uniqueIds);
    const omitted = unassignedSiblingSlices.filter(slice => !selectedIdSet.has(slice.creditBatchId));
    if (!splitsApplicationsByBatch && omitted.length) {
      const marked = omitted.find(slice => slice.certifiedAt);
      if (marked) {
        const partners = siblingSlices.filter(slice => slice.applicationId === marked.applicationId && selectedIdSet.has(slice.creditBatchId));
        throw new SafeError(`${marked.batchCode} is marked as already certified and shares an Application with ${partners.map(slice => slice.batchCode).join(", ")}. Remove the Already certified mark from ${marked.batchCode} to send them together.`);
      }
      throw new SafeError(
        "A selected Application also has unassigned mass in another credit batch. Select every related credit batch so the Application is assigned to one Removal in full.",
      );
    }

    const [removal] = await withAutoCodes(
      ctx, tx, REMOVAL_CODE_PREFIX, certifierRemovals, certifierRemovals.code, AUTO_CODE_COUNT,
      ([code], savepoint) => savepoint
        .insert(certifierRemovals)
        .values({ code, facilityId, organizationId: ctx.organizationId })
        .returning({ id: certifierRemovals.id }),
      CODE_CONFLICT_MESSAGES.removal,
    );

    const assigned = await tx
      .update(creditBatchApplications)
      .set({ removalId: removal.id })
      .where(
        and(
          inArray(creditBatchApplications.creditBatchId, uniqueIds),
          isNull(creditBatchApplications.removalId),
          eq(creditBatchApplications.organizationId, ctx.organizationId),
        ),
      )
      .returning({ creditBatchId: creditBatchApplications.creditBatchId, applicationId: creditBatchApplications.applicationId, removalId: creditBatchApplications.removalId });
    const expectedAssignmentCount = splitsApplicationsByBatch
      ? unassignedSiblingSlices.filter((slice) =>
          selectedIdSet.has(slice.creditBatchId),
        ).length
      : unassignedSiblingSlices.length;
    if (assigned.length !== expectedAssignmentCount) {
      throw new SafeError(
        "Application allocation changed while creating the Removal. Refresh and retry.",
      );
    }

    for (const creditBatchId of new Set(slices.map(slice => slice.creditBatchId))) await recordActivityChange(ctx, tx, {
      entityType: toActivityEntityType("credit_batch"), entityId: creditBatchId, creditBatchId,
      action: "updated", source: "form",
    }, { removalAssignment: slices.filter(slice => slice.creditBatchId === creditBatchId) },
    { removalAssignment: assigned.filter(slice => slice.creditBatchId === creditBatchId) });

    return removal.id;
  });
}

// Releases a purely local Removal draft. Any evidence that the Removal may
// have crossed the registry boundary makes recovery ineligible. The row lock
// serializes this decision against submission and GHG Statement membership,
// while the single transaction prevents partially released slice ownership.
// No production caller since Removal deletion replaced the discard control
// (`certification/discard-draft-retirement` in docs/open-questions.md). Kept
// as the lock-protocol fixture for three DB-backed specs until retired.
export async function discardLocalRemovalDraft(
  ctx: OrgContext,
  facilityId: string,
  removalId: string,
): Promise<{ releasedSliceCount: number }> {
  requireOrgScope(ctx);

  return db.transaction(async (tx) => {
    const [removal] = await tx
      .select({
        id: certifierRemovals.id,
        ghgStatementId: certifierRemovals.ghgStatementId,
        startedOn: certifierRemovals.startedOn,
        completedOn: certifierRemovals.completedOn,
        metadata: certifierRemovals.metadata,
      })
      .from(certifierRemovals)
      .where(
        and(
          eq(certifierRemovals.id, removalId),
          eq(certifierRemovals.facilityId, facilityId),
          eq(certifierRemovals.organizationId, ctx.organizationId),
        ),
      )
      .for("update")
      .limit(1);

    if (
      !removal ||
      removal.ghgStatementId !== null ||
      removal.startedOn !== null ||
      removal.completedOn !== null ||
      removalMayHaveExternalMutation(removal.metadata) ||
      hasFreshRemovalDeletionLease(removal.metadata)
    ) {
      throw new SafeError(DISCARD_REMOVAL_ERROR);
    }

    // Submission claims use this same advisory lock before inserting or
    // resuming a ledger row. Holding it through the history checks and delete
    // prevents a concurrent submit from creating a ledger for a draft that
    // recovery has just removed.
    await acquireCertificationArtifactLocksSorted(tx, [
      {
        provider: ISOMETRIC,
        localEntityType: "removal",
        localEntityId: removalId,
      },
    ]);

    const [[submissionHistory], [productionClaim], [deliveryClaim]] =
      await Promise.all([
        tx
          .select({ id: certificationSubmissions.id })
          .from(certificationSubmissions)
          .where(
            and(
              eq(certificationSubmissions.localEntityType, "removal"),
              eq(certificationSubmissions.localEntityId, removalId),
              eq(
                certificationSubmissions.organizationId,
                ctx.organizationId,
              ),
            ),
          )
          .limit(1),
        tx
          .select({ id: creditBatches.id })
          .from(creditBatches)
          .where(
            and(
              eq(creditBatches.organizationId, ctx.organizationId),
              or(
                eq(
                  creditBatches.productionEmissionsClaimedByRemovalId,
                  removalId,
                ),
                exists(
                  tx
                    .select({ value: sql`1` })
                    .from(certificationSubmissions)
                    .where(
                      and(
                        eq(
                          certificationSubmissions.id,
                          creditBatches.productionEmissionsClaimReservedBySubmissionId,
                        ),
                        eq(
                          certificationSubmissions.localEntityType,
                          "removal",
                        ),
                        eq(
                          certificationSubmissions.localEntityId,
                          removalId,
                        ),
                        eq(
                          certificationSubmissions.organizationId,
                          ctx.organizationId,
                        ),
                      ),
                    ),
                ),
              ),
            ),
          )
          .limit(1),
        tx.select({ id: deliveries.id }).from(deliveries)
          .where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.transportClaimedByRemovalId, removalId)))
          .limit(1),
      ]);

    // Sync events are append-only audit records, not registry state. Local
    // preflight/refusal events may exist without any external mutation; the
    // sticky marker above is the authoritative pre-ledger boundary, while the
    // submission ledger and production claim cover all later write phases.
    if (submissionHistory || productionClaim || deliveryClaim) {
      throw new SafeError(DISCARD_REMOVAL_ERROR);
    }

    await releaseDeletedRemovalEntries(ctx, tx, removalId, []);
    const released = await tx
      .update(creditBatchApplications)
      .set({ removalId: null })
      .where(
        and(
          eq(creditBatchApplications.removalId, removalId),
          eq(creditBatchApplications.organizationId, ctx.organizationId),
        ),
      )
      .returning({ id: creditBatchApplications.id, creditBatchId: creditBatchApplications.creditBatchId, removalId: creditBatchApplications.removalId });

    const [deleted] = await tx
      .delete(certifierRemovals)
      .where(
        and(
          eq(certifierRemovals.id, removalId),
          eq(certifierRemovals.facilityId, facilityId),
          eq(certifierRemovals.organizationId, ctx.organizationId),
        ),
      )
      .returning({ id: certifierRemovals.id });
    if (!deleted) {
      throw new SafeError(DISCARD_REMOVAL_ERROR);
    }

    for (const creditBatchId of new Set(released.map(slice => slice.creditBatchId))) await recordActivityChange(ctx, tx, {
      entityType: toActivityEntityType("credit_batch"), entityId: creditBatchId, creditBatchId,
      action: "updated", source: "form",
    }, { removalAssignment: released.filter(slice => slice.creditBatchId === creditBatchId).map(slice => ({ ...slice, removalId })) },
    { removalAssignment: released.filter(slice => slice.creditBatchId === creditBatchId) });

    logger.info(
      { removalId, releasedSliceCount: released.length },
      "local certifier removal draft discarded",
    );
    return { releasedSliceCount: released.length };
  });
}

// Persist the point after which submission may create or update registry
// Sources. This marker is intentionally sticky: once the external-write window
// opens, a missing ledger row no longer proves that deleting the local Removal
// is safe. Refuse a fresh deletion lease before setting the marker so submission
// stops before Source mirroring. Taking the Removal row lock before the shared
// artifact lock matches discard and deletion: either cleanup wins first (and
// submission stops), or cleanup observes the marker and enforces the boundary.
export async function markRemovalSubmissionExternalMutationPossible(
  ctx: OrgContext,
  facilityId: string,
  removalId: string,
): Promise<void> {
  requireOrgScope(ctx);

  await db.transaction(async (tx) => {
    const [removal] = await tx
      .select({ id: certifierRemovals.id, metadata: certifierRemovals.metadata })
      .from(certifierRemovals)
      .where(
        and(
          eq(certifierRemovals.id, removalId),
          eq(certifierRemovals.facilityId, facilityId),
          eq(certifierRemovals.organizationId, ctx.organizationId),
        ),
      )
      .for("update")
      .limit(1);
    if (!removal) {
      throw new SafeError("Removal not found.");
    }
    if (hasFreshRemovalDeletionLease(removal.metadata)) {
      throw new SafeError(REMOVAL_DELETE_ALREADY_DELETING_ERROR);
    }

    await acquireCertificationArtifactLocksSorted(tx, [
      {
        provider: ISOMETRIC,
        localEntityType: "removal",
        localEntityId: removalId,
      },
    ]);

    const [updated] = await tx
      .update(certifierRemovals)
      .set({
        metadata: sql`coalesce(${certifierRemovals.metadata}, '{}'::jsonb) || ${REMOVAL_EXTERNAL_MUTATION_POSSIBLE_PATCH}::jsonb`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(certifierRemovals.id, removalId),
          eq(certifierRemovals.facilityId, facilityId),
          eq(certifierRemovals.organizationId, ctx.organizationId),
        ),
      )
      .returning({ id: certifierRemovals.id });
    if (!updated) {
      throw new SafeError("Removal not found.");
    }
  });
}

// Persists the derived reporting window after a successful submission.
export async function updateRemovalDates(
  ctx: OrgContext,
  removalId: string,
  args: { startedOn: string; completedOn: string },
): Promise<void> {
  requireOrgScope(ctx);
  const [updated] = await db
    .update(certifierRemovals)
    .set({
      startedOn: args.startedOn,
      completedOn: args.completedOn,
      updatedAt: sql`now()`,
    })
    .where(and(eq(certifierRemovals.id, removalId), eq(certifierRemovals.organizationId, ctx.organizationId)))
    .returning({ id: certifierRemovals.id });
  if (!updated) throw new SafeError("Removal not found.");
}

export async function updateRemovalSourceBindingVerification(
  ctx: OrgContext,
  removalId: string,
  verification: StoredSourceBindingVerification,
): Promise<void> {
  requireOrgScope(ctx);
  const [updated] = await db
    .update(certifierRemovals)
    .set({
      metadata: sql`jsonb_set(
        coalesce(${certifierRemovals.metadata}, '{}'::jsonb),
        '{sourceBindingVerification}',
        ${JSON.stringify(verification)}::jsonb,
        true
      )`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(certifierRemovals.id, removalId),
        eq(certifierRemovals.organizationId, ctx.organizationId),
      ),
    )
    .returning({ id: certifierRemovals.id });
  if (!updated) throw new SafeError("Removal not found.");
}
