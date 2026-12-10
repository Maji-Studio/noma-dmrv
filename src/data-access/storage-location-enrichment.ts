import { deletedProductIds } from './output-stock-active-movements';
import { getOutputBinStocks, type OutputBinStock } from './output-stock';
import type { StorageLocationLaneSummary } from "./storage-location-lane-summary";
/**
 * Storage Location Enrichment
 *
 * Derives per-lane inventory (feedstock / biochar / product) for a set of
 * storage-location rows by aggregating the source-of-truth entities, then
 * overlaying the signed sum of manual reconciliation movements (issue #194).
 *
 * Split out of `storage-locations.ts` to keep both files well under the 1000-line
 * cap and to give the movement overlay a natural home. The derived stock is
 * intentionally NOT clamped at zero: a negative lane means physical draws +
 * losses have outrun recorded intake, and the UI surfaces that as a
 * "needs reconciliation" signal rather than hiding it.
 */

import { PURE_BIOCHAR_LABEL } from "@/config/product-labels";
import { db } from "@/db";
import {
  countRows,
  numericAggregate,
  sumNumeric,
} from "@/db/aggregate";
import { deliveryLines,
  applications,
  binMovements,
  biocharProducts,
  feedstocks,
  feedstockTypes,
  formulations,
  productionRuns,
  type StorageLocation
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { notInArray, and, count, eq, inArray, sql } from "drizzle-orm";
import {
  productDryBiocharKgSql,
  productWetMassKgSql,
} from "./biochar-product-source-mass";
import { deriveLaneStock } from "./lane-stock-derivation";
import { requireOrgScope } from "./utils";
import { FAILED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import { FAILED_RUN_OUTPUT_ACTIVITY_LABEL, RUN_OUTPUT_ACTIVITY_LABEL } from "@/lib/mass-moisture";

// ============================================
// Types
// ============================================

export interface StorageLocationLastActivity {
  type: "in" | "out";
  date: Date;
  massKg: number;
  massDryKg: number | null;
  label: string;
}

export interface StorageLocationWithFacility extends StorageLocation {
  facilityCode: string;
  facilityName: string;
  feedstockTypeName: string | null;
  formulationName: string | null;
  feedstockInventory: {
    batchCount: number;
    pendingBatchCount: number;
    feedstockTypes: string[];
    currentWetMassKg: number;
    estimatedDryMassKg: number | null;
    pendingWetMassKg: number;
    estimatedMoisturePercent: number | null;
  };
  biocharInventory: {
    productionRunCount: number;
    currentMassKg: number | null;
    dryMassKg?: number | null;
    allocatedToProductsKg: number;
    downstreamFormulations: string[];
  };
  productInventory: {
    batchCount: number;
    currentMassKg: number | null;
    dryMassKg?: number | null;
    biocharEquivalentKg: number;
    formulationNames: string[];
    appliedApplicationCount: number;
    appliedDryMassKg: number;
    lastAppliedAt: Date | null;
  };
  lastActivity: StorageLocationLastActivity | null;
}

export interface PaginatedStorageLocations {
  items: StorageLocationWithFacility[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  laneSummary: StorageLocationLaneSummary;
}

export type BaseStorageLocationRow = {
  version: number;
  id: string;
  organizationId: string;
  code: string;
  name: string;
  type: StorageLocation["type"];
  uncarbonized: boolean;
  capacityKg: number | null;
  storageMethod: string | null;
  storageDescription: string | null;
  feedstockTypeId: string | null;
  formulationId: string | null;
  stockMode: StorageLocation["stockMode"];
  drawOrder: StorageLocation["drawOrder"];
  facilityId: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  facilityCode: string | null;
  facilityName: string | null;
  feedstockTypeName: string | null;
  formulationName: string | null;
};

function splitAggregateLabels(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean);
}

export async function enrichStorageLocationRows(
  ctx: OrgContext,
  rows: BaseStorageLocationRow[]
): Promise<StorageLocationWithFacility[]> {
  requireOrgScope(ctx);

  const storageLocationIds = rows.map((row) => row.id);
  const storageLocationIdsSql = sql.join(
    storageLocationIds.map((id) => sql`${id}`),
    sql`, `
  );

  // Run all enrichment queries in parallel
  const [
    feedstockInventoryRows,
    biocharOutputRows,
    sourceDownstreamProductRows,
    productInventoryRows,
    productApplicationRows,
    lastActivityRows,
    laneStockRows,
    outputStocks,
  ] = storageLocationIds.length > 0
    ? await db.transaction(async (tx) => Promise.all([
        tx
          .select({
            storageLocationId: feedstocks.storageLocationId,
            batchCount: countRows(sql`${feedstocks.status} = 'complete'`),
            pendingBatchCount: countRows(
              sql`${feedstocks.status} = 'missing_data'`,
            ),
            feedstockTypes: sql<string | null>`
              string_agg(DISTINCT ${feedstockTypes.name}, ', ' ORDER BY ${feedstockTypes.name})
            `,
            totalWetKg: sumNumeric(
              feedstocks.massWetKg,
              sql`${feedstocks.status} = 'complete'`,
            ),
            pendingWetKg: sumNumeric(
              feedstocks.massWetKg,
              sql`${feedstocks.status} = 'missing_data'`,
            ),
          })
          .from(feedstocks)
          .leftJoin(
            feedstockTypes,
            and(
              eq(feedstocks.feedstockTypeId, feedstockTypes.id),
              eq(feedstockTypes.organizationId, ctx.organizationId),
            ),
          )
          .where(
            and(
              inArray(feedstocks.storageLocationId, storageLocationIds),
              eq(feedstocks.organizationId, ctx.organizationId),
            ),
          )
          .groupBy(feedstocks.storageLocationId),
        tx
          .select({
            storageLocationId: productionRuns.biocharStorageLocationId,
            productionRunCount: count(),
          })
          .from(productionRuns)
          .where(
            and(
              inArray(productionRuns.biocharStorageLocationId, storageLocationIds),
              eq(productionRuns.organizationId, ctx.organizationId),
            ),
          )
          .groupBy(productionRuns.biocharStorageLocationId),
        tx
          .select({
            storageLocationId:
              biocharProducts.sourceBiocharStorageLocationId,
            downstreamFormulations: sql<string | null>`
              string_agg(
                DISTINCT COALESCE(${formulations.name}, ${PURE_BIOCHAR_LABEL}),
                ', '
              )
            `,
          })
          .from(biocharProducts)
          .leftJoin(
            formulations,
            and(
              eq(biocharProducts.formulationId, formulations.id),
              eq(formulations.organizationId, ctx.organizationId),
            ),
          )
          .where(
            and(
              inArray(
                biocharProducts.sourceBiocharStorageLocationId,
                storageLocationIds,
              ),
              eq(biocharProducts.organizationId, ctx.organizationId),
              notInArray(biocharProducts.id, deletedProductIds(ctx, tx)),
            ),
          )
          .groupBy(biocharProducts.sourceBiocharStorageLocationId),
        tx
          .select({
            storageLocationId: biocharProducts.storageLocationId,
            batchCount: count(),
            currentMassKg: sumNumeric(
              productWetMassKgSql(
                biocharProducts.massKg,
                biocharProducts.waterAddedKg,
              ),
            ),
            // Source columns are NOT NULL, so a sum of 0 means nothing was received.
            biocharEquivalentKg: numericAggregate(sql<number>`
              COALESCE(
                SUM(
                  ${productDryBiocharKgSql(
                    biocharProducts.id,
                    biocharProducts.massKg,
                    biocharProducts.moistureContentPercent,
                    biocharProducts.composition,
                    ctx.organizationId,
                  )}
                ),
                0
              )
            `),
            formulationNames: sql<string | null>`
              string_agg(DISTINCT ${formulations.name}, ', ' ORDER BY ${formulations.name})
            `,
          })
          .from(biocharProducts)
          .leftJoin(
            formulations,
            and(
              eq(biocharProducts.formulationId, formulations.id),
              eq(formulations.organizationId, ctx.organizationId),
            ),
          )
          .where(
            and(
              inArray(biocharProducts.storageLocationId, storageLocationIds),
              eq(biocharProducts.organizationId, ctx.organizationId),
              notInArray(biocharProducts.id, deletedProductIds(ctx, tx)),
            ),
          )
          .groupBy(biocharProducts.storageLocationId),
        tx.select({ storageLocationId: deliveryLines.storageLocationId, appliedApplicationCount: count(),
          appliedDryMassKg: numericAggregate(sql<number>`COALESCE(SUM(COALESCE(${applications.biocharAppliedDryTons}, 0) * 1000), 0)`),
          lastAppliedAt: sql<Date | null>`MAX(${applications.applicationDate})`.mapWith(applications.applicationDate) })
          .from(applications).innerJoin(deliveryLines, and(eq(deliveryLines.id, applications.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId)))
          .where(and(eq(applications.organizationId, ctx.organizationId), eq(applications.status, "applied"), inArray(deliveryLines.storageLocationId, storageLocationIds)))
          .groupBy(deliveryLines.storageLocationId),
        tx.execute<{
          storage_location_id: string;
          activity_type: "in" | "out";
          activity_date: Date;
          mass_kg: number | null;
          mass_dry_kg: number | null;
          label: string;
        }>(sql`
          WITH events AS (
            SELECT
              fs.storage_location_id,
              'in' as activity_type,
              fs.created_at,
              fs.mass_wet_kg as mass_kg,
              fs.mass_dry_kg,
              'Feedstock received' as label,
              0::bigint as posting_sequence,
              'feedstock:' || fs.id::text as event_key
            FROM feedstocks fs WHERE fs.organization_id = ${ctx.organizationId} AND fs.storage_location_id IN (${storageLocationIdsSql})
            UNION ALL
            SELECT
              prfd.storage_location_id,
              'out',
              pr.created_at,
              prfd.wet_mass_kg as mass_kg,
              CASE
                WHEN pr.feedstock_moisture_percent IS NULL THEN NULL
                ELSE ROUND(
                  (prfd.wet_mass_kg * (1 - pr.feedstock_moisture_percent / 100.0))::numeric,
                  3
                )
              END as mass_dry_kg,
              'Feedstock used',
              0::bigint,
              'draw:' || prfd.id::text
            FROM production_run_feedstock_draws prfd
            JOIN production_runs pr
              ON pr.id = prfd.production_run_id
              AND pr.organization_id = ${ctx.organizationId}
            WHERE pr.organization_id = ${ctx.organizationId}
              AND prfd.organization_id = ${ctx.organizationId}
              AND pr.status <> 'cancelled'
              AND prfd.storage_location_id IN (${storageLocationIdsSql})
            UNION ALL
            SELECT
              pr.biochar_storage_location_id,
              'in',
              pr.created_at,
              pr.biochar_output_kg,
              pr.biochar_dry_mass_kg,
              CASE WHEN pr.status = ${FAILED_PRODUCTION_RUN_STATUS} THEN ${FAILED_RUN_OUTPUT_ACTIVITY_LABEL}::text ELSE ${RUN_OUTPUT_ACTIVITY_LABEL}::text END,
              0::bigint,
              'production:' || pr.id::text
            FROM production_runs pr WHERE pr.organization_id = ${ctx.organizationId} AND pr.biochar_storage_location_id IN (${storageLocationIdsSql})
            UNION ALL
            SELECT
              bp.source_biochar_storage_location_id,
              'out',
              bp.created_at,
              SUM(bpsa.allocated_wet_mass_kg),
              SUM(bpsa.allocated_dry_mass_kg),
              COALESCE(f.name, ${PURE_BIOCHAR_LABEL}),
              0::bigint,
              'product-out:' || bp.id::text
            FROM biochar_products bp
            LEFT JOIN biochar_product_source_allocations bpsa
              ON bpsa.biochar_product_id = bp.id
              AND bpsa.organization_id = ${ctx.organizationId}
              AND bpsa.source_storage_location_id = bp.source_biochar_storage_location_id
            LEFT JOIN formulations f
              ON bp.formulation_id = f.id
              AND f.organization_id = ${ctx.organizationId}
            WHERE bp.organization_id = ${ctx.organizationId}
              AND bp.source_biochar_storage_location_id IN (${storageLocationIdsSql})
            GROUP BY
              bp.source_biochar_storage_location_id,
              bp.id,
              bp.created_at,
              f.name
            UNION ALL
            SELECT
              bp.storage_location_id,
              'in',
              bp.created_at,
              ${productWetMassKgSql(
                sql.raw("bp.mass_kg"),
                sql.raw("bp.water_added_kg"),
              )},
              ${productDryBiocharKgSql(
                sql.raw("bp.id"),
                sql.raw("bp.mass_kg"),
                sql.raw("bp.moisture_content_percent"),
                sql.raw("bp.composition"),
                ctx.organizationId,
              )},
              COALESCE(f.name, ${PURE_BIOCHAR_LABEL}),
              0::bigint,
              'product-in:' || bp.id::text
            FROM biochar_products bp
            LEFT JOIN formulations f
              ON bp.formulation_id = f.id
              AND f.organization_id = ${ctx.organizationId}
            WHERE bp.organization_id = ${ctx.organizationId}
              AND bp.storage_location_id IN (${storageLocationIdsSql})
            UNION ALL
            SELECT
              ${binMovements.storageLocationId},
              CASE WHEN ${binMovements.massDeltaKg} >= 0 THEN 'in' ELSE 'out' END,
              ${binMovements.createdAt},
              ABS(${binMovements.massDeltaKg}),
              NULL,
              CASE
                WHEN ${binMovements.lane} = 'feedstock'
                  AND EXISTS (
                    SELECT 1 FROM bin_movements original
                    WHERE original.id = ${binMovements.correctsMovementId}
                      AND original.organization_id = ${ctx.organizationId}
                      AND original.storage_location_id = ${binMovements.storageLocationId}
                      AND original.lane = 'feedstock'
                      AND original.movement_type = 'loss'
                  )
                THEN CASE WHEN ${binMovements.movementType} = 'loss'
                  THEN 'Lost mass corrected' ELSE 'Lost mass deleted' END
                WHEN ${binMovements.movementType} = 'loss' THEN 'Recorded loss'
                ELSE 'Stock-take adjustment'
              END,
              ${binMovements.postingSequence},
              'movement:' || ${binMovements.id}::text
            FROM ${binMovements}
            WHERE ${binMovements.organizationId} = ${ctx.organizationId}
              AND ${binMovements.storageLocationId} IN (${storageLocationIdsSql})
          )
          SELECT DISTINCT ON (events.storage_location_id)
            events.storage_location_id,
            events.activity_type,
            events.created_at as activity_date,
            events.mass_kg,
            events.mass_dry_kg,
            events.label
          FROM events
          WHERE events.storage_location_id IS NOT NULL
          -- Replacements are inserted after reversals with the same created_at.
          -- Their bigserial posting sequence, unlike random UUIDs, preserves that order.
          ORDER BY events.storage_location_id, events.created_at DESC,
            events.posting_sequence DESC, events.event_key DESC
        `),
        // Enrichment also needs the source-allocation aggregate from the biochar lane.
        deriveLaneStock(ctx, tx, { storageLocationIds }),
        // Output-bin stock reads the same snapshot as every other figure
        // here, in one batch for the whole page.
        getOutputBinStocks(
          ctx,
          rows.filter((row) => row.type !== "feedstock_bin").map((row) => row.id),
          tx,
        ),
      ]), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      })
    : [
        [],
        [],
        [],
        [],
        [],
        {
          rows: [] as Array<{
            storage_location_id: string;
            activity_type: "in" | "out";
            activity_date: Date;
            mass_kg: number | null;
            mass_dry_kg: number | null;
            label: string;
          }>,
        },
        [],
        new Map<string, OutputBinStock>(),
      ];

  const lastActivityMap = new Map(
    lastActivityRows.rows.map((row) => [
      row.storage_location_id,
      {
        type: row.activity_type,
        date: new Date(row.activity_date),
        massKg: Number(row.mass_kg ?? 0),
        massDryKg:
          row.mass_dry_kg == null ? null : Number(row.mass_dry_kg),
        label: row.label,
      },
    ])
  );

  const feedstockInventoryMap = new Map(
    feedstockInventoryRows.map((row) => [row.storageLocationId ?? "", row])
  );
  const biocharOutputMap = new Map(
    biocharOutputRows.map((row) => [row.storageLocationId ?? "", row])
  );
  const downstreamFormulationsByLocation = new Map<string, Set<string>>();
  for (const allocationRow of sourceDownstreamProductRows) {
    if (!allocationRow.storageLocationId) continue;
    const labels =
      downstreamFormulationsByLocation.get(allocationRow.storageLocationId) ??
      new Set<string>();
    for (const label of splitAggregateLabels(
      allocationRow.downstreamFormulations,
    )) {
      labels.add(label);
    }
    downstreamFormulationsByLocation.set(
      allocationRow.storageLocationId,
      labels,
    );
  }
  const productInventoryMap = new Map(
    productInventoryRows.map((row) => [row.storageLocationId ?? "", row])
  );
  const productApplicationMap = new Map(
    productApplicationRows
      .filter((row) => row.storageLocationId != null)
      .map((row) => [row.storageLocationId, row])
  );
  const laneStockMap = new Map(
    laneStockRows.map((row) => [row.storageLocationId, row]),
  );

  return rows.map((row) => {
    const feedstockInventoryRow = feedstockInventoryMap.get(row.id);
    const laneStock = laneStockMap.get(row.id);
    const pendingWetKg = feedstockInventoryRow?.pendingWetKg ?? 0;
    // Unclamped wet intake minus wet withdrawals plus wet movements. A negative
    // result is a real reconciliation signal rather than a value to hide.
    const currentWetMassKg = laneStock?.feedstockStockWetKg ?? 0;
    const estimatedDryMassKg = laneStock?.feedstockEstimatedDryKg ?? null;
    // The moisture-ratio clamp stays — it bounds a ratio to [0, 1], it is not a
    // stock clamp.
    const moistureRatio =
      currentWetMassKg > 0 && estimatedDryMassKg != null
        ? Math.max(
            0,
            Math.min(
              1,
              (currentWetMassKg - estimatedDryMassKg) / currentWetMassKg,
            ),
          )
        : null;

    const biocharOutputRow = biocharOutputMap.get(row.id);
    const allocatedKg = laneStock?.biocharAllocatedKg ?? 0;

    const productInventoryRow = productInventoryMap.get(row.id);
    const productApplicationRow = productApplicationMap.get(row.id);
    const outputStock = outputStocks.get(row.id);

    return {
      ...row,
      facilityCode: row.facilityCode ?? "",
      facilityName: row.facilityName ?? "",
      feedstockInventory: {
        batchCount: feedstockInventoryRow?.batchCount ?? 0,
        pendingBatchCount: feedstockInventoryRow?.pendingBatchCount ?? 0,
        feedstockTypes: splitAggregateLabels(feedstockInventoryRow?.feedstockTypes ?? null),
        currentWetMassKg,
        estimatedDryMassKg,
        pendingWetMassKg: pendingWetKg,
        estimatedMoisturePercent:
          moistureRatio != null ? moistureRatio * 100 : null,
      },
      biocharInventory: {
        productionRunCount: Number(biocharOutputRow?.productionRunCount ?? 0),
        // Unclamped, movement-inclusive (see currentWetMassKg above).
        currentMassKg: outputStock?.estimatedWetMassKg ?? null,
        dryMassKg: outputStock?.availableDryKg ?? null,
        allocatedToProductsKg: allocatedKg,
        downstreamFormulations: [
          ...(downstreamFormulationsByLocation.get(row.id) ?? []),
        ].sort(),
      },
      productInventory: {
        batchCount: Number(productInventoryRow?.batchCount ?? 0),
        currentMassKg: outputStock?.estimatedWetMassKg ?? null,
        dryMassKg: outputStock?.availableDryKg ?? null,
        biocharEquivalentKg: productInventoryRow?.biocharEquivalentKg ?? 0,
        formulationNames: splitAggregateLabels(
          productInventoryRow?.formulationNames ?? null
        ),
        appliedApplicationCount: Number(
          productApplicationRow?.appliedApplicationCount ?? 0
        ),
        appliedDryMassKg: productApplicationRow?.appliedDryMassKg ?? 0,
        lastAppliedAt: productApplicationRow?.lastAppliedAt
          ? new Date(productApplicationRow.lastAppliedAt)
          : null,
      },
      lastActivity: lastActivityMap.get(row.id) ?? null,
    };
  });
}
