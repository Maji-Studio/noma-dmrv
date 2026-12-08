import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  isNotNull,
  type SQL,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { OrgContext } from "@/lib/auth/server";
import { db, type DbTransaction } from "@/db";
import {
  creditBatches,
  creditBatchProductionRuns,
} from "@/db/schema/credits";
import { facilities, storageLocations } from "@/db/schema/facilities";
import {
  productionRuns,
  productionRunFeedstocks,
} from "@/db/schema/production";
import { feedstocks } from "@/db/schema/feedstock";
import {
  COMPLETED_PRODUCTION_RUN_STATUS,
  FAILED_PRODUCTION_RUN_STATUS,
  type ProductionRunStatus,
} from "@/lib/production-runs/lifecycle";

import { requireOrgScope } from "./utils";
import { assertCreditBatchProductionWindow } from "./credit-batch-production-window";
import { getFacilityCertifierWithExecutor } from "./credit-batch-accounting";
import { loadBatchEmissionContributors } from "./credit-batch-emission-contributors";
import { replayArchivedBatchContributors } from "./archived-batch-failed-contributors";
import {
  productionRunDateExpr,
  productionRunMembershipDateExpr,
} from "./production-runs/date-expr";

const CREDIT_BATCH_PREVIEW_PRODUCTION_RUN_STATUSES = [
  "running",
  COMPLETED_PRODUCTION_RUN_STATUS,
] as const;

export interface CreditBatchProductionRunOption {
  id: string;
  code: string;
  date: string;
  status: ProductionRunStatus;
  biocharStorageName: string | null;
  biocharOutputKg: number | null;
  biocharDryMassKg: number | null;
  /**
   * Run-local production-emission inputs, surfaced so the credit-batch form can
   * show a live cohort input summary as runs are (de)selected. These are the
   * front-loaded production-bucket quantities the batch claims (#349, ADR 0020);
   * the registry applies the emission factors (ADR 0018) — noma never holds a
   * CO₂e figure here, only the submitted quantities.
   */
  feedstockMassDryKg: number | null;
  dieselOperationLiters: number | null;
  dieselGensetLiters: number | null;
  preprocessingFuelLiters: number | null;
  electricityKwh: number | null;
  /**
   * The run's DISTINCT feedstock-type ids. A run can consume feedstocks of more
   * than one type (schema 1:N), so this is a set: the form treats a run as a
   * member of a declared-type batch iff its set is exactly `{declaredType}`
   * (single). Empty or multi-type sets can't join a single-feedstock batch
   * (ADR 0016) and are filtered out.
   */
  feedstockTypeIds: string[];
  assignedCreditBatchId: string | null;
  assignedCreditBatchCode: string | null;
}

export async function getCreditBatchProductionRunOptions(
  ctx: OrgContext,
  params: {
    facilityId: string;
    startDate?: string | Date | null;
    endDate?: string | Date | null;
    includeCreditBatchId?: string | null;
  },
): Promise<CreditBatchProductionRunOption[]> {
  requireOrgScope(ctx);

  const conditions = [
    eq(productionRuns.organizationId, ctx.organizationId),
    eq(productionRuns.facilityId, params.facilityId),
    inArray(productionRuns.status, [
      ...CREDIT_BATCH_PREVIEW_PRODUCTION_RUN_STATUSES,
    ]),
    isNull(productionRuns.archivedAt),
  ];

  if (params.startDate && params.endDate) {
    const certifier = await getFacilityCertifierWithExecutor(ctx, db, params.facilityId);
    const { startStr, endStr } = assertCreditBatchProductionWindow(
      params.startDate,
      params.endDate,
      certifier,
    );
    // Use facility-local days for the window, including the start-day fallback
    // for running runs without an end time. The returned display date is the local start day.
    const previewDate = sql<string>`coalesce(${productionRunMembershipDateExpr(ctx.organizationId)}, ${productionRunDateExpr(ctx.organizationId)})`;
    conditions.push(
      gte(previewDate, startStr),
      lte(previewDate, endStr),
    );
  }

  if (params.includeCreditBatchId) {
    const assignmentScope = or(
      isNull(creditBatchProductionRuns.creditBatchId),
      eq(creditBatchProductionRuns.creditBatchId, params.includeCreditBatchId),
    );
    if (assignmentScope) conditions.push(assignmentScope);
  }

  return readCreditBatchProductionRuns(ctx, and(...conditions));
}

/** Persisted members only, including facility-cascade archives. Never authorizes writes. */
export async function getLinkedCreditBatchMembers(ctx: OrgContext, creditBatchId: string): Promise<CreditBatchProductionRunOption[]> {
  requireOrgScope(ctx);
  const matchingFacility = db.select({ id: facilities.id }).from(facilities).where(and(
    eq(facilities.organizationId, ctx.organizationId),
    eq(facilities.id, creditBatches.facilityId),
    or(isNull(productionRuns.archivedAt), and(isNotNull(facilities.archivedAt), eq(productionRuns.archivedAt, facilities.archivedAt))),
    or(isNull(creditBatches.archivedAt), and(isNotNull(facilities.archivedAt), eq(creditBatches.archivedAt, facilities.archivedAt))),
  ));
  return readCreditBatchProductionRuns(ctx, and(
    eq(creditBatches.id, creditBatchId),
    inArray(productionRuns.facilityId, matchingFacility),
  ));
}

/** The failed-run read needs no material intakes: those only drive archived transport ownership. */
const NO_MATERIAL_RUNS = { runs: [] } as const;
const FAILED_CONTRIBUTOR_SNAPSHOT = { isolationLevel: "repeatable read", accessMode: "read only" } as const;

/**
 * The Failed runs whose production inputs count in this batch (ADR 0020,
 * 2026-11-25), from the same contributor source the Removal sends. The side
 * sheet adds them to the members' claimed inputs (#1779). An archived batch
 * replays the failed runs named in its sent Removal's manifest, the same
 * replay its Emissions tab uses; none when nothing was sent. Both reads run in one read-only repeatable-read snapshot unless the
 * caller passes its own transaction; the hydration keeps the Failed status filter.
 */
export async function getCreditBatchFailedContributorRuns(
  ctx: OrgContext,
  creditBatchId: string,
  executor?: DbTransaction,
): Promise<CreditBatchProductionRunOption[]> {
  requireOrgScope(ctx);
  // One snapshot: the contributor resolution and the hydration see the same runs.
  if (!executor) {
    return db.transaction((tx) => getCreditBatchFailedContributorRuns(ctx, creditBatchId, tx), FAILED_CONTRIBUTOR_SNAPSHOT);
  }
  const [batch] = await executor.select({
    id: creditBatches.id, facilityId: creditBatches.facilityId, archivedAt: creditBatches.archivedAt, productionEmissionsClaimedByRemovalId: creditBatches.productionEmissionsClaimedByRemovalId,
  }).from(creditBatches)
    .where(and(eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.id, creditBatchId)));
  if (!batch) return [];
  // An archived batch replays the failed runs its sent manifest names, as its Emissions tab does; an active one matches live.
  const contributors = batch.archivedAt != null
    ? (await replayArchivedBatchContributors(ctx, [{ batch, lineageFacts: NO_MATERIAL_RUNS }], [], executor)).runs
    : (await loadBatchEmissionContributors(ctx, [creditBatchId], executor, { failedOnly: true }))[creditBatchId]?.failedContributors ?? [];
  const runIds = contributors.filter((run) => run.creditBatchId === creditBatchId).map((run) => run.runId);
  if (runIds.length === 0) return [];
  return readCreditBatchProductionRuns(ctx, and(inArray(productionRuns.id, runIds), eq(productionRuns.status, FAILED_PRODUCTION_RUN_STATUS)), executor);
}

async function readCreditBatchProductionRuns(ctx: OrgContext, rowFilter: SQL | undefined, executor: DbTransaction | typeof db = db): Promise<CreditBatchProductionRunOption[]> {
  requireOrgScope(ctx);
  const rows = await executor
    .select({
      id: productionRuns.id,
      code: productionRuns.code,
      date: productionRunDateExpr(ctx.organizationId),
      status: productionRuns.status,
      biocharStorageName: storageLocations.name,
      biocharOutputKg: productionRuns.biocharOutputKg,
      biocharDryMassKg: productionRuns.biocharDryMassKg,
      feedstockMassDryKg: productionRuns.feedstockMassDryKg,
      dieselOperationLiters: productionRuns.dieselOperationLiters,
      dieselGensetLiters: productionRuns.dieselGensetLiters,
      preprocessingFuelLiters: productionRuns.preprocessingFuelLiters,
      electricityKwh: productionRuns.electricityKwh,
      assignedCreditBatchId: creditBatchProductionRuns.creditBatchId,
      assignedCreditBatchCode: creditBatches.code,
    })
    .from(productionRuns)
    .leftJoin(
      storageLocations,
      and(
        eq(productionRuns.biocharStorageLocationId, storageLocations.id),
        eq(storageLocations.organizationId, ctx.organizationId),
      ),
    )
    .leftJoin(
      creditBatchProductionRuns,
      and(eq(creditBatchProductionRuns.productionRunId, productionRuns.id), eq(creditBatchProductionRuns.organizationId, ctx.organizationId)),
    )
    .leftJoin(
      creditBatches,
      and(eq(creditBatches.id, creditBatchProductionRuns.creditBatchId), eq(creditBatches.organizationId, ctx.organizationId)),
    )
    .where(and(eq(productionRuns.organizationId, ctx.organizationId), rowFilter))
    .orderBy(desc(productionRuns.startTime));

  // Resolve each run's DISTINCT feedstock-type set in a SEPARATE query — joining
  // productionRunFeedstocks into the select above would fan out the row set (a
  // run has N feedstock rows). Attach as a set so the form can scope runs to a
  // single declared feedstock type (ADR 0016).
  const runIds = rows.map((row) => row.id);
  const typeRows = runIds.length
    ? await executor
        .selectDistinct({
          productionRunId: productionRunFeedstocks.productionRunId,
          feedstockTypeId: feedstocks.feedstockTypeId,
        })
        .from(productionRunFeedstocks)
        .innerJoin(
          feedstocks,
          and(eq(feedstocks.id, productionRunFeedstocks.feedstockId), eq(feedstocks.organizationId, ctx.organizationId)),
        )
        .where(and(inArray(productionRunFeedstocks.productionRunId, runIds), eq(productionRunFeedstocks.organizationId, ctx.organizationId)))
    : [];
  const typesByRun = new Map<string, string[]>();
  for (const typeRow of typeRows) {
    const list = typesByRun.get(typeRow.productionRunId) ?? [];
    list.push(typeRow.feedstockTypeId);
    typesByRun.set(typeRow.productionRunId, list);
  }

  return rows.map((row) => ({
    ...row,
    feedstockTypeIds: typesByRun.get(row.id) ?? [],
  }));
}
