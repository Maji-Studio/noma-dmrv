/**
 * Production-run read operations: list/pagination, by-id, stats, energy totals,
 * sample bulk-load, and dropdown options.
 */

import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  SQL,
  count,
  getTableColumns,
  sum,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { formatLocalDate } from "@/lib/date-utils";
import {
  productionRuns,
  productionRunFeedstockDraws,
  productionRunFeedstocks,
  facilities,
  reactors,
  operators,
  storageLocations,
  feedstocks,
  feedstockTypes,
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { type Executor, requireOrgScope } from "../utils";
import { SafeError } from "@/lib/errors";
import { productionRunDateExpr } from "./date-expr";
import { inCreditBatchProductionRuns } from "../credit-batch-lineage-filter";
import type { ProductionRunFilterData } from "@/schemas/production-runs";
import type {
  ProductionRunFeedstockWithDetails,
  ProductionRunFeedstockDrawWithDetails,
  ProductionRunWithRelations,
  PaginatedProductionRuns,
  ProductionRunStats,
  ProductionRunForCertification,
} from "./types";
import {
  CANCELLED_PRODUCTION_RUN_STATUS,
  COMPLETED_PRODUCTION_RUN_STATUS,
} from "@/lib/production-runs/lifecycle";
import { hasUploadedProductionReadingsFile } from "./readings-evidence";

/**
 * Runs that are active, or archived together with their facility. Facility archive stamps
 * its active children with the same timestamp, so matching it keeps independently archived
 * runs hidden. Needs `facilities` joined on the run's facility.
 */
function facilityCascadeArchivePredicate(): SQL {
  return or(
    isNull(productionRuns.archivedAt),
    and(
      isNotNull(facilities.archivedAt),
      eq(productionRuns.archivedAt, facilities.archivedAt),
    ),
  ) as SQL;
}

/**
 * Get all production runs with pagination and filtering
 * Supports search, facility/reactor filter, date range, sorting, and pagination
 */
export async function getProductionRuns(
  ctx: OrgContext,
  filters?: Partial<ProductionRunFilterData>
): Promise<PaginatedProductionRuns> {
  requireOrgScope(ctx);

  const {
    ids,
    search,
    facilityId,
    creditBatchId,
    reactorId,
    status,
    startDate,
    endDate,
    page = 1,
    pageSize = 20,
    sortBy = "date",
    sortOrder = "desc",
  } = filters ?? {};

  // Build where conditions — archived runs are hidden, except for an exact-id read:
  // a link names those records, and only runs archived with their facility open read only.
  const conditions: SQL[] = [eq(productionRuns.organizationId, ctx.organizationId)];
  conditions.push(ids?.length ? facilityCascadeArchivePredicate() : isNull(productionRuns.archivedAt));

  if (ids?.length) {
    conditions.push(inArray(productionRuns.id, ids));
  }

  if (search) {
    const searchPattern = `%${search}%`;
    conditions.push(ilike(productionRuns.code, searchPattern));
  }

  if (facilityId) {
    conditions.push(eq(productionRuns.facilityId, facilityId));
  }

  if (creditBatchId) {
    conditions.push(
      inCreditBatchProductionRuns(ctx, creditBatchId, productionRuns.id),
    );
  }

  if (reactorId) {
    conditions.push(eq(productionRuns.reactorId, reactorId));
  }

  if (status) {
    conditions.push(eq(productionRuns.status, status));
  }

  if (startDate) {
    conditions.push(gte(productionRunDateExpr(ctx.organizationId), formatLocalDate(startDate)));
  }

  if (endDate) {
    conditions.push(lte(productionRunDateExpr(ctx.organizationId), formatLocalDate(endDate)));
  }

  const whereClause = and(...conditions);

  // Keep chronological instant ordering, including across facility time zones.
  const sortColumn = {
    code: productionRuns.code,
    date: productionRuns.startTime,
    status: productionRuns.status,
    biocharOutputKg: productionRuns.biocharOutputKg,
    createdAt: productionRuns.createdAt,
    updatedAt: productionRuns.updatedAt,
  }[sortBy] ?? productionRuns.startTime;

  const orderFn = sortOrder === "asc" ? asc : desc;

  // Count total for pagination
  // org-scope-ok: whereClause includes the active organization predicate.
  const [{ totalCount }] = await db
    .select({ totalCount: count() })
    .from(productionRuns)
    .leftJoin(facilities, and(eq(productionRuns.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
    .where(whereClause);

  const total = Number(totalCount);
  const totalPages = Math.ceil(total / pageSize);
  const offset = (page - 1) * pageSize;

  // Alias storage locations for biochar and feedstock joins
  const biocharStorage = alias(storageLocations, "biocharStorage");

  // Get production runs with all relations in a single query (no N+1 for storage locations)
  const runList = await db
    .select({
      id: productionRuns.id,
      code: productionRuns.code,
      facilityId: productionRuns.facilityId,
      date: productionRunDateExpr(ctx.organizationId),
      status: productionRuns.status,
      cancellationReason: productionRuns.cancellationReason,
      startTime: productionRuns.startTime,
      endTime: productionRuns.endTime,
      reactorId: productionRuns.reactorId,
      operatorId: productionRuns.operatorId,
      feedingRateKgHr: productionRuns.feedingRateKgHr,
      residenceTimeMinutes: productionRuns.residenceTimeMinutes,
      dieselOperationLiters: productionRuns.dieselOperationLiters,
      dieselGensetLiters: productionRuns.dieselGensetLiters,
      preprocessingFuelLiters: productionRuns.preprocessingFuelLiters,
      electricityKwh: productionRuns.electricityKwh,
      biocharOutputKg: productionRuns.biocharOutputKg,
      biocharMoisturePercent: productionRuns.biocharMoisturePercent,
      biocharDryMassKg: productionRuns.biocharDryMassKg,
      biocharStorageLocationId: productionRuns.biocharStorageLocationId,
      feedstockWetMassKg: productionRuns.feedstockWetMassKg,
      feedstockMoisturePercent: productionRuns.feedstockMoisturePercent,
      feedstockMassDryKg: productionRuns.feedstockMassDryKg,
      hasReadingsFile: hasUploadedProductionReadingsFile(
        ctx,
        productionRuns.id,
      ),
      archivedAt: productionRuns.archivedAt,
      createdAt: productionRuns.createdAt,
      version: productionRuns.version,
      updatedAt: productionRuns.updatedAt,
      facilityCode: facilities.code,
      facilityName: facilities.name,
      reactorCode: reactors.code,
      reactorIdentifier: reactors.identifier,
      operatorName: operators.name,
      biocharStorageLocationCode: biocharStorage.code,
      biocharStorageLocationName: biocharStorage.name,
      biocharStorageLocationUncarbonized: biocharStorage.uncarbonized,
    })
    .from(productionRuns)
    .leftJoin(facilities, and(eq(productionRuns.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
    .leftJoin(reactors, and(eq(productionRuns.reactorId, reactors.id), eq(reactors.organizationId, ctx.organizationId)))
    .leftJoin(operators, and(eq(productionRuns.operatorId, operators.id), eq(operators.organizationId, ctx.organizationId)))
    .leftJoin(biocharStorage, and(eq(productionRuns.biocharStorageLocationId, biocharStorage.id), eq(biocharStorage.organizationId, ctx.organizationId)))
    .where(whereClause)
    .orderBy(orderFn(sortColumn), orderFn(productionRuns.code), orderFn(productionRuns.id))
    .limit(pageSize)
    .offset(offset);

  // Batch-fetch feedstocks for all runs in a single query (instead of N queries)
  const runIds = runList.map((r) => r.id);
  const allFeedstocks = runIds.length > 0
    ? await db
        .select({
          id: productionRunFeedstocks.id,
          productionRunId: productionRunFeedstocks.productionRunId,
          feedstockId: productionRunFeedstocks.feedstockId,
          wetMassUsedKg: productionRunFeedstocks.wetMassUsedKg,
          feedstockCode: feedstocks.code,
          feedstockTypeName: feedstockTypes.name,
        })
        .from(productionRunFeedstocks)
        .leftJoin(feedstocks, and(eq(productionRunFeedstocks.feedstockId, feedstocks.id), eq(feedstocks.organizationId, ctx.organizationId)))
        .leftJoin(feedstockTypes, and(eq(feedstocks.feedstockTypeId, feedstockTypes.id), eq(feedstockTypes.organizationId, ctx.organizationId)))
        .where(and(inArray(productionRunFeedstocks.productionRunId, runIds), eq(productionRunFeedstocks.organizationId, ctx.organizationId)))
        .orderBy(asc(productionRunFeedstocks.productionRunId), asc(feedstocks.code), asc(productionRunFeedstocks.id))
    : [];
  const allFeedstockDraws = runIds.length > 0
    ? await db
        .select({
          id: productionRunFeedstockDraws.id,
          productionRunId: productionRunFeedstockDraws.productionRunId,
          storageLocationId: productionRunFeedstockDraws.storageLocationId,
          wetMassKg: productionRunFeedstockDraws.wetMassKg,
          storageLocationCode: storageLocations.code,
          storageLocationName: storageLocations.name,
          feedstockTypeId: storageLocations.feedstockTypeId,
          feedstockTypeName: feedstockTypes.name,
        })
        .from(productionRunFeedstockDraws)
        .innerJoin(
          storageLocations,
          and(
            eq(
              productionRunFeedstockDraws.storageLocationId,
              storageLocations.id,
            ),
            eq(storageLocations.organizationId, ctx.organizationId),
          ),
        )
        .leftJoin(
          feedstockTypes,
          and(
            eq(storageLocations.feedstockTypeId, feedstockTypes.id),
            eq(feedstockTypes.organizationId, ctx.organizationId),
          ),
        )
        .where(
          and(
            inArray(productionRunFeedstockDraws.productionRunId, runIds),
            eq(
              productionRunFeedstockDraws.organizationId,
              ctx.organizationId,
            ),
          ),
        )
        .orderBy(asc(storageLocations.code))
    : [];
  // Group feedstocks by production run ID
  const feedstocksByRunId = new Map<string, ProductionRunFeedstockWithDetails[]>();
  for (const f of allFeedstocks) {
    const existing = feedstocksByRunId.get(f.productionRunId) ?? [];
    existing.push(f);
    feedstocksByRunId.set(f.productionRunId, existing);
  }
  const feedstockDrawsByRunId = new Map<
    string,
    ProductionRunFeedstockDrawWithDetails[]
  >();
  for (const draw of allFeedstockDraws) {
    const existing = feedstockDrawsByRunId.get(draw.productionRunId) ?? [];
    existing.push(draw);
    feedstockDrawsByRunId.set(draw.productionRunId, existing);
  }
  const items: ProductionRunWithRelations[] = runList.map((run) => {
    const runFeedstocks = feedstocksByRunId.get(run.id) ?? [];
    const feedstockDraws = feedstockDrawsByRunId.get(run.id) ?? [];
    return {
      ...run,
      biocharStorageLocationCode: run.biocharStorageLocationCode ?? null,
      biocharStorageLocationName: run.biocharStorageLocationName ?? null,
      biocharStorageLocationUncarbonized: run.biocharStorageLocationUncarbonized ?? null,
      feedstocks: runFeedstocks,
      feedstockDraws,
      totalFeedstockWetMassKg: feedstockDraws.reduce(
        (total, draw) => total + draw.wetMassKg,
        0,
      ),
    };
  });

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
  };
}

/**
 * Get feedstocks for a production run
 */
async function getProductionRunFeedstocks(
  ctx: OrgContext,
  productionRunId: string,
  executor: Executor = db,
): Promise<ProductionRunFeedstockWithDetails[]> {
  requireOrgScope(ctx);
  const result = await executor
    .select({
      id: productionRunFeedstocks.id,
      feedstockId: productionRunFeedstocks.feedstockId,
      wetMassUsedKg: productionRunFeedstocks.wetMassUsedKg,
      feedstockCode: feedstocks.code,
      feedstockTypeName: feedstockTypes.name,
    })
    .from(productionRunFeedstocks)
    .leftJoin(feedstocks, and(eq(productionRunFeedstocks.feedstockId, feedstocks.id), eq(feedstocks.organizationId, ctx.organizationId)))
    .leftJoin(feedstockTypes, and(eq(feedstocks.feedstockTypeId, feedstockTypes.id), eq(feedstockTypes.organizationId, ctx.organizationId)))
    .where(and(eq(productionRunFeedstocks.productionRunId, productionRunId), eq(productionRunFeedstocks.organizationId, ctx.organizationId)))
    .orderBy(asc(feedstocks.code), asc(productionRunFeedstocks.id));

  return result;
}

async function getProductionRunFeedstockDraws(
  ctx: OrgContext,
  productionRunId: string,
  executor: Executor = db,
): Promise<ProductionRunFeedstockDrawWithDetails[]> {
  requireOrgScope(ctx);
  return executor
    .select({
      id: productionRunFeedstockDraws.id,
      storageLocationId: productionRunFeedstockDraws.storageLocationId,
      wetMassKg: productionRunFeedstockDraws.wetMassKg,
      storageLocationCode: storageLocations.code,
      storageLocationName: storageLocations.name,
      feedstockTypeId: storageLocations.feedstockTypeId,
      feedstockTypeName: feedstockTypes.name,
    })
    .from(productionRunFeedstockDraws)
    .innerJoin(
      storageLocations,
      and(
        eq(productionRunFeedstockDraws.storageLocationId, storageLocations.id),
        eq(storageLocations.organizationId, ctx.organizationId),
      ),
    )
    .leftJoin(
      feedstockTypes,
      and(
        eq(storageLocations.feedstockTypeId, feedstockTypes.id),
        eq(feedstockTypes.organizationId, ctx.organizationId),
      ),
    )
    .where(
      and(
        eq(productionRunFeedstockDraws.productionRunId, productionRunId),
        eq(productionRunFeedstockDraws.organizationId, ctx.organizationId),
      ),
    )
    .orderBy(asc(storageLocations.code));
}

/**
 * Get a single production run by ID
 * Returns run data with all relations
 */
export async function getProductionRunById(
  ctx: OrgContext,
  productionRunId: string,
  executor: Executor = db,
): Promise<ProductionRunWithRelations> {
  requireOrgScope(ctx);

  return getProductionRunDetail(ctx, productionRunId, "active", executor);
}

/** Linked detail read; never use this to authorize a write.
 * Facility archive stamps its active children with the same SQL timestamp.
 * Matching that stamp keeps independently archived runs hidden, even when
 * their facility is subsequently archived. Active links keep their usual shape.
 */
export async function getLinkedProductionRunById(
  ctx: OrgContext,
  productionRunId: string,
  executor: Executor = db,
): Promise<ProductionRunWithRelations> {
  requireOrgScope(ctx);

  return getProductionRunDetail(ctx, productionRunId, "facility-cascade", executor);
}

async function getProductionRunDetail(
  ctx: OrgContext,
  productionRunId: string,
  archiveVisibility: "active" | "facility-cascade",
  executor: Executor,
): Promise<ProductionRunWithRelations> {
  requireOrgScope(ctx);

  const archivedPredicate = archiveVisibility === "active"
    ? isNull(productionRuns.archivedAt)
    : facilityCascadeArchivePredicate();

  const [run] = await executor
    .select({
      id: productionRuns.id,
      code: productionRuns.code,
      facilityId: productionRuns.facilityId,
      date: productionRunDateExpr(ctx.organizationId),
      status: productionRuns.status,
      cancellationReason: productionRuns.cancellationReason,
      startTime: productionRuns.startTime,
      endTime: productionRuns.endTime,
      reactorId: productionRuns.reactorId,
      operatorId: productionRuns.operatorId,
      feedingRateKgHr: productionRuns.feedingRateKgHr,
      residenceTimeMinutes: productionRuns.residenceTimeMinutes,
      dieselOperationLiters: productionRuns.dieselOperationLiters,
      dieselGensetLiters: productionRuns.dieselGensetLiters,
      preprocessingFuelLiters: productionRuns.preprocessingFuelLiters,
      electricityKwh: productionRuns.electricityKwh,
      biocharOutputKg: productionRuns.biocharOutputKg,
      biocharMoisturePercent: productionRuns.biocharMoisturePercent,
      biocharDryMassKg: productionRuns.biocharDryMassKg,
      biocharStorageLocationId: productionRuns.biocharStorageLocationId,
      feedstockWetMassKg: productionRuns.feedstockWetMassKg,
      feedstockMoisturePercent: productionRuns.feedstockMoisturePercent,
      feedstockMassDryKg: productionRuns.feedstockMassDryKg,
      hasReadingsFile: hasUploadedProductionReadingsFile(
        ctx,
        productionRuns.id,
      ),
      archivedAt: productionRuns.archivedAt,
      createdAt: productionRuns.createdAt,
      version: productionRuns.version,
      updatedAt: productionRuns.updatedAt,
      facilityCode: facilities.code,
      facilityName: facilities.name,
      reactorCode: reactors.code,
      reactorIdentifier: reactors.identifier,
      operatorName: operators.name,
    })
    .from(productionRuns)
    .leftJoin(facilities, and(eq(productionRuns.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
    .leftJoin(reactors, and(eq(productionRuns.reactorId, reactors.id), eq(reactors.organizationId, ctx.organizationId)))
    .leftJoin(operators, and(eq(productionRuns.operatorId, operators.id), eq(operators.organizationId, ctx.organizationId)))
    .where(
      and(
        eq(productionRuns.id, productionRunId),
        eq(productionRuns.organizationId, ctx.organizationId),
        archivedPredicate,
      ),
    );

  if (!run) {
    throw new SafeError("Production run not found");
  }

  const [
    runFeedstocks,
    feedstockDraws,
    biocharStorageLocation,
  ] =
    await Promise.all([
      getProductionRunFeedstocks(ctx, productionRunId, executor),
      getProductionRunFeedstockDraws(ctx, productionRunId, executor),
      run.biocharStorageLocationId
        ? executor
            .select({
              code: storageLocations.code,
              name: storageLocations.name,
              uncarbonized: storageLocations.uncarbonized,
            })
            .from(storageLocations)
            .where(and(eq(storageLocations.id, run.biocharStorageLocationId), eq(storageLocations.organizationId, ctx.organizationId)))
            .then(([loc]) => loc ?? null)
        : null,
    ]);

  return {
    ...run,
    biocharStorageLocationCode: biocharStorageLocation?.code ?? null,
    biocharStorageLocationName: biocharStorageLocation?.name ?? null,
    biocharStorageLocationUncarbonized: biocharStorageLocation?.uncarbonized ?? null,
    feedstocks: runFeedstocks,
    feedstockDraws,
    totalFeedstockWetMassKg: feedstockDraws.reduce(
      (total, draw) => total + draw.wetMassKg,
      0,
    ),
  };
}

/**
 * Get production run statistics
 * Returns aggregated stats for dashboard display
 */
export async function getProductionRunStats(
  ctx: OrgContext,
  facilityId?: string
): Promise<ProductionRunStats> {
  requireOrgScope(ctx);

  const conditions: SQL[] = [
    eq(productionRuns.organizationId, ctx.organizationId),
    isNull(productionRuns.archivedAt),
    ne(productionRuns.status, CANCELLED_PRODUCTION_RUN_STATUS),
  ];
  if (facilityId) {
    conditions.push(eq(productionRuns.facilityId, facilityId));
  }

  const whereClause = and(...conditions);
  const completedWhereClause = and(
    ...conditions,
    eq(productionRuns.status, COMPLETED_PRODUCTION_RUN_STATUS),
  );

  // org-scope-ok: whereClause includes the active organization predicate.
  const [stats] = await db
    .select({
      totalBiocharKg: sum(productionRuns.biocharOutputKg),
      totalBiocharDryKg: sum(productionRuns.biocharDryMassKg),
      unresolvedBiocharDryCount: sql<number>`
        COUNT(*) FILTER (
          WHERE COALESCE(${productionRuns.biocharOutputKg}, 0) > 0
            AND ${productionRuns.biocharDryMassKg} IS NULL
        )
      `,
    })
    .from(productionRuns)
    .where(completedWhereClause);

  // Get total feedstock mass
  const [feedstockStats] = await db
    .select({
      totalFeedstockWetKg: sum(productionRunFeedstockDraws.wetMassKg),
    })
    .from(productionRunFeedstockDraws)
    .leftJoin(productionRuns, and(eq(productionRunFeedstockDraws.productionRunId, productionRuns.id), eq(productionRunFeedstockDraws.organizationId, ctx.organizationId)))
    .where(and(completedWhereClause, eq(productionRunFeedstockDraws.organizationId, ctx.organizationId)));

  // Get status counts in a single GROUP BY query
  // org-scope-ok: whereClause includes the active organization predicate.
  const statusCounts = await db
    .select({
      status: productionRuns.status,
      count: count(),
    })
    .from(productionRuns)
    .where(whereClause)
    .groupBy(productionRuns.status);

  const statusMap = Object.fromEntries(
    statusCounts.map((row) => [row.status, Number(row.count)])
  );

  return {
    totalRuns: statusCounts.reduce((total, row) => total + Number(row.count), 0),
    totalBiocharKg:
      stats.totalBiocharKg == null ? null : Number(stats.totalBiocharKg),
    totalBiocharDryKg:
      Number(stats.unresolvedBiocharDryCount) > 0 ||
      stats.totalBiocharDryKg == null
        ? null
        : Number(stats.totalBiocharDryKg),
    totalFeedstockWetKg: Number(feedstockStats.totalFeedstockWetKg) || 0,
    runningCount: statusMap["running"] ?? 0,
    completedCount: statusMap["complete"] ?? 0,
  };
}

// Operational run facts for certification. Lab Samples are loaded by credit batch.
export async function getProductionRunsForCertification(
  ctx: OrgContext,
  runIds: string[],
  executor: Executor = db,
): Promise<ProductionRunForCertification[]> {
  requireOrgScope(ctx);
  if (runIds.length === 0) return [];

  const runs = await executor
    .select({
      ...getTableColumns(productionRuns),
      hasReadingsFile: hasUploadedProductionReadingsFile(
        ctx,
        productionRuns.id,
      ),
    })
    .from(productionRuns)
    .where(and(inArray(productionRuns.id, runIds), eq(productionRuns.organizationId, ctx.organizationId)));
  if (runs.length === 0) return [];

  return runs;
}
