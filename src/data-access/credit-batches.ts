import { readBatchEmissionRemovalHolders } from "./emission-entry-contenders";
import { assertBatchMarkAllowsMutation } from "@/lib/credit-batches/certified-mark";
import { getTransportFreezeFeedstockIds, prepareFeedstockTransportOwnershipFreeze } from "./feedstock-transport-ownership-freeze";
import { creditBatchOnlyAddsRuns } from "@/lib/credit-batch-membership-change";
import { assertAddedCreditBatchRunsFit } from "./credit-batch-held-additions";
import { recordEmissionEntryActivity } from "./emission-entry-activity";
import type { ActivityEventInput } from "./activity-events";
import { readRecordDependents } from './record-lock-dependents';
import { assertRecordLockFields } from '@/lib/record-lock-fields';
import { certifiedBatchHolder, recordLocks, withRecordLockGuidance } from '@/lib/record-lock';
import { emissionEntries, emissionEntryValues } from "@/db/schema/emission-entries";
import { toActivityEntityType } from "@/lib/activity-entity-type";
import { recordActivityChange } from "./activity-events";
import { recordMembershipActivity } from "./write-activity";
import { nextVersion } from "./row-version";
import {
  and,
  desc,
  eq,
  isNull,
  inArray,
  sql,
} from "drizzle-orm";
import type { OrgContext } from "@/lib/auth/server";
import { db, type DbTransaction } from "@/db";
import { retryTransaction } from "@/lib/db/transaction-retry";
import {
  creditBatchApplications,
  creditBatches,
  creditBatchProductionRuns,
  type CreditBatch,
} from "@/db/schema/credits";
import { facilities } from "@/db/schema/facilities";
import { samples } from "@/db/schema/production";
import { certifierProductionBatches } from "@/db/schema/certifier-production-batches";
import { certifierBiocharApplications } from "@/db/schema/certifier-biochar-applications";
import { feedstockTypes } from "@/db/schema/feedstock";
import { certifierRemovals, certifierProjects } from "@/db/schema/certification";
import {
  DURABILITY_TIER_FALLBACK,
  type CreateCreditBatchData,
  type CreditBatchSampling,
  type DurabilityOption,
  type UpdateCreditBatchData,
} from "@/schemas/credit-batches";

import { requireOrgScope } from "./utils";
import {
  findOrCreateProductionProcess,
  getMethodBEligibilityForProcess,
} from "./production-processes";
import { hasCertifierCredentials } from "./certifier-credentials";
import {
  assertDeclaredFeedstockType,
  assertNoOverlappingCreditBatchCohort,
  lockCreditBatchDeclarationRuns,
  lockCreditBatchForUpdate,
  prepareCreditBatchMembershipWrite,
  validateProductionRunIds,
} from "./credit-batch-membership";
import { assertCreditBatchProductionWindow } from "./credit-batch-production-window";
import { syncCreditBatchEntryDates } from "./credit-batch-entry-dates";
import {
  getFacilityCertifierWithExecutor,
  loadCreditBatchAccounting,
  loadCreditBatchAccountingSafely,
  loadCreditBatchRollups,
  type CreditBatchAccounting,
  type CreditBatchCo2eStoredPreview,
  type CreditBatchRollup,
} from "./credit-batch-accounting";
import { formatUtcDate } from "@/lib/date-utils";
import { DomainError } from "@/lib/domain-errors";
import { ActionConflictError, SafeError } from "@/lib/errors";
import { conflictCode } from "@/lib/conflict-ref";
import { isBatchEligible } from "@/lib/certifier-policy";
import { retireCreditBatchEmissionLineFiles, retireDocumentsForEntities, retireTombstonedEmissionEntryDocuments } from "./documents";
import { processPendingStorageObjectDeletions } from "./storage-object-deletions";
import {
  assertCreditBatchSlicesAreUnassigned,
  assertNoRemoteRemovalHoldsCreditBatch,
  assertRemovalAllowsCreditBatchMutation,
} from "./credit-batch-certification-lock";
import { reconcileUnassignedCreditBatchApplicationSlices } from "./credit-batch-application-slices";
import { deleteCreditBatchApplicationSlices } from "./credit-batch-delete-slices";
import { CREDIT_BATCH_CODE_PREFIX } from "@/config/credit-batches";
import { peekNextCode } from "./code-generator";

export {
  getCo2eStoredPreviews,
} from "./credit-batch-accounting";
export type {
  ApplicationCo2eStoredPreview,
  CreditBatchCo2eStoredPreview,
} from "./credit-batch-accounting";
export {
  getCreditBatchProductionRunOptions,
} from "./credit-batch-production-run-options";
export type { CreditBatchProductionRunOption } from "./credit-batch-production-run-options";

// ============================================
// Credit Batch Data Access Layer
// ============================================

function includesCo2ePreview(
  accounting: CreditBatchRollup,
): accounting is CreditBatchAccounting {
  return "co2ePreview" in accounting;
}

export interface CreditBatchWithRelations extends CreditBatch {
  facility: { name: string } | null;
  /**
   * The batch's durability tier — join-derived from its facility (ADR 0021).
   * The tier is no longer a `credit_batches` column; every batch-loading query
   * re-attaches it from `facilities.durabilityOption` so the ~28 downstream
   * `batch.durabilityOption` read sites keep working unchanged.
   */
  durabilityOption: DurabilityOption;
  feedstockTypeName: string | null;
  applicationCount: number;
  applicationIds: string[];
  productionRunCount: number;
  productionRunIds: string[];
  /** Derived Σ member applications' biocharAppliedTons (issue #285). */
  appliedWeightTons: number;
  co2eStoredPreview: CreditBatchCo2eStoredPreview | null;
  previewAvailable: boolean;
}

type CreditBatchWithOptionalPreview = Omit<
  CreditBatchWithRelations,
  "co2eStoredPreview"
> & {
  co2eStoredPreview?: CreditBatchCo2eStoredPreview;
};

/**
 * A credit batch as it comes back from its own create or update. The write
 * committed, but the accounting roll-up opens its own transaction after that
 * commit and can fail on its own, so its fields are nullable here: `null`
 * means the roll-up did not load, never that nothing is applied. A row
 * answering `0 t` would describe a batch nobody read (issues #769, #797).
 * Readers render the shared missing-value token for a null, never a zero.
 */
export type SavedCreditBatch = Omit<
  CreditBatchWithRelations,
  "appliedWeightTons" | "applicationIds" | "applicationCount"
> & {
  appliedWeightTons: number | null;
  applicationIds: string[] | null;
  applicationCount: number | null;
};


async function resolveCreditBatchCertifier(
  ctx: OrgContext,
  executor: DbTransaction,
  facilityId: string
): Promise<{ provider: "isometric" | null; removalTemplateId: string | null }> {
  requireOrgScope(ctx);
  const provider = await getFacilityCertifierWithExecutor(ctx, executor, facilityId);
  if (provider && provider !== "isometric") {
    throw new SafeError("Credit batches currently support only Isometric certifier mappings.");
  }
  if (!provider) return { provider: null, removalTemplateId: null };
  // FOR SHARE blocks behind Set template's UPDATE of this row, so a batch
  // created or moved here during a setup reads the committed template.
  const [project] = await executor.select({ removalTemplateId: certifierProjects.removalTemplateId })
    .from(certifierProjects).where(and(
      eq(certifierProjects.organizationId, ctx.organizationId), eq(certifierProjects.facilityId, facilityId),
      eq(certifierProjects.provider, provider),
    )).limit(1).for("share");
  return { provider, removalTemplateId: project?.removalTemplateId ?? null };
}

export async function getCreditBatchCertifierForFacility(ctx: OrgContext, facilityId: string) {
  requireOrgScope(ctx);
  return getFacilityCertifierWithExecutor(ctx, db, facilityId);
}

/** The code the next credit batch in the organization gets: the grey Name on Create. */
export async function getNextCreditBatchCode(ctx: OrgContext): Promise<string> {
  requireOrgScope(ctx);
  return peekNextCode(ctx, CREDIT_BATCH_CODE_PREFIX, creditBatches, creditBatches.code);
}

/**
 * Get credit batches for a single facility, with facility info and application
 * count. Facility-scoped: credit batches belong to exactly one facility and
 * must never leak across the facility boundary.
 */
export async function getCreditBatches(
  ctx: OrgContext,
  facilityId: string
): Promise<CreditBatchWithRelations[]> {
  requireOrgScope(ctx);
  const batches = await db
    .select({
      creditBatch: creditBatches,
      facilityName: facilities.name,
      facilityDurabilityOption: facilities.durabilityOption,
      feedstockTypeName: feedstockTypes.name,
    })
    .from(creditBatches)
    .leftJoin(facilities, and(eq(creditBatches.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
    .leftJoin(feedstockTypes, and(eq(creditBatches.feedstockTypeId, feedstockTypes.id), eq(feedstockTypes.organizationId, ctx.organizationId)))
    .where(and(eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.facilityId, facilityId), isNull(creditBatches.archivedAt)))
    .orderBy(desc(creditBatches.createdAt), desc(creditBatches.code), desc(creditBatches.id));

  const batchIds = batches.map((b) => b.creditBatch.id);

  if (batchIds.length === 0) {
    return [];
  }

  const accountingByBatch = await loadCreditBatchRollups(ctx, batchIds);

  return batches.map((b) => {
    const accounting = accountingByBatch[b.creditBatch.id];
    const productionRunIds =
      accounting?.lineageFacts.productionRunIds ?? [];
    const applicationIds = accounting?.lineageFacts.applicationIds ?? [];
    return {
      ...b.creditBatch,
      facility: b.facilityName ? { name: b.facilityName } : null,
      durabilityOption: b.facilityDurabilityOption ?? DURABILITY_TIER_FALLBACK,
      feedstockTypeName: b.feedstockTypeName,
      applicationCount: applicationIds.length,
      applicationIds,
      productionRunCount: productionRunIds.length,
      productionRunIds,
      appliedWeightTons: accounting?.appliedWeightTons ?? 0,
      co2eStoredPreview: null,
      previewAvailable: false,
    };
  });
}

/**
 * Resolve the active certification scope for a credit batch. Newly applied,
 * unassigned mass takes precedence and returns null; otherwise the newest
 * owning Removal is selected deterministically.
 */
export async function getCreditBatchActiveScopeRemovalId(
  ctx: OrgContext,
  id: string,
): Promise<string | null> {
  requireOrgScope(ctx);
  const [batch] = await db
    .select({ id: creditBatches.id })
    .from(creditBatches)
    .where(
      and(
        eq(creditBatches.id, id),
        eq(creditBatches.organizationId, ctx.organizationId),
      ),
    )
    .limit(1);
  if (!batch) {
    throw new SafeError("Credit batch not found");
  }
  const slices = await db
    .select({ removalId: creditBatchApplications.removalId })
    .from(creditBatchApplications)
    .leftJoin(
      certifierRemovals,
      and(
        eq(certifierRemovals.id, creditBatchApplications.removalId),
        eq(certifierRemovals.organizationId, ctx.organizationId),
      ),
    )
    .where(
      and(
        eq(creditBatchApplications.creditBatchId, id),
        eq(creditBatchApplications.organizationId, ctx.organizationId),
      ),
    )
    .orderBy(
      sql`${certifierRemovals.createdAt} desc nulls last`,
      desc(certifierRemovals.id),
    );
  if (slices.some((slice) => slice.removalId == null)) return null;
  return slices[0]?.removalId ?? null;
}

/**
 * Get credit batch by ID with full details
 */
export async function getCreditBatchById(
  ctx: OrgContext,
  id: string,
  options?: { skipPreview?: false }
): Promise<CreditBatchWithRelations | null>;
export async function getCreditBatchById(
  ctx: OrgContext,
  id: string,
  options: { skipPreview: true }
): Promise<CreditBatchWithOptionalPreview | null>;
export async function getCreditBatchById(
  ctx: OrgContext,
  id: string,
  options?: { skipPreview?: boolean }
): Promise<CreditBatchWithRelations | CreditBatchWithOptionalPreview | null> {
  requireOrgScope(ctx);
  const [batch] = await db
    .select({
      creditBatch: creditBatches,
      facilityName: facilities.name,
      facilityDurabilityOption: facilities.durabilityOption,
      feedstockTypeName: feedstockTypes.name,
    })
    .from(creditBatches)
    .leftJoin(facilities, and(eq(creditBatches.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
    .leftJoin(feedstockTypes, and(eq(creditBatches.feedstockTypeId, feedstockTypes.id), eq(feedstockTypes.organizationId, ctx.organizationId)))
    .where(and(eq(creditBatches.id, id), eq(creditBatches.organizationId, ctx.organizationId)));

  if (!batch) {
    return null;
  }

  const durabilityOption =
    batch.facilityDurabilityOption ?? DURABILITY_TIER_FALLBACK;

  const accounting = options?.skipPreview
    ? (await loadCreditBatchRollups(ctx, [id]))[id]
    : (await loadCreditBatchAccounting(ctx, [id]))[id];
  if (!accounting) {
    throw new SafeError("Credit batch accounting could not be loaded");
  }
  const productionRunIds = accounting.lineageFacts.productionRunIds;
  const applicationIds = accounting.lineageFacts.applicationIds;

  const result = {
    ...batch.creditBatch,
    facility: batch.facilityName ? { name: batch.facilityName } : null,
    durabilityOption,
    feedstockTypeName: batch.feedstockTypeName,
    applicationCount: applicationIds.length,
    applicationIds,
    productionRunCount: productionRunIds.length,
    productionRunIds,
    appliedWeightTons: accounting.appliedWeightTons,
    co2eStoredPreview: null,
    previewAvailable: false,
  };

  if (options?.skipPreview) {
    return result;
  }
  if (!includesCo2ePreview(accounting)) {
    throw new SafeError("Credit batch preview could not be loaded");
  }

  return {
    ...result,
    co2eStoredPreview: accounting.co2ePreview,
    previewAvailable: true,
  };
}

/**
 * Get credit batch by code
 */
export async function getCreditBatchByCode(
  ctx: OrgContext,
  code: string
): Promise<CreditBatch | null> {
  requireOrgScope(ctx);
  const [creditBatch] = await db
    .select()
    .from(creditBatches)
    .where(and(eq(creditBatches.code, code), eq(creditBatches.organizationId, ctx.organizationId)));
  return creditBatch ?? null;
}

/**
 * Create a new credit batch with production-run membership.
 */
export async function createCreditBatch(ctx: OrgContext, data: Parameters<typeof createCreditBatchInTransaction>[2]): Promise<SavedCreditBatch> {
  requireOrgScope(ctx);
  const committed = await retryTransaction(() => db.transaction((tx) => createCreditBatchInTransaction(ctx, tx, data, "form")));
  return describeSavedCreditBatch(ctx, committed);
}

export async function createCreditBatchInTransaction(
  ctx: OrgContext,
  tx: DbTransaction,
  data: Omit<CreateCreditBatchData, "sampling" | "certified"> & {
    certified?: boolean;
    code: string;
    sampling?: CreditBatchSampling;
  },
  source: ActivityEventInput["source"],
): Promise<CommittedCreditBatch> {
  requireOrgScope(ctx);
  const { productionRunIds, ...batchData } = data;
  const sampling = data.sampling ?? "sampled";
  // Mapping adoption takes UPDATE on the facility before checking its batches.
  // Hold SHARE before resolving the provider so a concurrent link cannot be missed.
  await tx.select({ id: facilities.id }).from(facilities)
    .where(and(eq(facilities.id, batchData.facilityId), eq(facilities.organizationId, ctx.organizationId)))
    .for("share");
  const { provider: certifier, removalTemplateId } = await resolveCreditBatchCertifier(ctx, tx, batchData.facilityId);
  assertCreditBatchProductionWindow(batchData.startDate, batchData.endDate, certifier);

  // ADR 0016 (amended 2026-07-04): the credit batch is the protocol production
  // batch (one feedstock), and the feedstock type is now DECLARED on the form,
  // not derived from the runs. Validate the member runs FIRST (existence,
  // facility, window, prior assignment), then GUARD that they all match the
  // declared feedstock type, then find-or-create the (facility, feedstock)
  // production process this batch belongs to.
  const { runIds, lockedRuns } = await lockCreditBatchDeclarationRuns(
    ctx,
    tx,
    {
      facilityId: batchData.facilityId,
      feedstockTypeId: batchData.feedstockTypeId,
      certifier,
      startDate: batchData.startDate,
      endDate: batchData.endDate,
      requestedProductionRunIds: productionRunIds ?? [],
    },
  );
  await assertNoOverlappingCreditBatchCohort(ctx, tx, {
    facilityId: batchData.facilityId,
    feedstockTypeId: batchData.feedstockTypeId,
    certifier,
    startDate: batchData.startDate,
    endDate: batchData.endDate,
  });
  const feedstockTypeId = batchData.feedstockTypeId;
  const process = await findOrCreateProductionProcess(
    ctx,
    {
      facilityId: batchData.facilityId,
      feedstockTypeId,
      startDate: new Date(formatUtcDate(batchData.startDate)),
    },
    tx,
  );
  await validateProductionRunIds(
    ctx,
    tx,
    runIds,
    batchData.facilityId,
    certifier,
    batchData.startDate,
    batchData.endDate,
    undefined,
    lockedRuns,
  );
  await assertDeclaredFeedstockType(ctx, tx, runIds, feedstockTypeId);
  const eligibility = isBatchEligible(sampling === "unsampled" ? {
    sampling,
    certifier,
    hasIsometricCredentials: await hasCertifierCredentials(ctx, "isometric", tx),
    methodBEligibility: await getMethodBEligibilityForProcess(ctx, process, tx),
  } : { sampling });
  if (!eligibility.eligible) throw new SafeError(eligibility.message);

  const freeze = await prepareFeedstockTransportOwnershipFreeze(ctx, tx,
    await getTransportFreezeFeedstockIds(ctx, tx, { runIds, facilityId: batchData.facilityId }),
    { mutation: "create", subject: "credit batch" });
  return freeze(async () => {
    // Insert the credit batch
    const [batch] = await tx
      .insert(creditBatches)
      .values({
        organizationId: ctx.organizationId,
        code: batchData.code,
        name: batchData.name ?? null,
        certifiedAt: batchData.certified ? new Date() : null,
        facilityId: batchData.facilityId,
        feedstockTypeId,
        productionProcessId: process.id,
        startDate: formatUtcDate(batchData.startDate),
        endDate: formatUtcDate(batchData.endDate),
        certifier,
        removalTemplateId,
        sampling,
        siteManagementNotes: batchData.siteManagementNotes || null,
      })
      .returning();

    if (runIds.length > 0) {
      await tx.insert(creditBatchProductionRuns).values(
        runIds.map((productionRunId) => ({
          organizationId: ctx.organizationId,
          creditBatchId: batch.id,
          productionRunId,
        }))
      );
    }

    await reconcileUnassignedCreditBatchApplicationSlices(ctx, tx, {
      creditBatchIds: [batch.id],
    });

    const savedRunIds = await readMemberProductionRunIds(ctx, tx, batch.id);
    await recordActivityChange(ctx, tx, {
      entityType: toActivityEntityType("credit_batch"), entityId: batch.id, creditBatchId: batch.id,
      action: "created", source,
    }, null, { ...batch, production_runs: savedRunIds });
    await recordMembershipActivity(ctx, tx, batch.id, [], savedRunIds, { recordBatchEvent: false, source });

    return { ...(await readCommittedCreditBatch(ctx, tx, batch)), memberProductionRunIds: runIds };
  });
}

/** What a create or update knows about its batch from the write itself. */
export interface CommittedCreditBatch {
  batch: CreditBatch;
  facility: { name: string; durabilityOption: DurabilityOption } | undefined;
  feedstockType: { name: string } | undefined;
  memberProductionRunIds: string[];
}

/**
 * Read a committed batch's relations inside the writing transaction so the
 * commit and the description of it cannot come apart (issue #769).
 */
async function readCommittedCreditBatch(
  ctx: OrgContext,
  tx: DbTransaction,
  batch: CreditBatch,
): Promise<Omit<CommittedCreditBatch, "memberProductionRunIds">> {
  const [facility] = await tx
    .select({ name: facilities.name, durabilityOption: facilities.durabilityOption })
    .from(facilities)
    .where(and(eq(facilities.id, batch.facilityId), eq(facilities.organizationId, ctx.organizationId)));
  const [feedstockType] = await tx
    .select({ name: feedstockTypes.name })
    .from(feedstockTypes)
    .where(and(eq(feedstockTypes.id, batch.feedstockTypeId), eq(feedstockTypes.organizationId, ctx.organizationId)));
  return { batch, facility, feedstockType };
}

/**
 * Describe a batch whose write has committed. The accounting roll-up opens its
 * own transaction, so it cannot join the write and necessarily runs after the
 * commit. The batch exists either way: when the roll-up does not load, the
 * batch comes back with `previewAvailable: false` (as list reads already do)
 * instead of failing a save that landed. The caller turns that into a warning
 * (issues #769, #797).
 */
export async function describeSavedCreditBatch(
  ctx: OrgContext,
  committed: CommittedCreditBatch,
): Promise<SavedCreditBatch> {
  requireOrgScope(ctx);
  const { batch, facility, feedstockType } = committed;
  const durabilityOption = facility?.durabilityOption ?? DURABILITY_TIER_FALLBACK;
  const accounting = await loadCreditBatchAccountingSafely(ctx, batch.id);
  // The member runs are known from the write itself, so they stay populated
  // either way. The application slices and the applied tonnage are only known
  // from the roll-up: without it they are unknown, not zero.
  const memberProductionRunIds =
    accounting?.lineageFacts.productionRunIds ?? committed.memberProductionRunIds;
  const applicationIds = accounting?.lineageFacts.applicationIds ?? null;

  return {
    ...batch,
    facility: facility ? { name: facility.name } : null,
    durabilityOption,
    feedstockTypeName: feedstockType?.name ?? null,
    applicationCount: applicationIds?.length ?? null,
    applicationIds,
    productionRunCount: memberProductionRunIds.length,
    productionRunIds: memberProductionRunIds,
    appliedWeightTons: accounting?.appliedWeightTons ?? null,
    co2eStoredPreview: accounting?.co2ePreview ?? null,
    previewAvailable: accounting !== undefined,
  };
}

/** The batch's member production-run ids, read under the given transaction. */
async function readMemberProductionRunIds(
  ctx: OrgContext,
  tx: DbTransaction,
  creditBatchId: string,
): Promise<string[]> {
  const links = await tx
    .select({ productionRunId: creditBatchProductionRuns.productionRunId })
    .from(creditBatchProductionRuns)
    .where(and(
      eq(creditBatchProductionRuns.creditBatchId, creditBatchId),
      eq(creditBatchProductionRuns.organizationId, ctx.organizationId),
    ));
  return links.map((link) => link.productionRunId);
}

/**
 * Update a credit batch
 */
export async function updateCreditBatch(
  ctx: OrgContext,
  id: string,
  data: Omit<UpdateCreditBatchData, "creditBatchId">
): Promise<SavedCreditBatch> {
  requireOrgScope(ctx);
  const { productionRunIds, certified, ...updateFields } = data;
  const cohortDefinitionUpdated =
    updateFields.facilityId !== undefined ||
    updateFields.feedstockTypeId !== undefined ||
    updateFields.startDate !== undefined ||
    updateFields.endDate !== undefined;
  const requestsMembership =
    productionRunIds !== undefined || cohortDefinitionUpdated || certified === true;

  const updateData: Record<string, unknown> = {
    updatedAt: new Date(),
  };

  // Only include fields that are explicitly provided
  if (updateFields.code !== undefined) updateData.code = updateFields.code;
  if (updateFields.name !== undefined) updateData.name = updateFields.name || null;
  if (updateFields.facilityId !== undefined)
    updateData.facilityId = updateFields.facilityId;
  if (updateFields.startDate !== undefined)
    updateData.startDate = formatUtcDate(updateFields.startDate);
  if (updateFields.endDate !== undefined)
    updateData.endDate = formatUtcDate(updateFields.endDate);
  if (updateFields.siteManagementNotes !== undefined)
    updateData.siteManagementNotes = updateFields.siteManagementNotes || null;

  const committed = await retryTransaction(() => db.transaction(async (tx) => {
    // Preparation locks current/target facilities in id order before dates or artifacts.
    const attemptUpdateData = { ...updateData };
    const prepared = await prepareCreditBatchMembershipWrite(ctx, tx, id, updateFields, requestsMembership, certified === false);
    const { snapshot: declarationSnapshot, currentProductionRunIds } = prepared;
    const shouldRefreshMembership = requestsMembership && (!declarationSnapshot.certifiedAt || certified === false);
    // The batch lock below revalidates this snapshot and current membership.
    const onlyAddsRuns = creditBatchOnlyAddsRuns(data, {
      ...declarationSnapshot, productionRunIds: currentProductionRunIds,
    });
    const heldAddOnly = onlyAddsRuns && prepared.lockedRemovals.length > 0;

    let resolvedProductionRunIds = shouldRefreshMembership ? productionRunIds : undefined;
    let lockedMembershipRuns = [] as Awaited<
      ReturnType<typeof lockCreditBatchDeclarationRuns>
    >["lockedRuns"];
    if (shouldRefreshMembership) {
      const declaration = await lockCreditBatchDeclarationRuns(ctx, tx, {
        certifier: prepared.certifier,
        facilityId:
          updateFields.facilityId ?? declarationSnapshot.facilityId,
        feedstockTypeId:
          updateFields.feedstockTypeId ??
          declarationSnapshot.feedstockTypeId,
        startDate:
          updateFields.startDate ?? declarationSnapshot.startDate,
        endDate: updateFields.endDate ?? declarationSnapshot.endDate,
        requestedProductionRunIds:
          productionRunIds ?? currentProductionRunIds,
        currentProductionRunIds,
        currentFailedRunIds: prepared.currentFailedRunIds,
        previousScope: declarationSnapshot,
        matchingProductionRunIds: prepared.matchingProductionRunIds,
        expand: !heldAddOnly,
      });
      prepared.prospectiveFailedRunIds = declaration.failedRunIds;
      resolvedProductionRunIds = declaration.runIds;
      lockedMembershipRuns = declaration.lockedRuns;
    }

    const existingBatch = await lockCreditBatchForUpdate(ctx, tx, id, {
      expectedVersion: data.expectedVersion,
      facilityId: updateFields.facilityId,
      feedstockTypeId: updateFields.feedstockTypeId,
    }, prepared);

    if (certified && existingBatch.lockedRemovals.length) {
      const holders = existingBatch.lockedRemovals.map(row => ({ kind: "removal", id: row.id, label: row.code }));
      throw new DomainError("certification_locked", withRecordLockGuidance(
        "Only a credit batch outside every Removal can be marked as already certified.",
        recordLocks.creditBatch({ removals: [], dependents: holders })));
    }
    if (certified && !existingBatch.row.certifiedAt) {
      const holders = await readBatchEmissionRemovalHolders(ctx, tx, id);
      if (holders.length) throw new DomainError("certification_locked",
        `This credit batch cannot be marked as already certified because its emissions entries belong to ${holders.map(row => `Removal ${row.code}`).join(", ")}. The mark is unavailable while ${holders.length === 1 ? "that Removal holds" : "those Removals hold"} them.`);
    }
    if (certified !== undefined) attemptUpdateData.certifiedAt = certified ? existingBatch.row.certifiedAt ?? new Date() : null;
    await assertRemovalAllowsCreditBatchMutation(ctx, tx, id, "update", existingBatch.lockedRemovals);
    if (shouldRefreshMembership && !onlyAddsRuns) {
      await assertCreditBatchSlicesAreUnassigned(ctx, tx, id);
    }
    const lock = recordLocks.creditBatch({
      certifiedBatch: certified === false ? undefined : certifiedBatchHolder(existingBatch.row),
      removals: [],
      dependents: await readRecordDependents(ctx, tx, { entityType: "creditBatch", entityId: id }),
    });
    assertRecordLockFields(lock,
      { ...existingBatch, productionRunIds: currentProductionRunIds },
      { ...updateFields, startDate: updateData.startDate, endDate: updateData.endDate,
        // The strict add-only exception above authorizes this field alone.
        productionRunIds: onlyAddsRuns && shouldRefreshMembership ? undefined : productionRunIds && [...productionRunIds].sort() });

    const targetFacilityId = updateFields.facilityId ?? existingBatch.facilityId;
    // Resolve the effective date window after update
    const effectiveStartDate = updateFields.startDate
      ? formatUtcDate(updateFields.startDate)
      : existingBatch.startDate;
    const effectiveEndDate = updateFields.endDate
      ? formatUtcDate(updateFields.endDate)
      : existingBatch.endDate;

    // Preparation holds both facilities FOR SHARE before discovering runs;
    // the provider stays stable through this write.
    const targetCertifier = await resolveCreditBatchCertifier(ctx, tx, targetFacilityId);
    assertCreditBatchProductionWindow(effectiveStartDate, effectiveEndDate, targetCertifier.provider);

    const effectiveFeedstockTypeId =
      updateFields.feedstockTypeId ?? existingBatch.feedstockTypeId;
    await assertNoOverlappingCreditBatchCohort(ctx, tx, {
      facilityId: targetFacilityId,
      feedstockTypeId: effectiveFeedstockTypeId,
      certifier: targetCertifier.provider,
      startDate: effectiveStartDate,
      endDate: effectiveEndDate,
      excludeCreditBatchId: id,
    });

    attemptUpdateData.certifier = targetCertifier.provider;
    const facilityChanged = targetFacilityId !== existingBatch.facilityId;
    if (facilityChanged) attemptUpdateData.removalTemplateId = targetCertifier.removalTemplateId;

    if (resolvedProductionRunIds !== undefined) {
      await validateProductionRunIds(
        ctx,
        tx,
        resolvedProductionRunIds,
        targetFacilityId,
        targetCertifier.provider,
        effectiveStartDate,
        effectiveEndDate,
        id,
        lockedMembershipRuns.filter((run) =>
          resolvedProductionRunIds.includes(run.id),
        ),
      );
    }

    await syncCreditBatchEntryDates(ctx, tx, existingBatch.row, effectiveStartDate, effectiveEndDate);

    // ADR 0016 (amended 2026-07-04): feedstock type is DECLARED, not derived.
    // Re-guard the membership against the effective declared type + refresh the
    // production process using the effective start date when the cohort changes.
    // Sampling stays fixed at creation, including moves across process epochs.
    const feedstockRunIds = resolvedProductionRunIds;
    if (feedstockRunIds !== undefined) {
      await assertDeclaredFeedstockType(ctx, tx, feedstockRunIds, effectiveFeedstockTypeId);
      if (heldAddOnly) {
        await assertAddedCreditBatchRunsFit(ctx, tx, id, {
          facilityId: targetFacilityId, feedstockTypeId: effectiveFeedstockTypeId,
          certifier: targetCertifier.provider, startDate: effectiveStartDate, endDate: effectiveEndDate,
        }, currentProductionRunIds, feedstockRunIds, lockedMembershipRuns);
      }
      const process = await findOrCreateProductionProcess(
        ctx,
        {
          facilityId: targetFacilityId,
          feedstockTypeId: effectiveFeedstockTypeId,
          startDate: new Date(effectiveStartDate),
        },
        tx,
      );
      attemptUpdateData.feedstockTypeId = effectiveFeedstockTypeId;
      attemptUpdateData.productionProcessId = process.id;
    }

    // Membership refresh holds the current and resolved run rows, including late matches.
    const freeze = await prepareFeedstockTransportOwnershipFreeze(ctx, tx,
      await getTransportFreezeFeedstockIds(ctx, tx, {
        runIds: [...currentProductionRunIds, ...(resolvedProductionRunIds ?? [])],
        batchIds: [id], facilityId: targetFacilityId,
      }), { mutation: "update", subject: "credit batch" });
    return freeze(async () => {
      const [updatedBatch] = await tx
        .update(creditBatches)
        .set({ ...attemptUpdateData, version: nextVersion(creditBatches.version) })
        .where(and(eq(creditBatches.id, id), eq(creditBatches.organizationId, ctx.organizationId)))
        .returning();
      if (!updatedBatch) {
        throw new SafeError("Credit batch not found");
      }

      if (shouldRefreshMembership) {
        await tx
          .delete(creditBatchProductionRuns)
          .where(and(eq(creditBatchProductionRuns.creditBatchId, id), eq(creditBatchProductionRuns.organizationId, ctx.organizationId)));

        if (
          resolvedProductionRunIds &&
          resolvedProductionRunIds.length > 0
        ) {
          await tx.insert(creditBatchProductionRuns).values(
            resolvedProductionRunIds.map((productionRunId) => ({
              organizationId: ctx.organizationId,
              creditBatchId: id,
              productionRunId,
            }))
          );
        }

        await reconcileUnassignedCreditBatchApplicationSlices(ctx, tx, {
          creditBatchIds: [id],
        });
      }

      const memberProductionRunIds = await readMemberProductionRunIds(ctx, tx, id);
      const membershipChanged = shouldRefreshMembership && await recordMembershipActivity(
        ctx, tx, id, currentProductionRunIds, memberProductionRunIds, { before: existingBatch.row, after: updatedBatch },
      );
      if (!membershipChanged) await recordActivityChange(ctx, tx, {
        entityType: toActivityEntityType("credit_batch"), entityId: id, creditBatchId: id,
        action: "updated", source: "form",
      }, existingBatch.row, updatedBatch);

      return {
        ...(await readCommittedCreditBatch(ctx, tx, updatedBatch)),
        memberProductionRunIds,
      };
    });
  }));

  return describeSavedCreditBatch(ctx, committed);
}

/**
 * Delete a credit batch and its production-run membership links.
 */
export async function deleteCreditBatch(ctx: OrgContext, id: string, expectedVersion: number): Promise<void> {
  requireOrgScope(ctx);
  await retryTransaction(() => db.transaction(async (tx) => {
    const prepared = await prepareCreditBatchMembershipWrite(ctx, tx, id);
    const batch = await lockCreditBatchForUpdate(ctx, tx, id, { expectedVersion }, prepared);

    assertBatchMarkAllowsMutation(batch.row);
    await assertRemovalAllowsCreditBatchMutation(ctx, tx, id, "delete", batch.lockedRemovals);
    await assertNoRemoteRemovalHoldsCreditBatch(ctx, tx, batch);

    const [productionRegistration] = await tx
      .select({ externalProductionBatchId: certifierProductionBatches.externalProductionBatchId })
      .from(certifierProductionBatches)
      .where(and(eq(certifierProductionBatches.organizationId, ctx.organizationId), eq(certifierProductionBatches.creditBatchId, id)))
      .limit(1);
    const registration = productionRegistration ?? (await tx
      .select({ externalProductionBatchId: certifierBiocharApplications.externalProductionBatchId })
      .from(certifierBiocharApplications)
      .where(and(eq(certifierBiocharApplications.organizationId, ctx.organizationId), eq(certifierBiocharApplications.creditBatchId, id)))
      .orderBy(certifierBiocharApplications.id)
      .limit(1))[0];
    if (registration) {
      const [removal] = [...batch.lockedRemovals]
        .sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id));
      if (removal) {
        throw new ActionConflictError(
          `Credit batch ${batch.code} is registered in Isometric and Removal ${removal.code} still uses it. Delete Removal ${removal.code} first, then delete the batch.`,
          { entity: "removal", id: removal.id, code: conflictCode(removal.code) },
        );
      }
      throw new ActionConflictError(
        `Credit batch ${batch.code} is still registered in Isometric as production batch ${registration.externalProductionBatchId}. Ask support to remove that registration, then delete the batch.`,
        { entity: "credit_batch", id, code: conflictCode(batch.code) },
      );
    }

    const [sample] = await tx.select({ id: samples.id, code: samples.sampleCode }).from(samples)
      .where(and(eq(samples.creditBatchId, id), eq(samples.organizationId, ctx.organizationId))).limit(1);
    if (sample) {
      throw new ActionConflictError(
        `Credit batch ${batch.code} has Samples. Move them to another credit batch or delete them, then delete the batch.`,
        { entity: "sample", id: sample.id, code: conflictCode(sample.code) },
      );
    }

    const entries = await tx.select().from(emissionEntries)
      .where(and(eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.creditBatchId, id)))
      .for("update");
    if (entries.some(entry => entry.sendReservedBySubmissionId || entry.sentByRemovalId ||
      (entry.kind !== "zero" && (!entry.deletedAt || entry.confirmedForRemovalId)))) {
      throw new ActionConflictError(
        "Delete this credit batch's emissions entries before deleting it.",
        { entity: "credit_batch", id, code: conflictCode(batch.code) },
      );
    }
    const freeze = await prepareFeedstockTransportOwnershipFreeze(ctx, tx,
      await getTransportFreezeFeedstockIds(ctx, tx, { runIds: prepared.currentProductionRunIds, batchIds: [id] }),
      { mutation: "delete", subject: "credit batch", deletedCreditBatchId: id });
    await freeze(async () => {
      for (const entry of entries.filter((row) => row.kind === "zero" && !row.deletedAt)) {
        const [tombstone] = await tx.update(emissionEntries).set({ deletedAt: new Date(), updatedAt: new Date(),
          version: nextVersion(emissionEntries.version), contentRevision: nextVersion(emissionEntries.contentRevision),
        }).where(and(eq(emissionEntries.organizationId, ctx.organizationId), eq(emissionEntries.id, entry.id))).returning();
        await recordEmissionEntryActivity(ctx, tx, "deleted", { ...entry, values: [] }, { ...tombstone, values: [] });
      }
      const entryIds = entries.map(entry => entry.id);
      if (entryIds.length) {
        await retireTombstonedEmissionEntryDocuments(ctx, tx, entryIds);
        await tx.delete(emissionEntryValues).where(and(
          eq(emissionEntryValues.organizationId, ctx.organizationId), inArray(emissionEntryValues.entryId, entryIds),
        ));
        await tx.delete(emissionEntries).where(and(
          eq(emissionEntries.organizationId, ctx.organizationId), inArray(emissionEntries.id, entryIds),
        ));
      }

      await recordMembershipActivity(ctx, tx, id, await readMemberProductionRunIds(ctx, tx, id), [], { recordBatchEvent: false });
      await recordActivityChange(ctx, tx, {
        entityType: toActivityEntityType("credit_batch"), entityId: id, creditBatchId: id,
        action: "deleted", source: "form",
      }, batch.row, null);

      await tx
        .delete(creditBatchProductionRuns)
        .where(and(eq(creditBatchProductionRuns.creditBatchId, id), eq(creditBatchProductionRuns.organizationId, ctx.organizationId)));
      await deleteCreditBatchApplicationSlices(ctx, tx, id);
      await retireCreditBatchEmissionLineFiles(ctx, tx, id);
      await tx.delete(creditBatches).where(and(eq(creditBatches.id, id), eq(creditBatches.organizationId, ctx.organizationId)));

      await retireDocumentsForEntities(ctx, tx, [
        { entityType: "credit_batch", entityId: id },
      ], "form");
    });
  }));
  await processPendingStorageObjectDeletions(ctx);
}

/**
 * Check if credit batch code exists
 */
export async function creditBatchCodeExists(
  ctx: OrgContext,
  code: string,
  excludeId?: string
): Promise<boolean> {
  // Defense-in-depth: getCreditBatchByCode below also enforces auth, but this
  // guard is kept intentionally so the check holds even if that call changes.
  requireOrgScope(ctx);
  const existing = await getCreditBatchByCode(ctx, code);
  if (!existing) return false;
  if (excludeId && existing.id === excludeId) return false;
  return true;
}
