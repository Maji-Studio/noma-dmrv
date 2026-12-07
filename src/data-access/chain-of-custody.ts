import { readDeliveryTraceLines } from "./delivery-trace-lines";
import { deliveryTripLoad } from "./delivery-trip-load";
import { ownedTransportFeedstockIds } from "@/lib/certification/feedstock-transport-ownership";
/**
 * Chain of custody data access
 * Resolves the upstream lineage for a single application back to its feedstocks.
 */
import { getFeedstockTransportOwners } from "./feedstock-transport-ownership";
import { db } from "@/db";
import { deliveryLines,
  applicationOutputAllocations,
  applications,
  biocharProducts,
  deliveries,
  facilities,
  feedstockTypes,
  feedstocks,
  formulations,
  orders,
  productionRunFeedstocks,
  productionRuns,
  reactors,
  storageLocations,
  suppliers,
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { SafeError } from "@/lib/errors";
import type { GisBoundary } from "@/lib/geojson/types";
import { and, eq, inArray } from "drizzle-orm";
import type {
  BatchLineageApplicationFact,
  BatchLineageRunFact,
} from "./credit-batch-accounting";
import {
  applyBinFactsToChain,
  lineageBinKeysFromChain,
  loadLineageBinFacts,
  type ChainFeedstockDraw,
  type ChainStorageBinLineage,
} from "./chain-of-custody-bins";
import { productionRunDateExpr } from "./production-runs/date-expr";
import { getDeliveryProofCounts } from "./delivery-proof";
import { requireOrgScope } from "./utils";

export type { ChainFeedstockDraw, ChainStorageBinLineage } from "./chain-of-custody-bins";

export const CHAIN_HREFS = {
  application: "/applications",
  delivery: "/deliveries",
  order: "/orders",
  biocharProduct: "/biochar-products",
  productionRun: "/production-runs",
  reactor: "/reactors",
  feedstock: "/feedstock-intake",
} as const;

export interface ChainFacility {
  id: string;
  code: string;
  name: string;
}

export interface ChainApplicationLineage {
  id: string;
  code: string;
  status: string | null;
  applicationDate: Date;
  fieldIdentifier: string | null;
  evidenceMethod: "location" | "boundary" | "visual";
  gpsLatitude?: number | null;
  gpsLongitude?: number | null;
  gisBoundary: GisBoundary | null;
  biocharAppliedTons?: number | null;
  biocharAppliedDryTons: number | null;
  allocatedDryMassKg?: number | null;
  /**
   * The application site's own declared annual-average soil temperature (°C),
   * or null. Used only to reconcile against the facility reference value
   * (conservative-direction check) — NOT the submitted durability input.
   */
  soilTemperatureC: number | null;
  href: string;
}

export interface ChainDeliveryLineage {
  id: string;
  code: string;
  status: string | null;
  deliveryDate: Date;
  deliveredWetMassKg?: number | null;
  distanceKmOverride?: number | null;
  recordedDistanceKm?: number | null;
  /** Shared destination of every order on this delivery. */
  customerLocationId?: string | null;
  proofOfDeliveryCount: number;
  massDryKg: number | null;
  lines?: ChainDeliveryLine[];
  /** Source bin of the line traced by this branch. */
  sourceBinId?: string | null;
  href: string;
}

export interface ChainDeliveryLine {
  id: string;
  binId: string;
  wetKg: number;
  dryKg: number | null;
  order: ChainOrderLineage;
}

export interface ChainOrderLineage {
  id: string;
  code: string;
  orderDate: Date;
  quantityKg: number | null;
  href: string;
}

export interface ChainBiocharProductLineage {
  id: string;
  code: string;
  status: string | null;
  productionDate: string;
  massKg: number | null;
  /** Recorded moisture (%) used to derive dry source biochar without an allocation. */
  moistureContentPercent: number | null;
  /** Recorded ingredients, excluded from the source biochar mass. */
  composition?: unknown;
  /** Blend name (formulations.name); null = pure biochar (no formulation). */
  formulationName: string | null;
  linkedProductionRunId: string | null;
  /** The product bin the product was placed in (`biochar_products.storage_location_id`). */
  storageBinId?: string | null;
  /** What the product put into its bin: the whole product wet, and its dry biochar. */
  placedWetMassKg?: number | null;
  placedDryBiocharKg?: number | null;
  href: string;
}

export interface ChainProductionRunLineage {
  id: string;
  code: string;
  status: string | null;
  date: Date | string;
  biocharStorageName?: string | null;
  biocharOutputKg?: number | null;
  biocharDryMassKg: number | null;
  feedstockMassDryKg: number | null;
  /** The biochar bin the run's output was posted to. */
  biocharStorageBinId?: string | null;
  href: string;
}

export interface ChainReactorLineage {
  id: string;
  code: string;
  identifier: string;
  reactorType: string | null;
  href: string;
}

export interface ChainFeedstockLineage {
  ownsTransport: boolean;
  id: string;
  code: string;
  status: string | null;
  deliveryDate: Date | null;
  massDryKg: number | null;
  wetMassUsedKg: number | null;
  supplierName: string | null;
  feedstockTypeName: string | null;
  /** The feedstock bin the intake was received into. */
  storageBinId?: string | null;
  href: string;
}

export interface ChainSourceLineage {
  productionRun: ChainProductionRunLineage;
  reactor: ChainReactorLineage | null;
  feedstocks: ChainFeedstockLineage[];
  /** Biochar drawn from this run into the product, on both mass bases. */
  allocatedWetMassKg: number | null;
  allocatedDryMassKg: number | null;
  /** The run's recorded withdrawals from feedstock bins (wet kg per bin). */
  feedstockDraws?: ChainFeedstockDraw[];
  /**
   * Product slices only: the biochar bin the product drew this run's biochar
   * from (`biochar_product_source_allocations.source_storage_location_id`).
   */
  sourceBinId?: string | null;
  /**
   * Product slices only: what the product recorded drawing from this run
   * (`biochar_product_source_allocations`), the same fact a roll-forward
   * carries, so a product applied in part keeps its recorded draw beside the
   * applied share.
   */
  recordedDraw?: ChainRecordedMass | null;
  /**
   * Product slices only: this run's net share of the chain's delivery of the
   * product (saved delivery provenance), as a roll-forward carries it. Null
   * when the provenance cannot be read.
   */
  recordedShipment?: ChainRecordedMass | null;
}

/** A recorded movement, wet and dry kg. */
export interface ChainRecordedMass {
  wetKg: number | null;
  dryKg: number | null;
}

export interface ChainOfCustodyData {
  facility: ChainFacility;
  application: ChainApplicationLineage;
  delivery: ChainDeliveryLineage;
  order: ChainOrderLineage | null;
  biocharProduct: ChainBiocharProductLineage | null;
  products?: Array<{ product: ChainBiocharProductLineage; sources: ChainSourceLineage[]; allocatedWetMassKg: number; allocatedDryMassKg: number }>;
  productionRun: ChainProductionRunLineage | null;
  reactor: ChainReactorLineage | null;
  feedstocks: ChainFeedstockLineage[];
  /**
   * Every run contributing biochar to the product. The singular fields above
   * remain populated only for a true one-run chain.
   */
  sources?: ChainSourceLineage[];
  /** The storage bins the records above passed through, each once. */
  bins?: ChainStorageBinLineage[];
  warnings: string[];
}

export function projectChainOfCustodyFromBatchFacts(
  application: BatchLineageApplicationFact,
  run: BatchLineageRunFact | undefined,
): ChainOfCustodyData {
  if (!run) {
    throw new SafeError(
      `Application ${application.code} has no linked production run. Link a production run before viewing its traceability.`,
    );
  }
  const warnings = run.feedstocks.length === 0
    ? ["The linked production run does not have any recorded feedstock allocations."]
    : [];
  const source = sourceLineageFromRunFact(run, application.sourceAllocation);
  return {
    facility: application.facility,
    application: {
      id: application.id, code: application.code, status: application.status,
      applicationDate: application.applicationDate,
      fieldIdentifier: application.fieldIdentifier,
      evidenceMethod: application.evidenceMethod,
      gpsLatitude: application.gpsLatitude,
      gpsLongitude: application.gpsLongitude,
      gisBoundary: application.gisBoundary,
      biocharAppliedTons: application.biocharAppliedTons,
      biocharAppliedDryTons: application.biocharAppliedDryTons,
      allocatedDryMassKg: application.sourceAllocation?.allocatedDryMassKg,
      soilTemperatureC: application.soilTemperatureC,
      href: CHAIN_HREFS.application,
    },
    delivery: { ...application.delivery, href: CHAIN_HREFS.delivery },
    order: application.order
      ? { ...application.order, href: CHAIN_HREFS.order }
      : null,
    biocharProduct: {
      ...application.biocharProduct,
      href: CHAIN_HREFS.biocharProduct,
    },
    productionRun: source.productionRun,
    reactor: source.reactor,
    feedstocks: source.feedstocks,
    sources: [source],
    warnings,
  };
}

/** A member run's upstream block (run, reactor, feedstocks) as a chain source. */
export function sourceLineageFromRunFact(
  run: BatchLineageRunFact,
  allocation: { allocatedWetMassKg: number | null; allocatedDryMassKg: number | null } | null,
): ChainSourceLineage {
  return {
    productionRun: {
      id: run.id, code: run.code, status: run.status, date: run.date,
      biocharStorageName: run.biocharStorageName,
      biocharOutputKg: run.biocharOutputKg,
      biocharDryMassKg: run.biocharDryMassKg,
      feedstockMassDryKg: run.feedstockMassDryKg,
      href: CHAIN_HREFS.productionRun,
    },
    reactor: run.reactor
      ? { ...run.reactor, href: CHAIN_HREFS.reactor }
      : null,
    feedstocks: run.feedstocks.map((feedstock) => ({
      ...feedstock,
      href: CHAIN_HREFS.feedstock,
    })),
    allocatedWetMassKg: allocation?.allocatedWetMassKg ?? null,
    allocatedDryMassKg: allocation?.allocatedDryMassKg ?? null,
  };
}

/**
 * The application's chain with its storage bins: the records, then their bin
 * links, flows and stock (`loadLineageBinFacts`). Feeds the Flow chart, the
 * Map's record rows and the record sheet.
 */
export async function getChainOfCustodyData(
  ctx: OrgContext,
  applicationId: string
): Promise<ChainOfCustodyData> {
  requireOrgScope(ctx);
  const chain = await getChainOfCustodyRecords(ctx, applicationId);
  return applyBinFactsToChain(chain, await loadLineageBinFacts(ctx, lineageBinKeysFromChain(chain)));
}

/**
 * The application's chain of records only, no bins: for readers that never
 * show a bin (the Map's geography, the Trail's evidence), so they neither pay
 * for nor fail on the bin and stock read.
 */
export async function getChainOfCustodyRecords(
  ctx: OrgContext,
  applicationId: string
): Promise<ChainOfCustodyData> {
  requireOrgScope(ctx);

  const [applicationRow] = await db
    .select({
      applicationId: applications.id,
      applicationCode: applications.code,
      applicationStatus: applications.status,
      applicationDate: applications.applicationDate,
      fieldIdentifier: applications.fieldIdentifier,
      evidenceMethod: applications.evidenceMethod,
      gpsLatitude: applications.gpsLatitude,
      gpsLongitude: applications.gpsLongitude,
      gisBoundary: applications.gisBoundary,
      biocharAppliedTons: applications.biocharAppliedTons,
      biocharAppliedDryTons: applications.biocharAppliedDryTons,
      applicationSoilTemperatureC: applications.soilTemperatureC,
      deliveryId: deliveries.id,
      deliveryCode: deliveries.code,
      deliveryStatus: deliveries.status,
      deliveryDate: deliveries.deliveryDate,
      deliveryWetMassKg: deliveryTripLoad(ctx).deliveredWetMassKg,
      deliveryMassDryKg: deliveryTripLoad(ctx).massDryKg,
      orderId: orders.id,
      orderCode: orders.code,
      orderDate: orders.orderDate,
      orderQuantityKg: orders.quantityKg,
      facilityId: facilities.id,
      facilityCode: facilities.code,
      facilityName: facilities.name,
    })
    .from(applications)
    .innerJoin(deliveryLines, and(eq(deliveryLines.id, applications.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId)))
    .innerJoin(deliveries, and(eq(deliveryLines.deliveryId, deliveries.id), eq(deliveries.organizationId, ctx.organizationId)))
    .leftJoin(orders, and(eq(deliveryLines.orderId, orders.id), eq(orders.organizationId, ctx.organizationId)))
    .innerJoin(facilities, and(eq(deliveries.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
    .where(and(eq(applications.id, applicationId), eq(applications.organizationId, ctx.organizationId)))
    .limit(1);

  if (!applicationRow) {
    throw new SafeError("Application not found");
  }

  const warnings: string[] = [];
  const allocations = await db.select().from(applicationOutputAllocations)
    .where(and(eq(applicationOutputAllocations.applicationId, applicationId), eq(applicationOutputAllocations.organizationId, ctx.organizationId)));
  const products: NonNullable<ChainOfCustodyData["products"]> = [];
  for (const productId of [...new Set(allocations.map(a => a.biocharProductId))].sort()) {
    const product = await getBiocharProductLineage(ctx, productId);
    if (!product) throw new SafeError("Saved application product could not be loaded.");
    const shares = allocations.filter(a => a.biocharProductId === productId);
    const sources: ChainSourceLineage[] = [];
    for (const share of shares) {
      const [productionRun, reactor, feedstocks] = await Promise.all([
        getProductionRunLineage(ctx, share.productionRunId),
        getReactorLineageForRun(ctx, share.productionRunId),
        getFeedstocksForRun(ctx, share.productionRunId),
      ]);
      if (!productionRun) throw new SafeError("Saved application source run could not be loaded.");
      sources.push({ productionRun, reactor, feedstocks, allocatedWetMassKg: Number(share.wetMassKg), allocatedDryMassKg: Number(share.dryMassKg) });
    }
    products.push({ product: { ...product, linkedProductionRunId: sources.length === 1 ? sources[0].productionRun.id : null }, sources,
      allocatedWetMassKg: shares.reduce((n, a) => n + Number(a.wetMassKg), 0),
      allocatedDryMassKg: shares.reduce((n, a) => n + Number(a.dryMassKg), 0) });
  }
  const [proofCounts, tripLines] = await Promise.all([getDeliveryProofCounts(ctx, [applicationRow.deliveryId]), readDeliveryTraceLines(ctx, [applicationRow.deliveryId])]);
  const biocharProduct = products.length === 1 ? products[0].product : null;
  const sources = products.flatMap(p => p.sources);
  const singleSource = sources.length === 1 ? sources[0] : null;
  if (!products.length) warnings.push("This application has no saved delivery source allocations.");

  for (const source of sources) {
    if (source.feedstocks.length === 0) {
      warnings.push(
        `Production run ${source.productionRun.code} does not have any recorded feedstock allocations.`
      );
    }
  }
  const transportOwners = new Set(ownedTransportFeedstockIds(sources));
  const feedstocksForSources = Array.from(
    new Map(
      sources
        .flatMap((source) => source.feedstocks)
        .map((feedstock) => [feedstock.id, { ...feedstock, ownsTransport: transportOwners.has(feedstock.id) }]),
    ).values(),
  );

  const chain: ChainOfCustodyData = {
    facility: {
      id: applicationRow.facilityId,
      code: applicationRow.facilityCode,
      name: applicationRow.facilityName,
    },
    application: {
      id: applicationRow.applicationId,
      code: applicationRow.applicationCode,
      status: applicationRow.applicationStatus,
      applicationDate: applicationRow.applicationDate,
      fieldIdentifier: applicationRow.fieldIdentifier,
      evidenceMethod: applicationRow.evidenceMethod,
      gpsLatitude: applicationRow.gpsLatitude,
      gpsLongitude: applicationRow.gpsLongitude,
      gisBoundary: applicationRow.gisBoundary,
      biocharAppliedTons: applicationRow.biocharAppliedTons,
      biocharAppliedDryTons: applicationRow.biocharAppliedDryTons,
      soilTemperatureC: applicationRow.applicationSoilTemperatureC,
      href: "/applications",
    },
    delivery: {
      lines: tripLines.map(({ order, ...line }) => ({ ...line, order: { ...order, href: CHAIN_HREFS.order } })),
      proofOfDeliveryCount: proofCounts.get(applicationRow.deliveryId) ?? 0,
      id: applicationRow.deliveryId,
      code: applicationRow.deliveryCode,
      status: applicationRow.deliveryStatus,
      deliveryDate: applicationRow.deliveryDate,
      deliveredWetMassKg: applicationRow.deliveryWetMassKg,
      massDryKg: applicationRow.deliveryMassDryKg,
      href: "/deliveries",
    },
    order: applicationRow.orderId
      ? {
          id: applicationRow.orderId,
          code: applicationRow.orderCode!,
          orderDate: applicationRow.orderDate!,
          quantityKg: applicationRow.orderQuantityKg,
          href: "/orders",
        }
      : null,
    biocharProduct,
    products,
    productionRun: singleSource?.productionRun ?? null,
    reactor: singleSource?.reactor ?? null,
    feedstocks: feedstocksForSources,
    sources,
    warnings,
  };
  return chain;
}

async function getBiocharProductLineage(
  ctx: OrgContext,
  biocharProductId: string
): Promise<ChainBiocharProductLineage | null> {
  requireOrgScope(ctx);
  const [product] = await db
    .select({
      id: biocharProducts.id,
      code: biocharProducts.code,
      status: biocharProducts.status,
      productionDate: biocharProducts.productionDate,
      massKg: biocharProducts.massKg,
      moistureContentPercent: biocharProducts.moistureContentPercent,
      composition: biocharProducts.composition,
      formulationName: formulations.name,
      linkedProductionRunId: biocharProducts.linkedProductionRunId,
    })
    .from(biocharProducts)
    .leftJoin(formulations, and(eq(biocharProducts.formulationId, formulations.id), eq(formulations.organizationId, ctx.organizationId)))
    .where(and(eq(biocharProducts.id, biocharProductId), eq(biocharProducts.organizationId, ctx.organizationId)))
    .limit(1);

  if (!product) {
    return null;
  }

  return {
    ...product,
    href: "/biochar-products",
  };
}

async function getProductionRunLineage(
  ctx: OrgContext,
  productionRunId: string
): Promise<ChainProductionRunLineage | null> {
  requireOrgScope(ctx);
  const [productionRun] = await db
    .select({
      id: productionRuns.id,
      code: productionRuns.code,
      status: productionRuns.status,
      date: productionRunDateExpr(ctx.organizationId),
      biocharStorageName: storageLocations.name,
      biocharOutputKg: productionRuns.biocharOutputKg,
      biocharDryMassKg: productionRuns.biocharDryMassKg,
      feedstockMassDryKg: productionRuns.feedstockMassDryKg,
    })
    .from(productionRuns)
    .leftJoin(
      storageLocations,
      and(
        eq(productionRuns.biocharStorageLocationId, storageLocations.id),
        eq(storageLocations.organizationId, ctx.organizationId),
      ),
    )
    .where(and(eq(productionRuns.id, productionRunId), eq(productionRuns.organizationId, ctx.organizationId)))
    .limit(1);

  if (!productionRun) {
    return null;
  }

  return {
    ...productionRun,
    href: "/production-runs",
  };
}

async function getReactorLineageForRun(
  ctx: OrgContext,
  productionRunId: string
): Promise<ChainReactorLineage | null> {
  requireOrgScope(ctx);
  const [reactor] = await db
    .select({
      id: reactors.id,
      code: reactors.code,
      identifier: reactors.identifier,
      reactorType: reactors.reactorType,
    })
    .from(productionRuns)
    .innerJoin(reactors, and(eq(productionRuns.reactorId, reactors.id), eq(reactors.organizationId, ctx.organizationId)))
    .where(and(eq(productionRuns.id, productionRunId), eq(productionRuns.organizationId, ctx.organizationId)))
    .limit(1);

  if (!reactor) {
    return null;
  }

  return {
    ...reactor,
    href: "/reactors",
  };
}

async function getFeedstocksForRun(
  ctx: OrgContext,
  productionRunId: string
): Promise<ChainFeedstockLineage[]> {
  requireOrgScope(ctx);
  return (
    await getFeedstocksForRuns(ctx, [productionRunId])
  ).get(productionRunId) ?? [];
}

async function getFeedstocksForRuns(
  ctx: OrgContext,
  productionRunIds: string[],
): Promise<Map<string, ChainFeedstockLineage[]>> {
  requireOrgScope(ctx);
  if (productionRunIds.length === 0) return new Map();
  const rows = await db
    .select({
      productionRunId: productionRunFeedstocks.productionRunId,
      id: feedstocks.id,
      code: feedstocks.code,
      status: feedstocks.status,
      deliveryDate: feedstocks.deliveryDate,
      massDryKg: feedstocks.massDryKg,
      wetMassUsedKg: productionRunFeedstocks.wetMassUsedKg,
      supplierName: suppliers.name,
      feedstockTypeName: feedstockTypes.name,
    })
    .from(productionRunFeedstocks)
    .innerJoin(feedstocks, and(eq(productionRunFeedstocks.feedstockId, feedstocks.id), eq(feedstocks.organizationId, ctx.organizationId)))
    .leftJoin(suppliers, and(eq(feedstocks.supplierId, suppliers.id), eq(suppliers.organizationId, ctx.organizationId)))
    .leftJoin(feedstockTypes, and(eq(feedstocks.feedstockTypeId, feedstockTypes.id), eq(feedstockTypes.organizationId, ctx.organizationId)))
    .where(
      and(
        inArray(
          productionRunFeedstocks.productionRunId,
          productionRunIds,
        ),
        eq(
          productionRunFeedstocks.organizationId,
          ctx.organizationId,
        ),
      ),
    );

  const transportOwners = await getFeedstockTransportOwners(ctx, rows.map((row) => row.id));
  const byRun = new Map<string, ChainFeedstockLineage[]>();
  for (const { productionRunId, ...row } of rows) {
    const feedstocksForRun = byRun.get(productionRunId) ?? [];
    feedstocksForRun.push({
      ...row,
      ownsTransport: transportOwners.get(row.id) === productionRunId,
      href: CHAIN_HREFS.feedstock,
    });
    byRun.set(productionRunId, feedstocksForRun);
  }
  return byRun;
}
