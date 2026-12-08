import { db } from "@/db";
import { numericAggregate } from "@/db/aggregate";
import { applications, type Application } from "@/db/schema/application";
import { facilities, storageLocations } from "@/db/schema/facilities";
import { deliveries, deliveryLines, orders } from "@/db/schema/logistics";
import { customerLocations, customers } from "@/db/schema/parties";
import { formulations } from "@/db/schema/products";
import type { OrgContext } from "@/lib/auth/server";
import { KG_PER_TONNE } from "@/lib/calculations/unit-conversions";
import type { ApplicationEvidenceMethod, ApplicationStatus } from "@/schemas/applications";
import type { DeliveryStatus } from "@/schemas/deliveries";
import { and, count, desc, eq, getTableColumns, ilike, inArray, isNotNull, isNull, or, SQL, sql } from "drizzle-orm";
import { getApplicationAllocationShares, type ApplicationAllocationShare } from "./delivery-allocation-provenance";
import { getMixBinHeldApplicationIds } from "./mix-bin-credit-hold";
import { applicationEvidenceGapCountSql } from "./application-evidence-sql";
import { inApplicationCreditBatchLineage } from "./credit-batch-lineage-filter";
import { facilityTimestampDateExpr } from "./output-stock-dates";
import { requireOrgScope } from "./utils";
import { applicationSiteDefaultsQuery } from "./application-site-defaults";
const DEFAULT_PAGE_SIZE = 100;

export interface ApplicationDeliveryOptionData {
  id: string;
  deliveryId: string;
  facilityTimezone: string | null;
  code: string;
  status: DeliveryStatus;
  deliveryDate: Date;
  /** The delivery's calendar day on its facility clock ("YYYY-MM-DD"). */
  deliveryDay: string | null;
  orderCode: string | null;
  formulationName: string | null;
  productBinName: string | null;
  massDryKg: number | null;
  deliveredWetMassKg: number | null;
  orderQuantityKg: number | null;
  moistureContentPercent: number | null;
  defaultSoilTemperatureC: number | null;
  facilityDefaultSoilTemperatureC: number | null;
  destinationGpsLatitude: number | null;
  destinationGpsLongitude: number | null;
  alreadyAppliedWetKg: number;
  alreadyAppliedDryKg: number;
}

/**
 * Get applications with pagination
 */
/**
 * Application list row enriched with distribution context (customer + field
 * location) resolved from the delivery's order customer location.
 */
export interface ApplicationListItem extends Application {
  deliveryId: string;
  /** Owning delivery's facility, used by linked-record facility reconciliation. */
  facilityId: string;
  allocationShares: ApplicationAllocationShare[];
  /** Drawn from a mix bin: recorded as usual, but held out of credit batches (ADR 0030). */
  heldOutOfCredits: boolean;
  deliveryCode: string;
  /** The order this application's delivery line supplied; null when the line has none. */
  orderCode: string | null;
  customerName: string | null;
  locationName: string | null;
  /** Join-derived count of missing visual roles or boundary evidence inputs. */
  evidenceGapCount: number;
  /**
   * Facility durability tier (ADR 0021), join-derived via the delivery's
   * facility. Drives tier-aware certify readiness — soil temperature is a
   * 200-year-only input, so its gap is scoped to 200-year facilities
   * (certify-field-registry.ts → application.soilTemperatureC condition).
   */
  durabilityOption: "200_year" | "1000_year";
}

export interface ApplicationListOptions {
  page?: number;
  pageSize?: number;
  facilityId?: string;
  creditBatchId?: string;
  ids?: string[];
  search?: string;
  status?: ApplicationStatus;
  evidenceMethod?: ApplicationEvidenceMethod;
  /**
   * With `ids` only: also return applications whose delivery was archived with
   * its facility, so a link opens the record read only (#1499). Lists never set it.
   */
  includeArchived?: boolean;
}

export async function getApplications(
  ctx: OrgContext,
  options?: ApplicationListOptions,
): Promise<{ items: ApplicationListItem[]; total: number; page: number; pageSize: number; totalPages: number }> {
  requireOrgScope(ctx);

  const page = options?.page ?? 1;
  const pageSize = options?.pageSize ?? DEFAULT_PAGE_SIZE;
  const offset = (page - 1) * pageSize;
  // Applications carry no archived_at — hide them via their archived delivery,
  // except for an exact-id read that asks for archived rows.
  const conditions: SQL[] = [eq(applications.organizationId, ctx.organizationId)];
  if (!(options?.includeArchived && options.ids?.length)) {
    conditions.push(isNull(deliveries.archivedAt));
  }

  if (options?.facilityId) {
    conditions.push(eq(deliveries.facilityId, options.facilityId));
  }
  if (options?.creditBatchId) {
    conditions.push(
      inApplicationCreditBatchLineage(
        ctx,
        options.creditBatchId,
        applications.id,
      ),
    );
  }
  if (options?.ids?.length) {
    conditions.push(inArray(applications.id, options.ids));
  }
  if (options?.search?.trim()) {
    const searchPattern = `%${options.search.trim()}%`;
    conditions.push(
      or(
        ilike(applications.code, searchPattern),
        ilike(deliveries.code, searchPattern),
        ilike(applications.fieldIdentifier, searchPattern),
        ilike(applications.cropType, searchPattern),
        ilike(customers.name, searchPattern),
        ilike(customerLocations.name, searchPattern),
      )!,
    );
  }
  if (options?.status) {
    conditions.push(eq(applications.status, options.status));
  }
  if (options?.evidenceMethod) {
    // Legacy rows with no stored method render as Visual throughout the UI,
    // so the server facet must preserve that same fallback.
    conditions.push(
      options.evidenceMethod === "visual"
        ? or(
            eq(applications.evidenceMethod, options.evidenceMethod),
            isNull(applications.evidenceMethod),
          )!
        : eq(applications.evidenceMethod, options.evidenceMethod),
    );
  }

  const whereClause = and(...conditions);

  const [{ totalCount }] = await db
    .select({ totalCount: count() })
    .from(applications)
    .innerJoin(deliveryLines, and(eq(deliveryLines.id, applications.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId)))
    .innerJoin(deliveries, and(eq(deliveryLines.deliveryId, deliveries.id), eq(deliveries.organizationId, ctx.organizationId)))
    .leftJoin(orders, and(eq(deliveryLines.orderId, orders.id), eq(orders.organizationId, ctx.organizationId)))
    .leftJoin(customers, and(eq(orders.customerId, customers.id), eq(customers.organizationId, ctx.organizationId)))
    .leftJoin(
      customerLocations,
      and(
        eq(
          customerLocations.id,
          deliveries.customerLocationId,
        ),
        eq(customerLocations.organizationId, ctx.organizationId),
      ),
    )
    .where(whereClause);

  const total = Number(totalCount);

  const items = await db
    .select({
      id: applications.id,
      organizationId: applications.organizationId,
      code: applications.code,
      status: applications.status,
      applicationDate: applications.applicationDate,
      deliveryLineId: applications.deliveryLineId,
      deliveryId: deliveries.id,
      facilityId: deliveries.facilityId,
      deliveryCode: deliveries.code,
      orderCode: orders.code,
      biocharAppliedTons: applications.biocharAppliedTons,
      biocharAppliedDryTons: applications.biocharAppliedDryTons,
      fieldSizeHa: applications.fieldSizeHa,
      fieldIdentifier: applications.fieldIdentifier,
      cropType: applications.cropType,
      gpsLatitude: applications.gpsLatitude,
      gpsLongitude: applications.gpsLongitude,
      applicationMethodType: applications.applicationMethodType,
      evidenceMethod: applications.evidenceMethod,
      gisBoundary: applications.gisBoundary,
      soilTemperatureSource: applications.soilTemperatureSource,
      soilTemperatureC: applications.soilTemperatureC,
      co2eStoredTonnes: applications.co2eStoredTonnes,
      createdAt: applications.createdAt,
      updatedAt: applications.updatedAt,
      version: applications.version,
      customerName: customers.name,
      locationName: customerLocations.name,
      durabilityOption: facilities.durabilityOption,
      evidenceGapCount: applicationEvidenceGapCountSql(),
    })
    .from(applications)
    .innerJoin(deliveryLines, and(eq(deliveryLines.id, applications.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId)))
    .innerJoin(deliveries, and(eq(deliveryLines.deliveryId, deliveries.id), eq(deliveries.organizationId, ctx.organizationId)))
    .innerJoin(facilities, and(eq(facilities.id, deliveries.facilityId), eq(facilities.organizationId, ctx.organizationId)))
    .leftJoin(orders, and(eq(deliveryLines.orderId, orders.id), eq(orders.organizationId, ctx.organizationId)))
    .leftJoin(customers, and(eq(orders.customerId, customers.id), eq(customers.organizationId, ctx.organizationId)))
    .leftJoin(
      customerLocations,
      and(
        eq(
          customerLocations.id,
          deliveries.customerLocationId,
        ),
        eq(customerLocations.organizationId, ctx.organizationId),
      ),
    )
    .where(whereClause)
    .orderBy(desc(applications.applicationDate), desc(applications.code), desc(applications.id))
    .limit(pageSize)
    .offset(offset);

  const allocationShares = await getApplicationAllocationShares(ctx, items.map(item => item.id));
  const heldOut = await getMixBinHeldApplicationIds(ctx, db, items.map(item => item.id));
  return {
    items: items.map(item => ({ ...item, allocationShares: allocationShares.filter(share => share.applicationId === item.id), heldOutOfCredits: heldOut.has(item.id) })),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
}

export async function getApplicationDeliveryOptions(
  ctx: OrgContext,
  facilityId?: string,
): Promise<ApplicationDeliveryOptionData[]> {
  requireOrgScope(ctx);

  const conditions: SQL[] = [eq(deliveries.organizationId, ctx.organizationId), isNull(deliveries.archivedAt)];
  if (facilityId) {
    conditions.push(eq(deliveries.facilityId, facilityId));
  }

  return readApplicationDeliveries(ctx, and(...conditions));
}

/** One application's recorded source, including facility-cascade archives. Never authorizes writes. */
export async function getLinkedApplicationDelivery(ctx: OrgContext, applicationId: string): Promise<(ApplicationDeliveryOptionData & { facilityTimezone: string | null }) | null> {
  requireOrgScope(ctx);
  const linkedDelivery = db.select({ deliveryLineId: applications.deliveryLineId }).from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.organizationId, ctx.organizationId)));
  const archivedFacility = db.select({ id: facilities.id }).from(facilities).where(and(
    eq(facilities.organizationId, ctx.organizationId), isNotNull(facilities.archivedAt),
    eq(deliveries.archivedAt, facilities.archivedAt),
  ));
  const results = await readApplicationDeliveries(ctx, and(
    inArray(deliveryLines.id, linkedDelivery),
    or(isNull(deliveries.archivedAt), inArray(deliveries.facilityId, archivedFacility)),
  ));
  return results[0] ?? null;
}

async function readApplicationDeliveries(ctx: OrgContext, rowFilter: SQL | undefined) {
  requireOrgScope(ctx);
  const site = applicationSiteDefaultsQuery(ctx).as("application_site_defaults");
  const whereClause = and(eq(deliveries.organizationId, ctx.organizationId), rowFilter);

  const [rawDeliveries, appliedRows] = await Promise.all([
    db
      .select({
        id: deliveryLines.id,
        deliveryId: deliveries.id,
        code: deliveries.code,
        status: deliveries.status,
        deliveryDate: deliveries.deliveryDate,
        facilityTimezone: facilities.timezone,
        deliveryDay: facilityTimestampDateExpr(deliveries.deliveryDate, facilities.timezone),
        orderCode: orders.code,
        formulationName: formulations.name,
        productBinName: storageLocations.name,
        massDryKg: deliveryLines.massDryKg,
        deliveredWetMassKg: deliveryLines.deliveredWetMassKg,
        orderQuantityKg: orders.quantityKg,
        moistureContentPercent: deliveryLines.moistureContentPercent,
        defaultSoilTemperatureC: site.defaultSoilTemperatureC,
        facilityDefaultSoilTemperatureC: site.facilityDefaultSoilTemperatureC,
        destinationGpsLatitude: site.gpsLatitude,
        destinationGpsLongitude: site.gpsLongitude,
      })
      .from(deliveries)
      .innerJoin(deliveryLines, and(eq(deliveryLines.deliveryId, deliveries.id), eq(deliveryLines.organizationId, ctx.organizationId)))
      .leftJoin(facilities, and(eq(facilities.id, deliveries.facilityId), eq(facilities.organizationId, ctx.organizationId)))
      .leftJoin(orders, and(eq(deliveryLines.orderId, orders.id), eq(orders.organizationId, ctx.organizationId)))
      .leftJoin(site, eq(site.deliveryId, deliveries.id))
      .leftJoin(formulations, and(eq(formulations.id, sql`orders.formulation_id`), eq(formulations.organizationId, ctx.organizationId)))
      .leftJoin(
        storageLocations,
        and(
          eq(deliveryLines.storageLocationId, storageLocations.id),
          eq(storageLocations.organizationId, ctx.organizationId),
        ),
      )
      .where(whereClause)
      .orderBy(desc(deliveries.deliveryDate), deliveries.id, deliveryLines.position),
    db
      .select({
        deliveryLineId: applications.deliveryLineId,
        totalAppliedKg: numericAggregate(
          sql<number>`coalesce(sum(${applications.biocharAppliedTons}) * ${KG_PER_TONNE}, 0)`,
        ),
        totalAppliedDryKg: numericAggregate(
          sql<number>`coalesce(sum(${applications.biocharAppliedDryTons}) * ${KG_PER_TONNE}, 0)`,
        ),
      })
      .from(applications)
      .innerJoin(deliveryLines, and(eq(deliveryLines.id, applications.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId)))
    .innerJoin(deliveries, and(eq(deliveryLines.deliveryId, deliveries.id), eq(deliveries.organizationId, ctx.organizationId)))
      .where(and(whereClause, eq(applications.organizationId, ctx.organizationId)))
      .groupBy(applications.deliveryLineId),
  ]);

  const appliedByLineId = new Map(
    appliedRows.map((row) => [row.deliveryLineId, row])
  );

  return rawDeliveries.map((line) => {
    const applied = appliedByLineId.get(line.id);
    return {
      ...line,
      alreadyAppliedWetKg: applied?.totalAppliedKg ?? 0,
      alreadyAppliedDryKg: applied?.totalAppliedDryKg ?? 0,
    };
  });
}

/**
 * Get application by ID
 */
export async function getApplicationById(ctx: OrgContext, id: string): Promise<(Application & { deliveryId: string; allocationShares: ApplicationAllocationShare[] }) | null> {
  requireOrgScope(ctx);
  const [application] = await db
    .select({ ...getTableColumns(applications), deliveryId: deliveryLines.deliveryId })
    .from(applications)
    .innerJoin(deliveryLines, and(eq(deliveryLines.id, applications.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId)))
    .where(and(eq(applications.id, id), eq(applications.organizationId, ctx.organizationId)));
  return application ? { ...application, allocationShares: await getApplicationAllocationShares(ctx, [application.id]) } : null;
}

/**
 * Get application by code
 */
export async function getApplicationByCode(ctx: OrgContext, code: string): Promise<Application | null> {
  requireOrgScope(ctx);
  const [application] = await db
    .select()
    .from(applications)
    .where(and(eq(applications.code, code), eq(applications.organizationId, ctx.organizationId)));
  return application ?? null;
}
