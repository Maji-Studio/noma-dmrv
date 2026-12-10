"use server";

import { isRegistryMissingSubmission } from "@/lib/certification/registry-missing-submission";

import type { loadFacilityEmissionEntryCarry } from "@/data-access/emission-entry-carry";


import { correctionForRemoval, type RemovalCorrection } from "@/lib/certification/removal-entry-correction";
import { getRemovalCodes } from "@/data-access/removal-codes";
import { z } from "zod";
import { getRecordLocksForTargets } from "@/data-access/record-certification-lock";
import type { RecordLock } from "@/lib/record-lock";
import { env } from "@/config/env";
import { listCreditBatchCertificationLinks } from "@/data-access/credit-batch-certification-links";
import { batchStatementStatus } from "@/lib/certification/credit-batch-statements";
import { requireOrgFacility } from "@/data-access/utils";
import {
  listRecentSyncEvents,
  listRemovalAttemptEvents,
  type CertifierSyncEventRow,
} from "@/data-access/certification";
import { getLatestSubmissionsForEntities } from "@/data-access/certification";
import {
  getCertifierRemovalById,
  listRemovalsForFacility,
  listUngroupedCreditBatches,
} from "@/data-access/certifier-removals";
import {
  deriveBatchHealth,
  type BatchHealthState,
} from "@/lib/certification/batch-health";
import { toBatchHealthFacts } from "@/lib/certification/batch-health-facts";
import {
  deriveRemovalReadiness,
  type RemovalReadiness,
} from "@/lib/certification/readiness";
import { toRemovalReadinessFacts } from "@/lib/certification/readiness-facts";
import {
  deriveSubmissionStatus,
  isRemovalSubmissionInterruptedFromSubmission,
} from "@/lib/certification/from-submission";
import {
  deriveRemovalEvidenceHealth,
  type RemovalEvidenceHealth,
} from "@/lib/certification/removal-evidence-health";
import { SafeError } from "@/lib/errors";
import {
  type DerivedStatus,
  type LocalSubmissionStatus,
} from "@/lib/certification/status";
import {
  GHG_STATEMENT_ENTITY_TYPE,
  GHG_STATEMENT_SUBMISSION_TYPE,
  ISOMETRIC_PROVIDER,
  REMOVAL_ENTITY_TYPE,
  REMOVAL_SUBMISSION_TYPE,
} from "@/lib/isometric/utils/constants";
import { isLockedInFlight } from "@/lib/isometric/utils/lock";
import type { ActionResult } from "@/types/actions";
import { withAction } from "../with-action";
import {
  buildCreditBatchContexts,
  buildRemovalContext,
  loadFacilityCertifierFacts,
  resolveScopeForRemoval,
} from "@/lib/certification/certify-context-core";

import { heldMissingRuns } from "@/lib/credit-batches/open-items";
import { loadCreditBatchTodos } from "./credit-batch-todos-core";
import { loadCreditBatchesMissingProductionRuns } from "@/data-access/credit-batch-missing-production-runs";

import { logger } from "@/lib/log";
import { deriveSubmissionAttempts, type SubmissionAttempt } from "@/lib/certification/submission-attempts";
import { refreshRemovalEvidenceLinks, type RemovalEvidenceLinks } from "./biochar-application-source-readback";

const evidenceLinksLog = logger.child({ mod: "application-source-readback" });

// Per-removal readiness rebuilds the submission context (DB-only — the facility
// half is resolved once up front). Bound how many run at once so a facility with
// many removals can't fan out an unbounded burst of query chains at the pool.
const READINESS_CONCURRENCY = 8;

// Upper bound on how many batch health verdicts one overview request computes —
// the Credit Batches list pages at most 36 cards, so 50 leaves headroom while
// capping the cost of a single fan-out.
const MAX_HEALTH_SUMMARIES = 50;
const RECENT_SYNC_EVENTS_LIMIT = 10;

/**
 * One credit batch's overview status: lightweight data readiness plus the
 * downstream Removal and GHG Statement lifecycles needed by the card rail.
 */
export interface CreditBatchHealthSummary {
  certifiedAt: Date | null;
  state: BatchHealthState | null;
  /** Count of unmet (blocking) checks; 0 when ready. */
  issueCount: number;
  /** Template components without a saved decision, from the Components decided check (`batchLinesToDecide`); 0 when none. */
  linesToDecide: number;
  /** Non-blocking Check items, using the batch page's open-items builder. */
  checkCount: number;
  /** The latest Removal containing this batch, or null before its first one. */
  removalId: string | null;
  removalCode: string | null;
  productionEmissionsClaimedByRemovalCode: string | null;
  /** The Removal's own registry-submission status. */
  removalStatus: DerivedStatus | null;
  /** Any Removal holding this batch is interrupted, not only the newest (`findInterruptedRemoval`). */
  removalInterrupted: boolean;
  /** Any holder has a submitted version, even when its newest attempt is a draft. */
  hasSubmittedRemoval: boolean;
  recordLock?: RecordLock;
  /** The statement deciding the batch's aggregate verifier status. */
  ghgStatementId: string | null;
  /** Aggregate across all holders: failed, issued, verified, else newest linked holder. */
  ghgStatementStatus: DerivedStatus | null;
}

export interface RemovalMissingProductionRuns {
  creditBatchId: string;
  creditBatchCode: string;
  runs: { id: string; code: string; canAdd: boolean; sameDayEntryDate?: string }[];
}

// One removal's place in the Removals hub: its identity, member batches, latest
// submission identity, and the readiness verdict (the same one the table hint
// and wizard submit step render).
export interface RemovalPreflightSummary {
  registryMissing?: boolean;
  correction?: RemovalCorrection;
  removalId: string;
  code: string;
  startedOn: string | null;
  completedOn: string | null;
  memberBatchCodes: string[];
  /**
   * Member credit batches missing completed runs that fit them, so their
   * emissions are not counted. Only batches no sent Removal holds appear.
   */
  missingProductionRuns: RemovalMissingProductionRuns[];
  externalId: string | null;
  version: number | null;
  local: LocalSubmissionStatus | null;
  lockInFlight: boolean;
  submissionInterrupted: boolean;
  /** Any ledger version finalized; the delete gate refuses when true. */
  hasFinalizedSubmission: boolean;
  /** A submit attempt opened the registry boundary before any ledger row. */
  registryBoundaryOpened: boolean;
  /** A fresh Removal deletion lease hides Delete for every viewer. */
  deletionInProgress: boolean;
  readiness: RemovalReadiness;
  /** Post-submit verification of Sources on their intended registry targets. */
  evidenceHealth: RemovalEvidenceHealth | null;
  /** Application Source readback counts and latest attempted check time. */
  evidenceLinks: RemovalEvidenceLinks;
  // Non-blocking advisories (ADR 0015) — e.g. recorded startup/plant diesel the
  // active template cannot carry. Shown alongside readiness; never gates submit.
  submissionWarnings: string[];
  /** Removal-scoped submit/upload attempts, newest first. */
  recentSyncEvents: CertifierSyncEventRow[];
  /** One entry per submit attempt, newest first. */
  submissionAttempts: SubmissionAttempt[];
}

export interface CertificationOverviewData {
  removals: RemovalPreflightSummary[];
  /** Every credit batch not yet grouped into a removal (healthy or not). */
  ungroupedBatchCount: number;
  /**
   * Ungrouped batches whose own data is complete enough to start a removal —
   * the subset of `ungroupedBatchCount` that the New-Removal wizard would let
   * you select. Computed from the SAME per-batch health verdict the wizard
   * shows, so the Removals hub's "ready to start" affordance can never claim a
   * batch is ready that the wizard then greys out.
   */
  readyToStartBatchCount: number;
  isProduction: boolean;
}

async function buildRemovalPreflightSummary(
  orgCtx: Parameters<typeof resolveScopeForRemoval>[0],
  removalId: string,
  facilityFacts: Awaited<ReturnType<typeof loadFacilityCertifierFacts>>,
  carryReads?: Map<string, ReturnType<typeof loadFacilityEmissionEntryCarry>>,
): Promise<RemovalPreflightSummary> {
  const scope = await resolveScopeForRemoval(orgCtx, removalId);
  if (!scope.removal) throw new SafeError("Removal not found.");
  const [ctx, recentSyncEvents, attemptEvents] = await Promise.all([
    buildRemovalContext(orgCtx, scope, facilityFacts, { carryReads }),
    listRecentSyncEvents(orgCtx, {
      entityType: REMOVAL_ENTITY_TYPE,
      entityId: removalId,
      limit: RECENT_SYNC_EVENTS_LIMIT,
    }),
    listRemovalAttemptEvents(orgCtx, { removalId }),
  ]);
  const missingByBatch = await loadCreditBatchesMissingProductionRuns(
    orgCtx,
    ctx.memberBatches.map((batch) => batch.id),
  );
  const missingProductionRuns = ctx.memberBatches.flatMap((batch) => {
    const missing = missingByBatch.get(batch.id);
    // A Sent batch keeps its own late-run Check; this notice is for the gap before sending.
    const runs = missing ? heldMissingRuns(missing) : [];
    if (runs.length === 0) return [];
    return [{
      creditBatchId: batch.id,
      creditBatchCode: batch.code,
      runs: runs.map((run) => ({
        id: run.id, code: run.code, canAdd: run.heldByRemovalCode === null,
        ...(run.sameDayEntry ? { sameDayEntryDate: run.entryDate } : {}),
      })),
    }];
  });
  const facts = toRemovalReadinessFacts(ctx);
  const startedOn = scope.removal.startedOn ?? null;
  const completedOn = scope.removal.completedOn ?? null;
  const submissionInterrupted =
    isRemovalSubmissionInterruptedFromSubmission(ctx.latestSubmission, {
      startedOn,
      completedOn,
    });
  // The batch context already evaluated correction windows from the loaded lineage.
  const correction = correctionForRemoval(removalId, Object.values(ctx.entryCorrectionsByBatchId ?? {}).flat());
  return {
    removalId,
    correction,
    code: scope.removal.code,
    startedOn,
    completedOn,
    memberBatchCodes: ctx.memberBatches.map((batch) => batch.code),
    missingProductionRuns,
    externalId: ctx.latestSubmission?.externalId ?? null,
    version: ctx.latestSubmission?.version ?? null,
    local: facts.local,
    registryMissing: isRegistryMissingSubmission(ctx.latestSubmission),
    lockInFlight: facts.lockInFlight,
    submissionInterrupted,
    hasFinalizedSubmission: ctx.hasFinalizedSubmission,
    registryBoundaryOpened: ctx.registryBoundaryOpened,
    deletionInProgress: ctx.deletionInProgress,
    readiness: deriveRemovalReadiness(facts),
    evidenceHealth: deriveRemovalEvidenceHealth({
      submissionId: ctx.latestSubmission?.id ?? null,
      submissionVersion: ctx.latestSubmission?.version ?? null,
      submissionStatus: ctx.latestSubmission?.status ?? null,
      removalMetadata: scope.removal.metadata ?? null,
    }),
    evidenceLinks: await refreshRemovalEvidenceLinks(orgCtx, ctx.latestSubmission?.id ?? null, evidenceLinksLog),
    submissionWarnings: ctx.submissionWarnings,
    recentSyncEvents,
    submissionAttempts: deriveSubmissionAttempts(attemptEvents),
  };
}

/**
 * One isolated enrichment read for the lightweight facility-scoped Removal
 * identity list. A failure affects only this row; the list query remains
 * usable and the caller can retry this action without reloading siblings.
 */
export async function loadRemovalPreflight(
  facilityId: string,
  removalId: string,
): Promise<ActionResult<RemovalPreflightSummary>> {
  return withAction(async (orgCtx) => {
    const validFacilityId = z.string().uuid().parse(facilityId);
    const validRemovalId = z.string().uuid().parse(removalId);
    await requireOrgFacility(orgCtx, validFacilityId);
    const removal = await getCertifierRemovalById(orgCtx, validRemovalId);
    if (!removal || removal.facilityId !== validFacilityId) {
      throw new SafeError("Removal does not belong to requested facility");
    }
    const facilityFacts = await loadFacilityCertifierFacts(
      orgCtx,
      validFacilityId,
    );
    return buildRemovalPreflightSummary(
      orgCtx,
      validRemovalId,
      facilityFacts,
    );
  });
}

/**
 * Server-owned readiness for the Removals hub. Computes a per-removal
 * verdict once, server-side, by reusing the same submission context the submit
 * pipeline does — so the table hint, detail sheet, and wizard submit step can
 * never disagree about whether a removal is submittable.
 *
 * The facility-scoped certifier facts (mapping / template / blueprints) are
 * resolved ONCE via `loadFacilityCertifierFacts` and fed to every removal's
 * `buildRemovalContext`; each removal adds only its own lineage-level half. The
 * per-removal builds run in parallel. The readiness verdict comes from the
 * shared `toRemovalReadinessFacts` + `deriveRemovalReadiness` — the same
 * projection the wizard submit step uses.
 */
export async function loadCertificationOverview(
  facilityId: string,
): Promise<ActionResult<CertificationOverviewData>> {
  return withAction(async (orgCtx) => {
    await requireOrgFacility(orgCtx, facilityId);
    const [removalRows, ungroupedBatches, facilityFacts] = await Promise.all([
      listRemovalsForFacility(orgCtx, facilityId),
      listUngroupedCreditBatches(orgCtx, facilityId),
      loadFacilityCertifierFacts(orgCtx, facilityId),
    ]);

    // Process in bounded chunks (order-preserving) rather than one unbounded
    // Promise.all over every removal — see READINESS_CONCURRENCY above.
    const carryReads = new Map<string, ReturnType<typeof loadFacilityEmissionEntryCarry>>();
    const removals: RemovalPreflightSummary[] = [];
    for (let i = 0; i < removalRows.length; i += READINESS_CONCURRENCY) {
      const summaries = await Promise.all(
        removalRows
          .slice(i, i + READINESS_CONCURRENCY)
          .map((removal) =>
            buildRemovalPreflightSummary(orgCtx, removal.id, facilityFacts, carryReads),
          ),
      );
      removals.push(...summaries);
    }

    // "Ready to start": ungrouped batches whose own data is complete, judged by
    // the same `deriveBatchHealth` verdict the New-Removal wizard uses. Built
    // from the facility facts resolved once above and bounded the same way the
    // removal loop is, so the landing page can't fan out an unbounded burst.
    const readyBatchIds = ungroupedBatches.map((batch) => batch.id);
    const { contextsByBatch } = await buildCreditBatchContexts(
      orgCtx,
      readyBatchIds,
      facilityFacts,
      { unassignedOnly: true, carryReads },
    );
    const readyToStartBatchCount = readyBatchIds.filter((batchId) => {
      const health = deriveBatchHealth(
        toBatchHealthFacts(contextsByBatch[batchId], batchId),
      );
      return health.state === "ready";
    }).length;

    return {
      removals,
      ungroupedBatchCount: ungroupedBatches.length,
      readyToStartBatchCount,
      isProduction: env.ISOMETRIC_ENVIRONMENT === "production",
    };
  });
}

/**
 * Per-batch certification-readiness verdicts for the Credit Batches overview,
 * keyed by batch id. Reuses the SAME `deriveBatchHealth` classifier the credit
 * batch page's open items and the New-Removal wizard use, so a card's cert tag
 * can never disagree with the gate it links into.
 *
 * The caller passes the visible page's batch ids (all belonging to `facilityId`,
 * since the list is facility-scoped). The facility certifier facts are resolved
 * once and shared across every batch; the per-batch context builds run in
 * bounded chunks so a wide page can't fan out an unbounded burst at the pool.
 */
export async function loadCreditBatchHealthSummaries(
  facilityId: string,
  batchIds: string[],
): Promise<ActionResult<Record<string, CreditBatchHealthSummary>>> {
  return withAction(async (orgCtx) => {
    const validFacilityId = z.string().uuid().parse(facilityId);
    await requireOrgFacility(orgCtx, validFacilityId);
    const ids = z
      .array(z.string().uuid())
      .max(
        MAX_HEALTH_SUMMARIES,
        `Request at most ${MAX_HEALTH_SUMMARIES} batch health verdicts`,
      )
      .parse(batchIds);
    if (ids.length === 0) return {};

    const batchFacilityRows = await listCreditBatchCertificationLinks(
      orgCtx,
      ids,
    );
    const facilityByBatchId = new Map(
      batchFacilityRows.map((row) => [row.id, row.facilityId]),
    );
    const invalidBatchId = ids.find(
      (batchId) => facilityByBatchId.get(batchId) !== validFacilityId,
    );
    if (invalidBatchId) {
      throw new SafeError("Batch does not belong to requested facility");
    }

    const claimCodes = await getRemovalCodes(orgCtx, batchFacilityRows.flatMap(row => row.productionEmissionsClaimedByRemovalId ? [row.productionEmissionsClaimedByRemovalId] : []));
    const batchRowById = new Map(
      ids.map((batchId) => {
        const rows = batchFacilityRows.filter((row) => row.id === batchId);
        return [
          batchId,
          rows.find((row) => row.removalId != null) ?? rows[0],
        ] as const;
      }),
    );
    const removalIds = Array.from(
      new Set(
        batchFacilityRows.flatMap((row) =>
          row.removalId ? [row.removalId] : [],
        ),
      ),
    );
    const ghgStatementIds = Array.from(
      new Set(
        batchFacilityRows.flatMap((row) =>
          row.ghgStatementId ? [row.ghgStatementId] : [],
        ),
      ),
    );
    const [todosByBatch, removalSubmissions, ghgStatementSubmissions] =
      await Promise.all([
        loadCreditBatchTodos(orgCtx, validFacilityId, ids.map((id) => batchRowById.get(id)!)),
        getLatestSubmissionsForEntities(
          orgCtx,
          {
            provider: ISOMETRIC_PROVIDER,
            submissionType: REMOVAL_SUBMISSION_TYPE,
            localEntityType: REMOVAL_ENTITY_TYPE,
            localEntityIds: removalIds,
          },
          validFacilityId,
        ),
        getLatestSubmissionsForEntities(
          orgCtx,
          {
            provider: ISOMETRIC_PROVIDER,
            submissionType: GHG_STATEMENT_SUBMISSION_TYPE,
            localEntityType: GHG_STATEMENT_ENTITY_TYPE,
            localEntityIds: ghgStatementIds,
          },
          validFacilityId,
        ),
      ]);
    const locks = await getRecordLocksForTargets(orgCtx, ids.map(entityId => ({ entityType: "creditBatch", entityId })));
    const locksById = new Map(ids.map((id, index) => [id, locks[index]]));
    const summaries: Record<string, CreditBatchHealthSummary> = {};
    for (const batchId of ids) {
      const todos = todosByBatch.get(batchId)!;
      const batchRow = batchRowById.get(batchId);
      const removalId = batchRow?.removalId ?? null;
      const removalSubmission = removalId
        ? (removalSubmissions.get(removalId) ?? null)
        : null;
      const statement = batchStatementStatus(batchFacilityRows
        .filter(row => row.id === batchId && row.removalId !== null)
        .map(row => {
          const latest = row.ghgStatementId ? ghgStatementSubmissions.get(row.ghgStatementId) ?? null : null;
          return {
            id: row.removalId!,
            createdAt: row.removalCreatedAt,
            ghgStatementId: row.ghgStatementId,
            ghgStatementStatus: row.ghgStatementId
              ? deriveSubmissionStatus(latest, latest ? isLockedInFlight(latest) : false, "ghgStatement", "unknown")
              : null,
          };
        }));
      summaries[batchId] = {
        certifiedAt: batchRow!.certifiedAt,
        recordLock: locksById.get(batchId)!,
        state: todos.state,
        issueCount: todos.blocking.length,
        linesToDecide: todos.linesToDecide,
        checkCount: todos.check.length,
        removalInterrupted: todos.removalInterrupted,
        hasSubmittedRemoval: todos.hasSubmittedRemoval,
        removalId,
        removalCode: batchRow?.removalCode ?? null,
        productionEmissionsClaimedByRemovalCode: claimCodes.get(batchRow?.productionEmissionsClaimedByRemovalId ?? "") ?? null,
        removalStatus: removalId
          ? deriveSubmissionStatus(
              removalSubmission,
              removalSubmission
                ? isLockedInFlight(removalSubmission)
                : false,
              "removal",
              {
                startedOn: batchRow?.removalStartedOn ?? null,
                completedOn: batchRow?.removalCompletedOn ?? null,
              },
            )
          : null,
        ghgStatementId: statement?.id ?? null,
        ghgStatementStatus: statement?.status ?? null,
      };
    }
    return summaries;
  });
}
