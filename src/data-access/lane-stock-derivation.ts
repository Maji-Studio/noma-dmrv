import { replayFeedstockBinStock } from './feedstock-bin-ledger';
import { deletedProductIds } from './output-stock-active-movements';
/**
 * Shared per-location stock derivation for the feedstock lane, plus the
 * all-time biochar allocated to products from each source bin.
 *
 * Stock stays unclamped: a negative value is an operational reconciliation
 * signal. Callers inside a transaction must supply that transaction so every
 * source row and movement overlay is read from the same snapshot.
 */

import type { db } from "@/db";
import { numericAggregate, sumNumeric } from "@/db/aggregate";
import {
  binMovements,
  biocharProducts,
  biocharProductSourceAllocations,
  feedstocks,
  storageLocations,
  productionRunFeedstockDraws,
  productionRuns,
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { CANCELLED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import {
  and,
  eq,
  inArray,
  ne,
  notInArray,
  sql,
} from "drizzle-orm";
import { requireOrgScope } from "./utils";

export interface LaneStockDerivation {
  storageLocationId: string;
  feedstockIntakeDryKg: number;
  feedstockIntakeWetKg: number;
  feedstockConsumedWetKg: number;
  feedstockMovementDeltaKg: number;
  feedstockStockWetKg: number;
  /** Intake-moisture estimate only. Never use as an availability limit. */
  feedstockEstimatedDryKg: number | null;
  /** All-time wet biochar allocated to products from this source bin. */
  biocharAllocatedKg: number;
}

export interface DeriveLaneStockOptions {
  storageLocationIds: string[];
  excludeRunId?: string;
  excludeProductId?: string;
  /** Skip biochar-only source queries when callers need feedstock stock only. */
  lanes?: "all" | "feedstock";
  /**
   * Skip the per-bin ledger replay behind `feedstockEstimatedDryKg` (left
   * null) when the caller reads wet stock only, as Traceability does.
   */
  wetOnly?: boolean;
}

type DbReader = Pick<typeof db, "select">;

export async function deriveLaneStock(
  ctx: OrgContext,
  executor: DbReader,
  options: DeriveLaneStockOptions,
): Promise<LaneStockDerivation[]> {
  requireOrgScope(ctx);
  if (options.storageLocationIds.length === 0) return [];
  const feedstockOnly = options.lanes === "feedstock";

  const consumptionConditions = [
    inArray(
      productionRunFeedstockDraws.storageLocationId,
      options.storageLocationIds,
    ),
    eq(productionRuns.organizationId, ctx.organizationId),
    ne(productionRuns.status, CANCELLED_PRODUCTION_RUN_STATUS),
  ];
  if (options.excludeRunId) {
    consumptionConditions.push(ne(productionRuns.id, options.excludeRunId));
  }

  const sourceAllocationConditions = [
    notInArray(biocharProductSourceAllocations.biocharProductId, deletedProductIds(ctx, executor)),
    inArray(
      biocharProductSourceAllocations.sourceStorageLocationId,
      options.storageLocationIds,
    ),
    eq(
      biocharProductSourceAllocations.organizationId,
      ctx.organizationId,
    ),
  ];
  if (options.excludeProductId) {
    sourceAllocationConditions.push(
      ne(
        biocharProductSourceAllocations.biocharProductId,
        options.excludeProductId,
      ),
    );
  }

  const [
    intakeRows,
    runConsumptionRows,
    ingredientConsumptionRows,
    sourceAllocationRows,
    movementRows,
  ] =
    await Promise.all([
      executor
        .select({
          storageLocationId: feedstocks.storageLocationId,
          total: sumNumeric(
            feedstocks.massDryKg,
            sql`${feedstocks.status} = 'complete'`,
          ),
          totalWet: sumNumeric(
            feedstocks.massWetKg,
            sql`${feedstocks.status} = 'complete'`,
          ),
        })
        .from(feedstocks)
        .where(
          and(
            inArray(feedstocks.storageLocationId, options.storageLocationIds),
            eq(feedstocks.organizationId, ctx.organizationId),
          ),
        )
        .groupBy(feedstocks.storageLocationId),
      executor
        .select({
          storageLocationId: productionRunFeedstockDraws.storageLocationId,
          totalWet: sumNumeric(productionRunFeedstockDraws.wetMassKg),
        })
        .from(productionRunFeedstockDraws)
        .innerJoin(
          productionRuns,
          and(
            eq(
              productionRunFeedstockDraws.productionRunId,
              productionRuns.id,
            ),
            eq(
              productionRunFeedstockDraws.organizationId,
              ctx.organizationId,
            ),
          ),
        )
        .where(and(...consumptionConditions))
        .groupBy(productionRunFeedstockDraws.storageLocationId),
      executor
        .select({
          storageLocationId: sql<string>`ingredient.value ->> 'storageLocationId'`,
          totalWet: numericAggregate(sql<number>`
            COALESCE(
              SUM(
                CASE
                  WHEN jsonb_typeof(ingredient.value -> 'massKg') = 'number'
                    AND (ingredient.value ->> 'massKg')::numeric > 0
                  THEN (ingredient.value ->> 'massKg')::numeric
                  ELSE 0
                END
              ),
              0
            )
          `),
        })
        .from(biocharProducts)
        .innerJoin(
          sql`LATERAL jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(${biocharProducts.composition} -> 'ingredients') = 'array'
              THEN ${biocharProducts.composition} -> 'ingredients'
              ELSE '[]'::jsonb
            END
          ) AS ingredient(value)`,
          sql`true`,
        )
        .where(and(
          eq(biocharProducts.organizationId, ctx.organizationId), notInArray(biocharProducts.id, deletedProductIds(ctx, executor)),
          inArray(
            sql<string>`ingredient.value ->> 'storageLocationId'`,
            options.storageLocationIds,
          ),
          ...(options.excludeProductId
            ? [ne(biocharProducts.id, options.excludeProductId)]
            : []),
        ))
        .groupBy(sql`ingredient.value ->> 'storageLocationId'`),
      feedstockOnly
        ? Promise.resolve([])
        : executor
        .select({
          storageLocationId:
            biocharProductSourceAllocations.sourceStorageLocationId,
          total: sumNumeric(
            biocharProductSourceAllocations.allocatedWetMassKg,
          ),
        })
        .from(biocharProductSourceAllocations)
        .where(and(...sourceAllocationConditions))
        .groupBy(
          biocharProductSourceAllocations.sourceStorageLocationId,
        ),
      executor
        .select({
          storageLocationId: binMovements.storageLocationId,
          totalDeltaKg: sumNumeric(binMovements.massDeltaKg),
        })
        .from(binMovements)
        .where(
          and(
            inArray(
              binMovements.storageLocationId,
              options.storageLocationIds,
            ),
            eq(binMovements.organizationId, ctx.organizationId),
            eq(binMovements.lane, "feedstock"),
          ),
        )
        .groupBy(binMovements.storageLocationId),
    ]);

  const byLocation = new Map<string, LaneStockDerivation>(
    options.storageLocationIds.map((storageLocationId) => [
      storageLocationId,
      {
        storageLocationId,
        feedstockIntakeDryKg: 0,
        feedstockIntakeWetKg: 0,
        feedstockConsumedWetKg: 0,
        feedstockMovementDeltaKg: 0,
        feedstockStockWetKg: 0,
        feedstockEstimatedDryKg: 0,
        biocharAllocatedKg: 0,
      },
    ]),
  );

  for (const row of intakeRows) {
    const stock = row.storageLocationId
      ? byLocation.get(row.storageLocationId)
      : undefined;
    if (stock) {
      stock.feedstockIntakeDryKg = row.total;
      stock.feedstockIntakeWetKg = row.totalWet;
    }
  }
  for (const row of runConsumptionRows) {
    const stock = row.storageLocationId
      ? byLocation.get(row.storageLocationId)
      : undefined;
    if (stock) stock.feedstockConsumedWetKg = row.totalWet;
  }
  for (const row of ingredientConsumptionRows) {
    const stock = row.storageLocationId
      ? byLocation.get(row.storageLocationId)
      : undefined;
    if (stock) {
      stock.feedstockConsumedWetKg += row.totalWet;
    }
  }
  for (const row of sourceAllocationRows) {
    const stock = row.storageLocationId
      ? byLocation.get(row.storageLocationId)
      : undefined;
    if (stock) stock.biocharAllocatedKg += row.total;
  }
  for (const row of movementRows) {
    const stock = byLocation.get(row.storageLocationId);
    if (stock) stock.feedstockMovementDeltaKg = row.totalDeltaKg;
  }

  for (const stock of byLocation.values()) {
    stock.feedstockStockWetKg =
      stock.feedstockIntakeWetKg -
      stock.feedstockConsumedWetKg +
      stock.feedstockMovementDeltaKg;
  }
  if (options.wetOnly) {
    for (const stock of byLocation.values()) stock.feedstockEstimatedDryKg = null;
    return [...byLocation.values()];
  }
  const bins = await executor.select({ id: storageLocations.id }).from(storageLocations)
    .where(and(eq(storageLocations.organizationId, ctx.organizationId), eq(storageLocations.type, 'feedstock_bin'),
      inArray(storageLocations.id, options.storageLocationIds)));
  await Promise.all(bins.map(async bin => {
    const replay = await replayFeedstockBinStock(ctx, bin.id, executor, {
      excludeProductId: options.excludeProductId, excludeRunId: options.excludeRunId,
    });
    byLocation.get(bin.id)!.feedstockEstimatedDryKg = replay.remainingDryKg;
  }));

  return [...byLocation.values()];
}
