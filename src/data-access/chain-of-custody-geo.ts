import { deliveryTripLoad } from "./delivery-trip-load";
import { KG_PER_TONNE } from "@/lib/calculations/unit-conversions";
import { deliveryProductAllocations } from "./delivery-allocation-provenance";
/**
 * Chain of custody — geo payload (map-integration Phase 2).
 *
 * Sibling resolver to `getChainOfCustodyRecords`: reuses the same lineage
 * resolution, then extends every chain node with coordinates (own GPS,
 * leg-origin for feedstocks, or facility-inherited) and returns the chain's
 * transport legs with endpoint identity + distance provenance. The existing
 * `ChainOfCustodyData` payload carries no coordinates by design — this is the
 * explicit geo contract the Carbon Viewer map consumes (plan decision 6).
 */
import { db } from "@/db";
import { deliveryLines, orders,
  applications,
  customerLocations,
  deliveries,
  facilities,
  transportLegs,
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { resolveChainSources } from "@/lib/chain-of-custody/sources";
import type { DistanceSourceValue } from "@/schemas/distance-source";
import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import {
  getChainOfCustodyRecords,
  type ChainFacility,
  type ChainFeedstockLineage,
  type ChainOfCustodyData,
} from "./chain-of-custody";
import type { ChainRunRollForward } from "./chain-of-custody-roll-forward";
import { requireOrgScope } from "./utils";

export type ChainGeoNodeKind =
  | "facility"
  | "application"
  | "delivery"
  | "order"
  | "biocharProduct"
  | "productionRun"
  | "reactor"
  | "feedstock";

/** How a node's plotted position was resolved. */
export type ChainGeoPositionSource =
  /** The entity's own GPS columns. */
  | "own"
  /** Feedstock without own GPS — its inbound leg's origin (supplier side). */
  | "leg_origin"
  /** No own position — inherits the facility marker (rail: "not geolocated"). */
  | "facility"
  /** Nothing to inherit either (facility itself has no GPS). */
  | "none";

export interface ChainGeoNode {
  /** Same id convention as the Flow chart (`kind:entityId`) for cross-linking. */
  id: string;
  kind: ChainGeoNodeKind;
  entityId: string;
  code: string;
  lat: number | null;
  lng: number | null;
  positionSource: ChainGeoPositionSource;
  inheritedFromFacility: boolean;
  /** Secondary marker label (supplier name, field identifier, …). */
  sub: string | null;
}

export interface ChainGeoLeg {
  id: string;
  /** Inbound = feedstock to facility; outbound = facility to customers. */
  kind: "inbound" | "outbound";
  entityType: "feedstock" | "biochar" | "sample";
  entityId: string;
  originName: string | null;
  originLat: number | null;
  originLng: number | null;
  destinationName: string | null;
  destinationLat: number | null;
  destinationLng: number | null;
  distanceKm: number;
  distanceSource: DistanceSourceValue | null;
  isDerived: boolean;
  /**
   * Cargo mass moving along the transport leg. Kept as the transport/emissions
   * basis even when an outbound application records a smaller applied mass.
   */
  loadMassKg: number | null;
  /** Wet biochar mass recorded as applied at the destination, in kg. */
  appliedWetMassKg: number | null;
  /**
   * What's moving: the feedstock type ("Coffee husk") for inbound, the biochar
   * formulation name (or "Biochar" when pure) for outbound. Drives the card's
   * material line. Enriched from the lineage in `getChainOfCustodyGeoData`.
   */
  materialLabel: string | null;
  /** Detail-page link for the leg's outer party (feedstock / application). */
  outerHref: string | null;
  /** Record code of the outer party (feedstock code / application code). */
  outerCode: string | null;
  /**
   * graph/geo node id of that outer party (`feedstock:…` inbound,
   * `application:…` outbound). A batch roll-up carries one outbound leg per
   * member application, so this is what keeps each leg on its own record
   * instead of collapsing them onto the shared biochar product.
   */
  outerNodeId: string | null;
}

export interface ChainOfCustodyGeoData {
  facility: {
    id: string;
    code: string;
    name: string;
    lat: number | null;
    lng: number | null;
  };
  /** Every chain node except the facility, position-resolved. */
  nodes: ChainGeoNode[];
  legs: ChainGeoLeg[];
  /** Geo-specific warnings — lineage warnings stay on the base payload. */
  warnings: string[];
}

interface GpsPair {
  lat: number | null;
  lng: number | null;
}

export async function getChainOfCustodyGeoData(
  ctx: OrgContext,
  applicationId: string
): Promise<ChainOfCustodyGeoData> {
  requireOrgScope(ctx);

  const chain = await getChainOfCustodyRecords(ctx, applicationId);
  return projectChainOfCustodyGeoData(ctx, chain);
}

export async function projectChainOfCustodyGeoData(
  ctx: OrgContext,
  chain: ChainOfCustodyData,
): Promise<ChainOfCustodyGeoData> {
  requireOrgScope(ctx);
  const feedstockIds = chain.feedstocks.map((feedstock) => feedstock.id);

  const [facilityGps, applicationGps, feedstockLegs, deliveryGps] = await Promise.all([
    getFacilityGps(ctx, chain.facility.id),
    getApplicationGps(ctx, chain.application.id),
    getFeedstockLegs(ctx, feedstockIds),
    getDeliveryGps(ctx, [chain.delivery.id]),
  ]);
  const products = chain.products?.map(p => p.product) ?? (chain.biocharProduct ? [chain.biocharProduct] : []);
  const outboundLegs = (await Promise.all(products.map(product => getApplicationBiocharLeg(ctx, {
    applicationId: chain.application.id, deliveryId: chain.delivery.id,
    biocharProductId: product.id, appliedWetMassKg: chain.products?.find(p => p.product.id === product.id)?.allocatedWetMassKg ?? (chain.application.biocharAppliedTons ?? 0) * KG_PER_TONNE, facilityName: chain.facility.name, facilityGps,
  })))).flat();

  const legs = enrichLegs(chain, [...feedstockLegs, ...outboundLegs]);

  const nodes = buildGeoNodes(chain, {
    facilityGps,
    applicationGps,
    deliveryGps: deliveryGps.get(chain.delivery.id),
    legs,
  });
  const warnings = geoWarnings(facilityGps, chain.feedstocks.length, nodes);

  return {
    facility: {
      id: chain.facility.id,
      code: chain.facility.code,
      name: chain.facility.name,
      lat: facilityGps.lat,
      lng: facilityGps.lng,
    },
    nodes,
    legs,
    warnings,
  };
}

/**
 * Geo payload for member runs' roll-forwards: feedstock inbound legs plus the
 * run, product and delivery records, all plotted at their resolved positions.
 * No outbound leg exists until an application names a destination, so the
 * batch geo roll-up merges this after the application payloads.
 */
export async function projectRunRollForwardGeoData(
  ctx: OrgContext,
  facility: ChainFacility,
  rollForwards: ChainRunRollForward[],
): Promise<ChainOfCustodyGeoData> {
  requireOrgScope(ctx);
  const feedstocks = [
    ...new Map(
      rollForwards
        .flatMap(({ source }) => source.feedstocks)
        .map((feedstock) => [feedstock.id, feedstock] as const),
    ).values(),
  ];
  const feedstockIds = feedstocks.map((feedstock) => feedstock.id);
  const deliveryIds = [...new Set(rollForwards.flatMap(({ products }) =>
    products.flatMap(({ deliveries: shipped }) => shipped.map(({ delivery }) => delivery.id)),
  ))];
  const lineIds = [...new Set(rollForwards.flatMap(({ products }) => products.flatMap(product =>
    product.deliveries.flatMap(shipped => shipped.lineShares?.map(share => share.lineId) ?? []))))];
  const [facilityGps, feedstockLegs, deliveryGps, carriedOrders] = await Promise.all([
    getFacilityGps(ctx, facility.id),
    getFeedstockLegs(ctx, feedstockIds),
    getDeliveryGps(ctx, deliveryIds),
    lineIds.length ? db.selectDistinct({ id: orders.id, code: orders.code }).from(deliveryLines)
      .innerJoin(orders, and(eq(orders.organizationId, ctx.organizationId), eq(orders.id, deliveryLines.orderId)))
      .where(and(eq(deliveryLines.organizationId, ctx.organizationId), inArray(deliveryLines.id, lineIds))) : [],
  ]);
  const legs = feedstockLegs.map((leg) => enrichInboundLeg(leg, feedstocks));
  const resolve = geoNodeResolver(facilityGps);

  const nodeById = new Map<string, ChainGeoNode>();
  const add = (node: ChainGeoNode) => {
    if (!nodeById.has(node.id)) nodeById.set(node.id, node);
  };
  for (const order of carriedOrders) add(resolve("order", order.id, order.code, null));
  for (const { source } of rollForwards) {
    if (source.reactor) {
      add(resolve("reactor", source.reactor.id, source.reactor.code, source.reactor.identifier));
    }
  }
  for (const feedstock of feedstocks) {
    const inboundLeg = legs.find(
      (leg) => leg.entityType === "feedstock" && leg.entityId === feedstock.id
    );
    add(
      resolve(
        "feedstock",
        feedstock.id,
        feedstock.code,
        feedstock.supplierName,
        null,
        inboundLeg ? { lat: inboundLeg.originLat, lng: inboundLeg.originLng } : null
      )
    );
  }
  for (const { source, products } of rollForwards) {
    add(resolve("productionRun", source.productionRun.id, source.productionRun.code, null));
    for (const { product, deliveries: shipped } of products) {
      add(resolve("biocharProduct", product.id, product.code, null));
      for (const { delivery } of shipped) {
        add(resolve("delivery", delivery.id, delivery.code, null, deliveryGps.get(delivery.id)));
      }
    }
  }

  const nodes = Array.from(nodeById.values());
  return {
    facility: {
      id: facility.id,
      code: facility.code,
      name: facility.name,
      lat: facilityGps.lat,
      lng: facilityGps.lng,
    },
    nodes,
    legs,
    warnings: geoWarnings(facilityGps, feedstocks.length, nodes),
  };
}

function geoWarnings(
  facilityGps: GpsPair,
  feedstockCount: number,
  nodes: ChainGeoNode[],
): string[] {
  const warnings: string[] = [];
  if (facilityGps.lat == null || facilityGps.lng == null) {
    warnings.push(
      "The facility has no GPS coordinates, so records without their own position cannot be plotted."
    );
  }

  const unplottableFeedstocks = nodes.filter(
    (node) => node.kind === "feedstock" && node.positionSource !== "own" && node.positionSource !== "leg_origin"
  );
  if (feedstockCount > 0 && unplottableFeedstocks.length === feedstockCount) {
    warnings.push(
      "Feedstock origins have no coordinates, so inbound transport legs cannot be plotted. Add coordinates to the supplier locations."
    );
  }
  return warnings;
}

function enrichInboundLeg(
  leg: ChainGeoLeg,
  feedstocks: ChainFeedstockLineage[],
): ChainGeoLeg {
  const feedstock = feedstocks.find((fs) => fs.id === leg.entityId);
  return {
    ...leg,
    materialLabel: feedstock?.feedstockTypeName ?? null,
    outerHref: feedstock?.href ?? null,
    outerCode: feedstock?.code ?? null,
    outerNodeId: feedstock
      ? `${idPrefix("feedstock")}:${feedstock.id}`
      : null,
  };
}

/**
 * Attach the rail-card fields (material moving along the leg + a detail link)
 * from the already-resolved lineage. Inbound legs key on the feedstock; the
 * card's mass is the leg's own `loadMassKg`.
 *
 * Outbound legs key on the biochar product, but are resolved per application
 * below rather than from the aggregate product-level transport leg.
 */
function enrichLegs(
  chain: ChainOfCustodyData,
  legs: ChainGeoLeg[]
): ChainGeoLeg[] {
  return legs.map((leg) => {
    if (leg.kind === "inbound") {
      return enrichInboundLeg(leg, chain.feedstocks);
    }
    return {
      ...leg,
      materialLabel: chain.biocharProduct?.formulationName ?? "Biochar",
      outerHref: chain.application.href,
      outerCode: chain.application.code,
      outerNodeId: `${idPrefix("application")}:${chain.application.id}`,
    };
  });
}

interface GeoNodeInputs {
  facilityGps: GpsPair;
  applicationGps: GpsPair;
  deliveryGps?: GpsPair;
  legs: ChainGeoLeg[];
}

function buildGeoNodes(
  chain: ChainOfCustodyData,
  inputs: GeoNodeInputs
): ChainGeoNode[] {
  const { facilityGps, applicationGps, deliveryGps, legs } = inputs;
  const nodes: ChainGeoNode[] = [];
  const sources = resolveChainSources(chain);
  const resolve = geoNodeResolver(facilityGps);

  for (const reactor of new Map(
    sources.flatMap((source) =>
      source.reactor ? [[source.reactor.id, source.reactor] as const] : [],
    ),
  ).values()) {
    nodes.push(resolve("reactor", reactor.id, reactor.code, reactor.identifier));
  }

  for (const feedstock of chain.feedstocks) {
    const inboundLeg = legs.find(
      (leg) => leg.entityType === "feedstock" && leg.entityId === feedstock.id
    );
    nodes.push(
      resolve(
        "feedstock",
        feedstock.id,
        feedstock.code,
        feedstock.supplierName,
        null,
        inboundLeg ? { lat: inboundLeg.originLat, lng: inboundLeg.originLng } : null
      )
    );
  }

  for (const source of sources) {
    const productionRun = source.productionRun;
    nodes.push(
      resolve("productionRun", productionRun.id, productionRun.code, null)
    );
  }
  for (const product of chain.products?.map(p => p.product) ?? (chain.biocharProduct ? [chain.biocharProduct] : [])) {
    nodes.push(
      resolve("biocharProduct", product.id, product.code, null)
    );
  }
  for (const order of chain.delivery.lines?.map(line => line.order) ?? (chain.order ? [chain.order] : [])) {
    nodes.push(resolve("order", order.id, order.code, null));
  }

  nodes.push(resolve("delivery", chain.delivery.id, chain.delivery.code, null, deliveryGps));
  nodes.push(
    resolve(
      "application",
      chain.application.id,
      chain.application.code,
      chain.application.fieldIdentifier,
      applicationGps
    )
  );

  return nodes;
}

/**
 * Position resolution shared by every geo projector: own GPS, then the inbound
 * leg's origin (feedstocks), then the facility marker.
 */
function geoNodeResolver(facilityGps: GpsPair) {
  return (
    kind: ChainGeoNodeKind,
    entityId: string,
    code: string,
    sub: string | null,
    own?: GpsPair | null,
    legOrigin?: GpsPair | null
  ): ChainGeoNode => {
    let lat: number | null = null;
    let lng: number | null = null;
    let positionSource: ChainGeoPositionSource = "none";

    if (own && own.lat != null && own.lng != null) {
      ({ lat, lng } = own);
      positionSource = "own";
    } else if (legOrigin && legOrigin.lat != null && legOrigin.lng != null) {
      ({ lat, lng } = legOrigin);
      positionSource = "leg_origin";
    } else if (facilityGps.lat != null && facilityGps.lng != null) {
      ({ lat, lng } = facilityGps);
      positionSource = "facility";
    }

    return {
      id: `${idPrefix(kind)}:${entityId}`,
      kind,
      entityId,
      code,
      lat,
      lng,
      positionSource,
      inheritedFromFacility: positionSource === "facility",
      sub,
    };
  };
}

/** Graph node-id prefixes (`use-chain-graph.ts`) — kept in sync for cross-linking. */
function idPrefix(kind: ChainGeoNodeKind): string {
  switch (kind) {
    case "biocharProduct":
      return "biochar-product";
    case "productionRun":
      return "production-run";
    default:
      return kind;
  }
}

async function getFacilityGps(ctx: OrgContext, facilityId: string): Promise<GpsPair> {
  const [row] = await db
    .select({ lat: facilities.gpsLatitude, lng: facilities.gpsLongitude })
    .from(facilities)
    .where(and(eq(facilities.id, facilityId), eq(facilities.organizationId, ctx.organizationId)))
    .limit(1);
  return row ?? { lat: null, lng: null };
}

async function getApplicationGps(ctx: OrgContext, applicationId: string): Promise<GpsPair> {
  const [row] = await db
    .select({ lat: applications.gpsLatitude, lng: applications.gpsLongitude })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.organizationId, ctx.organizationId)))
    .limit(1);
  return row ?? { lat: null, lng: null };
}

/** Destination GPS is independent of whether a transport distance was recorded. */
async function getDeliveryGps(ctx: OrgContext, deliveryIds: string[]): Promise<Map<string, GpsPair>> {
  requireOrgScope(ctx);
  if (deliveryIds.length === 0) return new Map();
  const rows = await db
    .select({ id: deliveries.id, lat: customerLocations.gpsLatitude, lng: customerLocations.gpsLongitude })
    .from(deliveries)
    .leftJoin(customerLocations, and(eq(deliveries.customerLocationId, customerLocations.id), eq(customerLocations.organizationId, ctx.organizationId)))
    .where(and(inArray(deliveries.id, deliveryIds), eq(deliveries.organizationId, ctx.organizationId)));
  return new Map(rows.map(({ id, lat, lng }) => [id, { lat, lng }]));
}

function positiveOrNull(value: number | null): number | null {
  return value != null && value > 0 ? value : null;
}

async function getFeedstockLegs(
  ctx: OrgContext,
  feedstockIds: string[],
): Promise<ChainGeoLeg[]> {
  const conditions: SQL[] = [];
  if (feedstockIds.length > 0) {
    conditions.push(
      and(
        eq(transportLegs.entityType, "feedstock"),
        inArray(transportLegs.entityId, feedstockIds)
      )!
    );
  }
  if (conditions.length === 0) {
    return [];
  }

  const rows = await db
    .select({
      id: transportLegs.id,
      entityType: transportLegs.entityType,
      entityId: transportLegs.entityId,
      originName: transportLegs.originName,
      originLat: transportLegs.originGpsLatitude,
      originLng: transportLegs.originGpsLongitude,
      destinationName: transportLegs.destinationName,
      destinationLat: transportLegs.destinationGpsLatitude,
      destinationLng: transportLegs.destinationGpsLongitude,
      distanceKm: transportLegs.distanceKm,
      distanceSource: transportLegs.distanceSource,
      isDerived: transportLegs.isDerived,
      loadMassKg: transportLegs.loadMassKg,
    })
    .from(transportLegs)
    .where(and(eq(transportLegs.organizationId, ctx.organizationId), or(...conditions)));

  return rows.map((row) => ({
    ...row,
    kind: row.entityType === "feedstock" ? ("inbound" as const) : ("outbound" as const),
    // Material / link / code / anchor are enriched from the lineage by the caller.
    appliedWetMassKg: null,
    materialLabel: null,
    outerHref: null,
    outerCode: null,
    outerNodeId: null,
  }));
}

async function getApplicationBiocharLeg(ctx: OrgContext, {
  applicationId,
  deliveryId,
  biocharProductId,
  appliedWetMassKg,
  facilityName,
  facilityGps,
}: {
  applicationId: string;
  deliveryId: string;
  biocharProductId: string;
  appliedWetMassKg: number;
  facilityName: string;
  facilityGps: GpsPair;
}): Promise<ChainGeoLeg[]> {
  requireOrgScope(ctx);
  const allocated = deliveryProductAllocations(ctx);
  const [row] = await db
    .select({
      loadMassKg: deliveryTripLoad(ctx).deliveredWetMassKg,
      deliveryDistanceKmOverride: deliveries.distanceKmOverride,
      deliveryDistanceSource: deliveries.distanceSource,
      recordedDistanceKm: deliveries.recordedDistanceKm,
      recordedDistanceSource: deliveries.recordedDistanceSource,
      locationName: customerLocations.name,
      locationGpsLatitude: customerLocations.gpsLatitude,
      locationGpsLongitude: customerLocations.gpsLongitude,
    })
    .from(deliveries)
    .innerJoin(allocated, and(eq(allocated.deliveryId, deliveries.id), eq(allocated.biocharProductId, biocharProductId)))
    .innerJoin(deliveryLines, and(eq(deliveryLines.id, allocated.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId)))
    .innerJoin(
      applications,
      and(
        eq(applications.id, applicationId),
        eq(applications.deliveryLineId, deliveryLines.id),
        eq(applications.organizationId, ctx.organizationId),
      ),
    )
    .leftJoin(
      customerLocations,
      and(eq(customerLocations.id, deliveries.customerLocationId), eq(customerLocations.organizationId, ctx.organizationId)),
    )
    .where(and(eq(deliveries.id, deliveryId), eq(deliveries.organizationId, ctx.organizationId)))
    .limit(1);

  if (!row) return [];

  const override = positiveOrNull(row.deliveryDistanceKmOverride);
  const distanceKm = override ?? positiveOrNull(row.recordedDistanceKm);
  const loadMassKg = positiveOrNull(row.loadMassKg);
  if (distanceKm == null || loadMassKg == null) return [];

  return [
    {
      id: `biochar:${biocharProductId}:application:${applicationId}`,
      kind: "outbound",
      entityType: "biochar",
      entityId: biocharProductId,
      originName: facilityName,
      originLat: facilityGps.lat,
      originLng: facilityGps.lng,
      destinationName: row.locationName,
      destinationLat: row.locationGpsLatitude,
      destinationLng: row.locationGpsLongitude,
      distanceKm,
      distanceSource:
        override != null
          ? (row.deliveryDistanceSource ?? "manual")
          : row.recordedDistanceSource,
      isDerived: true,
      loadMassKg,
      appliedWetMassKg,
      materialLabel: null,
      outerHref: null,
      outerCode: null,
      outerNodeId: null,
    },
  ];
}
