import { REGISTRY_MISSING_CONFIRMED_AT, REGISTRY_MISSING_EXTERNAL_ID } from "@/lib/certification/registry-missing-submission";
import { SUBMISSION_EXTERNAL_MUTATIONS, SUBMISSION_METADATA_KEYS } from "@/lib/certification/submission-metadata";
import { REMOVAL_DELETION_LEASE_KEY } from "@/lib/certification/removal-deletion-lease";
import { countQueries } from "./helpers/query-counter";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  applicationOutputAllocations, biocharProductSourceAllocations, binMovements, certificationSubmissions, certifierRemovals, creditBatchApplications, creditBatchProductionRuns, creditBatches, deliveries, deliveryLines, orders,
  emissionEntries, emissionEntryValues, removalTemplateObservations,
  outputStockAllocations, outputStockRunAllocations, productionRunFeedstockDraws,
  productionRunFeedstocks, productionRuns, transportLegs,
} from "@/db/schema";
import sandbox from "./fixtures/isometric/sandbox-template-2026-10-15.json";
import { normalizeTemplateDefinition, resolveLineSources, type GhgEntryTemplate } from "@/lib/isometric/template-observations";
import { buildBatchEmissionLines } from "@/lib/read-models/batches-emission-lines";
import { deriveEmissionEntryFacts } from "@/lib/certification/emission-entry-facts";
import { getEmissionAllocation } from "@/data-access/emission-allocation";
import { listEmissionEntriesForBatches } from "@/data-access/emission-entries";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import type { EmissionAllocation, GroupKey } from "@/types/emission-allocation";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { buildCreateDatapointRequest } from "@/lib/isometric/transformers/datapoint";
import { getProductionRunsForCertification } from "@/data-access/production-runs";
import { projectChainOfCustodyFromBatchFacts } from "@/data-access/chain-of-custody";
import { buildMassAccounting } from "@/lib/certification/mass-accounting";
import { aggregateProductionRuns, enrichWithTransportLegs, aggregateBiocharTransportMassDistance } from "@/lib/isometric/utils/aggregation";
import { kgToTonnes, tonnesToKg } from "@/lib/calculations/unit-conversions";
import { NOT_YET } from "@/types/emission-allocation";
import { insertRemovalFixture } from "./helpers/removal-fixture";
import { insertOutputApplicationFixture, persistFixtureProvenance } from "./helpers/output-contract-fixtures";
import { withLineageFixture } from "./helpers/certification-lineage-fixture";
import { ensureTestOrg, makeTestOrgContext, TEST_ORG_ID } from "./helpers/test-org";

const DISTANCE_KM = 10;
const FEEDSTOCK_KG = 1_000;
const FIRST_DRAW_KG = 600;
const SECOND_DRAW_KG = 400;
const HALF_LOAD_WET_KG = 150;
const DRAFT_DELIVERY_KG = 300;
const APPLIED_LINE = { wetKg: 200, dryKg: 190 };
const SIBLING_LINE = { wetKg: 100, dryKg: 95 };
const HALF_LOAD_DRY_KG = 142.5;
const EXPECTED_FEEDSTOCK_TONNE_KM = 10;
const ROLLBACK = new Error("rollback allocation parity fixture");
const ctx = makeTestOrgContext();

beforeAll(() => ensureTestOrg());

function batchTransport(allocation: EmissionAllocation, creditBatchId: string, group: GroupKey) {
  return allocation.records.filter(record => record.group === group).reduce((total, record) => {
    const fraction = record.parts.filter(part => part.key === creditBatchId).reduce((sum, part) => sum + part.fraction, 0);
    if (!fraction) return total;
    const quantity = record.quantities.find(quantity => quantity.unit === "t·km");
    expect(quantity?.value).not.toBeNull();
    return total + fraction * quantity!.value!;
  }, 0);
}

describe("allocation transport parity with the Emissions tab (real database)", () => {
  it("keeps the shared load basis and reconciles the tab with each Removal’s whole-trip and held-mass inputs", async () => {
    await withLineageFixture(async fixture => {
      await expect(db.transaction(async tx => {
        const org = { organizationId: TEST_ORG_ID };
        const site = { ...org, facilityId: fixture.facilityId };
        await tx.update(productionRuns).set({ status: "complete", outputPostedAt: new Date("2026-06-13T12:00:00Z"), endTime: new Date("2026-06-13T12:00:00Z") })
          .where(and(eq(productionRuns.organizationId, ctx.organizationId), eq(productionRuns.id, fixture.productionRunId)));
        await tx.update(productionRunFeedstocks).set({ wetMassUsedKg: FIRST_DRAW_KG })
          .where(and(eq(productionRunFeedstocks.organizationId, ctx.organizationId), eq(productionRunFeedstocks.productionRunId, fixture.productionRunId)));
        await tx.update(productionRunFeedstockDraws).set({ wetMassKg: FIRST_DRAW_KG })
          .where(and(eq(productionRunFeedstockDraws.organizationId, ctx.organizationId), eq(productionRunFeedstockDraws.productionRunId, fixture.productionRunId)));
        const [laterRun] = await tx.insert(productionRuns).values({ ...site, reactorId: fixture.reactorId,
          code: `E2E-ALLOC-PR-${crypto.randomUUID()}`, startTime: new Date("2026-06-14T08:00:00Z"), endTime: new Date("2026-06-14T12:00:00Z"),
          status: "complete", outputPostedAt: new Date("2026-06-14T12:00:00Z"), feedstockWetMassKg: SECOND_DRAW_KG, feedstockMassDryKg: SECOND_DRAW_KG,
          biocharStorageLocationId: fixture.biocharBinId, biocharOutputKg: HALF_LOAD_WET_KG,
          biocharMoisturePercent: 5, biocharDryMassKg: HALF_LOAD_DRY_KG }).returning();
        const [laterBatch] = await tx.insert(creditBatches).values({ ...site, code: `E2E-ALLOC-CB-${crypto.randomUUID()}`,
          feedstockTypeId: fixture.feedstockTypeId, productionProcessId: fixture.productionProcessId,
          startDate: "2026-06-01", endDate: "2026-06-30" }).returning();
        await tx.insert(creditBatchProductionRuns).values({ ...org, creditBatchId: laterBatch.id, productionRunId: laterRun.id });
        await tx.insert(productionRunFeedstocks).values({ ...org, productionRunId: laterRun.id, feedstockId: fixture.feedstockId, wetMassUsedKg: SECOND_DRAW_KG });
        await tx.insert(productionRunFeedstockDraws).values({ ...org, productionRunId: laterRun.id, storageLocationId: fixture.feedstockBinId, wetMassKg: SECOND_DRAW_KG });
        for (const loadMassKg of [FIRST_DRAW_KG, SECOND_DRAW_KG]) {
          await tx.insert(transportLegs).values({ ...org, entityType: "feedstock", entityId: fixture.feedstockId,
            distanceKm: DISTANCE_KM, loadMassKg, transportMethodType: "road" });
        }
        await tx.update(deliveries).set({ recordedDistanceKm: DISTANCE_KM, recordedDistanceSource: "manual" })
          .where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, fixture.deliveryId)));
        // Keep both the product's saved source weights and the shipped layer's
        // frozen source shares balanced; no allocator or automatic figure is mocked.
        await tx.insert(biocharProductSourceAllocations).values([fixture.productionRunId, laterRun.id].map(productionRunId => ({
          ...org, biocharProductId: fixture.productId, productionRunId, sourceStorageLocationId: fixture.biocharBinId,
          allocatedWetMassKg: HALF_LOAD_WET_KG, allocatedDryMassKg: HALF_LOAD_DRY_KG,
        }))).onConflictDoUpdate({ target: [biocharProductSourceAllocations.biocharProductId, biocharProductSourceAllocations.productionRunId],
          set: { allocatedWetMassKg: HALF_LOAD_WET_KG, allocatedDryMassKg: HALF_LOAD_DRY_KG } });
        const [layer] = await tx.select().from(outputStockAllocations).where(and(
          eq(outputStockAllocations.organizationId, ctx.organizationId), eq(outputStockAllocations.deliveryLineId, fixture.deliveryLineId)));
        await tx.update(outputStockRunAllocations).set({ dryMassKg: String(HALF_LOAD_DRY_KG) }).where(and(
          eq(outputStockRunAllocations.organizationId, ctx.organizationId), eq(outputStockRunAllocations.allocationId, layer.id)));
        await tx.insert(outputStockRunAllocations).values({ ...org, allocationId: layer.id, productionRunId: laterRun.id, dryMassKg: String(HALF_LOAD_DRY_KG) });

        const batchIds = [fixture.batchId, laterBatch.id];
        const allocation = await getEmissionAllocation(ctx, { creditBatchId: fixture.batchId }, tx);
        const automatic = await loadBatchesEmissionAutomaticFacts(ctx, batchIds, {}, tx);
        expect(automatic[laterBatch.id].feedstockTripsCountedOn).toMatchObject([{ feedstockId: fixture.feedstockId, creditBatchId: fixture.batchId }]);
        expect(allocation.batches.map(batch => batch.id).sort()).toEqual([...batchIds].sort());
        expect(allocation.records.filter(record => record.group === "deliveryTransport")).toHaveLength(1);
        expect(allocation.records.find(record => record.id === fixture.feedstockId)?.feedstock?.used)
          .toEqual(expect.arrayContaining([expect.objectContaining({ creditBatchId: laterBatch.id, kg: SECOND_DRAW_KG })]));
        for (const [index, batchId] of batchIds.entries()) {
          const feedstock = batchTransport(allocation, batchId, "feedstockTransport");
          expect(Number(automatic[batchId].automaticFigures["feedstock-transport"]?.magnitude)).toBe(feedstock);
          expect(feedstock).toBe(index === 0 ? EXPECTED_FEEDSTOCK_TONNE_KM : 0);
          expect(batchTransport(allocation, batchId, "deliveryTransport")).toBe(Number(automatic[batchId].automaticFigures["delivery-transport"]!.magnitude));
        }
        expect(await getEmissionAllocation(ctx, { removalId: fixture.removalId }, tx)).toEqual(allocation);
        const [secondRemoval] = await insertRemovalFixture(tx, site);
        const [firstTrip] = await tx.select().from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
        const [secondTrip] = await tx.insert(deliveries).values({ ...firstTrip, id: undefined,
          code: `E2E-DL-${crypto.randomUUID()}`, transportClaimedByRemovalId: secondRemoval.id }).returning();
        const [savedLine] = await tx.select().from(deliveryLines).where(eq(deliveryLines.id, fixture.deliveryLineId));
        const [originalOrder] = await tx.select().from(orders).where(eq(orders.id, savedLine.orderId));
        const [otherOrder] = await tx.insert(orders).values({ ...originalOrder, id: undefined, code: `OR-${crypto.randomUUID()}` }).returning();
        // Split the load across orders while retaining its 300 kg trip total.
        await tx.update(deliveryLines).set({ deliveredWetMassKg: APPLIED_LINE.wetKg, massDryKg: APPLIED_LINE.dryKg })
          .where(and(eq(deliveryLines.organizationId, ctx.organizationId), eq(deliveryLines.id, savedLine.id)));
        const [sibling] = await tx.insert(deliveryLines).values(
          { ...savedLine, id: undefined, position: 1, orderId: otherOrder.id, deliveredWetMassKg: SIBLING_LINE.wetKg, massDryKg: SIBLING_LINE.dryKg },
        ).returning();
        await tx.insert(deliveryLines).values({ ...savedLine, id: undefined, deliveryId: secondTrip.id });
        const [movement] = await tx.select().from(binMovements).where(and(eq(binMovements.organizationId, ctx.organizationId), eq(binMovements.id, layer.movementId)));
        await tx.update(binMovements).set({ massDeltaKg: -APPLIED_LINE.wetKg, outputDryDeltaKg: String(-APPLIED_LINE.dryKg), balanceAfterDryKg: String(SIBLING_LINE.dryKg),
          inputSnapshot: { ...movement.inputSnapshot, wetMassKg: APPLIED_LINE.wetKg } }).where(and(eq(binMovements.organizationId, ctx.organizationId), eq(binMovements.id, movement.id)));
        await tx.update(outputStockAllocations).set({ wetMassKg: String(APPLIED_LINE.wetKg), dryMassKg: String(APPLIED_LINE.dryKg),
          basisSnapshot: { ...layer.basisSnapshot, solidsKg: { numerator: String(APPLIED_LINE.dryKg), denominator: "1" } } })
          .where(and(eq(outputStockAllocations.organizationId, ctx.organizationId), eq(outputStockAllocations.id, layer.id)));
        await tx.update(outputStockRunAllocations).set({ dryMassKg: String(APPLIED_LINE.dryKg / batchIds.length) }).where(and(
          eq(outputStockRunAllocations.organizationId, ctx.organizationId), eq(outputStockRunAllocations.allocationId, layer.id)));
        await persistFixtureProvenance(tx, { ...sibling, deliveryDate: firstTrip.deliveryDate }, fixture.productId, true);
        const one = await countQueries(() => loadBiocharDeliveryTransportLegs(ctx, { deliveryIds: [secondTrip.id] }, tx));
        const both = await countQueries(() => loadBiocharDeliveryTransportLegs(ctx, { deliveryIds: [firstTrip.id, secondTrip.id] }, tx));
        // The trip load sums its lines: the split across two orders keeps the 300 kg total.
        expect(both.result.find(trip => trip.id === firstTrip.id)).toMatchObject({ loadMassKg: DRAFT_DELIVERY_KG });
        expect(both.result.map(trip => trip.id).sort()).toEqual([firstTrip.id, secondTrip.id].sort());
        expect(both.queries).toBe(one.queries);
        expect(both.queries).toBeLessThanOrEqual(2);
        expect((await loadBiocharDeliveryTransportLegs(ctx, { deliveryIds: [secondTrip.id], removalId: fixture.removalId }, tx))).toEqual([]);
        const templateId = crypto.randomUUID();
        await tx.insert(removalTemplateObservations).values({ ...org, provider: "isometric", externalProjectId: "parity",
          externalTemplateId: templateId, semanticFingerprint: "template", fullFingerprint: "template",
          definition: normalizeTemplateDefinition(sandbox as GhgEntryTemplate), enrichment: {}, lineSources: {} });
        await tx.update(creditBatches).set({ removalTemplateId: templateId }).where(eq(creditBatches.facilityId, fixture.facilityId));
        const slice = { allocatedWetMassKg: 100, allocatedDryMassKg: 95 };
        await tx.update(applicationOutputAllocations).set({ wetMassKg: "100", dryMassKg: "95" })
          .where(eq(applicationOutputAllocations.applicationId, fixture.applicationId));
        await tx.insert(applicationOutputAllocations).values({ ...org, applicationId: fixture.applicationId, deliveryLineId: fixture.deliveryLineId,
          biocharProductId: fixture.productId, productionRunId: laterRun.id, wetMassKg: "100", dryMassKg: "95" });
        await tx.update(creditBatchApplications).set({ ...slice, removalId: null }).where(eq(creditBatchApplications.creditBatchId, fixture.batchId));
        await tx.insert(creditBatchApplications).values({ ...org, ...slice, creditBatchId: laterBatch.id, applicationId: fixture.applicationId });
        const unheld = await loadBatchesEmissionAutomaticFacts(ctx, batchIds, {}, tx);
        for (const batchId of batchIds) {
          expect(unheld[batchId].deliveryNotHeld).toEqual([fixture.deliveryId]);
          expect(unheld[batchId].deliveryTransportCountedOn).toEqual([]);
          for (const key of ["safety-margin", "biochar-dry-mass", "delivery-transport"] as const)
            expect(unheld[batchId].automaticFigures[key]?.magnitude).toBe("0");
        }
        await tx.update(creditBatchApplications).set({ removalId: secondRemoval.id }).where(eq(creditBatchApplications.creditBatchId, laterBatch.id));
        await tx.update(certifierRemovals).set({ metadata: { [REMOVAL_DELETION_LEASE_KEY]: new Date().toISOString() } }).where(eq(certifierRemovals.id, secondRemoval.id));
        const leased = (await loadBatchesEmissionAutomaticFacts(ctx, [laterBatch.id], {}, tx))[laterBatch.id];
        expect(leased).toMatchObject({ deliveryNoEligibleRemoval: [fixture.deliveryId], deliveryAwaitingFirstSend: [], deliveryNotHeld: [],
          automaticFigures: { "delivery-transport": { magnitude: "0" } } });
        await tx.update(creditBatchApplications).set({ removalId: fixture.removalId }).where(eq(creditBatchApplications.creditBatchId, fixture.batchId));
        const eligible = (await loadBatchesEmissionAutomaticFacts(ctx, [fixture.batchId], {}, tx))[fixture.batchId];
        expect(eligible.automaticFigures["delivery-transport"]?.magnitude).toBe("3");
        await tx.update(creditBatchApplications).set({ removalId: null }).where(eq(creditBatchApplications.creditBatchId, fixture.batchId));
        await tx.update(certifierRemovals).set({ metadata: secondRemoval.metadata }).where(eq(certifierRemovals.id, secondRemoval.id));
        const soleDraft = await loadBatchesEmissionAutomaticFacts(ctx, batchIds, {}, tx);
        expect(soleDraft[fixture.batchId].deliveryTransportCountedOn).toEqual([{ key: fixture.deliveryId, deliveryId: fixture.deliveryId, recordId: fixture.deliveryId, recordKind: "delivery", label: firstTrip.code, date: "2026-06-15", figure: { magnitude: "0", unit: "km * tonne" }, creditBatchId: laterBatch.id, code: laterBatch.code }]);
        expect(soleDraft[fixture.batchId].automaticFigures["delivery-transport"]?.magnitude).toBe("0");
        expect(soleDraft[laterBatch.id].automaticFigures["delivery-transport"]?.magnitude).toBe("3");
        // Both batches belong to the same draft. Read the later batch alone to exercise sibling discovery.
        await tx.update(creditBatchApplications).set({ removalId: secondRemoval.id }).where(eq(creditBatchApplications.creditBatchId, fixture.batchId));
        await tx.update(creditBatches).set({ startDate: "2026-06-02" }).where(eq(creditBatches.id, laterBatch.id));
        const shared = (await loadBatchesEmissionAutomaticFacts(ctx, [laterBatch.id], {}, tx))[laterBatch.id];
        expect(shared.automaticFigures["delivery-transport"]?.magnitude).toBe("0");
        expect(shared.deliveryTransportCountedOn?.map(owner => owner.creditBatchId)).toEqual([fixture.batchId]);
        await tx.update(creditBatchApplications).set({ removalId: fixture.removalId }).where(eq(creditBatchApplications.creditBatchId, fixture.batchId));
        for (const [batchId, removalId] of [[fixture.batchId, fixture.removalId], [laterBatch.id, secondRemoval.id]]) {
          const tab = (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], {}, tx))[batchId];
          expect(tab.deliveryAwaitingFirstSend).toEqual([fixture.deliveryId]);
          const review = (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], { removalId }, tx))[batchId];
          expect(review.automaticRecordCounts?.["delivery-transport"]).toBe(1);
          expect(review.automaticFigures["delivery-transport"]?.magnitude).toBe("3");
          expect(review.deliveryAwaitingFirstSend).toEqual([]);
        }
        for (const holder of [fixture.removalId, secondRemoval.id]) {
          await tx.update(deliveries).set({ transportClaimedByRemovalId: holder }).where(eq(deliveries.id, fixture.deliveryId));
          const claimedAllocation = await getEmissionAllocation(ctx, { removalId: holder }, tx);
          for (const [batchId, removalId] of [[fixture.batchId, fixture.removalId], [laterBatch.id, secondRemoval.id]]) {
            const tab = (await loadBatchesEmissionAutomaticFacts(ctx, [batchId], {}, tx))[batchId];
            expect(batchTransport(claimedAllocation, batchId, "deliveryTransport")).toBe(Number(tab.automaticFigures["delivery-transport"]!.magnitude));
            const { lineageFacts } = (await loadCreditBatchRollups(ctx, [batchId], { removalId }, tx))[batchId];
            const runs = await getProductionRunsForCertification(ctx, lineageFacts.productionRunIds, tx);
            const lineages = lineageFacts.applications.map(app => projectChainOfCustodyFromBatchFacts(app,
              lineageFacts.runs.find(run => run.id === app.biocharProduct.linkedProductionRunId)));
            const { runSummary, attributionByRunId } = buildMassAccounting(lineages, runs);
            const trips = await loadBiocharDeliveryTransportLegs(ctx, { removalId, deliveryIds: [fixture.deliveryId] }, tx);
            const agg = { ...enrichWithTransportLegs(aggregateProductionRuns(runs, attributionByRunId, { heldSliceDryMassKg: runSummary.appliedDryKg }), {
              feedstock: [], sample: [], biochar: trips, biocharTransportOwnedElsewhere: !trips.length,
            }), weightedOrganicCarbonPercent: null, weightedHToCorgRatio: null, weightedOToCorgRatio: null };
            for (const [source, groupKey, componentBlueprintKey, inputKey, unit] of [
              ["delivery-transport", "biochar-transport", "mass_distance_based_ci_emissions", "mass_distance", "tonne * km"],
              ["biochar-dry-mass", "biochar-transport", "specific_volume_based_emissions", "feedstock_mass", "kg"],
              ["safety-margin", "miscellaneous", "mass_based_ci_emissions", "mass", "kg"],
            ] as const) {
              const quantityKind = source === "delivery-transport" ? "mass_distance" : "mass";
              const payload = buildCreateDatapointRequest({ groupKey, componentBlueprintKey,
                lineContract: { scope: "operating", automaticSource: source, entryPolicy: "none", origin: "reviewed" },
                componentDisplayName: source === "safety-margin" ? "Safety margin" : source,
                rtcInput: { input_key: inputKey, display_name: inputKey, datapoint_id: null, type: "monitored", quantity_kind: quantityKind },
                blueprintInput: { input_key: inputKey, compatible_unit: unit, quantity_kind: quantityKind, data_shape: "SCALAR", description: "" },
                agg, projectId: "parity", supplierRefId: removalId });
              expect(payload.quantity.magnitude).toBe(source === "delivery-transport" ? (holder === removalId ? 3 : 0) : slice.allocatedDryMassKg);
              expect(tab.automaticFigures[source]?.magnitude).toBe(String(payload.quantity.magnitude));
            }
          }
        }
        // Both runs reach this product. Its earlier batch has zero grams on this shipment.
        await tx.update(creditBatchApplications).set({ removalId: secondRemoval.id }).where(eq(creditBatchApplications.creditBatchId, fixture.batchId));
        const tripLayers = await tx.select().from(outputStockAllocations).where(and(eq(outputStockAllocations.organizationId, ctx.organizationId),
          inArray(outputStockAllocations.deliveryLineId, [savedLine.id, sibling.id])));
        for (const allocation of tripLayers) {
          await tx.update(outputStockRunAllocations).set({ dryMassKg: "0" }).where(and(eq(outputStockRunAllocations.organizationId, ctx.organizationId),
            eq(outputStockRunAllocations.allocationId, allocation.id), eq(outputStockRunAllocations.productionRunId, fixture.productionRunId)));
          await tx.update(outputStockRunAllocations).set({ dryMassKg: allocation.dryMassKg }).where(and(eq(outputStockRunAllocations.organizationId, ctx.organizationId),
            eq(outputStockRunAllocations.allocationId, allocation.id), eq(outputStockRunAllocations.productionRunId, laterRun.id)));
        }
        const zeroShare = await getEmissionAllocation(ctx, { creditBatchId: fixture.batchId }, tx);
        expect(batchTransport(zeroShare, fixture.batchId, "deliveryTransport")).toBe(0);
        expect(batchTransport(zeroShare, laterBatch.id, "deliveryTransport")).toBe(3);
        const carried = await loadBatchesEmissionAutomaticFacts(ctx, batchIds, {}, tx);
        expect(carried[laterBatch.id].automaticFigures["delivery-transport"]?.magnitude).toBe("3");
        await expect(getEmissionAllocation({ ...ctx, organizationId: `foreign-${crypto.randomUUID()}` }, { creditBatchId: fixture.batchId }, tx))
          .rejects.toThrow("Credit batch or Removal was not found.");
        throw ROLLBACK;
      })).rejects.toBe(ROLLBACK);
    }, "none");
  });
});

describe("manual allocation names (real database)", () => {
  it("matches the Emissions line name, retains removed names and falls back for missing definitions", async () => {
    await withLineageFixture(async fixture => {
      await expect(db.transaction(async tx => {
        const org = { organizationId: ctx.organizationId };
        const template = structuredClone(sandbox) as GhgEntryTemplate;
        const definition = normalizeTemplateDefinition(template);
        const component = definition.groups.flatMap(group => group.components).find(component =>
          component.inputs.some(input => input.key === "volume_of_fuel"))!;
        const input = component.inputs.find(input => input.key === "volume_of_fuel")!;
        const templateId = `allocation-template-${crypto.randomUUID()}`;
        const [previous] = await tx.insert(removalTemplateObservations).values({ ...org, provider: "isometric",
          externalProjectId: "allocation-project", externalTemplateId: templateId,
          semanticFingerprint: "previous", fullFingerprint: "previous", definition, enrichment: {}, lineSources: {},
          lastObservedAt: new Date("2026-06-01T00:00:00Z") }).returning();
        const currentDefinition = structuredClone(definition);
        const currentComponent = currentDefinition.groups.flatMap(group => group.components).find(line => line.id === component.id)!;
        currentComponent.displayName = "Loader diesel usage";
        const removed = structuredClone(component);
        removed.id = "retired-diesel";
        // The old observation retains this component for the Emissions review line.
        definition.groups[0].components.push(removed);
        await tx.update(removalTemplateObservations).set({ definition }).where(and(
          eq(removalTemplateObservations.organizationId, ctx.organizationId), eq(removalTemplateObservations.id, previous.id)));
        const [current] = await tx.insert(removalTemplateObservations).values({ ...org, provider: "isometric",
          externalProjectId: "allocation-project", externalTemplateId: templateId,
          semanticFingerprint: "current", fullFingerprint: "current", definition: currentDefinition, enrichment: {}, lineSources: {},
          lastObservedAt: new Date("2026-06-02T00:00:00Z") }).returning();
        await tx.update(creditBatches).set({ removalTemplateId: templateId }).where(and(
          eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.id, fixture.batchId)));
        const entries = await tx.insert(emissionEntries).values([component.id, removed.id, "missing-component"].map(componentId => ({
          ...org, creditBatchId: fixture.batchId, removalTemplateId: templateId, observationId: previous.id,
          componentId, inputShape: [input], lineRule: "additive" as const, kind: "value" as const, occurredOn: "2026-06-13",
        }))).returning();
        await tx.insert(emissionEntryValues).values(entries.map(entry => ({ ...org, entryId: entry.id,
          inputKey: input.key, magnitude: "46", unit: "L" })));
        const allocation = await getEmissionAllocation(ctx, { creditBatchId: fixture.batchId }, tx);
        const observations = new Map([[previous.id, { ...previous, definition }], [current.id, current]]);
        const stored = await listEmissionEntriesForBatches(ctx, [fixture.batchId], tx);
        const lines = buildBatchEmissionLines(current, deriveEmissionEntryFacts(stored, current, observations),
          observations, { automaticFigures: {} });
        for (const entry of entries) {
          const record = allocation.records.find(record => record.id === entry.id)!;
          const line = lines.find(line => line.componentId === entry.componentId);
          expect(record.code).toBe(entry.componentId);
          expect(record.detail).toMatchObject({ kind: "manual", componentName: line?.label ?? entry.componentId });
          expect(record.quantities).toEqual([{ value: 46, unit: "L", label: "Diesel" }]);
        }
        expect(allocation.records.find(record => record.id === entries[0].id)?.detail)
          .toMatchObject({ componentName: "Loader diesel usage" });
        throw ROLLBACK;
      })).rejects.toBe(ROLLBACK);
    }, "none");
  });
});


describe("Removal allocation parity with submission (real database)", () => {
  it.each([
    { attempt: "retired draft", status: "superseded", previouslySent: false, counts: true },
    // Registry absence is confirmed before the operator reviews the new version.
    { attempt: "registry-confirmed resend without a mutation marker", status: "superseded", previouslySent: true, registryMissing: true, counts: true },
    { attempt: "registry-confirmed resend", status: "superseded", previouslySent: true, registryMissing: true, counts: true, mutation: SUBMISSION_EXTERNAL_MUTATIONS.confirmed },
    { attempt: "registry-confirmed resend retaining a possible mutation", status: "superseded", previouslySent: true, registryMissing: true, counts: true, mutation: SUBMISSION_EXTERNAL_MUTATIONS.possible },
    { attempt: "confirmed mutation without confirmed registry absence", status: "superseded", previouslySent: true, counts: false, mutation: SUBMISSION_EXTERNAL_MUTATIONS.confirmed },
    { attempt: "superseded Removal without confirmed registry absence", status: "superseded", previouslySent: true, counts: false },
    { attempt: "interrupted draft that froze zero", status: "draft", previouslySent: false, counts: true, frozenZero: true, mutation: SUBMISSION_EXTERNAL_MUTATIONS.possible },
    { attempt: "live-locked draft", status: "draft", previouslySent: false, counts: true, locked: true },
    { attempt: "rejection without an external ID", status: "rejected", previouslySent: false, counts: true },
    { attempt: "submitted Removal", status: "submitted", previouslySent: true, counts: false },
    { attempt: "rejection with an external ID", status: "rejected", previouslySent: true, counts: false },
  ] as const)("previews the unclaimed delivery for a $attempt", async scenario => {
    const { status, previouslySent, counts } = scenario;
    await withLineageFixture(async fixture => {
      await expect(db.transaction(async tx => {
        const organizationId = ctx.organizationId;
        const templateId = crypto.randomUUID();
        const definition = normalizeTemplateDefinition(sandbox as GhgEntryTemplate);
        await tx.insert(removalTemplateObservations).values({ organizationId, provider: "isometric",
          externalProjectId: "allocation-project", externalTemplateId: templateId, semanticFingerprint: "template",
          fullFingerprint: "template", definition, enrichment: {}, lineSources: resolveLineSources({ definition }) });
        await tx.update(creditBatches).set({ removalTemplateId: templateId }).where(eq(creditBatches.id, fixture.batchId));
        await tx.update(deliveries).set({ distanceKmOverride: DISTANCE_KM, distanceSource: "manual" })
          .where(eq(deliveries.id, fixture.deliveryId));
        const externalId = previouslySent ? crypto.randomUUID() : null;
        const retired = status === "superseded";
        const now = new Date();
        await tx.insert(certificationSubmissions).values({ organizationId, provider: "isometric", submissionType: "removal",
          localEntityType: "removal", localEntityId: fixture.removalId, status, externalId, lockedAt: "locked" in scenario ? now : null,
          ...("frozenZero" in scenario ? { payloadSnapshot: { semantic: { transportDeliveryIds: [] } } } : {}),
          submittedAt: previouslySent ? now : null, supersededAt: retired ? now : null,
          metadata: {
            ...("registryMissing" in scenario && scenario.registryMissing ? {
              [REGISTRY_MISSING_CONFIRMED_AT]: now.toISOString(), [REGISTRY_MISSING_EXTERNAL_ID]: externalId,
            } : {}),
            ...("mutation" in scenario ? { [SUBMISSION_METADATA_KEYS.externalMutation]: scenario.mutation } : {}),
          } });

        const preview = await getEmissionAllocation(ctx, { removalId: fixture.removalId }, tx);
        expect(preview.removals.find(row => row.id === fixture.removalId)?.canSendProduction).toBe(counts);
        const delivery = preview.records.find(record => record.id === fixture.deliveryId);
        expect(delivery?.quantities).toMatchObject([{ unit: "t·km", value: kgToTonnes(DRAFT_DELIVERY_KG) * DISTANCE_KM }]);
        const countsTrip = counts && !("frozenZero" in scenario);
        expect(delivery?.removalParts).toMatchObject([{ key: countsTrip ? fixture.removalId : NOT_YET, fraction: 1,
          basis: [{ kind: countsTrip ? "wouldClaim" : "notYet", kg: DRAFT_DELIVERY_KG }] }]);
        throw ROLLBACK;
      })).rejects.toBe(ROLLBACK);
    }, "none");
  });

  it("previews an unclaimed draft's production and the whole delivery it would claim", async () => {
    await withLineageFixture(async fixture => {
      await expect(db.transaction(async tx => {
        const [batch] = await tx.select().from(creditBatches).where(and(
          eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.id, fixture.batchId)));
        expect(batch.productionEmissionsClaimedByRemovalId).toBeNull();
        expect(batch.productionEmissionsClaimReservedBySubmissionId).toBeNull();
        await tx.insert(transportLegs).values({ organizationId: ctx.organizationId, entityType: "feedstock",
          entityId: fixture.feedstockId, distanceKm: DISTANCE_KM, loadMassKg: FEEDSTOCK_KG, transportMethodType: "road" });
        await tx.update(productionRuns).set({ status: "complete", outputPostedAt: new Date("2026-06-13T12:00:00Z"), endTime: new Date("2026-06-13T12:00:00Z") })
          .where(and(eq(productionRuns.organizationId, ctx.organizationId), eq(productionRuns.id, fixture.productionRunId)));
        const templateId = crypto.randomUUID();
        const definition = normalizeTemplateDefinition(sandbox as GhgEntryTemplate);
        const lineSources = resolveLineSources({ definition });
        await tx.insert(biocharProductSourceAllocations).values({ organizationId: ctx.organizationId,
          biocharProductId: fixture.productId, productionRunId: fixture.productionRunId,
          sourceStorageLocationId: fixture.biocharBinId, allocatedWetMassKg: DRAFT_DELIVERY_KG,
          allocatedDryMassKg: HALF_LOAD_DRY_KG * 2 }).onConflictDoNothing();
        const [observation] = await tx.insert(removalTemplateObservations).values({
          organizationId: ctx.organizationId, provider: "isometric", externalProjectId: "allocation-project",
          externalTemplateId: templateId, semanticFingerprint: "template", fullFingerprint: "template",
          definition, enrichment: {}, lineSources,
        }).returning();
        await tx.update(creditBatches).set({ removalTemplateId: templateId }).where(eq(creditBatches.id, fixture.batchId));
        const allocation = await getEmissionAllocation(ctx, { removalId: fixture.removalId }, tx);
        for (const id of [fixture.productionRunId, fixture.feedstockId]) {
          const record = allocation.records.find(record => record.id === id)!;
          expect(record.removalParts).toEqual([{ key: fixture.removalId, fraction: 1,
            basis: [{ kind: "wouldClaim", label: record.code, kg: null }] }]);
        }
        const delivery = allocation.records.find(record => record.id === fixture.deliveryId)!;
        expect(delivery.removalParts.find(part => part.key === fixture.removalId)).toMatchObject({
          fraction: 1, basis: [{ kind: "wouldClaim", kg: DRAFT_DELIVERY_KG }],
        });
        await tx.update(deliveries).set({ vehicleId: null }).where(eq(deliveries.id, fixture.deliveryId));
        const withoutVehicle = await getEmissionAllocation(ctx, { removalId: fixture.removalId }, tx);
        expect(withoutVehicle.records.find(record => record.id === delivery.id)?.removalParts)
          .toEqual([{ key: NOT_YET, fraction: 1, basis: [{ kind: "notYet", label: delivery.code, kg: DRAFT_DELIVERY_KG }] }]);
        const unavailable = await loadBatchesEmissionAutomaticFacts(ctx, [fixture.batchId],
          { templatesByBatch: { [fixture.batchId]: observation } }, tx);
        const lines = buildBatchEmissionLines(observation, [], new Map(), unavailable[fixture.batchId]);
        const transport = lines.find(line => line.contract?.automaticSource === "delivery-transport");
        expect(transport?.records).toMatchObject({ count: 0, figure: null, unownedDeliveryCounts: { missingVehicle: 1, unmappedType: 0 } });
        expect(transport?.records?.noEligibleRemoval ?? []).toEqual([]);
        expect(transport?.records?.awaitingFirstSend ?? []).toEqual([]);
        expect(transport?.records?.notHeld ?? []).toEqual([]);
        await tx.update(deliveries).set({ vehicleId: fixture.vehicleId }).where(eq(deliveries.id, fixture.deliveryId));
        for (const record of allocation.records) expect(record.removalParts.reduce((sum, part) => sum + part.fraction, 0)).toBe(1);
        await tx.update(removalTemplateObservations).set({
          definition: { groups: definition.groups.filter(group => group.key !== "biochar-transport") },
        }).where(eq(removalTemplateObservations.id, observation.id));
        const withoutTransport = await getEmissionAllocation(ctx, { removalId: fixture.removalId }, tx);
        expect(withoutTransport.records.find(record => record.id === delivery.id)?.removalParts)
          .toEqual([{ key: NOT_YET, fraction: 1, basis: [{ kind: "notYet", label: delivery.code, kg: DRAFT_DELIVERY_KG }] }]);
        await tx.update(removalTemplateObservations).set({ definition }).where(eq(removalTemplateObservations.id, observation.id));
        await tx.update(creditBatchApplications).set({ removalId: null }).where(and(
          eq(creditBatchApplications.organizationId, ctx.organizationId), eq(creditBatchApplications.creditBatchId, fixture.batchId)));
        const unassigned = await getEmissionAllocation(ctx, { removalId: fixture.removalId }, tx);
        expect(unassigned.records.find(record => record.id === fixture.deliveryId)!.removalParts)
          .toEqual([{ key: NOT_YET, fraction: 1, basis: [{ kind: "notYet", label: delivery.code, kg: DRAFT_DELIVERY_KG }] }]);
        throw ROLLBACK;
      })).rejects.toBe(ROLLBACK);
    }, "none");
  });

  it("claims production once and attributes one batch's delivery to two frozen Removal slices", async () => {
    await withLineageFixture(async fixture => {
      await expect(db.transaction(async tx => {
        const org = { organizationId: ctx.organizationId };
        const [followup] = await insertRemovalFixture(tx, { ...org, facilityId: fixture.facilityId });
        const FOLLOWUP_TONS = 0.05;
        const FOLLOWUP_DRY_TONS = 0.0475;
        const [application] = await insertOutputApplicationFixture(tx, { ...org,
          code: `E2E-ALLOC-AP-${crypto.randomUUID()}`, deliveryId: fixture.deliveryId,
          applicationDate: new Date("2026-06-17T00:00:00Z"), biocharAppliedTons: FOLLOWUP_TONS,
          biocharAppliedDryTons: FOLLOWUP_DRY_TONS, fieldSizeHa: 1,
        }, row => ({ id: row.id }), true);
        await tx.insert(creditBatchApplications).values({ ...org, creditBatchId: fixture.batchId,
          applicationId: application.id, removalId: followup.id,
          allocatedWetMassKg: tonnesToKg(FOLLOWUP_TONS), allocatedDryMassKg: tonnesToKg(FOLLOWUP_DRY_TONS) });
        await tx.update(creditBatches).set({ productionEmissionsClaimedByRemovalId: fixture.removalId })
          .where(and(eq(creditBatches.organizationId, ctx.organizationId), eq(creditBatches.id, fixture.batchId)));
        await tx.update(deliveries).set({ transportClaimedByRemovalId: fixture.removalId, recordedDistanceKm: DISTANCE_KM, recordedDistanceSource: "manual" })
          .where(and(eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, fixture.deliveryId)));
        await tx.insert(transportLegs).values({ ...org, entityType: "feedstock", entityId: fixture.feedstockId,
          distanceKm: DISTANCE_KM, loadMassKg: FEEDSTOCK_KG, transportMethodType: "road" });
        await tx.update(productionRuns).set({ status: "complete", outputPostedAt: new Date("2026-06-13T12:00:00Z"), endTime: new Date("2026-06-13T12:00:00Z") })
          .where(and(eq(productionRuns.organizationId, ctx.organizationId), eq(productionRuns.id, fixture.productionRunId)));
        const allocation = await getEmissionAllocation(ctx, { removalId: followup.id }, tx);
        const record = allocation.records.find(record => record.id === fixture.deliveryId)!;
        expect(record.group).toBe("deliveryTransport");
        expect(allocation.removals).toEqual(expect.arrayContaining([fixture.removalId, followup.id].map(id =>
          expect.objectContaining({ id, creditBatchIds: [fixture.batchId] }))));
        for (const removalId of [fixture.removalId, followup.id]) {
          const rollups = await loadCreditBatchRollups(ctx, [fixture.batchId], { removalId }, tx);
          const deliveryIds = Object.values(rollups).flatMap(rollup => rollup.lineageFacts.applications.map(application => application.delivery.id));
          const legs = await loadBiocharDeliveryTransportLegs(ctx, { deliveryIds, removalId }, tx);
          const submitted = aggregateBiocharTransportMassDistance(legs, legs.length === 0 && deliveryIds.length > 0).massDistanceTonneKm;
          const fraction = record.removalParts.find(part => part.key === removalId)?.fraction ?? 0;
          expect(fraction * record.quantities[0].value!).toBe(submitted);
          expect(submitted).toBe(removalId === fixture.removalId ? 3 : 0);
        }
        for (const source of allocation.records) {
          expect(source.removalParts.reduce((sum, part) => sum + part.fraction, 0)).toBe(1);
        }
        for (const id of [fixture.productionRunId, fixture.feedstockId]) {
          expect(allocation.records.find(record => record.id === id)!.removalParts)
            .toEqual([{ key: fixture.removalId, fraction: 1, basis: [{ kind: "claim",
              label: allocation.records.find(record => record.id === id)!.code, kg: null }] }]);
        }
        await tx.update(deliveries).set({ transportClaimedByRemovalId: null }).where(eq(deliveries.id, fixture.deliveryId));
        // Already-applied mass becomes unassigned when no Removal owns its slice.
        await tx.update(creditBatchApplications).set({ removalId: null }).where(and(
          eq(creditBatchApplications.organizationId, ctx.organizationId), eq(creditBatchApplications.creditBatchId, fixture.batchId)));
        const unassigned = await getEmissionAllocation(ctx, { creditBatchId: fixture.batchId }, tx);
        expect(unassigned.records.find(record => record.id === fixture.deliveryId)!.removalParts)
          .toEqual([{ key: NOT_YET, fraction: 1, basis: [{ kind: "notYet", label: record.code, kg: 300 }] }]);
        throw ROLLBACK;
      })).rejects.toBe(ROLLBACK);
    }, "none");
  });
});
