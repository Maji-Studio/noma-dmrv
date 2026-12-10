import { deliveryTripLoad } from "./delivery-trip-load";
import { getFeedstockTransportOwners } from "./feedstock-transport-ownership";
import { getDeliveryProofCounts } from "./delivery-proof";
import { db, type DbTransaction } from "@/db";
import {
  applications,
  biocharProducts,
  certifierProjects,
  creditBatchApplications,
  creditBatchProductionRuns,
  creditBatches,
  deliveries,
  deliveryLines,
  customerLocations,
  facilities,
  feedstockTypes,
  feedstocks,
  formulations,
  orders,
  productionRunFeedstocks,
  productionRuns,
  reactors,
  samples,
  storageLocations,
  suppliers,
  type CreditBatch,
  type Sample,
} from "@/db/schema";
import { applicationOutputAllocations } from "@/db/schema/application-output-allocations";
import type { OrgContext } from "@/lib/auth/server";
import { logger, sanitizeErrorMessage } from "@/lib/log";
import {
  BLUEPRINT_1000_YEAR_REPLICATES_INPUT,
  CURRENT_1000_YEAR_PREVIEW_FORMULA_VERSION,
  SOIL_STORAGE_MODULE_VERSION,
  SOIL_STORAGE_PREVIEW_REVERIFIED,
  computeApplicationCo2eStored,
  computeApplicationCo2eStoredBlueprint1000,
  type Blueprint1000YearReplicate,
} from "@/lib/calculations/biochar-removal";
import { kgToTonnes } from "@/lib/calculations/unit-conversions";
import { evaluateSampled1000YearReplicates } from "@/lib/certification/durability-1000-replicates";
import { STORED_CO2E_PREVIEW_REVERIFICATION_GAP } from "@/lib/certification/preview-gaps";
import { SafeError } from "@/lib/errors";
import { CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR } from "@/lib/isometric/storage-blueprints";
import {
  weightedBatchChemistry,
  type WeightedBatchChemistry,
} from "@/lib/isometric/utils/durability-aggregation";
import {
  DURABILITY_TIER_FALLBACK,
  type DurabilityOption,
} from "@/schemas/credit-batches";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";
import type {
  CertifierProvider,
  CreditBatchCo2eStoredPreview,
  CreditBatchFeedstockTypeFact,
} from "./credit-batch-accounting-types";
import type {
  BatchLineageApplicationFact,
  BatchLineageFeedstockFact,
  BatchLineageRunFact,
  CreditBatchLineageFacts,
} from "./credit-batch-lineage-types";
import { loadRunForwardFactsWithExecutor } from "./credit-batch-run-forward-facts";
import {
  lineageBinKeysFromFacts,
  loadLineageBinFactsWithExecutor,
} from "./chain-of-custody-bins";
import { productionRunDateExpr } from "./production-runs/date-expr";
import { splitStoredByRemoval, type WholeBatchCo2eStoredPreview } from "./credit-batch-stored-removal-split";
import { requireOrgScope } from "./utils";
export type {
  ApplicationCo2eStoredPreview,
  CreditBatchCo2eStoredPreview,
  CreditBatchFeedstockTypeFact
} from "./credit-batch-accounting-types";
export type {
  BatchLineageApplicationFact,
  BatchLineageFeedstockFact,
  BatchLineageRunFact,
  BatchRunForwardDeliveryFact,
  BatchRunForwardProductFact,
  CreditBatchLineageFacts
} from "./credit-batch-lineage-types";

type Executor = DbTransaction | typeof db;

type CreditBatchRollupOptions = {
  removalId?: string;
  unassignedOnly?: boolean;
  /** Also load each member run's product layers and shipments (roll-forwards). */
  includeRunForwards?: boolean;
  /** Also load the storage bins the lineage passed through (traceability). */
  includeStorageBins?: boolean;
  /** Keep completed transport owners for archived feedstock records in archived views. */
  keepArchivedFeedstockOwners?: boolean;
};

export interface CreditBatchChemistry extends WeightedBatchChemistry {
  blueprint1000YearReplicates: Blueprint1000YearReplicate[];
  blueprint1000YearInputsComplete: boolean;
}

export interface CreditBatchRollup {
  batch: CreditBatch & { durabilityOption: DurabilityOption };
  feedstockType: CreditBatchFeedstockTypeFact;
  lineageFacts: CreditBatchLineageFacts;
  appliedWeightTons: number;
}

export interface CreditBatchAccounting extends CreditBatchRollup {
  co2ePreview: CreditBatchCo2eStoredPreview;
}

export type CreditBatchRollupsByBatch = Record<string, CreditBatchRollup>;
export type CreditBatchAccountingByBatch = Record<
  string,
  CreditBatchAccounting
>;
const uniqueSorted = (values: string[]) => [...new Set(values)].sort();
const unique = (values: string[]) => [...new Set(values)];
/** Set-based queries regardless of batch/application count. */
async function loadLineageWithExecutor(
  ctx: OrgContext,
  batchIds: string[],
  executor: Executor,
  removalId?: string,
  unassignedOnly = false,
  keepArchivedFeedstockOwners = false,
): Promise<Record<string, CreditBatchLineageFacts>> {
  requireOrgScope(ctx);
  const ids = uniqueSorted(batchIds);
  if (ids.length === 0) return {};

  const membershipRows = await executor
    .select({
      batchId: creditBatchProductionRuns.creditBatchId,
      runId: productionRuns.id,
      runCode: productionRuns.code,
      runStatus: productionRuns.status,
      runDate: productionRunDateExpr(ctx.organizationId),
      biocharStorageName: storageLocations.name,
      biocharOutputKg: productionRuns.biocharOutputKg,
      biocharDryMassKg: productionRuns.biocharDryMassKg,
      feedstockMassDryKg: productionRuns.feedstockMassDryKg,
      reactorId: reactors.id,
      reactorCode: reactors.code,
      reactorIdentifier: reactors.identifier,
      reactorType: reactors.reactorType,
    })
    .from(creditBatchProductionRuns)
    .innerJoin(
      productionRuns,
      and(
        eq(creditBatchProductionRuns.productionRunId, productionRuns.id),
        eq(productionRuns.organizationId, ctx.organizationId),
      ),
    )
    .leftJoin(
      reactors,
      and(
        eq(productionRuns.reactorId, reactors.id),
        eq(reactors.organizationId, ctx.organizationId),
      ),
    )
    .leftJoin(
      storageLocations,
      and(
        eq(productionRuns.biocharStorageLocationId, storageLocations.id),
        eq(storageLocations.organizationId, ctx.organizationId),
      ),
    )
    .where(
      and(
        inArray(creditBatchProductionRuns.creditBatchId, ids),
        eq(creditBatchProductionRuns.organizationId, ctx.organizationId),
      ),
    );

  const runIds = uniqueSorted(membershipRows.map((row) => row.runId));
  const applicationRows = runIds.length
    ? await executor
        .select({
          id: applications.id,
          removalId: creditBatchApplications.removalId,
          creditBatchId: creditBatchApplications.creditBatchId,
          code: applications.code,
          status: applications.status,
          applicationDate: applications.applicationDate,
          fieldIdentifier: applications.fieldIdentifier,
          evidenceMethod: applications.evidenceMethod,
          gpsLatitude: applications.gpsLatitude,
          gpsLongitude: applications.gpsLongitude,
          gisBoundary: applications.gisBoundary,
          allocatedWetMassKg: applicationOutputAllocations.wetMassKg,
          allocatedDryMassKg: applicationOutputAllocations.dryMassKg,
          soilTemperatureC: applications.soilTemperatureC,
          facilityId: facilities.id,
          facilityCode: facilities.code,
          facilityName: facilities.name,
          deliveryId: deliveries.id,
          deliveryCode: deliveries.code,
          deliveryStatus: deliveries.status,
          distanceKmOverride: deliveries.distanceKmOverride,
          recordedDistanceKm: deliveries.recordedDistanceKm,
          customerLocationId: customerLocations.id,
          deliveryDate: deliveries.deliveryDate,
          deliveryWetMassKg: deliveryTripLoad(ctx).deliveredWetMassKg,
          deliveryMassDryKg: deliveryTripLoad(ctx).massDryKg,
          orderId: orders.id,
          orderCode: orders.code,
          orderDate: orders.orderDate,
          orderQuantityKg: orders.quantityKg,
          productId: biocharProducts.id,
          productCode: biocharProducts.code,
          productStatus: biocharProducts.status,
          productionDate: biocharProducts.productionDate,
          productMassKg: biocharProducts.massKg,
          productMoisturePercent: biocharProducts.moistureContentPercent,
          productComposition: biocharProducts.composition,
          formulationName: formulations.name,
          linkedProductionRunId: applicationOutputAllocations.productionRunId,
        })
        .from(applications)
        .innerJoin(
          creditBatchApplications,
          and(
            eq(creditBatchApplications.applicationId, applications.id),
            inArray(creditBatchApplications.creditBatchId, ids),
            removalId
              ? eq(creditBatchApplications.removalId, removalId)
              : unassignedOnly
                ? isNull(creditBatchApplications.removalId)
                : undefined,
            eq(
              creditBatchApplications.organizationId,
              ctx.organizationId,
            ),
          ),
        )
        .innerJoin(deliveryLines, and(eq(deliveryLines.id, applications.deliveryLineId), eq(deliveryLines.organizationId, ctx.organizationId)))
        .innerJoin(
          deliveries,
          and(
            eq(deliveryLines.deliveryId, deliveries.id),
            eq(deliveries.organizationId, ctx.organizationId),
          ),
        )
        .leftJoin(
          orders,
          and(
            eq(deliveryLines.orderId, orders.id),
            eq(orders.organizationId, ctx.organizationId),
          ),
        )
        .leftJoin(customerLocations, and(
          eq(
            customerLocations.id,
            deliveries.customerLocationId,
          ),
          eq(customerLocations.organizationId, ctx.organizationId),
        ))
        .innerJoin(applicationOutputAllocations, and(
          eq(applicationOutputAllocations.applicationId, applications.id),
          eq(applicationOutputAllocations.organizationId, ctx.organizationId),
        ))
        .innerJoin(creditBatchProductionRuns, and(
          eq(creditBatchProductionRuns.productionRunId, applicationOutputAllocations.productionRunId),
          eq(creditBatchProductionRuns.creditBatchId, creditBatchApplications.creditBatchId),
          eq(creditBatchProductionRuns.organizationId, ctx.organizationId),
        ))
        .innerJoin(
          biocharProducts,
          and(
            eq(biocharProducts.id, applicationOutputAllocations.biocharProductId),
            eq(biocharProducts.facilityId, deliveries.facilityId),
            eq(biocharProducts.organizationId, ctx.organizationId),
          ),
        )
        .leftJoin(
          formulations,
          and(
            eq(biocharProducts.formulationId, formulations.id),
            eq(formulations.organizationId, ctx.organizationId),
          ),
        )
        .innerJoin(
          facilities,
          and(
            eq(deliveries.facilityId, facilities.id),
            eq(facilities.organizationId, ctx.organizationId),
          ),
        )
        .where(
          and(
            eq(applications.organizationId, ctx.organizationId),
          ),
        )
    : [];

  const feedstockRows = runIds.length
    ? await executor
        .select({
          runId: productionRunFeedstocks.productionRunId,
          id: feedstocks.id,
          code: feedstocks.code,
          status: feedstocks.status,
          deliveryDate: feedstocks.deliveryDate,
          massDryKg: feedstocks.massDryKg,
          wetMassUsedKg: productionRunFeedstocks.wetMassUsedKg,
          supplierId: suppliers.id,
          supplierName: suppliers.name,
          feedstockTypeName: feedstockTypes.name,
        })
        .from(productionRunFeedstocks)
        .innerJoin(
          feedstocks,
          and(
            eq(productionRunFeedstocks.feedstockId, feedstocks.id),
            eq(feedstocks.organizationId, ctx.organizationId),
          ),
        )
        .leftJoin(suppliers, and(eq(feedstocks.supplierId, suppliers.id), eq(suppliers.organizationId, ctx.organizationId)))
        .leftJoin(feedstockTypes, and(eq(feedstocks.feedstockTypeId, feedstockTypes.id), eq(feedstockTypes.organizationId, ctx.organizationId)))
        .where(and(inArray(productionRunFeedstocks.productionRunId, runIds), eq(productionRunFeedstocks.organizationId, ctx.organizationId)))
    : [];

  const transportOwners = await getFeedstockTransportOwners(ctx, feedstockRows.map((row) => row.id), executor, {
    keepArchivedFeedstockOwners,
  });

  const feedstocksByRun = new Map<string, BatchLineageFeedstockFact[]>();
  for (const row of feedstockRows) {
    const facts = feedstocksByRun.get(row.runId) ?? [];
    facts.push({ ...row, ownsTransport: transportOwners.get(row.id) === row.runId });
    feedstocksByRun.set(row.runId, facts);
  }
  const runById = new Map<string, BatchLineageRunFact>();
  for (const row of membershipRows) {
    if (runById.has(row.runId)) continue;
    runById.set(row.runId, {
      id: row.runId,
      code: row.runCode,
      status: row.runStatus,
      date: row.runDate,
      biocharStorageName: row.biocharStorageName,
      biocharOutputKg: row.biocharOutputKg,
      biocharDryMassKg: row.biocharDryMassKg,
      feedstockMassDryKg: row.feedstockMassDryKg,
      reactor: row.reactorId
        ? { id: row.reactorId, code: row.reactorCode!, identifier: row.reactorIdentifier!, reactorType: row.reactorType }
        : null,
      feedstocks: (feedstocksByRun.get(row.runId) ?? []).sort((a, b) => a.id.localeCompare(b.id)),
    });
  }

  const proofCounts = await getDeliveryProofCounts(ctx, applicationRows.map((row) => row.deliveryId), executor);
  const applicationsByBatchRun = new Map<
    string,
    BatchLineageApplicationFact[]
  >();
  for (const row of applicationRows) {
    const effectiveRunId = row.linkedProductionRunId;
    if (!effectiveRunId) {
      throw new SafeError(
        `Application ${row.code} has no linked production run. Link a production run before certifying it.`,
      );
    }
    const application: BatchLineageApplicationFact = {
      removalId: row.removalId,
      id: row.id, code: row.code, status: row.status,
      applicationDate: row.applicationDate, fieldIdentifier: row.fieldIdentifier,
      evidenceMethod: row.evidenceMethod,
      gpsLatitude: row.gpsLatitude,
      gpsLongitude: row.gpsLongitude,
      gisBoundary: row.gisBoundary,
      biocharAppliedTons: kgToTonnes(Number(row.allocatedWetMassKg)),
      biocharAppliedDryTons: kgToTonnes(Number(row.allocatedDryMassKg)),
      sourceAllocation: { productionRunId: effectiveRunId, allocatedWetMassKg: Number(row.allocatedWetMassKg), allocatedDryMassKg: Number(row.allocatedDryMassKg) },
      soilTemperatureC: row.soilTemperatureC,
      facility: { id: row.facilityId, code: row.facilityCode, name: row.facilityName },
      delivery: { proofOfDeliveryCount: proofCounts.get(row.deliveryId) ?? 0, id: row.deliveryId, code: row.deliveryCode, status: row.deliveryStatus, deliveryDate: row.deliveryDate, deliveredWetMassKg: row.deliveryWetMassKg, massDryKg: row.deliveryMassDryKg, distanceKmOverride: row.distanceKmOverride, recordedDistanceKm: row.recordedDistanceKm, customerLocationId: row.customerLocationId },
      order: row.orderId ? { id: row.orderId, code: row.orderCode!, orderDate: row.orderDate!, quantityKg: row.orderQuantityKg } : null,
      biocharProduct: { id: row.productId, code: row.productCode, status: row.productStatus, productionDate: row.productionDate, massKg: row.productMassKg, moistureContentPercent: row.productMoisturePercent, composition: row.productComposition, formulationName: row.formulationName, linkedProductionRunId: effectiveRunId },
    };
    const key = `${row.creditBatchId}:${effectiveRunId}`;
    const facts = applicationsByBatchRun.get(key) ?? [];
    facts.push(application);
    applicationsByBatchRun.set(key, facts);
  }

  const runIdsByBatch = new Map<string, string[]>();
  for (const row of membershipRows) {
    const runIds = runIdsByBatch.get(row.batchId) ?? [];
    runIds.push(row.runId);
    runIdsByBatch.set(row.batchId, runIds);
  }

  return Object.fromEntries(ids.map((batchId) => {
    const productionRunIds = uniqueSorted(runIdsByBatch.get(batchId) ?? []);
    const applications = Array.from(
      new Map(
        productionRunIds
          .flatMap(
            (runId) =>
              applicationsByBatchRun.get(`${batchId}:${runId}`) ?? [],
          )
          .map((app) => [
            `${app.id}:${app.biocharProduct.id}:${app.biocharProduct.linkedProductionRunId}`,
            app,
          ]),
      ).values(),
    ).sort((left, right) =>
      left.id.localeCompare(right.id) ||
      left.biocharProduct.linkedProductionRunId.localeCompare(
        right.biocharProduct.linkedProductionRunId,
      ),
    );
    const applicationIds = uniqueSorted(
      applications.map((application) => application.id),
    );
    return [batchId, {
      batchId,
      productionRunIds,
      runs: productionRunIds.map((runId) => runById.get(runId)).filter((run): run is BatchLineageRunFact => !!run),
      applications,
      applicationIds,
      appliedWeightTons: applications.reduce((total, app) => total + app.biocharAppliedTons, 0),
    }];
  }));
}

/** The whole-batch figure plus its split by Removal (#1779): the net counts only held applications. */
export function buildCo2eStoredPreview(
  batch: CreditBatch & { durabilityOption: DurabilityOption },
  provider: CertifierProvider | null,
  facts: CreditBatchLineageFacts,
  chemistry: CreditBatchChemistry,
): CreditBatchCo2eStoredPreview {
  return splitStoredByRemoval(buildWholeBatchCo2eStoredPreview(batch, provider, facts, chemistry), facts.applications);
}

function buildWholeBatchCo2eStoredPreview(
  batch: CreditBatch & { durabilityOption: DurabilityOption },
  provider: CertifierProvider | null,
  facts: CreditBatchLineageFacts,
  chemistry: CreditBatchChemistry,
): WholeBatchCo2eStoredPreview {
  if (provider !== "isometric") {
    return {
      provider,
      co2eStoredTonnes: null,
      componentKey: null,
      moduleVersion: null,
      formulaVersion: null,
      applicationResults: [],
      missingInputs: [
        provider ? "isometricCertifier" : "facilityCertifierProject",
      ],
      warnings: [],
    };
  }

  if (
    batch.durabilityOption !== "1000_year" &&
    !SOIL_STORAGE_PREVIEW_REVERIFIED
  ) {
    return {
      provider,
      co2eStoredTonnes: null,
      componentKey: null,
      moduleVersion: null,
      formulaVersion: null,
      applicationResults: [],
      missingInputs: [STORED_CO2E_PREVIEW_REVERIFICATION_GAP],
      warnings: [],
    };
  }

  if (facts.applicationIds.length === 0) {
    const independentMissingInputs =
      batch.sampling === "sampled" &&
      batch.durabilityOption === "1000_year" &&
      !chemistry.blueprint1000YearInputsComplete
        ? [BLUEPRINT_1000_YEAR_REPLICATES_INPUT]
        : [];
    return {
      provider,
      co2eStoredTonnes: null,
      componentKey:
        batch.durabilityOption === "1000_year"
          ? CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR
          : null,
      moduleVersion:
        batch.durabilityOption === "1000_year"
          ? null
          : SOIL_STORAGE_MODULE_VERSION,
      formulaVersion:
        batch.durabilityOption === "1000_year"
          ? CURRENT_1000_YEAR_PREVIEW_FORMULA_VERSION
          : null,
      applicationResults: [],
      missingInputs: ["applicationIds", ...independentMissingInputs],
      warnings: [],
    };
  }

  const runById = new Map(facts.runs.map((run) => [run.id, run]));
  const applicationSlicesById = new Map<
    string,
    BatchLineageApplicationFact[]
  >();
  for (const application of facts.applications) {
    const slices = applicationSlicesById.get(application.id) ?? [];
    slices.push(application);
    applicationSlicesById.set(application.id, slices);
  }
  const appById = new Map(
    Array.from(applicationSlicesById, ([applicationId, slices]) => {
      const [first] = slices;
      if (!first) return [applicationId, undefined] as const;
      const hasUnknownDryMass = slices.some(
        (slice) => slice.biocharAppliedDryTons == null,
      );
      return [
        applicationId,
        {
          ...first,
          biocharAppliedTons: slices.reduce(
            (sum, slice) => sum + slice.biocharAppliedTons,
            0,
          ),
          biocharAppliedDryTons: hasUnknownDryMass
            ? null
            : slices.reduce(
                (sum, slice) =>
                  sum + (slice.biocharAppliedDryTons ?? 0),
                0,
              ),
        },
      ] as const;
    }),
  );
  const lineageWarnings = facts.applications.flatMap((application) => {
    const run = runById.get(
      application.biocharProduct.linkedProductionRunId,
    );
    return run && run.feedstocks.length === 0
      ? [
          `${application.code}: The linked production run does not have any recorded feedstock allocations.`,
        ]
      : [];
  });

  const applicationResults = facts.applicationIds.map((applicationId) => {
    const application = appById.get(applicationId);
    const result =
      batch.durabilityOption === "1000_year"
        ? computeApplicationCo2eStoredBlueprint1000({
            dryMassTonnes: application?.biocharAppliedDryTons ?? null,
            replicates: chemistry.blueprint1000YearInputsComplete
              ? chemistry.blueprint1000YearReplicates
              : [],
          })
        : computeApplicationCo2eStored({
            dryMassTonnes: application?.biocharAppliedDryTons ?? null,
            soilTemperatureC: application?.soilTemperatureC ?? null,
            hToCorgRatio: chemistry.weightedHToCorgRatio,
            organicCarbonPercent: chemistry.weightedOrganicCarbonPercent,
          });

    return {
      applicationId,
      applicationCode: application?.code ?? applicationId,
      co2eStoredTonnes: result.co2eStoredTonnes,
      rawFDurable: result.rawFDurable ?? null,
      fDurable: result.fDurable,
      durabilityCapped: result.durabilityCapped,
      organicCarbonPercent: result.organicCarbonPercent,
      effectiveSoilTemperatureC: result.effectiveSoilTemperatureC,
      missingInputs: result.missingInputs,
      warnings: result.warnings,
    };
  });

  const complete = applicationResults.every(
    (result) => result.co2eStoredTonnes != null,
  );
  return {
    provider,
    co2eStoredTonnes: complete
      ? applicationResults.reduce(
          (sum, result) => sum + (result.co2eStoredTonnes ?? 0),
          0,
        )
      : null,
    componentKey:
      batch.durabilityOption === "1000_year"
        ? CURRENT_SEQUESTRATION_BLUEPRINT_1000_YEAR
        : null,
    moduleVersion:
      batch.durabilityOption === "1000_year"
        ? null
        : SOIL_STORAGE_MODULE_VERSION,
    formulaVersion:
      batch.durabilityOption === "1000_year"
        ? CURRENT_1000_YEAR_PREVIEW_FORMULA_VERSION
        : null,
    applicationResults,
    missingInputs: unique(
      applicationResults.flatMap((result) => result.missingInputs),
    ),
    warnings: [
      ...unique(lineageWarnings),
      ...applicationResults.flatMap((result) =>
        result.warnings.map(
          (warning) => `${result.applicationCode}: ${warning}`,
        ),
      ),
    ],
  };
}

async function loadFacilityCertifiers(
  ctx: OrgContext,
  executor: Executor,
  facilityIds: string[],
): Promise<Map<string, CertifierProvider>> {
  requireOrgScope(ctx);
  const ids = uniqueSorted(facilityIds);
  if (ids.length === 0) return new Map();

  const rows = await executor
    .select({
      facilityId: certifierProjects.facilityId,
      provider: certifierProjects.provider,
    })
    .from(certifierProjects)
    .where(
      and(
        inArray(certifierProjects.facilityId, ids),
        eq(certifierProjects.organizationId, ctx.organizationId),
      ),
    )
    .orderBy(
      asc(certifierProjects.facilityId),
      sql`case ${certifierProjects.provider} when 'isometric' then 0 when 'puro_earth' then 1 else 2 end`,
    );

  const providers = new Map<string, CertifierProvider>();
  for (const row of rows) {
    if (!providers.has(row.facilityId)) {
      providers.set(row.facilityId, row.provider);
    }
  }
  return providers;
}

export async function getFacilityCertifierWithExecutor(
  ctx: OrgContext,
  executor: Executor,
  facilityId: string,
): Promise<CertifierProvider | null> {
  requireOrgScope(ctx);
  return (
    (await loadFacilityCertifiers(ctx, executor, [facilityId])).get(
      facilityId,
    ) ?? null
  );
}

async function loadCreditBatchRollupsWithExecutor(
  ctx: OrgContext,
  batchIds: string[],
  executor: Executor,
  options: CreditBatchRollupOptions = {},
): Promise<CreditBatchRollupsByBatch> {
  requireOrgScope(ctx);
  const {
    removalId,
    unassignedOnly = false,
    includeRunForwards = false,
    includeStorageBins = false,
    keepArchivedFeedstockOwners = false,
  } = options;
  const ids = uniqueSorted(batchIds);
  if (ids.length === 0) return {};

  const batchRows = await executor
    .select({
      creditBatch: creditBatches,
      facilityDurabilityOption: facilities.durabilityOption,
      feedstockType: {
        id: creditBatches.feedstockTypeId,
        name: feedstockTypes.name,
        usage: feedstockTypes.usage,
        isometricFeedstockTypeId: feedstockTypes.isometricFeedstockTypeId,
      },
    })
    .from(creditBatches)
    .leftJoin(facilities, and(eq(creditBatches.facilityId, facilities.id), eq(facilities.organizationId, ctx.organizationId)))
    .leftJoin(feedstockTypes, and(eq(creditBatches.feedstockTypeId, feedstockTypes.id), eq(feedstockTypes.organizationId, ctx.organizationId)))
    .where(
      and(
        inArray(creditBatches.id, ids),
        eq(creditBatches.organizationId, ctx.organizationId),
      ),
    );

  const batchById = new Map(
    batchRows.map((row) => [
      row.creditBatch.id,
      {
        batch: {
          ...row.creditBatch,
          durabilityOption:
            row.facilityDurabilityOption ?? DURABILITY_TIER_FALLBACK,
        },
        feedstockType: row.feedstockType,
      },
    ]),
  );
  const rollupIdentities = ids.flatMap((id) => batchById.get(id) ?? []);
  const allowedIds = rollupIdentities.map(({ batch }) => batch.id);
  if (allowedIds.length === 0) return {};

  const factsByBatch = await loadLineageWithExecutor(
    ctx,
    allowedIds,
    executor,
    removalId,
    unassignedOnly,
    keepArchivedFeedstockOwners,
  );
  const runForwards = includeRunForwards
    ? await loadRunForwardFactsWithExecutor(
        ctx,
        uniqueSorted(Object.values(factsByBatch).flatMap((facts) => facts.productionRunIds)),
        executor,
      )
    : null;
  const withForwards = Object.fromEntries(
    rollupIdentities.map(({ batch }) => [
      batch.id,
      runForwards
        ? {
            ...factsByBatch[batch.id],
            runForwards: Object.fromEntries(
              factsByBatch[batch.id].productionRunIds.map((runId) => [runId, runForwards[runId] ?? []]),
            ),
          }
        : factsByBatch[batch.id],
    ]),
  );
  // One bin read for every batch: the facts are keyed by record id, so each
  // batch's projection only looks up the records it holds.
  const binFacts = includeStorageBins
    ? await loadLineageBinFactsWithExecutor(ctx, lineageBinKeysFromFacts(Object.values(withForwards)), executor)
    : null;
  return Object.fromEntries(
    rollupIdentities.map(({ batch, feedstockType }) => {
      const lineageFacts = binFacts
        ? { ...withForwards[batch.id], binFacts }
        : withForwards[batch.id];
      return [
        batch.id,
        {
          batch,
          feedstockType,
          lineageFacts,
          appliedWeightTons: lineageFacts.appliedWeightTons,
        },
      ];
    }),
  );
}

/**
 * Set-based batch identity + lineage rollups without sample chemistry or CO₂e
 * preview assembly. Shallow list and guard callers use this projection so the
 * deep module still owns the walk without paying for data they discard.
 */
export async function loadCreditBatchRollups(
  ctx: OrgContext,
  batchIds: string[],
  options?: CreditBatchRollupOptions,
  executor: Executor = db,
): Promise<CreditBatchRollupsByBatch> {
  requireOrgScope(ctx);
  const ids = uniqueSorted(batchIds);
  if (ids.length === 0) return {};
  if (executor !== db) {
    return loadCreditBatchRollupsWithExecutor(ctx, ids, executor, options);
  }
  return db.transaction((tx) =>
    loadCreditBatchRollupsWithExecutor(ctx, ids, tx, options),
    {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    },
  );
}

/**
 * Load one batch's accounting roll-up, answering `undefined` rather than
 * throwing when the read fails. Used only after a commit, where a failed read
 * must not be reported as a failed write (issue #769).
 */
export async function loadCreditBatchAccountingSafely(
  ctx: OrgContext,
  creditBatchId: string,
): Promise<CreditBatchAccounting | undefined> {
  try {
    return (await loadCreditBatchAccounting(ctx, [creditBatchId]))[creditBatchId];
  } catch (error) {
    logger.error(
      {
        creditBatchId,
        organizationId: ctx.organizationId,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: sanitizeErrorMessage(error),
      },
      "credit batch accounting could not be loaded after a committed write",
    );
    return undefined;
  }
}

/**
 * Deep, set-based credit-batch accounting read. This is the only full preview
 * assembly: callers ask for complete accounting records and never preload or
 * thread facts back into another public query.
 */
export async function loadCreditBatchAccounting(
  ctx: OrgContext,
  batchIds: string[],
  options?: {
    removalId?: string;
    unassignedOnly?: boolean;
    /** Include member runs' downstream records in the accounting snapshot. */
    includeRunForwards?: boolean;
  },
): Promise<CreditBatchAccountingByBatch> {
  requireOrgScope(ctx);
  const ids = uniqueSorted(batchIds);
  if (ids.length === 0) return {};

  return db.transaction(
    async (tx) => {
      const rollupsByBatch = await loadCreditBatchRollupsWithExecutor(ctx, ids, tx, {
        removalId: options?.removalId,
        unassignedOnly: options?.unassignedOnly,
        includeRunForwards: options?.includeRunForwards,
      });
      const rollups = ids.flatMap((id) => {
        const rollup = rollupsByBatch[id];
        return rollup ? [rollup] : [];
      });
      const allowedIds = rollups.map(({ batch }) => batch.id);
      if (allowedIds.length === 0) return {};

      const sampleRows = await tx
        .select()
        .from(samples)
        .where(
          and(
            inArray(samples.creditBatchId, allowedIds),
            eq(samples.organizationId, ctx.organizationId),
          ),
        )
        .orderBy(asc(samples.id));
      const samplesByBatch = new Map<string, Sample[]>();
      for (const sample of sampleRows) {
        const batchSamples = samplesByBatch.get(sample.creditBatchId) ?? [];
        batchSamples.push(sample);
        samplesByBatch.set(sample.creditBatchId, batchSamples);
      }
      const providersByFacility = await loadFacilityCertifiers(
        ctx,
        tx,
        rollups.map(({ batch }) => batch.facilityId),
      );

      return Object.fromEntries(
        rollups.map((rollup) => {
          const { batch, lineageFacts } = rollup;
          const batchSamples = samplesByBatch.get(batch.id) ?? [];
          const weightedChemistry = weightedBatchChemistry([
            {
              creditBatchId: batch.id,
              creditBatchCode: batch.code,
              samples: batchSamples,
              runs: lineageFacts.runs.map((run) => ({
                id: run.id,
                biocharDryMassKg: run.biocharDryMassKg,
              })),
            },
          ]);
          const chemistry: CreditBatchChemistry = {
            ...weightedChemistry,
            ...(() => {
              if (
                batch.durabilityOption !== "1000_year" ||
                batch.sampling !== "sampled"
              ) {
                return {
                  blueprint1000YearReplicates: [],
                  blueprint1000YearInputsComplete: true,
                };
              }
              const evaluation = evaluateSampled1000YearReplicates({
                creditBatchCode: batch.code,
                samples: batchSamples,
              });
              return {
                blueprint1000YearReplicates: evaluation.replicates.map(
                  (replicate) => ({
                    totalCarbonPercent:
                      replicate.totalCarbonContentFraction * 100,
                    inorganicCarbonPercent:
                      replicate.inorganicCarbonContentFraction * 100,
                    sReflectanceFraction: replicate.sFraction,
                  }),
                ),
                blueprint1000YearInputsComplete:
                  evaluation.blockers.length === 0,
              };
            })(),
          };
          const provider = providersByFacility.get(batch.facilityId) ?? null;
          return [
            batch.id,
            {
              ...rollup,
              co2ePreview: buildCo2eStoredPreview(
                batch,
                provider,
                lineageFacts,
                chemistry,
              ),
            },
          ];
        }),
      );
    },
    {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    },
  );
}

/** Compatibility preview read backed exclusively by the deep accounting seam. */
export async function getCo2eStoredPreviews(
  ctx: OrgContext,
  batchIds: string[],
  options?: { removalId?: string; unassignedOnly?: boolean },
): Promise<Record<string, CreditBatchCo2eStoredPreview>> {
  requireOrgScope(ctx);
  const accountingByBatch = await loadCreditBatchAccounting(
    ctx,
    batchIds,
    options,
  );
  return Object.fromEntries(
    Object.entries(accountingByBatch).map(([batchId, accounting]) => [
      batchId,
      accounting.co2ePreview,
    ]),
  );
}
