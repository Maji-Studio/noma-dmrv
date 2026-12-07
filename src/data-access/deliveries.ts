/**
 * Deliveries Data Access Layer
 * CRUD operations for deliveries with auth guards, pagination, and filtering
 */

import { deliveryTripLoad } from "./delivery-trip-load";
import { getDeliveryProofCounts } from "./delivery-proof";
import { db, type DbTransaction } from "@/db";
import {
  customerLocations,
  customers,
  deliveries,
  deliveryLines,
  type DeliveryLine,
  drivers,
  facilities,
  formulations,
  orders,
  storageLocations,
  vehicles,
  type Delivery
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import type { DeliveryFilterData, DeliveryStatus } from "@/schemas/deliveries";
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lte, sql, SQL } from "drizzle-orm";
import { effectiveDeliveryDistance } from "./delivery-distance-projections";
import { transportEvidenceDocumentCount } from "./transport-evidence-projections";
/** A saved line with the names an operator reads it by: its order, the product and the source bin. */
export type DeliveryLineWithNames = DeliveryLine & {
  orderCode: string;
  formulationName: string | null;
  binName: string | null;
};

export interface DeliveryWithRelations extends Delivery {
  lines: DeliveryLineWithNames[];
  status: DeliveryStatus;
  orderCode: string | null;
  facilityName: string | null;
  customerName: string | null;
  /** The order's customer location: where the goods went. */
  destinationName: string | null;
  /** Route ends for the transport map: the facility, then the destination. */
  facilityGpsLatitude: number | null;
  facilityGpsLongitude: number | null;
  destinationGpsLatitude: number | null;
  destinationGpsLongitude: number | null;
  driverName: string | null;
  vehicleName: string | null;
  effectiveDistanceKm: number | null;
  effectiveDistanceSource: "map_estimate" | "manual" | "document" | null;
  transportEvidenceDocumentCount: number;
  proofOfDeliveryCount: number;
}

export interface PaginatedDeliveries {
  items: DeliveryWithRelations[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface DeliveryDetail extends Delivery {
  lines: DeliveryLineWithNames[];
  orderCode: string | null;
  effectiveDistanceKm: number | null;
  effectiveDistanceSource: "map_estimate" | "manual" | "document" | null;
  transportEvidenceDocumentCount: number;
  customerName: string | null;
  destinationName: string | null;
  /** Route ends for the transport map: the facility, then the destination. */
  facilityGpsLatitude: number | null;
  facilityGpsLongitude: number | null;
  destinationGpsLatitude: number | null;
  destinationGpsLongitude: number | null;
  facility: {
    id: string;
    code: string;
    name: string;
  } | null;
  driver: {
    id: string;
    name: string;
  } | null;
  vehicle: {
    id: string;
    name: string;
    identifier: string;
  } | null;
}

// Auth guards
import { SafeError } from "@/lib/errors";
import { inDeliveryCreditBatchLineage } from "./credit-batch-lineage-filter";
import { requireOrgScope } from "./utils";

// ============================================
// Read Operations
// ============================================

export type DeliveryColumnAvailability = {
  distanceKmOverride: boolean;
  distanceSource: boolean;
  distanceNote: boolean;
  archivedAt: boolean;
};

let deliveryColumnAvailabilityPromise: Promise<DeliveryColumnAvailability> | null = null;

export async function getDeliveryColumnAvailability(): Promise<DeliveryColumnAvailability> {
  if (!deliveryColumnAvailabilityPromise) {
    deliveryColumnAvailabilityPromise = db
      .execute<{ column_name: string }>(sql`
        select column_name
        from information_schema.columns
        where table_schema = 'public'
          and table_name = 'deliveries'
          and column_name in (
            'distance_km_override',
            'distance_source',
            'distance_note',
            'archived_at'
          )
      `)
      .then(({ rows }) => {
        const columns = new Set(rows.map((row) => row.column_name));

        return {
          distanceKmOverride: columns.has("distance_km_override"),
          distanceSource: columns.has("distance_source"),
          distanceNote: columns.has("distance_note"),
          archivedAt: columns.has("archived_at"),
        };
      });
  }

  return deliveryColumnAvailabilityPromise;
}

function getDeliveryBaseSelection(columns: DeliveryColumnAvailability) {
  return {
    id: deliveries.id,
    organizationId: deliveries.organizationId,
    code: deliveries.code,
    facilityId: deliveries.facilityId,
    customerLocationId: deliveries.customerLocationId,
    deliveryDate: deliveries.deliveryDate,
    status: deliveries.status,
    transportClaimedByRemovalId: deliveries.transportClaimedByRemovalId,
    transportReservedBySubmissionId: deliveries.transportReservedBySubmissionId,
    distanceKmOverride: columns.distanceKmOverride
      ? deliveries.distanceKmOverride
      : sql<number | null>`null`.as("distance_km_override"),
    recordedDistanceKm: deliveries.recordedDistanceKm,
    recordedDistanceSource: deliveries.recordedDistanceSource,
    distanceSource: columns.distanceSource
      ? deliveries.distanceSource
      : sql<"map_estimate" | "manual" | "document" | null>`null`.as(
          "distance_source"
        ),
    distanceNote: columns.distanceNote
      ? deliveries.distanceNote
      : sql<string | null>`null`.as("distance_note"),
    driverId: deliveries.driverId,
    vehicleId: deliveries.vehicleId,
    archivedAt: columns.archivedAt
      ? deliveries.archivedAt
      : sql<Date | null>`null`.as("archived_at"),
    createdAt: deliveries.createdAt,
    updatedAt: deliveries.updatedAt,
      version: deliveries.version,
  };
}

/** Archived-row filter, skipped while the column has not been migrated yet. */
export function activeDeliveriesCondition(columns: DeliveryColumnAvailability): SQL[] {
  return columns.archivedAt ? [isNull(deliveries.archivedAt)] : [];
}

async function readDeliveryContents(ctx: OrgContext, tx: DbTransaction, ids: string[]) {
  requireOrgScope(ctx);
  const contents = new Map<string, { lines: DeliveryLineWithNames[]; codes: string[] }>();
  if (!ids.length) return contents;
  const rows = await tx.select({ line: deliveryLines, code: orders.code, formulationName: formulations.name, binName: storageLocations.name }).from(deliveryLines)
    .innerJoin(orders, and(eq(orders.id, deliveryLines.orderId), eq(orders.organizationId, ctx.organizationId)))
    .leftJoin(formulations, and(eq(formulations.id, orders.formulationId), eq(formulations.organizationId, ctx.organizationId)))
    .leftJoin(storageLocations, and(eq(storageLocations.id, deliveryLines.storageLocationId), eq(storageLocations.organizationId, ctx.organizationId)))
    .where(and(eq(deliveryLines.organizationId, ctx.organizationId), inArray(deliveryLines.deliveryId, ids)))
    .orderBy(deliveryLines.position);
  for (const { line, code, formulationName, binName } of rows) {
    const group = contents.get(line.deliveryId) ?? { lines: [], codes: [] };
    group.lines.push({ ...line, orderCode: code, formulationName, binName });
    group.codes.push(code);
    contents.set(line.deliveryId, group);
  }
  return contents;
}

/**
 * Get all deliveries with pagination and filtering
 */
export async function getDeliveries(
  ctx: OrgContext,
  filters?: Partial<DeliveryFilterData>
): Promise<PaginatedDeliveries> {
  requireOrgScope(ctx);
  const deliveryColumns = await getDeliveryColumnAvailability();

  const {
    search,
    orderId,
    facilityId,
    creditBatchId,
    ids,
    status,
    fromDate,
    toDate,
    page = 1,
    pageSize = 20,
    sortBy = "deliveryDate",
    sortOrder = "desc",
  } = filters ?? {};

  // Build where conditions — archived deliveries (facility archive cascade) are hidden
  const conditions: SQL[] = [
    eq(deliveries.organizationId, ctx.organizationId),
    ...activeDeliveriesCondition(deliveryColumns),
  ];

  if (ids?.length) {
    conditions.push(inArray(deliveries.id, ids));
  }

  if (search) {
    const searchPattern = `%${search}%`;
    conditions.push(ilike(deliveries.code, searchPattern));
  }

  if (orderId) {
    conditions.push(inArray(deliveries.id, db.select({ id: deliveryLines.deliveryId }).from(deliveryLines)
      .where(and(eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.orderId, orderId)))));
  }

  if (facilityId) {
    conditions.push(eq(deliveries.facilityId, facilityId));
  }

  if (creditBatchId) {
    conditions.push(
      inDeliveryCreditBatchLineage(
        ctx,
        creditBatchId,
        deliveries.id,
      ),
    );
  }

  if (status) {
    conditions.push(eq(deliveries.status, status));
  }

  if (fromDate) {
    conditions.push(gte(deliveries.deliveryDate, fromDate));
  }

  if (toDate) {
    conditions.push(lte(deliveries.deliveryDate, toDate));
  }

  const whereClause = and(...conditions);

  // Build sort clause
  const load = deliveryTripLoad(ctx);
  const sortColumn = {
    code: deliveries.code,
    deliveryDate: deliveries.deliveryDate,
    deliveredWetMassKg: load.deliveredWetMassKg,
    massDryKg: load.massDryKg,
    status: deliveries.status,
    createdAt: deliveries.createdAt,
    updatedAt: deliveries.updatedAt,
  }[sortBy] ?? deliveries.deliveryDate;

  const orderFn = sortOrder === "desc" ? desc : asc;

  return db.transaction(async tx => {
    // Count total for pagination
    // org-scope-ok: whereClause includes the active organization predicate.
    const [{ totalCount }] = await tx
      .select({ totalCount: count() })
      .from(deliveries)
      .where(whereClause);

    const total = Number(totalCount);
    const totalPages = Math.ceil(total / pageSize);
    const offset = (page - 1) * pageSize;

    // Get deliveries with related entity names
    const deliveryList = await tx
      .select({
        ...getDeliveryBaseSelection(deliveryColumns),
        facilityName: facilities.name,
        customerName: customers.name,
        destinationName: customerLocations.name,
        facilityGpsLatitude: facilities.gpsLatitude,
        facilityGpsLongitude: facilities.gpsLongitude,
        destinationGpsLatitude: customerLocations.gpsLatitude,
        destinationGpsLongitude: customerLocations.gpsLongitude,
        driverName: drivers.name,
        vehicleName: vehicles.name,
        transportEvidenceDocumentCount: transportEvidenceDocumentCount(
          ctx.organizationId,
          "delivery",
          "deliveryId",
        ),
      })
      .from(deliveries)
      .leftJoin(facilities, and(eq(deliveries.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
      .leftJoin(customerLocations, and(eq(customerLocations.id, deliveries.customerLocationId), eq(customerLocations.organizationId, ctx.organizationId)))
      .leftJoin(customers, and(eq(customers.id, customerLocations.customerId), eq(customers.organizationId, ctx.organizationId)))
      .leftJoin(drivers, and(eq(deliveries.driverId, drivers.id), eq(drivers.organizationId, ctx.organizationId)))
      .leftJoin(vehicles, and(eq(deliveries.vehicleId, vehicles.id), eq(vehicles.organizationId, ctx.organizationId)))
      .where(whereClause)
      .orderBy(orderFn(sortColumn), orderFn(deliveries.code), orderFn(deliveries.id))
      .limit(pageSize)
      .offset(offset);

    const deliveryIds = deliveryList.map(delivery => delivery.id);
    const [contents, proofCounts] = await Promise.all([readDeliveryContents(ctx, tx, deliveryIds), getDeliveryProofCounts(ctx, deliveryIds, tx)]);
    return {
      items: deliveryList.map((delivery) => ({ ...delivery, lines: contents.get(delivery.id)?.lines ?? [], orderCode: contents.get(delivery.id)?.codes.join(", ") ?? null, ...effectiveDeliveryDistance(delivery), proofOfDeliveryCount: proofCounts.get(delivery.id) ?? 0 })),
      total,
      page,
      pageSize,
      totalPages,
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

/**
 * Get a single delivery with all its relationships
 */
export async function getDeliveryWithRelations(
  ctx: OrgContext,
  deliveryId: string
): Promise<DeliveryDetail> {
  requireOrgScope(ctx);
  const deliveryColumns = await getDeliveryColumnAvailability();

  return db.transaction(async tx => {
    // Get delivery with related data
    const [deliveryRow] = await tx
      .select({
        ...getDeliveryBaseSelection(deliveryColumns),
        customerName: customers.name,
        destinationName: customerLocations.name,
        facilityGpsLatitude: facilities.gpsLatitude,
        facilityGpsLongitude: facilities.gpsLongitude,
        destinationGpsLatitude: customerLocations.gpsLatitude,
        destinationGpsLongitude: customerLocations.gpsLongitude,
        facilityCode: facilities.code,
        facilityName: facilities.name,
        driverName: drivers.name,
        vehicleName: vehicles.name,
        vehicleIdentifier: vehicles.identifier,
        transportEvidenceDocumentCount: transportEvidenceDocumentCount(
          ctx.organizationId,
          "delivery",
          "deliveryId",
        ),
      })
      .from(deliveries)
      .leftJoin(customerLocations, and(eq(customerLocations.id, deliveries.customerLocationId), eq(customerLocations.organizationId, ctx.organizationId)))
      .leftJoin(customers, and(eq(customers.id, customerLocations.customerId), eq(customers.organizationId, ctx.organizationId)))
      .leftJoin(facilities, and(eq(deliveries.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
      .leftJoin(drivers, and(eq(deliveries.driverId, drivers.id), eq(drivers.organizationId, ctx.organizationId)))
      .leftJoin(vehicles, and(eq(deliveries.vehicleId, vehicles.id), eq(vehicles.organizationId, ctx.organizationId)))
      .where(and(eq(deliveries.id, deliveryId), eq(deliveries.organizationId, ctx.organizationId)));

    if (!deliveryRow) {
      throw new SafeError("Delivery not found");
    }

    const contents = (await readDeliveryContents(ctx, tx, [deliveryId])).get(deliveryId);
    return {
      ...deliveryRow,
      ...effectiveDeliveryDistance(deliveryRow),
      lines: contents?.lines ?? [],
      orderCode: contents?.codes.join(", ") ?? null,
      facility: deliveryRow.facilityId
        ? {
            id: deliveryRow.facilityId,
            code: deliveryRow.facilityCode ?? "",
            name: deliveryRow.facilityName ?? "",
          }
        : null,
      driver: deliveryRow.driverId
        ? {
            id: deliveryRow.driverId,
            name: deliveryRow.driverName ?? "",
          }
        : null,
      vehicle: deliveryRow.vehicleId
        ? {
            id: deliveryRow.vehicleId,
            name: deliveryRow.vehicleName ?? "",
            identifier: deliveryRow.vehicleIdentifier ?? "",
          }
        : null,
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

// ============================================
// Mutation exports
// ============================================

export { deleteDelivery, type CreatedDelivery, type UpdatedDelivery } from './delivery-output-writes';
