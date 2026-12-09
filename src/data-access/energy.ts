import { deliveryTripLoad } from "./delivery-trip-load";
import { loadBatchProductionRelativeRemovals } from "./batch-production-relative-removals";
import { loadCountedFailedTransportOwners } from "./production-source-manifest";
import { loadRunEmissionContributors } from "./credit-batch-emission-contributors";
import { getFeedstockTransportOwners } from "./feedstock-transport-ownership";
import { loadFacilityEmissionEntryFlows } from "./emission-entry-energy";
import { effectiveDeliveryDistance } from "./delivery-distance-projections";
/**
 * The energy read (ADR 0031): everything the attribution in
 * `@/lib/energy/attribution` needs for one facility, in one pass.
 *
 * It loads the facility's whole history rather than the requested period. A
 * delivery inside the period carries biochar made by runs before it, and a
 * credit batch reaches back to its first run; the attribution filters its
 * output to the period. Every query filters on the active organization as
 * well as the facility, so a foreign facility id reads as an empty facility.
 *
 * Runs exclude cancelled and archived ones, like the old facility energy
 * totals did. Days are facility-local `YYYY-MM-DD`: run starts and deliveries
 * are instants read in the facility zone, while application dates and
 * feedstock receipt dates are calendar days stored as UTC midnight, so their
 * UTC day is the day the operator chose.
 */
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import {
  applicationOutputAllocations,
  applications,
  creditBatches,
  customerLocations,
  customers,
  deliveries,
  facilities,
  feedstocks,
  deliveryLines,
  outputStockAllocations,
  outputStockRunAllocations,
  productionRuns,
  reactors,
  transportLegs,
} from "@/db/schema";
import type { OrgContext } from "@/lib/auth/server";
import { UNKNOWN_FACILITY_TIMEZONE, formatFacilityDate, formatUtcDate } from "@/lib/date-utils";
import type {
  EnergyFeedstockInput,
  EnergyInputs,
  EnergyRunShareInput,
} from "@/lib/energy/types";
import { CANCELLED_PRODUCTION_RUN_STATUS, FAILED_PRODUCTION_RUN_STATUS } from "@/lib/production-runs/lifecycle";
import { KG_PER_TONNE } from "@/lib/calculations/unit-conversions";
import { requireOrgScope } from "./utils";

const FEEDSTOCK_LEG_ENTITY_TYPE = "feedstock";

export interface EnergyFacilityInputs {
  /** IANA zone the days were computed in. */
  timeZone: string;
  inputs: EnergyInputs;
}

const EMPTY_INPUTS: EnergyInputs = {
  runs: [],
  feedstocks: [],
  deliveries: [],
  deliveryRunShares: [],
  applications: [],
  applicationRunShares: [],
  creditBatches: [],
};

function toShares(
  rows: { ownerId: string | null; runId: string; dryMassKg: number }[],
): EnergyRunShareInput[] {
  return rows
    .filter((row): row is EnergyRunShareInput => row.ownerId != null && row.dryMassKg > 0)
    .map((row) => ({ ownerId: row.ownerId, runId: row.runId, dryMassKg: row.dryMassKg }));
}

export async function getEnergyInputs(ctx: OrgContext, facilityId: string): Promise<EnergyFacilityInputs> {
  requireOrgScope(ctx);
  const result = await getRecordedEnergyInputs(ctx, facilityId);
  if (result.inputs === EMPTY_INPUTS) return result;
  result.inputs.emissionEntryFlows = await loadFacilityEmissionEntryFlows(ctx, facilityId);
  return result;
}

/** Recorded automatic activity, also readable within a consistent caller transaction. */
export async function getRecordedEnergyInputs(
  ctx: OrgContext,
  facilityId: string,
  reader: DbTransaction | typeof db = db,
): Promise<EnergyFacilityInputs> {
  requireOrgScope(ctx);
  const orgId = ctx.organizationId;

  const [facility] = await reader
    .select({ timezone: facilities.timezone })
    .from(facilities)
    .where(and(eq(facilities.id, facilityId), eq(facilities.organizationId, orgId)));
  if (!facility) {
    return { timeZone: UNKNOWN_FACILITY_TIMEZONE, inputs: EMPTY_INPUTS };
  }
  const timeZone = facility.timezone;
  const dayOf = (instant: Date) => formatFacilityDate(instant, timeZone);

  const facilityRuns = and(
    eq(productionRuns.facilityId, facilityId),
    eq(productionRuns.organizationId, orgId),
    isNull(productionRuns.archivedAt),
    ne(productionRuns.status, CANCELLED_PRODUCTION_RUN_STATUS),
  );
  const facilityDeliveries = and(
    eq(deliveries.facilityId, facilityId),
    eq(deliveries.organizationId, orgId),
    isNull(deliveries.archivedAt),
  );

  const [
    runRows,
    batchRows,
    feedstockRows,
    legRows,
    deliveryRows,
    deliveryShareRows,
    applicationRows,
    applicationShareRows,
  ] = await Promise.all([
    reader
      .select({
        id: productionRuns.id,
        code: productionRuns.code,
        startTime: productionRuns.startTime,
        reactorName: reactors.identifier,
        status: productionRuns.status,
        dieselOperationLiters: productionRuns.dieselOperationLiters,
        dieselGensetLiters: productionRuns.dieselGensetLiters,
        preprocessingFuelLiters: productionRuns.preprocessingFuelLiters,
        electricityKwh: productionRuns.electricityKwh,
        biocharDryMassKg: productionRuns.biocharDryMassKg,
      })
      .from(productionRuns)
      .leftJoin(
        reactors,
        and(eq(reactors.id, productionRuns.reactorId), eq(reactors.organizationId, orgId)),
      )
      .where(facilityRuns),
    reader
      .select({
        productionEmissionsClaimedByRemovalId: creditBatches.productionEmissionsClaimedByRemovalId,
        productionEmissionsClaimReservedBySubmissionId: creditBatches.productionEmissionsClaimReservedBySubmissionId,
        id: creditBatches.id,
        code: creditBatches.code,
        startDate: creditBatches.startDate,
        endDate: creditBatches.endDate,
      })
      .from(creditBatches)
      .where(
        and(
          eq(creditBatches.facilityId, facilityId),
          eq(creditBatches.organizationId, orgId),
          isNull(creditBatches.archivedAt),
        ),
      ),
    reader
      .select({
        id: feedstocks.id,
        code: feedstocks.code,
        deliveryDate: feedstocks.deliveryDate,
        createdAt: feedstocks.createdAt,
      })
      .from(feedstocks)
      .where(
        and(
          eq(feedstocks.facilityId, facilityId),
          eq(feedstocks.organizationId, orgId),
          isNull(feedstocks.archivedAt),
        ),
      ),
    reader
      .select({
        feedstockId: transportLegs.entityId,
        distanceKm: transportLegs.distanceKm,
        loadMassKg: transportLegs.loadMassKg,
        method: transportLegs.transportMethodType,
      })
      .from(transportLegs)
      .innerJoin(
        feedstocks,
        and(
          eq(feedstocks.id, transportLegs.entityId),
          eq(feedstocks.organizationId, orgId),
          eq(feedstocks.facilityId, facilityId),
        ),
      )
      .where(
        and(
          eq(transportLegs.organizationId, orgId),
          eq(transportLegs.entityType, FEEDSTOCK_LEG_ENTITY_TYPE),
        ),
      ),
    reader
      .select({
        id: deliveries.id,
        code: deliveries.code,
        deliveryDate: deliveries.deliveryDate,
        customerName: customers.name,
        recordedDistanceKm: deliveries.recordedDistanceKm,
        recordedDistanceSource: deliveries.recordedDistanceSource,
        distanceSource: deliveries.distanceSource,
        distanceKmOverride: deliveries.distanceKmOverride,
        ...deliveryTripLoad(ctx),
      })
      .from(deliveries)
      .leftJoin(customerLocations, and(eq(customerLocations.id, deliveries.customerLocationId), eq(customerLocations.organizationId, orgId)))
      .leftJoin(customers, and(eq(customers.id, customerLocations.customerId), eq(customers.organizationId, orgId)))
      .where(facilityDeliveries),
    // Net dry mass per delivery line and source run. Reversal rows are negative,
    // so the sum is what the truck actually carried from each run.
    reader
      .select({
        ownerId: deliveryLines.deliveryId,
        deliveryLineId: deliveryLines.id,
        runId: outputStockRunAllocations.productionRunId,
        dryMassKg: sql<number>`sum(${outputStockRunAllocations.dryMassKg})`.mapWith(Number),
      })
      .from(outputStockRunAllocations)
      .innerJoin(
        outputStockAllocations,
        and(
          eq(outputStockAllocations.id, outputStockRunAllocations.allocationId),
          eq(outputStockAllocations.organizationId, orgId),
        ),
      )
      .innerJoin(deliveryLines, and(eq(deliveryLines.id, outputStockAllocations.deliveryLineId), eq(deliveryLines.organizationId, orgId)))
      .innerJoin(
        deliveries,
        and(eq(deliveries.id, deliveryLines.deliveryId), facilityDeliveries),
      )
      .where(eq(outputStockRunAllocations.organizationId, orgId))
      .groupBy(deliveryLines.deliveryId, deliveryLines.id, outputStockRunAllocations.productionRunId),
    reader
      .select({
        id: applications.id,
        code: applications.code,
        applicationDate: applications.applicationDate,
        deliveryId: deliveryLines.deliveryId,
        deliveryLineId: deliveryLines.id,
        dryTons: applications.biocharAppliedDryTons,
        fieldName: applications.fieldIdentifier,
      })
      .from(applications)
      .innerJoin(deliveryLines, and(eq(deliveryLines.id, applications.deliveryLineId), eq(deliveryLines.organizationId, orgId)))
      .innerJoin(deliveries, and(eq(deliveries.id, deliveryLines.deliveryId), facilityDeliveries))
      .where(eq(applications.organizationId, orgId)),
    reader
      .select({
        ownerId: applicationOutputAllocations.applicationId,
        runId: applicationOutputAllocations.productionRunId,
        dryMassKg: sql<number>`sum(${applicationOutputAllocations.dryMassKg})`.mapWith(Number),
      })
      .from(applicationOutputAllocations)
      .innerJoin(deliveryLines, and(eq(deliveryLines.id, applicationOutputAllocations.deliveryLineId), eq(deliveryLines.organizationId, orgId)))
      .innerJoin(
        deliveries,
        and(eq(deliveries.id, deliveryLines.deliveryId), facilityDeliveries),
      )
      .where(eq(applicationOutputAllocations.organizationId, orgId))
      .groupBy(applicationOutputAllocations.applicationId, applicationOutputAllocations.productionRunId),
  ]);

  const [transportOwners, contributors] = await Promise.all([
    getFeedstockTransportOwners(ctx, feedstockRows.map((row) => row.id), reader),
    loadRunEmissionContributors(ctx, runRows.map(run => run.id), reader),
  ]);
  const failed = contributors.filter(run => run.kind === "failed" && run.creditBatchId !== null);
  const countedFailedOwners = await loadCountedFailedTransportOwners(ctx, failed, reader,
    await loadBatchProductionRelativeRemovals(ctx, batchRows, reader));
  const failedRunIds = new Set(failed.map(run => run.runId));
  for (const [id, runId] of transportOwners) {
    if (failedRunIds.has(runId) && !countedFailedOwners.has(id)) transportOwners.delete(id);
  }
  const batchByRun = new Map(contributors.map(run => [run.runId, run.creditBatchId]));

  const legsByFeedstock = new Map<string, EnergyFeedstockInput["legs"]>();
  for (const leg of legRows) {
    const legs = legsByFeedstock.get(leg.feedstockId) ?? [];
    legs.push({ distanceKm: leg.distanceKm, loadMassKg: leg.loadMassKg, method: leg.method });
    legsByFeedstock.set(leg.feedstockId, legs);
  }

  return {
    timeZone,
    inputs: {
      runs: runRows.map((run) => ({
        id: run.id,
        code: run.code,
        status: run.status,
        day: dayOf(run.startTime),
        reactorName: run.reactorName,
        creditBatchId: batchByRun.get(run.id) ?? null,
        dieselOperationLiters: run.dieselOperationLiters,
        dieselGensetLiters: run.dieselGensetLiters,
        preprocessingFuelLiters: run.preprocessingFuelLiters,
        electricityKwh: run.electricityKwh,
        biocharDryMassKg: run.status === FAILED_PRODUCTION_RUN_STATUS ? null : run.biocharDryMassKg,
      })),
      feedstocks: feedstockRows.map((feedstock) => ({
        id: feedstock.id,
        code: feedstock.code,
        day: feedstock.deliveryDate ? formatUtcDate(feedstock.deliveryDate) : dayOf(feedstock.createdAt),
        transportOwnerRunId: transportOwners.get(feedstock.id) ?? null,
        legs: legsByFeedstock.get(feedstock.id) ?? [],
      })),
      deliveries: deliveryRows.map((delivery) => ({
        id: delivery.id,
        code: delivery.code,
        day: dayOf(delivery.deliveryDate),
        customerName: delivery.customerName,
        effectiveDistanceKm: effectiveDeliveryDistance(delivery).effectiveDistanceKm,
        deliveredWetMassKg: delivery.deliveredWetMassKg,
        massDryKg: delivery.massDryKg,
      })),
      deliveryRunShares: deliveryShareRows.filter(row => row.dryMassKg > 0),
      applications: applicationRows.map((application) => ({
        id: application.id,
        code: application.code,
        day: formatUtcDate(application.applicationDate),
        deliveryId: application.deliveryId,
        deliveryLineId: application.deliveryLineId,
        dryMassKg: application.dryTons == null ? null : application.dryTons * KG_PER_TONNE,
        fieldName: application.fieldName,
      })),
      applicationRunShares: toShares(applicationShareRows),
      creditBatches: batchRows,
    },
  };
}

