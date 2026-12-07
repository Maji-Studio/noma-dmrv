import { draftResendsStoredSnapshot } from "@/lib/certification/removal-source-freeze";
import { readProductionSourceManifest } from "@/lib/certification/production-source-manifest";
import { startSubmissionRegistryAttempt } from "./submission-attempt-start";
import { ATTEMPT_SUMMARY_OPERATION } from "@/lib/certification/submission-attempts";
import { isNoAnswerError } from "@/lib/isometric/error-utils";
import type { SubmissionFailureDetails } from "@/lib/certification/submission-error";
import {
  CHANGED_SINCE_REVIEW_FAILURE_KIND,
  InterruptedRemovalChangedError,
} from "@/lib/certification/interrupted-removal-copy";
import { REMOVAL_SUBMISSION_CLAIM_POLICY } from "@/lib/isometric/utils/submission-claim";
import { readRemovalEntrySnapshot } from "@/lib/certification/removal-snapshot-readers";
import { resolveIsometricClient } from "@/data-access/certifier-credentials";
import type { OrgContext } from "@/lib/auth/server";
import type { CertificationSubmissionRow } from "@/data-access/certification";
import {
  claimSubmissionDraft,
  findPreviousActiveSubmissionId,
  type ClaimBlockedReason,
  type MappingClaimGuard,
} from "@/data-access/certification-submissions";
import { markRemovalSubmissionExternalMutationPossible } from "@/data-access/certifier-removals";
import { reserveProductionEmissionsClaims } from "@/data-access/production-claim-reservations";
import { SafeError } from "@/lib/errors";
import { logger, type Logger } from "@/lib/log";
import {
  createDatapoint,
  createGhgEntry,
  payloadHash,
  reconcileDatapoint,
  reconcileRemoval,
  type IsometricComponentBlueprint,
  type IsometricGhgEntryTemplate,
  type IsometricClient,
} from "@/lib/isometric";
import { DURABILITY_SUBMISSION_UNAVAILABLE_MESSAGE } from "@/lib/certification/removal-submission-conditions";
import { MAPPING_REVISION } from "@/lib/isometric/transformers/datapoint";
import { buildCreateGhgEntryRequest } from "@/lib/isometric/transformers/ghg-entry";
import {
  bindSequestrationDatapointsToTemplate,
} from "@/lib/isometric/transformers/sequestration-binding";
import { loadRemovalSubmissionContext } from "@/lib/certification/certify-context-core";
import {
  DURABILITY_MEASUREMENT_SAMPLES_ENABLED,
  submitDurabilityMeasurementSamples,
  type DurabilityMeasurementSampleSubmission,
} from "@/lib/certification/durability-measurement-samples";
import {
  bindProductionBatchesToMeasurementSamples,
  ensureProductionBatchesForCreditBatches,
} from "./production-batches";
import { assertRegisteredProductionBatchesMatch } from "./production-batch-precheck";
import { readRemovalDurabilityMeasurementSamples } from "@/lib/certification/durability-measurement-sample-snapshot";
import {
  assertProductionClaimGateFresh,
  assertResumedSnapshotRevisionCurrent,
} from "./production-claim-gate";
import { includesProductionInputs } from "@/lib/certification/production-claim-policy";
import { ensureEvidenceLedgersFromContext } from "./ensure-evidence-ledgers";
import { SUBMISSION_CHANGED_WHILE_PREPARING } from "@/lib/certification/interrupted-removal-copy";
import {
  readRemovalBiocharApplicationIntents,
  readRemovalFixedInputs,
  readRemovalSourceBindingPlan,
  readTransportDeliveryIds,
  readRemovalSupersedePreviousId,
  readRemovalTransport,
  type ResolvedFixedInput,
  type RemovalTransportSnapshot,
} from "@/lib/certification/removal-snapshot-readers";
import type { BiocharApplicationIntent } from "@/lib/certification/biochar-application-intents";
import { readRemovalReportingWindow } from "@/lib/certification/removal-reporting-window";
import {
  assertRemovalRegistryConnection,
  requirePreparedRemovalSubmission,
} from "@/lib/certification/removal-submission-prepare";
import {
  finalizeRemovalSubmission,
  pinnedRemovalTemplateId,
  removalReportingWindowNeedsRecovery,
  recoverSubmittedRemoval,
  recordRemovalConfirmedIdentity,
  reconcileRemovalRegistryArtifacts,
} from "./removal-submission-finalization";
import {
  compileRemovalSubmission,
  materializeRemovalSubmissionSnapshot,
} from "@/lib/certification/removal-submission-build";
import { assertClaimedRemovalPayloadFresh, assertRemovalPreflightBlockers } from "./removal-submission-freshness";
import { checkProtocolVersionAtSubmit } from "./protocol-version-preflight";
import {
  performRegistryCreate,
  supplierRefLookup,
} from "@/lib/certification/registry-create";
import {
  recordClaimedRemovalSubmissionFailureBestEffort,
  recordRemovalExternalMutation,
  readRemovalSubmissionExternalMutation,
  safeRemovalSubmissionError,
  type RemovalExternalMutation,
} from "./removal-submission-failure";
import { resolveSourceBindingCandidates } from "@/lib/certification/source-candidates";
import { mirrorCandidateSourcesForSubmission } from "./sources-mirror-core";
import { reviewPayloadHash } from "@/lib/certification/removal-review-hash";
import { collectContextRemovalBlockers, evaluateRemovalBlockers } from "./removal-blockers-gate";
import type { SubmissionProgressReporter } from "@/lib/certification/submission-progress";
import {
  appendSyncEventBestEffort,
  assertProductionConfirmed,
  ISOMETRIC_PROVIDER,
  REMOVAL_ENTITY_TYPE,
  REMOVAL_SUBMISSION_TYPE,
} from "@/lib/certification/shared";

// Domain wording for the claim module's blocked outcomes (the module owns
// only the mapping-guard wording; claim decisions are translated here).
const REMOVAL_CLAIM_BLOCKED_MESSAGES: Record<ClaimBlockedReason, string> = {
  "in-flight": "A submission for this Removal is already in progress.",
  "rejected-with-external":
    "This Removal submission failed after data reached Isometric. Delete or resume the Removal, or review its records in Isometric.",
  // Removal policy is `supersede`; invalid-changed-hash is unreachable but
  // kept so future policy changes are explicit.
  "invalid-changed-hash":
    "This Removal changed while the submission was being prepared. Reload and try again.",
  "state-changed":
    SUBMISSION_CHANGED_WHILE_PREPARING,
};

export interface SubmitRemovalArgs {
  orgCtx: OrgContext;
  removalId: string;
  confirmProduction?: boolean;
  /** Hash of the artifact shown in the operator's compiled review. */
  expectedCompilationHash?: string;
  onProgress?: SubmissionProgressReporter;
}

export interface RemovalSubmissionResult {
  removalId: string;
  externalId: string;
  version: number;
}

interface RemovalSubmitAttempt {
  id: string;
  attemptedAt: Date;
  externalMutation: RemovalExternalMutation;
}

function removalSubmissionFailureKind(error: unknown) {
  return isNoAnswerError(error)
    ? "no_answer" as const
    : error instanceof InterruptedRemovalChangedError
      ? CHANGED_SINCE_REVIEW_FAILURE_KIND
      : null;
}

// The submission unit: one Isometric Removal == one certifierRemovals row.
// Loads the removal's full context (every member credit batch's deduped run
// union + applied-biochar attribution), aggregates ALL runs together with
// linear mass allocation, builds the datapoints/removal payload, claims a
// ledger row keyed on the removal, and POSTs. A completed removal
// short-circuits via `decideSubmissionClaim → return-existing`; a failed or
// locked one resumes. Throws on any aggregation/transport/template gap.
export async function submitRemoval(
  args: SubmitRemovalArgs,
): Promise<RemovalSubmissionResult> {
  const attempt: RemovalSubmitAttempt = {
    id: crypto.randomUUID(),
    attemptedAt: new Date(),
    externalMutation: "none",
  };
  let outcome: "succeeded" | "refused" | "failed" = "failed";
  let attemptError: unknown = null;
  let failureKind: ReturnType<typeof removalSubmissionFailureKind> = null;

  try {
    const result = await submitRemovalCore(args, attempt);
    outcome = "succeeded";
    return result;
  } catch (error) {
    attemptError = error;
    failureKind = removalSubmissionFailureKind(error);
    outcome =
      attempt.externalMutation === "none" && error instanceof SafeError
        ? "refused"
        : "failed";
    const failure: SubmissionFailureDetails = {
      // Unexpected and validation errors stay uncorrelated on purpose so the dialog keeps the plain error.
      ...(error instanceof SafeError ? { attemptId: attempt.id } : {}),
      // no_answer is stored but not streamed because the dialog reads it from the attempt.
      failureKind: failureKind === "no_answer" ? null : failureKind,
    };
    // Preserve the thrown value for safe copy and server-side handling.
    if (typeof error === "object" && error !== null) {
      try {
        for (const [key, value] of Object.entries(failure)) {
          if (value === undefined) continue;
          Object.defineProperty(error, key, {
            value,
            enumerable: false,
            configurable: true,
            writable: true,
          });
        }
      } catch {
        // Failure details must not replace the original error.
      }
    }
    throw error;
  } finally {
    const safeError = safeRemovalSubmissionError(attemptError);
    // Best-effort: a failed audit insert must not mask the submission's own
    // error or turn a successful return into a throw.
    await appendSyncEventBestEffort(args.orgCtx, {
      provider: ISOMETRIC_PROVIDER,
      entityType: REMOVAL_ENTITY_TYPE,
      entityId: args.removalId,
      operation: ATTEMPT_SUMMARY_OPERATION,
      status: outcome === "succeeded" ? "succeeded" : "failed",
      responsePayload: {
        attempt_id: attempt.id,
        outcome,
        error_class: safeError.errorClass,
        error_message: safeError.errorMessage,
        // Read back by the Removal sheet to say "Isometric did not answer".
        failure_kind: failureKind,
        ghg_entry_external_mutation: attempt.externalMutation,
      },
      errorMessage: safeError.errorMessage,
      attemptedAt: attempt.attemptedAt,
    });
  }
}

async function submitRemovalCore(
  args: SubmitRemovalArgs,
  attempt: RemovalSubmitAttempt,
): Promise<RemovalSubmissionResult> {
  const {
    orgCtx,
    removalId,
    confirmProduction,
    expectedCompilationHash,
    onProgress,
  } = args;

  // Per-attempt correlation id so the start breadcrumb, boundary logs, and any
  // best-effort warnings for one submit can be tied together in an aggregator.
  const log = logger.child({
    op: "removal:submit",
    removalId,
    submissionAttemptId: attempt.id,
  });
  log.info("removal submit started");
  onProgress?.({ step: "removal.checking_data", state: "active" });

  const ctx = await loadRemovalSubmissionContext(orgCtx, removalId, { refreshEnrichment: true });
  assertRemovalRegistryConnection(ctx);
  if (
    ctx.latestSubmission?.status === "submitted" &&
    ctx.latestSubmission.externalId &&
    removalReportingWindowNeedsRecovery(ctx.latestSubmission, {
      startedOn: ctx.reportingWindowStartedOn,
      completedOn: ctx.reportingWindowCompletedOn,
    })
  ) {
    assertProductionConfirmed(confirmProduction);
    const templateId = pinnedRemovalTemplateId(ctx.memberBatches);
    attempt.externalMutation = "confirmed";
    const client = await resolveIsometricClient(orgCtx);
    onProgress?.({ step: "removal.checking_data", state: "complete" });
    onProgress?.({ step: "removal.creating", state: "reused" });
    await recoverSubmittedRemoval({
      client,
      orgCtx,
      facilityId: ctx.facilityId,
      removalId,
      row: ctx.latestSubmission,
      externalRemovalId: ctx.latestSubmission.externalId,
      externalProjectId: ctx.mapping.externalProjectId,
      templateId,
      reportingWindow: readRemovalReportingWindow(ctx.latestSubmission),
      biocharApplicationIntents: readRemovalBiocharApplicationIntents(
        ctx.latestSubmission,
      ),
      onExternalMutation: (state) =>
        recordRemovalExternalMutation(attempt, state),
      log,
    });
    onProgress?.({ step: "removal.complete", state: "complete" });
    return { removalId, externalId: ctx.latestSubmission.externalId, version: ctx.latestSubmission.version };
  }
  // Preserve the user-input confirmation boundary between the context prefix
  // and the member/tier/build checks. Both passes use the same pure collector.
  const contextBlockers = collectContextRemovalBlockers(ctx, { beforeConfirmation: true });
  assertRemovalPreflightBlockers(ctx.latestSubmission, contextBlockers);
  assertProductionConfirmed(confirmProduction);
  const blockers = await evaluateRemovalBlockers({ orgCtx, removalId, ctx });
  assertRemovalPreflightBlockers(ctx.latestSubmission, blockers);
  const prepared = requirePreparedRemovalSubmission(ctx);
  const { removalTemplate, blueprintsByKey, externalProjectId, hasDurabilityComponents } = prepared;
  // The gate refuses an unresolved tier; this narrows the mapping claim guard.
  const facilityTier = ctx.batchesWithSamples[0]!.durabilityOption;

  const productionClaimBatchIds = ctx.memberBatchClaims
    .filter((batch) =>
      includesProductionInputs(batch.claimedByRemovalId, removalId),
    )
    .map((batch) => batch.creditBatchId);

  const mappingGuard: MappingClaimGuard = {
    facilityId: ctx.facilityId,
    provider: ISOMETRIC_PROVIDER,
    expectedExternalProjectId: externalProjectId,
    expectedRemovalTemplatePin: {
      creditBatchIds: ctx.memberBatches.map((batch) => batch.id),
      templateId: removalTemplate.id,
    },
    expectedDurabilityOption: facilityTier,
  };

  onProgress?.({ step: "removal.checking_data", state: "complete" });
  onProgress?.({ step: "removal.preparing_evidence", state: "active" });

  // The advisory protocol check appends a local sync event on mismatch/missing.
  // Keep it after the complete side-effect-free build so invalid source data
  // leaves no audit mutation, but before client construction and every registry
  // or submission-ledger mutation.
  await checkProtocolVersionAtSubmit({
    orgCtx,
    removalId,
    mapping: ctx.mapping,
    log,
  });
  const client = await resolveIsometricClient(orgCtx);

  // A resumed draft whose GHG Entry already exists finishes reconciliation despite batch drift.
  // A new version (first submit or a superseding resubmit) still stops before any Source work.
  const resumesExistingEntry =
    ctx.latestSubmission?.status === "draft" && Boolean(ctx.latestSubmission.externalId);
  if (!resumesExistingEntry) {
    await assertRegisteredProductionBatchesMatch({
      orgCtx,
      removalId,
      attemptId: attempt.id,
      creditBatchIds: ctx.memberBatches.map((batch) => batch.id),
      log,
    });
  }

  // Everything below may create or update Isometric Sources before the
  // submission ledger draft exists. Persist that the registry boundary is
  // about to open while sharing discard's row/artifact lock protocol. The
  // marker stays set even when mirroring fails because the remote outcome may
  // be ambiguous and a missing local mapping cannot prove no Source exists.
  await markRemovalSubmissionExternalMutationPossible(
    orgCtx,
    ctx.facilityId,
    removalId,
  );

  // Materialize the deterministic transport and durability evidence PDFs
  // before candidate discovery. The generated documents attach to member
  // credit batches, then enter the same candidate, mirror-lock, snapshot, and
  // per-input attribution path as operator-provided evidence.
  await ensureEvidenceLedgersFromContext(orgCtx, removalId, ctx, log);

  const reviewedCompilation = await compileRemovalSubmission({
    orgCtx,
    removalId,
    ctx,
    prepared,
    log,
    allowPendingSources: true,
  });
  if (!reviewedCompilation.transportPlan) {
    throw new SafeError(
      `Removal submission blocked:\n${reviewedCompilation.blockers.join("\n")}`,
    );
  }
  const reviewedBuild = reviewedCompilation.transportPlan;
  assertReviewedCompilationHash(expectedCompilationHash, reviewedBuild);

  await mirrorCandidateSourcesForSubmission(orgCtx, {
    removalId,
    candidateSourceDocuments: reviewedBuild.candidateSourceDocuments,
  });

  // Compile again from persisted mappings. Only this strict artifact can be
  // claimed and sent; a failed/partial automatic mirror therefore leaves no
  // submission snapshot or registry GHG Entry behind.
  const initialCompilation = await compileRemovalSubmission({
    orgCtx,
    removalId,
    ctx,
    prepared,
    log,
  });
  if (!initialCompilation.transportPlan) {
    throw new SafeError(
      `Removal submission blocked:\n${initialCompilation.blockers.join("\n")}`,
    );
  }
  const initialBuild = initialCompilation.transportPlan;
  // Re-assert AFTER copying evidence. The reviewed fingerprint is Source-ID
  // independent, so this compares like with like: it passes when the only change
  // was IDs materializing, and fails when the evidence set itself moved — e.g.
  // another operator removed or reclassified a supporting file mid-submission.
  // Without this, that changed artifact could be claimed and sent unreviewed.
  assertReviewedCompilationHash(expectedCompilationHash, initialBuild);
  const {
    reportingWindow,
    candidateDocumentIds,
    candidateSourceDocuments,
    sourceIds,
    fixed,
  } = initialBuild;

  // Claim a ledger draft through the submission-ledger module. The module
  // holds the mapping lock plus the per-document mirror locks while it
  // re-resolves source IDs and re-decides the claim — the interlock with
  // mirrorDocumentToSource (which acquires the same
  // per-(provider, documentId) advisory locks). Without it, a concurrent
  // unlink could delete a mapping between the unlocked source-id read above
  // and the snapshot insert, orphaning the audit-trail reference.
  const claimed = await claimSubmissionDraft(orgCtx, {
    key: {
      provider: ISOMETRIC_PROVIDER,
      submissionType: REMOVAL_SUBMISSION_TYPE,
      localEntityType: REMOVAL_ENTITY_TYPE,
      localEntityId: removalId,
    },
    guard: mappingGuard,
    policy: REMOVAL_SUBMISSION_CLAIM_POLICY,
    requireResume: draftResendsStoredSnapshot(ctx.latestSubmission),
    tentativeInputs: initialBuild,
    hashOf: (inputs) => payloadHash(inputs.semanticPayload),
    mirrorDocumentIds: candidateDocumentIds,
    resolve: async (tx, tentative) => {
      // Re-resolve inside the lock. mirror and unlink are now serialized
      // against us, so this result is the authoritative source set. Common
      // case: it matches the tentative set and everything built above
      // remains valid; the rare path rebuilds the template inputs once.
      const lockedSourceBindingCandidates = await resolveSourceBindingCandidates(
        orgCtx,
        { candidates: candidateSourceDocuments },
        tx,
      );
      const lockedSourceIds = Array.from(
        new Set(
          lockedSourceBindingCandidates.map((candidate) => candidate.sourceId),
        ),
      ).sort();
      const sourceIdsChanged =
        lockedSourceIds.length !== sourceIds.length ||
        lockedSourceIds.some((id, i) => id !== sourceIds[i]);
      if (!sourceIdsChanged) return tentative;

      const finalCompilation = await compileRemovalSubmission({
        orgCtx,
        removalId,
        ctx,
        prepared,
        candidateDocumentIds,
        candidateSourceDocuments,
        sourceBindingCandidates: lockedSourceBindingCandidates,
      });
      if (!finalCompilation.transportPlan) {
        throw new SafeError(
          `Removal submission blocked:\n${finalCompilation.blockers.join("\n")}`,
        );
      }
      assertReviewedCompilationHash(
        expectedCompilationHash,
        finalCompilation.transportPlan,
      );
      return finalCompilation.transportPlan;
    },
    buildSnapshot: ({ inputs, nextVersion, supersedePreviousId }) =>
      materializeRemovalSubmissionSnapshot({
        compiled: inputs,
        template: removalTemplate,
        externalProjectId,
        removalId,
        nextVersion,
        supersedePreviousId,
      }),
  });

  switch (claimed.kind) {
    case "blocked":
      throw new SafeError(REMOVAL_CLAIM_BLOCKED_MESSAGES[claimed.reason]);
    case "existing":
      if (
        !ctx.latestSubmission ||
        ctx.latestSubmission.externalId !== claimed.externalId ||
        ctx.latestSubmission.version !== claimed.version
      ) {
        throw new SafeError(
          "The existing Removal submission changed while verifying evidence. Reload and retry.",
        );
      }
      onProgress?.({ step: "removal.preparing_evidence", state: "complete" });
      onProgress?.({
        step: "removal.sending_inputs",
        state: initialBuild.datapointBodyByKey.size > 0 ? "reused" : "skipped",
      });
      onProgress?.({
        step: "removal.sending_durability",
        state: initialBuild.durabilityMeasurementSampleArgs
          ? "reused"
          : "skipped",
      });
      onProgress?.({ step: "removal.creating", state: "reused" });
      onProgress?.({ step: "removal.verifying_evidence", state: "active" });
      await reconcileRemovalRegistryArtifacts({
        client,
        orgCtx,
        removalId,
        row: ctx.latestSubmission,
        externalRemovalId: claimed.externalId,
        reportingWindow: null,
        biocharApplicationIntents: readRemovalBiocharApplicationIntents(
          ctx.latestSubmission,
        ),
        log,
      });
      onProgress?.({
        step: "removal.verifying_evidence",
        state: "complete",
      });
      onProgress?.({ step: "removal.complete", state: "complete" });
      return {
        removalId,
        externalId: claimed.externalId,
        version: claimed.version,
      };
    case "claimed": {
      const expectedLockedAt = claimed.row.lockedAt;
      if (!expectedLockedAt) {
        throw new SafeError(
          "The Removal submission lock changed while preparing the registry request. Reload and retry.",
        );
      }
      if (claimed.resumed) {
        attempt.externalMutation = claimed.row.externalId
          ? "confirmed"
          : readRemovalSubmissionExternalMutation(claimed.row.metadata);
      }
      try {
        if (claimed.resumed) {
          await assertResumedSnapshotRevisionCurrent(
            orgCtx,
            claimed.row,
            attempt.externalMutation !== "none",
          );
        }
        await assertProductionClaimGateFresh(
          orgCtx,
          removalId,
          ctx.memberBatchClaims,
          claimed.row.id,
        );
        const freshnessCheck = {
          orgCtx,
          removalId,
          row: claimed.row,
          preserveForReconciliation: attempt.externalMutation !== "none",
        };
        // Capture member rows for the lock-time check, then recheck live eligibility on every mutation-free attempt.
        const observedMemberEntries = await assertClaimedRemovalPayloadFresh(freshnessCheck);
        const liveEntrySelection = await reserveProductionEmissionsClaims(orgCtx, {
          removalId,
          submissionId: claimed.row.id,
          creditBatchIds: productionClaimBatchIds,
          usedDeliveryIds: ctx.lineages.map(lineage => lineage.delivery.id),
          countedDeliveryIds: readTransportDeliveryIds(claimed.row.payloadSnapshot),
          frozenProductionSourceManifest: readProductionSourceManifest(claimed.row.payloadSnapshot),
          // The saved plan contains exactly the lineFileEvidence used by this payload,
          // including on resume. Several documents can share the same anchor revision.
          frozenLineFileSet: [...new Map(readRemovalSourceBindingPlan(claimed.row)
            .filter(file => file.nomaRole === "emission_line_file" && file.lineFile && productionClaimBatchIds.includes(file.lineFile.creditBatchId))
            .map(file => [file.lineage.entityId, { anchorId: file.lineage.entityId, version: file.lineFile!.anchorVersion }])).values()],
          entryClaim: {
            memberBatchIds: ctx.memberBatches.map((batch) => batch.id),
            frozenEntrySet: readRemovalEntrySnapshot(claimed.row).frozenEntrySet,
            observedMemberEntries,
          },
        });
        await assertClaimedRemovalPayloadFresh({ ...freshnessCheck, liveEntrySelection });
        if (claimed.reason === "rejected-hash-changed") {
          log.warn(
            { submissionId: claimed.row.id },
            "removal retry will create a new version after rejected row with changed hash",
          );
        }
        onProgress?.({ step: "removal.preparing_evidence", state: "complete" });
        const transport = readRemovalTransport(claimed.row);
        const sourceBindingPlan = readRemovalSourceBindingPlan(claimed.row);
        const effectiveFixed = claimed.resumed
          ? readRemovalFixedInputs(claimed.row)
          : fixed;
        const durabilityMeasurementSubmissions = hasDurabilityComponents
          ? readRemovalDurabilityMeasurementSamples(claimed.row)
          : null;
        const biocharApplicationIntents =
          readRemovalBiocharApplicationIntents(claimed.row);
        return await runRemovalSubmission({
          client,
          orgCtx,
          removalId,
          row: claimed.row,
          transport,
          fixed: effectiveFixed,
          template: removalTemplate,
          blueprintsByKey,
          reportingWindow: {
            startedOn: reportingWindow.startedOn,
            completedOn: reportingWindow.completedOn,
          },
          externalProjectId,
          durabilityMeasurementSubmissions,
          biocharApplicationIntents,
          sourceBindingPlan,
          claimBatchIds: productionClaimBatchIds,
          supersedePreviousId: claimed.resumed
            ? readRemovalSupersedePreviousId(claimed.row) ??
              (claimed.row.version > 1
                ? await findPreviousActiveSubmissionId(orgCtx, claimed.row)
                : null)
            : claimed.supersedePreviousId,
          resumed: claimed.resumed,
          expectedLockedAt,
          attempt,
          log,
          onProgress,
        });
      } catch (error) {
        await recordClaimedRemovalSubmissionFailureBestEffort({
          orgCtx,
          submissionId: claimed.row.id,
          expectedLockedAt,
          externalMutation: attempt.externalMutation,
          error,
          log,
        });
        throw error;
      }
    }
  }
}

/**
 * Re-assert the fingerprint the operator reviewed. Uses `reviewPayloadHash`, not
 * the full payload hash, so that registry Source IDs materializing during this
 * submission do not invalidate the operator's own artifact — see
 * `removal-review-hash.ts`. A genuine evidence change (a file added, removed, or
 * rebound) still moves this hash through `candidateSources`.
 */
function assertReviewedCompilationHash(
  expectedHash: string | undefined,
  compiled: { semanticPayload: Record<string, unknown> },
): void {
  if (!expectedHash) return;
  if (reviewPayloadHash(compiled.semanticPayload) === expectedHash) return;
  throw new SafeError(
    "This Removal's data changed after you reviewed it. Reload the Removal and check the updated summary before submitting.",
  );
}

interface RunRemovalSubmissionArgs {
  client: IsometricClient;
  orgCtx: OrgContext;
  removalId: string;
  row: CertificationSubmissionRow;
  transport: RemovalTransportSnapshot;
  fixed: ResolvedFixedInput[];
  template: IsometricGhgEntryTemplate;
  blueprintsByKey: Map<string, IsometricComponentBlueprint>;
  // Facility calendar dates: production start → latest application (issue #1282).
  reportingWindow: Parameters<
    typeof buildCreateGhgEntryRequest
  >[0]["reportingWindow"];
  externalProjectId: string;
  // Versioned snapshot bodies for the durability measurement-samples step — null
  // unless the template declares a sequestration component (Phase 3).
  durabilityMeasurementSubmissions:
    | DurabilityMeasurementSampleSubmission[]
    | null;
  biocharApplicationIntents: BiocharApplicationIntent[];
  sourceBindingPlan: ReturnType<typeof readRemovalSourceBindingPlan>;
  // Member credit batches whose §8.6.2 production-bucket claim this submission
  // stamps on success (issue #349, ADR 0020).
  claimBatchIds: string[];
  supersedePreviousId: string | null;
  resumed: boolean;
  expectedLockedAt: Date;
  attempt: RemovalSubmitAttempt;
  /** Attempt-scoped logger (carries submissionAttemptId) from submitRemoval. */
  log: Logger;
  onProgress?: SubmissionProgressReporter;
}

async function runRemovalSubmission({
  client,
  orgCtx,
  removalId,
  row,
  transport,
  fixed,
  template,
  blueprintsByKey,
  reportingWindow,
  externalProjectId,
  durabilityMeasurementSubmissions,
  biocharApplicationIntents,
  sourceBindingPlan,
  claimBatchIds,
  supersedePreviousId,
  resumed,
  expectedLockedAt,
  attempt,
  log,
  onProgress,
}: RunRemovalSubmissionArgs): Promise<RemovalSubmissionResult> {
  // On resume the datapoint bodies and fixed bindings are snapshot truth, so
  // the removal body's reporting window must also come from the snapshot — not
  // the live window, whose lineage/run set may have shifted while the draft
  // was locked. Resume preserves the saved dates. On create, the snapshot was
  // just built from this same window, so the override is a no-op.
  const effectiveWindow = resumed
    ? readRemovalReportingWindow(row)
    : reportingWindow;

  let datapointIdsByRtcInput = new Map<string, string[]>();
  for (const f of fixed) {
    datapointIdsByRtcInput.set(
      `${f.removalTemplateComponentId}::${f.inputKey}`,
      [f.preboundDatapointId],
    );
  }

  // Register and check production batches before sending any Datapoints.
  if (durabilityMeasurementSubmissions && !DURABILITY_MEASUREMENT_SAMPLES_ENABLED) {
    throw new SafeError(DURABILITY_SUBMISSION_UNAVAILABLE_MESSAGE);
  }
  await startSubmissionRegistryAttempt(orgCtx, row);
  const boundSubmissions = durabilityMeasurementSubmissions
    ? await bindProductionBatchesToMeasurementSamples({
        orgCtx,
        removalId,
        submissionRow: row,
        attemptId: attempt.id,
        driftPolicy: row.externalId ? "audit" : "reject",
        expectedLockedAt,
        deferRejectionToAttempt: true,
        onExternalMutation: (state) => recordRemovalExternalMutation(attempt, state),
        submissions: durabilityMeasurementSubmissions,
        log,
      })
    : null;

  const measurementBatchIds = new Set(
    durabilityMeasurementSubmissions?.map((submission) => submission.creditBatchId),
  );
  await ensureProductionBatchesForCreditBatches({
    orgCtx,
    removalId,
    submissionRow: row,
    attemptId: attempt.id,
    driftPolicy: row.externalId ? "audit" : "reject",
    expectedLockedAt,
    deferRejectionToAttempt: true,
    onExternalMutation: (state) => recordRemovalExternalMutation(attempt, state),
    creditBatchIds: biocharApplicationIntents
      .map((intent) => intent.creditBatchId)
      .filter((id) => !measurementBatchIds.has(id)),
    log,
  });

  const datapointTotal = transport.datapointBodies.length;
  if (datapointTotal === 0) {
    onProgress?.({ step: "removal.sending_inputs", state: "skipped" });
  } else {
    onProgress?.({
      step: "removal.sending_inputs",
      state: "active",
      completed: 0,
      total: datapointTotal,
    });
  }
  let datapointCompleted = 0;
  for (const dp of transport.datapointBodies) {
    const supplierRefId = dp.body.supplier_reference_id;
    const { externalId } = await performRegistryCreate({
      orgCtx,
      entityType: REMOVAL_ENTITY_TYPE,
      entityId: removalId,
      submissionRowId: row.id,
      expectedLockedAt,
      deferRejectionToAttempt: true,
      operation: `datapoint:create:${dp.inputKey}`,
      requestPayload: dp.body,
      supplierRefId,
      resumed,
      create: () => createDatapoint(client, dp.body).then((d) => d.id),
      reconcile: () => reconcileDatapoint(client, { supplierRefId }).then(supplierRefLookup),
      failureMessagePrefix: `Datapoint POST failed for "${dp.inputKey}"`,
      onExternalMutation: (state) =>
        recordRemovalExternalMutation(attempt, state),
      log,
    });
    const rtcInputKey = `${dp.rtcId}::${dp.inputKey}`;
    datapointIdsByRtcInput.set(rtcInputKey, [
      ...(datapointIdsByRtcInput.get(rtcInputKey) ?? []),
      externalId,
    ]);
    datapointCompleted += 1;
    onProgress?.({
      step: "removal.sending_inputs",
      state:
        datapointCompleted === datapointTotal ? "complete" : "active",
      completed: datapointCompleted,
      total: datapointTotal,
    });
  }

  // Phase 3: POST the sampled 1000-year durability measurement sample after
  // the datapoint loop, before the removal body.
  // Measurement-property inputs (carbon lists and s_fraction) bind response
  // datapoints; the direct product_mass input was already posted through the
  // idempotent loop above. The gate is already open whenever submissions are
  // present; the explicit guard is defence-in-depth for future callers.
  if (boundSubmissions) {
    const durabilityTotal = boundSubmissions.length;
    onProgress?.({
      step: "removal.sending_durability",
      state: durabilityTotal === 0 ? "skipped" : "active",
      completed: 0,
      total: durabilityTotal,
    });
    const {
      submitted,
      datapointIdsByMeasurementProperty,
    } = await submitDurabilityMeasurementSamples({
      orgCtx,
      removalId,
      submissionRow: row,
      resumed,
      expectedLockedAt,
      deferRejectionToAttempt: true,
      onExternalMutation: (state) =>
        recordRemovalExternalMutation(attempt, state),
      submissions: boundSubmissions,
      sourceBindingPlan,
      log,
      onProgress: (completed, total) => {
        onProgress?.({
          step: "removal.sending_durability",
          state: "active",
          completed,
          total,
        });
      },
    });
    datapointIdsByRtcInput = bindSequestrationDatapointsToTemplate({
      template,
      datapointIdsByMeasurementProperty,
      datapointIdsByRtcInput,
    });
    log.info({ submitted }, "durability measurement samples submitted");
    if (durabilityTotal > 0) {
      onProgress?.({
        step: "removal.sending_durability",
        state: "complete",
        completed: durabilityTotal,
        total: durabilityTotal,
      });
    }
  } else {
    onProgress?.({ step: "removal.sending_durability", state: "skipped" });
  }

  onProgress?.({ step: "removal.creating", state: "active" });
  const removalBody = buildCreateGhgEntryRequest({
    template,
    blueprintsByKey,
    datapointIdsByRtcInput,
    reportingWindow: effectiveWindow,
    projectId: externalProjectId,
    supplierRefId: transport.removalSupplierRef,
    omittedTemplateComponentIds: transport.omittedTemplateComponentIds,
  });
  const externalRemovalId =
    row.externalId ??
    (
      await performRegistryCreate({
        orgCtx,
        entityType: REMOVAL_ENTITY_TYPE,
        entityId: removalId,
        submissionRowId: row.id,
        expectedLockedAt,
        deferRejectionToAttempt: true,
        operation: "removal:create",
        requestPayload: removalBody,
        supplierRefId: transport.removalSupplierRef,
        resumed,
        create: () => createGhgEntry(client, removalBody).then((r) => r.id),
        reconcile: () =>
          reconcileRemoval(client, {
            supplierRefId: transport.removalSupplierRef,
          }).then(supplierRefLookup),
        failureMessagePrefix: "Removal POST failed",
        onExternalMutation: (state) =>
          recordRemovalExternalMutation(attempt, state),
        onConfirmed: (externalId) =>
          recordRemovalConfirmedIdentity({
            orgCtx,
            rowId: row.id,
            externalId,
            expectedLockedAt,
          }),
        log,
      })
    ).externalId;
  onProgress?.({ step: "removal.creating", state: "complete" });
  onProgress?.({ step: "removal.verifying_evidence", state: "active" });
  await reconcileRemovalRegistryArtifacts({
    client,
    orgCtx,
    removalId,
    row,
    externalRemovalId,
    reportingWindow: effectiveWindow,
    biocharApplicationIntents,
    expectedLockedAt,
    onExternalMutation: (state) =>
      recordRemovalExternalMutation(attempt, state),
    log,
  });

  if (resumed) {
    await appendSyncEventBestEffort(
      orgCtx,
      {
        provider: ISOMETRIC_PROVIDER,
        entityType: REMOVAL_ENTITY_TYPE,
        entityId: removalId,
        operation: "removal:create:resumed",
        status: "succeeded",
        responsePayload: {
          id: externalRemovalId,
          mapping_revision: MAPPING_REVISION,
        },
      },
      { submissionId: row.id },
    );
  }

  // Finalize only after every dependent Biochar Application (and its Storage
  // Location) has reconciled and the local reporting window exists. Any
  // earlier failure keeps this row as an interrupted draft so the next submit
  // can safely reuse the already-created registry identities.
  await finalizeRemovalSubmission({
    orgCtx,
    row,
    externalId: externalRemovalId,
    expectedLockedAt,
    supersedePreviousId,
    removalId,
    claimBatchIds,
  });
  onProgress?.({
    step: "removal.verifying_evidence",
    state: "complete",
  });
  onProgress?.({ step: "removal.complete", state: "complete" });

  return { removalId, externalId: externalRemovalId, version: row.version };
}
