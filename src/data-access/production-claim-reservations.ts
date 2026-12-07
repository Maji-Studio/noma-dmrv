import { loadDeliveryRemovalOwnership } from "./delivery-removal-ownership";
import { deliveryClaim, deliveryDisposition } from "@/lib/certification/delivery-transport-ownership";
import { updateDeliveryTransportClaims } from "./delivery-transport-claims";
import { lockFacilityReferences } from "./facility-reference-guards";
import { assertProductionSourceManifestFresh } from "./production-source-manifest";
import type { ProductionSourceManifest } from "@/lib/certification/production-source-manifest";
import { assertComponentFileClaimFresh } from "./component-file-claim";
import { isCarriedToRemoval } from "@/lib/certification/emission-entry-carry";
import { loadFacilityEmissionEntryCarry } from "./emission-entry-carry";
import { loadEmissionEntryHolds } from "./emission-entry-holds";
import { loadMemberEntryFingerprints } from "./emission-entries";
import { releaseSubmissionReservations } from "./submission-reservation-release";
import { DELIVERY_TRANSPORT_CHANGED, EMISSION_ENTRIES_CHANGED } from "@/lib/certification/emission-entry-messages";
import { emissionEntryCanBeReserved } from "@/lib/certification/emission-entry-reservation";
import { ownsFrozenEntryReservation } from "@/lib/certification/frozen-removal-entries";
import { memberEntryFingerprintsMatch, type ObservedEntryRevision } from "@/lib/certification/removal-entry-snapshot";
import { DomainError } from "@/lib/domain-errors";
import { recordActivityChange } from "./activity-events";
import { toActivityEntityType } from "@/lib/activity-entity-type";
import { nextVersion } from "./row-version";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  certificationSubmissions,
  deliveries,
  vehicles,
  creditBatches,
  emissionEntries,
  creditBatchApplications,
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import {
  getMetadataValue,
  SUBMISSION_EXTERNAL_MUTATIONS,
  SUBMISSION_METADATA_KEYS,
} from "@/lib/certification/submission-metadata";
import { SafeError } from "@/lib/errors";
import { pluralize } from "@/lib/copy-utils";
import { canTransferProductionReservation, hasPossibleExternalMutation } from "@/lib/certification/production-reservation-policy";
import { rejectDraftSubmission } from "./submission-rejection";
import { requireOrgScope } from "./utils";

type SubmissionRow = Pick<
  typeof certificationSubmissions.$inferSelect,
  | "id"
  | "provider"
  | "submissionType"
  | "localEntityType"
  | "localEntityId"
  | "status"
  | "externalId"
  | "lockedAt"
  | "metadata"
>;

function deliveryCodes(rows: { code: string }[]): string {
  return rows.map(row => row.code).sort().join(", ");
}

/**
 * Atomically reserves every unclaimed batch before the first registry write.
 * The exact submission may resume its own reservation. A different submission
 * can take over only when the prior ledger attempt is definitively mutation-
 * free and no longer protected by the shared submission-lock TTL. Returns true
 * when submission must recheck live eligibility after this transaction commits.
 */
export async function reserveProductionEmissionsClaims(
  ctx: OrgContext,
  args: {
    removalId: string;
    submissionId: string;
    creditBatchIds: string[];
    countedDeliveryIds?: string[];
    usedDeliveryIds?: string[];
    now?: Date;
    frozenProductionSourceManifest?: ProductionSourceManifest | null;
    frozenLineFileSet?: { anchorId: string; version: number }[];
    entryClaim?: {
      memberBatchIds: string[];
      frozenEntrySet: { entryId: string; contentRevision: number }[];
      observedMemberEntries?: ObservedEntryRevision[];
    };
  },
): Promise<boolean> {
  requireOrgScope(ctx);
  const entryClaim = args.entryClaim;
  const productionIds = [...new Set(args.creditBatchIds)].sort();
  const baseIds = [...new Set([...productionIds, ...(entryClaim?.memberBatchIds ?? [])])].sort();
  const countedDeliveryIds = new Set(args.countedDeliveryIds);
  const usedDeliveryIds = args.countedDeliveryIds ? [...new Set(args.usedDeliveryIds ?? countedDeliveryIds)].sort() : [];
  const deliveryIds = [...new Set([...usedDeliveryIds, ...countedDeliveryIds])];

  return db.transaction(async (tx) => {
    const frozenIds = entryClaim?.frozenEntrySet.map(entry => entry.entryId) ?? [];
    const origins = frozenIds.length ? await tx.select({ creditBatchId: emissionEntries.creditBatchId }).from(emissionEntries)
      .where(and(eq(emissionEntries.organizationId, ctx.organizationId), inArray(emissionEntries.id, frozenIds))) : [];
    const ids = [...new Set([...baseIds, ...origins.map(entry => entry.creditBatchId)])].sort();
    const discoveredBatches = await tx.select({ id: creditBatches.id, facilityId: creditBatches.facilityId })
      .from(creditBatches).where(and(eq(creditBatches.organizationId, ctx.organizationId), inArray(creditBatches.id, ids)));
    await lockFacilityReferences(ctx, tx, discoveredBatches.map(batch => batch.facilityId));
    const batches = await tx
      .select()
      .from(creditBatches)
      .where(
        and(
          inArray(creditBatches.id, ids),
          eq(creditBatches.organizationId, ctx.organizationId),
        ),
      )
      .orderBy(creditBatches.id)
      .for("update");
    if (batches.length !== ids.length) {
      throw new SafeError(
        "A credit batch changed while reserving production inputs. Reload and retry.",
      );
    }

    if (batches.some(batch => discoveredBatches.find(discovered => discovered.id === batch.id)?.facilityId !== batch.facilityId)) {
      throw new DomainError("conflict", "A credit batch moved while preparing this Removal. Refresh the review and submit again.", { retryable: true });
    }

    const members = entryClaim ? await tx.select({ creditBatchId: creditBatchApplications.creditBatchId }).from(creditBatchApplications)
      .where(and(eq(creditBatchApplications.organizationId, ctx.organizationId), eq(creditBatchApplications.removalId, args.removalId))) : [];
    const frozen = entryClaim?.frozenEntrySet ?? [];
    const entryIds = frozen.map((entry) => entry.entryId).sort();
    const entries = entryIds.length ? await tx.select().from(emissionEntries).where(and(
      eq(emissionEntries.organizationId, ctx.organizationId), inArray(emissionEntries.id, entryIds),
    )).orderBy(emissionEntries.id).for("update") : [];
    const holds = await loadEmissionEntryHolds(ctx, entries, tx);
    const memberIds = members.map(member => member.creditBatchId);
    const originEntries = entries.filter(entry => !memberIds.includes(entry.creditBatchId));
    const facilityId = batches.find(batch => memberIds.includes(batch.id))?.facilityId;
    const carryContext = originEntries.length && facilityId
      ? await loadFacilityEmissionEntryCarry(ctx, facilityId, tx, { removalId: args.removalId, submissionId: args.submissionId }, { entryIds: originEntries.map(entry => entry.id) }) : null;
    const entryChanged = () => new DomainError("conflict", EMISSION_ENTRIES_CHANGED, { retryable: true });
    if (new Set(entryIds).size !== entryIds.length || entries.length !== frozen.length || entries.some(entry => !ids.includes(entry.creditBatchId))) throw entryChanged();
    const deliveryRows = await tx.select({ id: deliveries.id, code: deliveries.code, facilityId: deliveries.facilityId,
      transportClaimedByRemovalId: deliveries.transportClaimedByRemovalId, transportReservedBySubmissionId: deliveries.transportReservedBySubmissionId,
      vehicleType: vehicles.vehicleType }).from(deliveries)
      .leftJoin(vehicles, and(eq(vehicles.id, deliveries.vehicleId), eq(vehicles.organizationId, ctx.organizationId)))
      .where(and(eq(deliveries.organizationId, ctx.organizationId), or(
        inArray(deliveries.id, deliveryIds), eq(deliveries.transportClaimedByRemovalId, args.removalId),
      ))).orderBy(deliveries.id).for("update", { of: deliveries });
    const dropped = deliveryRows.filter(row => row.transportClaimedByRemovalId === args.removalId && !countedDeliveryIds.has(row.id));
    if (dropped.length) {
      throw new DomainError("conflict", `This Removal already sent the transport for ${deliveryCodes(dropped)}. Keep delivery transport in its template, then refresh the Removal review.`);
    }
    const submissionIds = [
      ...new Set(
        [
          args.submissionId,
          ...deliveryRows.flatMap(row => row.transportReservedBySubmissionId ?? []),
          ...entries.flatMap((entry) => entry.sendReservedBySubmissionId ? [entry.sendReservedBySubmissionId] : []),
          ...batches.flatMap((batch) =>
            batch.productionEmissionsClaimReservedBySubmissionId
              ? [batch.productionEmissionsClaimReservedBySubmissionId]
              : [],
          ),
        ],
      ),
    ];
    const ownerRows = submissionIds.length > 0
      ? await tx
          .select({
            id: certificationSubmissions.id,
            provider: certificationSubmissions.provider,
            submissionType: certificationSubmissions.submissionType,
            localEntityType: certificationSubmissions.localEntityType,
            localEntityId: certificationSubmissions.localEntityId,
            status: certificationSubmissions.status,
            externalId: certificationSubmissions.externalId,
            lockedAt: certificationSubmissions.lockedAt,
            metadata: certificationSubmissions.metadata,
          })
          .from(certificationSubmissions)
          .where(
            and(
              inArray(certificationSubmissions.id, submissionIds),
              eq(certificationSubmissions.organizationId, ctx.organizationId),
            ),
          )
      : [];
    const ownerById = new Map(ownerRows.map((row) => [row.id, row]));
    const current = ownerById.get(args.submissionId);
    if (
      !current ||
      current.provider !== "isometric" ||
      current.submissionType !== "removal" ||
      current.localEntityType !== "removal" ||
      current.localEntityId !== args.removalId ||
      current.status !== "draft"
    ) {
      throw new SafeError(
        "The Removal submission changed before production inputs were reserved. Reload and retry.",
      );
    }
    const nowMs = (args.now ?? new Date()).getTime();
    const refreshedPredecessorId = getMetadataValue(current.metadata, "supersedePreviousId");
    // The reviewed successor represents the same Removal and production claim.
    // Preserve the interrupted predecessor's ledger and transfer only its reservation.
    const isReviewedEvidencePredecessor = (owner: SubmissionRow | undefined) =>
      owner != null &&
      owner.id === refreshedPredecessorId &&
      owner.localEntityId === args.removalId &&
      owner.provider === "isometric" &&
      owner.submissionType === "removal" &&
      owner.localEntityType === "removal" &&
      owner.status === "draft" &&
      !owner.externalId &&
      getMetadataValue(owner.metadata, SUBMISSION_METADATA_KEYS.externalMutation) === SUBMISSION_EXTERNAL_MUTATIONS.none &&
      Array.isArray(getMetadataValue(
        owner.metadata,
        SUBMISSION_METADATA_KEYS.evidenceRefreshCandidates,
      ));
    for (const entry of entries) {
      const owner = entry.sendReservedBySubmissionId ? ownerById.get(entry.sendReservedBySubmissionId) : undefined;
      if (!emissionEntryCanBeReserved({ entry: { ...entry, heldForRemovalId: holds.get(entry.id) }, expectedRevision: frozen.find((item) => item.entryId === entry.id)?.contentRevision,
        memberBatchIds: members.map((member) => member.creditBatchId).filter((id) => entryClaim!.memberBatchIds.includes(id)),
        eligibleCarry: carryContext?.entries.some(fact => fact.id === entry.id &&
          isCarriedToRemoval(fact, args.removalId)) ?? false,
        removalId: args.removalId, submissionId: args.submissionId,
        priorReservationTransferable: canTransferProductionReservation(owner, nowMs) || isReviewedEvidencePredecessor(owner),
      })) throw entryChanged();
    }
    const resumeFrozen = Boolean(current.externalId) || hasPossibleExternalMutation(current);
    const ownsProductionReservation = batches.some(batch => (entryClaim ? memberIds : productionIds).includes(batch.id) &&
      batch.productionEmissionsClaimReservedBySubmissionId === current.id);
    const ownsReservation = ownsFrozenEntryReservation(current.id, ownsProductionReservation, frozen, entries);
    // Taking ownership bumps row versions. A retry still checks live eligibility
    // after commit, but cannot compare against the pre-reservation fingerprint.
    if (entryClaim?.observedMemberEntries && !resumeFrozen && !ownsReservation) {
      // collectObservedMemberEntries builds the matching fingerprints before reservation.
      const liveFingerprints = await loadMemberEntryFingerprints(ctx, memberIds, tx);
      if (!memberEntryFingerprintsMatch(entryClaim.observedMemberEntries, liveFingerprints)) throw entryChanged();
    }
    const expectedIds = resumeFrozen ? countedDeliveryIds : new Set(usedDeliveryIds);
    const checkedRows = deliveryRows.filter(row => expectedIds.has(row.id));
    const ownership = checkedRows.length && !resumeFrozen
      ? await loadDeliveryRemovalOwnership(ctx, [...new Set(checkedRows.map(row => row.facilityId))], tx)
      : undefined;
    const frozenMember = new Set([args.removalId]);
    const available = [];
    const disputed = [];
    for (const row of checkedRows) {
      const reservationId = row.transportReservedBySubmissionId;
      const reservation = reservationId ? ownerById.get(reservationId) : undefined;
      const claim = deliveryClaim(row, reservation, nowMs);
      const owner = ownership
        ? ownership.ownerFor({ ...row, ...claim }, args.removalId)
        : deliveryDisposition(claim, [args.removalId], frozenMember, args.removalId);
      if (owner.ownerId === args.removalId) available.push(row);
      // Even two versions of the same Removal cannot take each other's protected reservation.
      if (countedDeliveryIds.has(row.id) && (owner.reason === "reserved" || owner.ownerId === args.removalId) &&
        claim.hasReservation && reservationId !== args.submissionId && !isReviewedEvidencePredecessor(reservation)) disputed.push(row);
    }
    if (disputed.length) {
      throw new DomainError("conflict", `Another Removal is claiming ${pluralize(disputed.length, "delivery", "deliveries")} ${deliveryCodes(disputed)}. Refresh the Removal review before submitting.`);
    }
    const availableIds = new Set(available.map(row => row.id));
    const changed = deliveryRows.filter(row => countedDeliveryIds.has(row.id) !== availableIds.has(row.id));
    if (checkedRows.length !== expectedIds.size || availableIds.size !== countedDeliveryIds.size || changed.length) {
      const detail = changed.length ? ` Check ${deliveryCodes(changed)}.` : "";
      throw new DomainError("conflict", `${DELIVERY_TRANSPORT_CHANGED}${detail}`);
    }
    const toReserve = available.filter(row => row.transportReservedBySubmissionId !== args.submissionId).map(row => row.id);
    if (toReserve.length) await updateDeliveryTransportClaims(ctx, tx, inArray(deliveries.id, toReserve), {
      transportReservedBySubmissionId: args.submissionId,
    });
    const blocked = batches.filter((batch) => {
      if (!productionIds.includes(batch.id)) return false;
      if (
        batch.productionEmissionsClaimedByRemovalId != null &&
        batch.productionEmissionsClaimedByRemovalId !== args.removalId
      ) {
        return true;
      }
      const ownerId = batch.productionEmissionsClaimReservedBySubmissionId;
      return ownerId != null &&
        ownerId !== args.submissionId &&
        !canTransferProductionReservation(ownerById.get(ownerId), nowMs) &&
        !isReviewedEvidencePredecessor(ownerById.get(ownerId));
    });
    if (blocked.length > 0) {
      throw new SafeError(
        "Another Removal is already sending production inputs for this credit batch. Wait for it to finish or reconcile its interrupted submission.",
      );
    }

    await assertProductionSourceManifestFresh(ctx, tx, productionIds, args.frozenProductionSourceManifest ?? null, args.removalId);

    await assertComponentFileClaimFresh(ctx, tx, batches.filter(batch => productionIds.includes(batch.id)), args.frozenLineFileSet ?? [], args.removalId);

    const reservedEntries = entryIds.length ? await tx.update(emissionEntries).set({
      sendReservedBySubmissionId: args.submissionId, version: nextVersion(emissionEntries.version), updatedAt: sql`now()`,
    }).where(and(eq(emissionEntries.organizationId, ctx.organizationId), inArray(emissionEntries.id, entryIds))).returning() : [];
    for (const entry of reservedEntries) await recordActivityChange(ctx, tx, {
      entityType: "emission_entry", entityId: entry.id, creditBatchId: entry.creditBatchId, action: "updated", source: "form",
    }, entries.find((before) => before.id === entry.id)!, entry, { skipEmpty: true });
    if (!productionIds.length) return !resumeFrozen;
    const reserved = await tx
      .update(creditBatches)
      .set({ version: nextVersion(creditBatches.version),
        productionEmissionsClaimReservedBySubmissionId: args.submissionId,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          inArray(creditBatches.id, productionIds),
          eq(creditBatches.organizationId, ctx.organizationId),
        ),
      )
      .returning();
    if (reserved.length !== productionIds.length) {
      throw new SafeError(
        "Production-input reservation changed while submitting. Reload and retry.",
      );
    }
    for (const batch of reserved) await recordActivityChange(ctx, tx, {
      entityType: toActivityEntityType("credit_batch"), entityId: batch.id, creditBatchId: batch.id,
      action: "updated", source: "form",
    }, batches.find(row => row.id === batch.id)!, batch, { skipEmpty: true });
    return !resumeFrozen;
  });
}

/** Definitive, mutation-free failure releases the reservation with rejection. */
export async function rejectSubmissionAndReleaseProductionClaims(
  ctx: OrgContext,
  args: {
    submissionId: string;
    expectedLockedAt: Date;
    errorMessage: string;
    /** Owning attempt observed no writes, including any uncertainty inherited on resume. */
    mutationFreeAttempt?: true;
  },
): Promise<void> {
  requireOrgScope(ctx);
  await db.transaction(async (tx) => {
    const [submission] = await tx
      .select({
        id: certificationSubmissions.id,
        provider: certificationSubmissions.provider,
        submissionType: certificationSubmissions.submissionType,
        localEntityType: certificationSubmissions.localEntityType,
        localEntityId: certificationSubmissions.localEntityId,
        status: certificationSubmissions.status,
        externalId: certificationSubmissions.externalId,
        lockedAt: certificationSubmissions.lockedAt,
        metadata: certificationSubmissions.metadata,
      })
      .from(certificationSubmissions)
      .where(
        and(
          eq(certificationSubmissions.id, args.submissionId),
          eq(certificationSubmissions.organizationId, ctx.organizationId),
        ),
      )
      .for("update");
    if (!submission) return;

    // Only the exact live attempt may discharge its pre-write crash marker.
    // Confirmed identities and uncertainty inherited from prior attempts stay protected.
    const canClearAttemptMarker = args.mutationFreeAttempt &&
      submission.status === "draft" &&
      submission.lockedAt?.getTime() === args.expectedLockedAt.getTime() &&
      !submission.externalId &&
      getMetadataValue(submission.metadata, SUBMISSION_METADATA_KEYS.externalMutation) ===
        SUBMISSION_EXTERNAL_MUTATIONS.possible;
    if (hasPossibleExternalMutation(submission) && !canClearAttemptMarker) return;

    const exactDraftAttempt =
      submission.status === "draft" &&
      submission.lockedAt?.getTime() === args.expectedLockedAt.getTime();
    const alreadyDefinitive =
      submission.status === "rejected" || submission.status === "superseded";
    if (!exactDraftAttempt && !alreadyDefinitive) return;

    if (exactDraftAttempt) {
      await rejectDraftSubmission(ctx, tx, args.submissionId, {
        errorMessage: args.errorMessage,
        expectedLockedAt: args.expectedLockedAt,
      });
    }
    await releaseSubmissionReservations(ctx, tx, args.submissionId, submission.localEntityId);
  });
}
