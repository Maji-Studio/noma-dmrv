/**
 * Chain of custody — storage bins on the lineage.
 *
 * Material passes through bins between the lineage's records. Every link here
 * is read from a column that records it; none is inferred:
 *
 * - intake → feedstock bin: `feedstocks.storage_location_id`
 * - feedstock bin → run: `production_run_feedstock_draws` (wet kg per run and bin)
 * - run → biochar bin: `production_runs.biochar_storage_location_id` (Complete
 *   runs in untagged bins, Failed runs in Uncarbonized bins)
 * - biochar bin → product: `biochar_product_source_allocations.source_storage_location_id`
 *   (per product and run, with the drawn wet and dry kg)
 * - product → product bin: `biochar_products.storage_location_id`
 * - product bin → delivery: `delivery_lines.storage_location_id`, the bin the
 *   output ledger (`output_stock_allocations`) drew the shipment from
 *
 * Which intakes a run's draw took from a feedstock bin is the one derived link
 * (`production_run_feedstocks`, replayed from the bin's draw method); the
 * graph keeps drawing it dashed.
 *
 * The loader is set-based (a fixed number of queries whatever the lineage
 * size) and reads on the caller's executor, so the roll-up shares its
 * snapshot. The appliers are pure: they stamp the bin ids onto an already
 * resolved chain and attach the bins it references.
 */
import { PURE_BIOCHAR_LABEL } from "@/config/product-labels";
import { db, type DbTransaction } from "@/db";
import {
  biocharProductSourceAllocations,
  biocharProducts,
  feedstockTypes,
  feedstocks,
  formulations,
  productionRunFeedstockDraws,
  productionRuns,
  storageLocations,
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { logger, sanitizeErrorMessage } from "@/lib/log";
import { SafeError } from "@/lib/errors";
import { recordHref } from "@/lib/record-links";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import {
  productDryBiocharKgSql,
  productWetMassKgSql,
} from "./biochar-product-source-mass";
import type {
  ChainBiocharProductLineage,
  ChainDeliveryLine,
  ChainDeliveryLineage,
  ChainOfCustodyData,
  ChainRecordedMass,
  ChainSourceLineage,
} from "./chain-of-custody";
import type { ChainRunRollForward } from "./chain-of-custody-roll-forward";
import type { CreditBatchLineageFacts } from "./credit-batch-lineage-types";
import { readDeliveryTraceLines } from "./delivery-trace-lines";
import { getDeliveryAllocationProvenance } from "./delivery-allocation-provenance";
import { deriveLaneStock } from "./lane-stock-derivation";
import { getOutputBinStocks, type OutputBinStock } from "./output-stock";
import { requireOrgScope } from "./utils";

type Executor = DbTransaction | typeof db;

export type ChainStorageBinType = "feedstock_bin" | "biochar_bin" | "product_bin";

/** A storage bin the lineage's material passed through. */
export interface ChainStorageBinLineage {
  id: string;
  code: string;
  /** What every list shows for a bin. */
  name: string;
  binType: ChainStorageBinType;
  /** Biochar bins only: holds the output of Failed runs. */
  uncarbonized: boolean;
  /**
   * Output bins: `split` (sub-bins) or `mix` (one pile). Feedstock bins use
   * the same column for their draw method: `split` = in order, `mix` = mass
   * weighted.
   */
  stockMode: "split" | "mix";
  /** Feedstock bins: the feedstock type the bin holds; null until its first intake. */
  feedstockTypeName: string | null;
  /** Product bins: the formulation; null = pure biochar (or not claimed yet). */
  formulationName: string | null;
  /** Plain words for what the bin holds, built from the fields above. */
  holds: string;
  archived: boolean;
  /**
   * Stock now, not when this lineage passed through. Wet kg; null when it
   * cannot be read (an output bin with unresolved layers).
   */
  currentWetMassKg: number | null;
  /**
   * Output bins: dry biochar available now. Always null for feedstock bins:
   * their stock is wet kg only (GLOSSARY "Feedstock wet stock").
   */
  currentDryMassKg: number | null;
  /** The bin on its list, on its own facility. */
  href: string;
}

/** A run's recorded withdrawal from one feedstock bin. */
export interface ChainFeedstockDraw {
  binId: string;
  wetMassKg: number;
}

/** What a product put into its own bin: the whole product, wet, and its dry biochar. */
export interface ChainProductPlacement {
  binId: string;
  wetMassKg: number | null;
  dryBiocharKg: number | null;
}

/** Bin links and records for a set of lineage records, keyed by record id. */
export interface LineageBinFacts {
  bins: Record<string, ChainStorageBinLineage>;
  /** Feedstock (intake) id → the bin it was received into. */
  feedstockBinIds: Record<string, string>;
  /** Run id → its recorded feedstock draws, by bin. */
  runFeedstockDraws: Record<string, ChainFeedstockDraw[]>;
  /** Run id → the biochar bin its output was posted to. */
  runOutputBinIds: Record<string, string>;
  /** `${productId}:${runId}` → the bin the product drew that run's biochar from. */
  productSourceBinIds: Record<string, string>;
  /** Product id → its own bin and what it put there. */
  productPlacements: Record<string, ChainProductPlacement>;
  /** The orders and source bins on each trip, in display order. */
  deliveryLines: Record<string, ChainDeliveryLine[]>;
  /**
   * `${productId}:${runId}` → what the product recorded drawing from the run
   * (`biochar_product_source_allocations`), as a roll-forward reads it.
   */
  productRunDraws: Record<string, ChainRecordedMass>;
  /**
   * `${lineId}:${productId}:${runId}` → the run's net share of the
   * delivery's product (saved delivery provenance), as a roll-forward reads
   * it. Empty when the provenance cannot be read.
   */
  deliveryRunShipments: Record<string, ChainRecordedMass>;
}

export interface LineageBinKeys {
  feedstockIds: string[];
  runIds: string[];
  productIds: string[];
  deliveryIds: string[];
}

export const EMPTY_LINEAGE_BIN_FACTS: LineageBinFacts = {
  bins: {},
  feedstockBinIds: {},
  runFeedstockDraws: {},
  runOutputBinIds: {},
  productSourceBinIds: {},
  productPlacements: {},
  deliveryLines: {},
  productRunDraws: {},
  deliveryRunShipments: {},
};

/** An Uncarbonized bin's contents never count as biochar (GLOSSARY "Uncarbonized bin"). */
const UNCARBONIZED_MATERIAL_LABEL = "Uncarbonized material";
const BIOCHAR_LABEL = "Biochar";
const UNSET_FEEDSTOCK_LABEL = "No feedstock yet";

const uniqueSorted = (values: Iterable<string>) => [...new Set(values)].sort();
const sourceBinKey = (productId: string, runId: string) => `${productId}:${runId}`;
const shipmentKey = (lineId: string, productId: string, runId: string) => `${lineId}:${productId}:${runId}`;

function holdsLabel(bin: {
  type: ChainStorageBinType;
  uncarbonized: boolean;
  feedstockTypeName: string | null;
  formulationName: string | null;
}): string {
  if (bin.type === "feedstock_bin") return bin.feedstockTypeName ?? UNSET_FEEDSTOCK_LABEL;
  if (bin.type === "biochar_bin") return bin.uncarbonized ? UNCARBONIZED_MATERIAL_LABEL : BIOCHAR_LABEL;
  return bin.formulationName ?? PURE_BIOCHAR_LABEL;
}

/** Every record id a batch's lineage facts reach, for one bin read. */
export function lineageBinKeysFromFacts(facts: readonly CreditBatchLineageFacts[]): LineageBinKeys {
  const feedstockIds: string[] = [];
  const runIds: string[] = [];
  const productIds: string[] = [];
  const deliveryIds: string[] = [];
  for (const batch of facts) {
    for (const run of batch.runs) {
      runIds.push(run.id);
      feedstockIds.push(...run.feedstocks.map((feedstock) => feedstock.id));
    }
    for (const application of batch.applications) {
      productIds.push(application.biocharProduct.id);
      deliveryIds.push(application.delivery.id);
    }
    for (const products of Object.values(batch.runForwards ?? {})) {
      for (const product of products) {
        productIds.push(product.id);
        deliveryIds.push(...product.deliveries.map((delivery) => delivery.id));
      }
    }
  }
  return {
    feedstockIds: uniqueSorted(feedstockIds),
    runIds: uniqueSorted(runIds),
    productIds: uniqueSorted(productIds),
    deliveryIds: uniqueSorted(deliveryIds),
  };
}

/** Every record id one application's chain reaches. */
export function lineageBinKeysFromChain(chain: ChainOfCustodyData): LineageBinKeys {
  const sources = chain.products?.flatMap((product) => product.sources) ?? chain.sources ?? [];
  const products = chain.products?.map((product) => product.product) ??
    (chain.biocharProduct ? [chain.biocharProduct] : []);
  return {
    feedstockIds: uniqueSorted([
      ...chain.feedstocks.map((feedstock) => feedstock.id),
      ...sources.flatMap((source) => source.feedstocks.map((feedstock) => feedstock.id)),
    ]),
    runIds: uniqueSorted(sources.map((source) => source.productionRun.id)),
    productIds: uniqueSorted(products.map((product) => product.id)),
    deliveryIds: [chain.delivery.id],
  };
}

export async function loadLineageBinFactsWithExecutor(
  ctx: OrgContext,
  keys: LineageBinKeys,
  executor: Executor,
): Promise<LineageBinFacts> {
  requireOrgScope(ctx);
  const { feedstockIds, runIds, productIds, deliveryIds } = keys;
  const [feedstockRows, drawRows, runRows, sourceRows, productRows, deliveryRows] = await Promise.all([
    feedstockIds.length
      ? executor
          .select({ id: feedstocks.id, binId: feedstocks.storageLocationId })
          .from(feedstocks)
          .where(and(inArray(feedstocks.id, feedstockIds), eq(feedstocks.organizationId, ctx.organizationId)))
      : [],
    runIds.length
      ? executor
          .select({
            runId: productionRunFeedstockDraws.productionRunId,
            binId: productionRunFeedstockDraws.storageLocationId,
            wetMassKg: productionRunFeedstockDraws.wetMassKg,
          })
          .from(productionRunFeedstockDraws)
          .where(and(
            inArray(productionRunFeedstockDraws.productionRunId, runIds),
            eq(productionRunFeedstockDraws.organizationId, ctx.organizationId),
          ))
      : [],
    runIds.length
      ? executor
          .select({ id: productionRuns.id, binId: productionRuns.biocharStorageLocationId })
          .from(productionRuns)
          .where(and(
            inArray(productionRuns.id, runIds),
            isNotNull(productionRuns.biocharStorageLocationId),
            eq(productionRuns.organizationId, ctx.organizationId),
          ))
      : [],
    productIds.length
      ? executor
          .select({
            productId: biocharProductSourceAllocations.biocharProductId,
            runId: biocharProductSourceAllocations.productionRunId,
            binId: biocharProductSourceAllocations.sourceStorageLocationId,
            wetMassKg: biocharProductSourceAllocations.allocatedWetMassKg,
            dryMassKg: biocharProductSourceAllocations.allocatedDryMassKg,
          })
          .from(biocharProductSourceAllocations)
          .where(and(
            inArray(biocharProductSourceAllocations.biocharProductId, productIds),
            eq(biocharProductSourceAllocations.organizationId, ctx.organizationId),
          ))
      : [],
    productIds.length
      ? executor
          .select({
            id: biocharProducts.id,
            binId: biocharProducts.storageLocationId,
            wetMassKg: productWetMassKgSql(biocharProducts.massKg, biocharProducts.waterAddedKg),
            dryBiocharKg: productDryBiocharKgSql(
              biocharProducts.id,
              biocharProducts.massKg,
              biocharProducts.moistureContentPercent,
              biocharProducts.composition,
              ctx.organizationId,
            ),
          })
          .from(biocharProducts)
          .where(and(inArray(biocharProducts.id, productIds), eq(biocharProducts.organizationId, ctx.organizationId)))
      : [],
    readDeliveryTraceLines(ctx, deliveryIds, executor),
  ]);

  const binIds = uniqueSorted([
    ...feedstockRows.map((row) => row.binId),
    ...drawRows.map((row) => row.binId),
    ...runRows.flatMap((row) => (row.binId ? [row.binId] : [])),
    ...sourceRows.map((row) => row.binId),
    ...productRows.map((row) => row.binId),
    ...deliveryRows.map((row) => row.binId),
  ]);
  const binRows = binIds.length
    ? await executor
        .select({
          id: storageLocations.id,
          code: storageLocations.code,
          name: storageLocations.name,
          type: storageLocations.type,
          uncarbonized: storageLocations.uncarbonized,
          stockMode: storageLocations.stockMode,
          facilityId: storageLocations.facilityId,
          archivedAt: storageLocations.archivedAt,
          feedstockTypeName: feedstockTypes.name,
          formulationName: formulations.name,
        })
        .from(storageLocations)
        .leftJoin(feedstockTypes, and(
          eq(storageLocations.feedstockTypeId, feedstockTypes.id),
          eq(feedstockTypes.organizationId, ctx.organizationId),
        ))
        .leftJoin(formulations, and(
          eq(storageLocations.formulationId, formulations.id),
          eq(formulations.organizationId, ctx.organizationId),
        ))
        .where(and(inArray(storageLocations.id, binIds), eq(storageLocations.organizationId, ctx.organizationId)))
    : [];
  const feedstockBinIds = binRows.filter((bin) => bin.type === "feedstock_bin").map((bin) => bin.id);
  const outputBinIds = binRows.filter((bin) => bin.type !== "feedstock_bin").map((bin) => bin.id);
  const [laneStocks, outputStocks, shipments] = await Promise.all([
    // Wet stock only: the sheet never shows a feedstock bin's dry estimate.
    deriveLaneStock(ctx, executor, { storageLocationIds: feedstockBinIds, lanes: "feedstock", wetOnly: true }),
    readOutputStocksForTrace(ctx, outputBinIds, executor),
    readShipmentsForTrace(ctx, deliveryIds, executor),
  ]);
  const feedstockStockByBin = new Map(laneStocks.map((stock) => [stock.storageLocationId, stock]));

  // A link only counts when its bin was read in this organization.
  const known = new Set(binRows.map((bin) => bin.id));
  const bins: Record<string, ChainStorageBinLineage> = {};
  for (const bin of binRows) {
    const outputStock = outputStocks.get(bin.id);
    bins[bin.id] = {
      id: bin.id,
      code: bin.code,
      name: bin.name,
      binType: bin.type,
      uncarbonized: bin.uncarbonized,
      stockMode: bin.stockMode,
      feedstockTypeName: bin.feedstockTypeName,
      formulationName: bin.formulationName,
      holds: holdsLabel(bin),
      archived: bin.archivedAt != null,
      currentWetMassKg: bin.type === "feedstock_bin"
        ? (feedstockStockByBin.get(bin.id)?.feedstockStockWetKg ?? null)
        : (outputStock?.estimatedWetMassKg ?? null),
      currentDryMassKg: bin.type === "feedstock_bin" ? null : (outputStock?.availableDryKg ?? null),
      href: recordHref("storageBin", bin.id, { facilityId: bin.facilityId }),
    };
  }

  const runFeedstockDraws: Record<string, ChainFeedstockDraw[]> = {};
  for (const row of drawRows) {
    if (!known.has(row.binId)) continue;
    (runFeedstockDraws[row.runId] ??= []).push({ binId: row.binId, wetMassKg: row.wetMassKg });
  }
  for (const draws of Object.values(runFeedstockDraws)) draws.sort((a, b) => a.binId.localeCompare(b.binId));

  const pick = <T extends { binId: string | null }>(rows: T[], key: (row: T) => string) =>
    Object.fromEntries(rows.flatMap((row) => (row.binId && known.has(row.binId) ? [[key(row), row.binId]] : [])));

  const linesByTrip: Record<string, ChainDeliveryLine[]> = {};
  for (const { deliveryId, order, ...line } of deliveryRows) {
    (linesByTrip[deliveryId] ??= []).push({ ...line, order: { ...order, href: "/orders" } });
  }
  return {
    bins,
    feedstockBinIds: pick(feedstockRows, (row) => row.id),
    runFeedstockDraws,
    runOutputBinIds: pick(runRows, (row) => row.id),
    productSourceBinIds: pick(sourceRows, (row) => sourceBinKey(row.productId, row.runId)),
    productPlacements: Object.fromEntries(productRows.flatMap((row) => known.has(row.binId)
      ? [[row.id, { binId: row.binId, wetMassKg: numberOrNull(row.wetMassKg), dryBiocharKg: numberOrNull(row.dryBiocharKg) }]]
      : [])),
    deliveryLines: linesByTrip,
    productRunDraws: Object.fromEntries(sourceRows.map((row) => [
      sourceBinKey(row.productId, row.runId),
      { wetKg: numberOrNull(row.wetMassKg), dryKg: numberOrNull(row.dryMassKg) },
    ])),
    deliveryRunShipments: Object.fromEntries(shipments
      // A roll-forward keeps only shares that moved mass; so does this.
      .filter((share) => share.dryMassKg > 0 || share.wetMassKg > 0)
      .map((share) => [
        shipmentKey(share.deliveryLineId, share.biocharProductId, share.productionRunId),
        { wetKg: share.wetMassKg, dryKg: share.dryMassKg },
      ])),
  };
}

/**
 * The run shares of the lineage's deliveries, read from saved provenance as
 * the roll-forward reads them. A delivery whose saved allocations do not
 * balance (an older shipment) leaves its recorded shares out instead of
 * failing the trace: the applied share still shows.
 */
async function readShipmentsForTrace(
  ctx: OrgContext,
  deliveryIds: string[],
  executor: Executor,
): Promise<Awaited<ReturnType<typeof getDeliveryAllocationProvenance>>> {
  requireOrgScope(ctx);
  if (deliveryIds.length === 0) return [];
  try {
    return await getDeliveryAllocationProvenance(ctx, deliveryIds, executor);
  } catch (error) {
    if (!(error instanceof SafeError)) throw error;
    logger.warn(
      { organizationId: ctx.organizationId, deliveryIds, errorMessage: sanitizeErrorMessage(error) },
      "delivery provenance could not be read for traceability",
    );
    return [];
  }
}

/**
 * Stock now is a detail of the bin record, not part of the lineage: a ledger
 * the planner cannot balance reads as unavailable instead of failing the
 * whole trace. The planner throws in plain code, so the snapshot stays usable.
 */
async function readOutputStocksForTrace(
  ctx: OrgContext,
  binIds: string[],
  executor: Executor,
): Promise<Map<string, OutputBinStock>> {
  requireOrgScope(ctx);
  try {
    // One bin whose ledger cannot be projected reads as unavailable alone.
    return await getOutputBinStocks(ctx, binIds, executor, { isolateUnreadable: true });
  } catch (error) {
    // Left: a shared read that cannot be parsed, which no one bin owns.
    if (!(error instanceof RangeError)) throw error;
    logger.warn(
      { organizationId: ctx.organizationId, binIds, errorMessage: sanitizeErrorMessage(error) },
      "output bin stock could not be read for traceability",
    );
    return new Map();
  }
}

function numberOrNull(value: number | string | null): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** One application's chain loader: reads the bins on the default executor. */
export async function loadLineageBinFacts(ctx: OrgContext, keys: LineageBinKeys): Promise<LineageBinFacts> {
  requireOrgScope(ctx);
  return db.transaction(
    (tx) => loadLineageBinFactsWithExecutor(ctx, keys, tx),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

// ---------------------------------------------------------------------------
// Pure appliers
// ---------------------------------------------------------------------------

function withProductBin(product: ChainBiocharProductLineage, facts: LineageBinFacts): ChainBiocharProductLineage {
  const placement = facts.productPlacements[product.id];
  return {
    ...product,
    storageBinId: placement?.binId ?? null,
    placedWetMassKg: placement?.wetMassKg ?? null,
    placedDryBiocharKg: placement?.dryBiocharKg ?? null,
  };
}

function withDeliveryBin<T extends Pick<ChainDeliveryLineage, "id">>(delivery: T, facts: LineageBinFacts, matches: (line: ChainDeliveryLine) => boolean) {
  const lines = facts.deliveryLines[delivery.id] ?? [];
  const sourceBinId = lines.find(matches)?.binId ?? null;
  const massDryKg = lines.some(line => line.dryKg == null) ? null : lines.reduce((sum, line) => sum + (line.dryKg ?? 0), 0);
  return { ...delivery, lines, sourceBinId, deliveredWetMassKg: lines.reduce((sum, line) => sum + line.wetKg, 0), massDryKg };
}

/** A run block with its feedstock bins, draws, output bin and (for a product slice) source bin. */
export function applyBinFactsToSource(
  source: ChainSourceLineage,
  facts: LineageBinFacts,
  productId: string | null,
  lineId: string | null = null,
): ChainSourceLineage {
  const runId = source.productionRun.id;
  const recorded = productId
    ? {
        recordedDraw: facts.productRunDraws[sourceBinKey(productId, runId)] ?? null,
        recordedShipment: lineId
          ? (facts.deliveryRunShipments[shipmentKey(lineId, productId, runId)] ?? null)
          : null,
      }
    : {};
  return {
    ...source,
    productionRun: { ...source.productionRun, biocharStorageBinId: facts.runOutputBinIds[runId] ?? null },
    feedstocks: source.feedstocks.map((feedstock) => ({
      ...feedstock,
      storageBinId: facts.feedstockBinIds[feedstock.id] ?? null,
    })),
    feedstockDraws: facts.runFeedstockDraws[runId] ?? [],
    sourceBinId: productId ? (facts.productSourceBinIds[sourceBinKey(productId, runId)] ?? null) : null,
    ...recorded,
  };
}

function referencedBins(binIds: Iterable<string | null | undefined>, facts: LineageBinFacts): ChainStorageBinLineage[] {
  return uniqueSorted([...binIds].filter((id): id is string => !!id))
    .flatMap((id) => (facts.bins[id] ? [facts.bins[id]] : []));
}

function sourceBinIds(source: ChainSourceLineage): Array<string | null | undefined> {
  return [
    ...source.feedstocks.map((feedstock) => feedstock.storageBinId),
    ...(source.feedstockDraws ?? []).map((draw) => draw.binId),
    source.productionRun.biocharStorageBinId,
    source.sourceBinId,
  ];
}

/** One application's chain with its bins (rollback; single and batch paths). */
export function applyBinFactsToChain(chain: ChainOfCustodyData, facts: LineageBinFacts): ChainOfCustodyData {
  const lineId = facts.deliveryLines[chain.delivery.id]?.find(line => line.order.id === chain.order?.id)?.id ?? null;
  const products = chain.products?.map((entry) => ({
    ...entry,
    product: withProductBin(entry.product, facts),
    sources: entry.sources.map((source) => applyBinFactsToSource(source, facts, entry.product.id, lineId)),
  }));
  const sources = products
    ? products.flatMap((entry) => entry.sources)
    : chain.sources?.map((source) => applyBinFactsToSource(source, facts, chain.biocharProduct?.id ?? null, lineId));
  const biocharProduct = chain.biocharProduct ? withProductBin(chain.biocharProduct, facts) : null;
  const single = sources?.length === 1 ? sources[0] : null;
  const delivery = withDeliveryBin(chain.delivery, facts, line => line.order.id === chain.order?.id);
  const allProducts = products?.map((entry) => entry.product) ?? (biocharProduct ? [biocharProduct] : []);
  return {
    ...chain,
    products,
    sources,
    biocharProduct,
    productionRun: chain.productionRun && single ? single.productionRun : chain.productionRun,
    feedstocks: chain.feedstocks.map((feedstock) => ({
      ...feedstock,
      storageBinId: facts.feedstockBinIds[feedstock.id] ?? null,
    })),
    delivery,
    bins: referencedBins([
      ...(sources ?? []).flatMap(sourceBinIds),
      ...allProducts.map((product) => product.storageBinId),
      ...delivery.lines.map(line => line.binId),
    ], facts),
  };
}

/** A member run's roll-forward with its bins. */
export function applyBinFactsToRollForward(rollForward: ChainRunRollForward, facts: LineageBinFacts): ChainRunRollForward {
  const runId = rollForward.source.productionRun.id;
  const source = applyBinFactsToSource(rollForward.source, facts, null);
  const products = rollForward.products.map((entry) => ({
    ...entry,
    product: withProductBin(entry.product, facts),
    sourceBinId: facts.productSourceBinIds[sourceBinKey(entry.product.id, runId)] ?? null,
    deliveries: entry.deliveries.map((shipped) => ({ ...shipped, delivery: withDeliveryBin(shipped.delivery, facts, line => line.binId === facts.productPlacements[entry.product.id]?.binId) })),
  }));
  return {
    ...rollForward,
    source,
    products,
    bins: referencedBins([
      ...sourceBinIds(source),
      ...products.flatMap((entry) => [
        entry.sourceBinId,
        entry.product.storageBinId,
        ...entry.deliveries.flatMap(shipped => shipped.delivery.lines.map(line => line.binId)),
      ]),
    ], facts),
  };
}
