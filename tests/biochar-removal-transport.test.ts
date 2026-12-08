import { pinDeliveryTransportTemplate, tripTemplate, withTripMember } from "./helpers/delivery-transport-template-fixture";
import { deriveBatchEmissionLines } from "@/lib/certification/emission-lines";
import { deliveryTransportTemplate } from "./helpers/template-line-sources";
import { updateDelivery } from "@/lib/operations/deliveries";
import { getRecordLockViews } from "@/data-access/record-lock-views";
import { loadBatchesEmissionAutomaticFacts } from "@/data-access/batch-emission-automatic-figures";
import { deliveryComponentFigures, deliveryComponentTrips } from "@/lib/certification/delivery-component-figures";
import { buildSubmissionLineageBlockers } from "@/lib/certification/certify-lineage-blockers";
import { loadBiocharDeliveryTransportLegs } from "@/data-access/biochar-delivery-transport";
import { getVehicle, updateVehicle } from "@/data-access/vehicles";
import { markSubmissionSubmitted } from "@/data-access/submission-ledger-transitions";
import { rejectSubmissionAndReleaseProductionClaims, reserveProductionEmissionsClaims } from "@/data-access/production-claim-reservations";
import { updateCustomerLocation } from "./helpers/customer-location-operations";
import { customerLocations, customerLocationFacilityDistances, certificationSubmissions, certifierRemovals, removalTemplateObservations, vehicles } from "@/db/schema";
import { createTestApplication } from "./helpers/application-writers";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { applicationOutputAllocations, applications, biocharProducts, creditBatchApplications, creditBatches, deliveries, orders, productionRuns, transportLegs } from "@/db/schema";
import { buildMassAccounting } from "@/lib/certification/mass-accounting";
import { tonnesToKg } from "@/lib/calculations/unit-conversions";
import { transportTemplate } from "./fixtures/certify-context";
import { buildCreditBatchContexts, buildRemovalContext, type FacilityCertifierFacts, resolveScopeForRemoval } from "@/lib/certification/certify-context-core";
import { loadTransportLegsByCategory } from "@/lib/certification/shared";
import { updateTransportLeg } from "@/data-access/transport-legs";

import { previewOutputStock } from "@/data-access/output-stock-operations";
import { aggregateBiocharTransportMassDistance } from "@/lib/isometric/utils/aggregation";
import { withLineageFixture, type LineageFixture } from "./helpers/certification-lineage-fixture";
import { deleteOutputApplicationFixtures, deleteOutputDeliveryFixtures, deleteOutputProductFixtures, ensureOutputFixtureActor, outputProductFixtureValues, preparePureOutputProductFixture } from "./helpers/output-contract-fixtures";
import { createDelivery } from "./helpers/create-delivery";
import { ensureTestOrg, makeTestOrgContext, TEST_ORG_ID } from "./helpers/test-org";

const ctx = makeTestOrgContext();
const HALF_WET_KG = 100;
const HALF_DRY_KG = 95;
const DISTANCE_KM = 10;
const EXPECTED_TONNE_KM = 3;
const PRODUCT_WET_KG = 600;
const PRODUCT_DRY_KG = 570;
const MOISTURE_PERCENT = 5;
const LATER_DISTANCE_KM = 100;
const EDITED_APPLIED_TONS = 0.05;

async function draftTransport(removalId: string, version: number, countedDeliveryIds?: string[], trips?: ReturnType<typeof deliveryComponentTrips>) {
  const [attempt] = await db.insert(certificationSubmissions).values({
    organizationId: TEST_ORG_ID, provider: "isometric", submissionType: "removal", localEntityType: "removal",
    localEntityId: removalId, version, status: "draft", lockedAt: new Date(), payloadHash: crypto.randomUUID(),
    payloadSnapshot: { semantic: countedDeliveryIds ? { transportDeliveryIds: countedDeliveryIds, deliveryComponentTrips: trips } : {} },
  }).returning();
  return attempt;
}

type TransportAttempt = Awaited<ReturnType<typeof draftTransport>>;

function reserveTransport(row: TransportAttempt, usedDeliveryIds: string[], countedDeliveryIds?: string[]) {
  return reserveProductionEmissionsClaims(ctx, {
    removalId: row.localEntityId, submissionId: row.id, creditBatchIds: [], usedDeliveryIds, countedDeliveryIds,
  });
}

function finalizeTransport(row: TransportAttempt) {
  return markSubmissionSubmitted(ctx, row.id, {
    externalId: `fixture-${row.id}`, expectedLockedAt: row.lockedAt!,
    productionEmissionsClaim: { removalId: row.localEntityId, creditBatchIds: [] },
  });
}

async function withTransportFixture(run: (fixture: LineageFixture) => Promise<void>, blockingVia: Parameters<typeof withLineageFixture>[1] = "removal") {
  await withLineageFixture(async fixture => {
    const cleanup = await pinDeliveryTransportTemplate(fixture.batchId);
    try { await run(fixture); } finally { await cleanup(); }
  }, blockingVia);
}

async function withViewerTemplate(batchId: string, vehicleTypes: string[] | undefined, run: (facts: FacilityCertifierFacts) => Promise<void>) {
  const template = transportTemplate(crypto.randomUUID(), ["feedstock", "sample"]);
  template.groups[0].components[0].id = "transport";
  const setup = deliveryTransportTemplate({ transport: { ...tripTemplate.lineSources.transport, vehicleTypes } });
  const cleanup = await pinDeliveryTransportTemplate(batchId, template.id, setup);
  try {
    const [observation] = await db.update(removalTemplateObservations).set({
      enrichment: { transport: { mass_distance: { unit: "tonne * km" } } },
    }).where(and(eq(removalTemplateObservations.organizationId, ctx.organizationId),
      eq(removalTemplateObservations.externalTemplateId, template.id))).returning();
    const templateFacts = { template, observation, enrichmentProblems: [], lineSourceProblems: [], blueprintsForTemplate: [],
      unresolvedBlueprintKeys: [], unbindableTemplateInputs: [], requiredTransportCategories: ["biochar" as const] };
    await run({ ...templateFacts, facilityTimezone: "UTC", hasOrgCredentials: false, mapping: null, project: null,
      currentTemplate: template, missingCurrentTemplateId: null, templatesById: { [template.id]: templateFacts } });
  } finally {
    await cleanup();
  }
}

/** The delivery transport line of a batch, by its automatic source rather than template order. */
function transportLine<T extends { contract?: { automaticSource?: string } | null }>(lines: readonly T[] | undefined) {
  return lines?.find(line => line.contract?.automaticSource === "delivery-transport");
}

beforeAll(async () => { await ensureTestOrg(); await ensureOutputFixtureActor(ctx); });

describe("Removal delivery transport", () => {
  it.each([
    { blockingVia: "removal", status: "submitted" },
    { blockingVia: "removal", status: "accepted" },
    { blockingVia: "ghgStatement", status: "submitted" },
  ] as const)("freezes location and pair edits under $status $blockingVia", async ({ blockingVia, status }) => {
    await withTransportFixture(async fixture => {
      await db.update(certificationSubmissions).set({ status }).where(and(
        eq(certificationSubmissions.organizationId, TEST_ORG_ID),
        eq(certificationSubmissions.localEntityId, fixture.ghgStatementId ?? fixture.removalId),
      ));
      if (blockingVia === "removal") {
        await db.update(deliveries).set({ transportClaimedByRemovalId: fixture.removalId }).where(eq(deliveries.id, fixture.deliveryId));
      } else {
        const [trip] = await db.select().from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
        expect(trip.transportClaimedByRemovalId).toBeNull();
      }
      const [order] = await db.select().from(orders).where(eq(orders.id, fixture.orderId));
      const [location] = await db.select().from(customerLocations).where(eq(customerLocations.id, order.customerLocationId));
      await db.insert(customerLocationFacilityDistances).values({ organizationId: TEST_ORG_ID, locationId: location.id, facilityId: fixture.facilityId, distanceKm: DISTANCE_KM, distanceSource: "manual" });
      await db.update(deliveries).set({ distanceKmOverride: null, recordedDistanceKm: DISTANCE_KM, recordedDistanceSource: "manual" }).where(eq(deliveries.id, fixture.deliveryId));
      const readTransport = async () => {
        const scope = await resolveScopeForRemoval(ctx, fixture.removalId);
        return loadTransportLegsByCategory(ctx, { feedstockIds: [], biocharProductIds: [fixture.productId], sampleIds: [] }, scope.lineages, ["biochar"], fixture.removalId);
      };
      const before = await readTransport();
      const edited = await updateCustomerLocation(ctx, location.id, { expectedVersion: location.version, name: "E2E renamed locked route" });
      await updateCustomerLocation(ctx, location.id, { expectedVersion: edited.version, facilityDistances: [{ facilityId: fixture.facilityId, distanceKm: LATER_DISTANCE_KM, distanceSource: "map_estimate" }] });
      const after = await readTransport();
      expect(after.biochar.map(leg => ({ distanceKm: leg.distanceKm, distanceSource: leg.distanceSource, loadMassKg: leg.loadMassKg })))
        .toEqual(before.biochar.map(leg => ({ distanceKm: leg.distanceKm, distanceSource: leg.distanceSource, loadMassKg: leg.loadMassKg })));
      expect(aggregateBiocharTransportMassDistance(after.biochar).massDistanceTonneKm).toBe(EXPECTED_TONNE_KM);
    }, blockingVia);
  });

  it("previews the whole unclaimed trip in the New Removal wizard for an unassigned batch", async () => {
    await withLineageFixture(async fixture => {
      const completedAt = new Date("2026-06-13T12:00:00Z");
      await db.update(productionRuns).set({ status: "complete", endTime: completedAt, outputPostedAt: completedAt })
        .where(eq(productionRuns.id, fixture.productionRunId));
      await preparePureOutputProductFixture(db, fixture.productId);
      await db.update(creditBatchApplications).set({ removalId: null }).where(eq(creditBatchApplications.applicationId, fixture.applicationId));
      const [delivery] = await db.update(deliveries).set({ distanceKmOverride: DISTANCE_KM })
        .where(eq(deliveries.id, fixture.deliveryId)).returning({ code: deliveries.code });
      await withViewerTemplate(fixture.batchId, undefined, async facts => {
        const { contextsByBatch } = await buildCreditBatchContexts(ctx, [fixture.batchId], facts, { unassignedOnly: true });
        const preview = contextsByBatch[fixture.batchId];
        expect(preview.removalId).toBeNull();
        expect(preview.transportCoverage.biochar.legIds).toEqual([fixture.deliveryId]);
        expect(preview.emissionsLedger.inputs.find(input => input.id === "biochar-transport"))
          .toMatchObject({ magnitude: EXPECTED_TONNE_KM, unit: "t·km" });
        expect(transportLine(preview.emissionLinesByBatchId?.[fixture.batchId])?.records).toMatchObject({
          count: 0, figure: { magnitude: "0" },
        });
        await withTripMember(fixture, async other => {
          const ids = [fixture.deliveryId];
          const holder = await draftTransport(other.id, 1, ids);
          await reserveTransport(holder, ids, ids);
          try {
            const reserved = await buildCreditBatchContexts(ctx, [fixture.batchId], facts, { unassignedOnly: true });
            const view = reserved.contextsByBatch[fixture.batchId];
            expect(view.removalId).toBeNull();
            expect(transportLine(view.emissionLinesByBatchId?.[fixture.batchId])?.records).toMatchObject({
              count: 0, figure: { magnitude: "0" }, heldDeliveryTrips: [{
                deliveryId: fixture.deliveryId, deliveryCode: delivery.code,
                removalId: other.id, removalCode: other.code, reason: "reserved",
              }],
            });
          } finally {
            await rejectSubmissionAndReleaseProductionClaims(ctx, { submissionId: holder.id,
              expectedLockedAt: holder.lockedAt!, errorMessage: "fixture cleanup" });
          }
        });
      });
    }, "none");
  });

  it("keeps the van mapping blocker when only the other member draft maps vans", async () => {
    await withLineageFixture(async fixture => {
      await db.update(vehicles).set({ vehicleType: "van" }).where(eq(vehicles.id, fixture.vehicleId));
      const [batch] = await db.select().from(creditBatches).where(eq(creditBatches.id, fixture.batchId));
      const [otherBatch] = await db.insert(creditBatches).values({ ...batch, id: crypto.randomUUID(),
        code: `CB-VAN-${crypto.randomUUID()}` }).returning();
      try {
        await withTripMember(fixture, async other => {
          await db.update(creditBatchApplications).set({ creditBatchId: otherBatch.id }).where(eq(creditBatchApplications.removalId, other.id));
          await withViewerTemplate(otherBatch.id, ["van"], async () => {
            await withViewerTemplate(batch.id, ["truck"], async facts => {
              const otherLegs = await loadBiocharDeliveryTransportLegs(ctx, { deliveryIds: [fixture.deliveryId], removalId: other.id });
              expect(otherLegs.map(leg => leg.id)).toEqual([fixture.deliveryId]);
              const review = await buildRemovalContext(ctx, await resolveScopeForRemoval(ctx, fixture.removalId), facts);
              expect(review.transportLegs.biochar).toEqual([]);
              expect(review.transportCoverage.biochar.legIds).toEqual([fixture.deliveryId]);
              expect(review.submissionLineageBlockers).toContainEqual(expect.objectContaining({
                kind: "deliveryVehicle", vehicleCause: "unmappedType", record: expect.objectContaining({ id: fixture.deliveryId }),
              }));
            });
          });
        });
      } finally {
        await db.delete(creditBatches).where(eq(creditBatches.id, otherBatch.id));
      }
    }, "none");
  });

  it("counts zero trips for a submitted Removal with an unclaimed, unreserved delivery", async () => {
    await withTransportFixture(async fixture => {
      const [trip] = await db.select().from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
      expect(trip).toMatchObject({ transportClaimedByRemovalId: null, transportReservedBySubmissionId: null });
      const scope = await resolveScopeForRemoval(ctx, fixture.removalId);
      const legs = await loadTransportLegsByCategory(ctx, { feedstockIds: [], biocharProductIds: [], sampleIds: [] },
        scope.lineages, ["biochar"], fixture.removalId);
      expect(legs.biochar).toEqual([]);
      expect(legs.biocharTransportOwnedElsewhere).toBe(false);
      expect(aggregateBiocharTransportMassDistance(legs.biochar, legs.biocharTransportOwnedElsewhere).massDistanceTonneKm).toBeNull();
    });
  });

  it("sends zero while another member reserves the trip and restores the whole trip after definitive failure", async () => {
    await withTransportFixture(async fixture => {
      await db.update(deliveries).set({ distanceKmOverride: DISTANCE_KM }).where(eq(deliveries.id, fixture.deliveryId));
      await preparePureOutputProductFixture(db, fixture.productId);
      await withTripMember(fixture, async sender => {
        const ids = [fixture.deliveryId];
        const held = await draftTransport(fixture.removalId, 1, ids);
        await reserveTransport(held, ids, ids);
        try {
          const scope = await resolveScopeForRemoval(ctx, sender.id);
          const legs = await loadTransportLegsByCategory(ctx, { feedstockIds: [], biocharProductIds: [], sampleIds: [] },
            scope.lineages, ["biochar"], sender.id);
          expect(legs.biocharTransportSentEarlier).toBe(false);
          expect(scope.lineages.map(lineage => lineage.delivery.id)).toContain(fixture.deliveryId);
          expect(aggregateBiocharTransportMassDistance(legs.biochar, legs.biocharTransportOwnedElsewhere).massDistanceTonneKm).toBe(0);
          const facts = await loadBatchesEmissionAutomaticFacts(ctx, [fixture.batchId], {
            removalId: sender.id, templatesByBatch: { [fixture.batchId]: tripTemplate },
          });
          const [holder] = await db.select().from(certifierRemovals).where(eq(certifierRemovals.id, fixture.removalId));
          const lines = deriveBatchEmissionLines({ ...facts[fixture.batchId], ...tripTemplate, problems: [], enrichmentComplete: true, entries: [] });
          expect(lines[0].records).toMatchObject({ count: 0, figure: { magnitude: "0" },
            heldDeliveryTrips: [{ deliveryId: fixture.deliveryId, deliveryCode: scope.lineages[0].delivery.code, removalId: holder.id, removalCode: holder.code, reason: "reserved" }] });
          const counted = deliveryComponentTrips(tripTemplate.lineSources, legs.biochar).map(trip => trip.deliveryId);
          expect(counted).toEqual([]);
          const attempt = await draftTransport(sender.id, 1, counted);
          await reserveTransport(attempt, ids, counted);
          await finalizeTransport(attempt);
          const [sent] = await db.select().from(certificationSubmissions).where(eq(certificationSubmissions.id, attempt.id));
          expect(sent).toMatchObject({ status: "submitted", payloadSnapshot: { semantic: { transportDeliveryIds: [] } } });
          const [trip] = await db.select().from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
          expect(trip).toMatchObject({ transportClaimedByRemovalId: null, transportReservedBySubmissionId: held.id });
          await rejectSubmissionAndReleaseProductionClaims(ctx, { submissionId: held.id, expectedLockedAt: held.lockedAt!, errorMessage: "fixture rejection" });
          const [released] = await db.select().from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
          expect(released.transportReservedBySubmissionId).toBeNull();
          await withTripMember(fixture, async next => {
            const nextScope = await resolveScopeForRemoval(ctx, next.id);
            const nextLegs = await loadTransportLegsByCategory(ctx, { feedstockIds: [], biocharProductIds: [], sampleIds: [] },
              nextScope.lineages, ["biochar"], next.id);
            expect(nextLegs.biochar.map(leg => leg.id)).toEqual(ids);
            expect(aggregateBiocharTransportMassDistance(nextLegs.biochar).massDistanceTonneKm).toBe(EXPECTED_TONNE_KM);
          });
        } finally {
          await db.update(deliveries).set({ transportReservedBySubmissionId: null }).where(and(
            eq(deliveries.organizationId, ctx.organizationId), eq(deliveries.id, fixture.deliveryId),
            eq(deliveries.transportReservedBySubmissionId, held.id),
          ));
        }
      });
    }, "none");
  });

  it("keeps both frozen product slices from one application and source run", async () => {
    await withTransportFixture(async (fixture) => {
      await db.update(deliveries).set({ transportClaimedByRemovalId: fixture.removalId }).where(eq(deliveries.id, fixture.deliveryId));
      const [product] = await db.insert(biocharProducts).values(await outputProductFixtureValues(db, {
        organizationId: TEST_ORG_ID,
        facilityId: fixture.facilityId,
        code: `BP-TRANSPORT-${crypto.randomUUID()}`,
        linkedProductionRunId: fixture.productionRunId,
        massKg: HALF_WET_KG,
        moistureContentPercent: 5,
      })).returning();
      try {
        await db.update(applicationOutputAllocations)
          .set({ wetMassKg: String(HALF_WET_KG), dryMassKg: String(HALF_DRY_KG) })
          .where(eq(applicationOutputAllocations.applicationId, fixture.applicationId));
        await db.insert(applicationOutputAllocations).values({
          organizationId: TEST_ORG_ID,
          applicationId: fixture.applicationId,
          deliveryLineId: fixture.deliveryLineId,
          biocharProductId: product.id,
          productionRunId: fixture.productionRunId,
          wetMassKg: String(HALF_WET_KG),
          dryMassKg: String(HALF_DRY_KG),
        });
        await db.update(deliveries).set({ distanceKmOverride: DISTANCE_KM })
          .where(eq(deliveries.id, fixture.deliveryId));

        const scope = await resolveScopeForRemoval(ctx, fixture.removalId);
        expect(scope.lineages).toHaveLength(2);
        expect(scope.lineages.map(lineage => lineage.biocharProduct?.id).sort())
          .toEqual([fixture.productId, product.id].sort());
        expect(scope.lineages.map(lineage => lineage.application.biocharAppliedTons))
          .toEqual([0.1, 0.1]);
        const sourceRun = scope.lineages[0].productionRun!;
        const accounting = buildMassAccounting(scope.lineages, [sourceRun]);
        const expectedAppliedDryKg = HALF_DRY_KG * 2;
        expect(accounting.runSummary.appliedDryKg).toBe(expectedAppliedDryKg);
        expect(accounting.attributionByRunId.get(fixture.productionRunId))
          .toBeCloseTo(expectedAppliedDryKg / sourceRun.biocharDryMassKg!);
        expect(accounting.runSummary.appliedDryKg).toBe(tonnesToKg(
          scope.memberBatches.reduce((total, batch) => total + batch.appliedDryWeightTons, 0),
        ));
        const legs = await loadTransportLegsByCategory(ctx, {
          feedstockIds: [], biocharProductIds: [fixture.productId, product.id], sampleIds: [],
        }, scope.lineages, ["biochar"], fixture.removalId);
        expect(legs.biochar).toHaveLength(1);
        expect(legs.biochar[0].loadMassKg).toBe(300);
        expect(aggregateBiocharTransportMassDistance(legs.biochar).massDistanceTonneKm)
          .toBe(EXPECTED_TONNE_KM);
      } finally {
        await db.delete(applicationOutputAllocations).where(eq(applicationOutputAllocations.biocharProductId, product.id));
        await deleteOutputProductFixtures(db, eq(biocharProducts.id, product.id));
      }
    });
  });

  it("keeps Removal tonne-km frozen after a later delivery, application and live mass edit", async () => {
    await withTransportFixture(async (fixture) => {
      // Leave stock for a later posting while retaining the original owned slice.
      await db.update(productionRuns).set({
        status: "complete", outputPostedAt: new Date("2026-06-13T12:00:00Z"), endTime: new Date("2026-06-13T12:00:00Z"),
        biocharOutputKg: PRODUCT_WET_KG, biocharDryMassKg: PRODUCT_DRY_KG,
      }).where(eq(productionRuns.id, fixture.productionRunId));
      await db.update(biocharProducts).set({
        massKg: PRODUCT_WET_KG, placedAt: new Date("2026-06-13T13:00:00Z"),
      }).where(eq(biocharProducts.id, fixture.productId));
      await db.update(orders).set({ quantityKg: PRODUCT_WET_KG })
        .where(eq(orders.id, fixture.orderId));
      await db.update(deliveries).set({ distanceKmOverride: DISTANCE_KM })
        .where(eq(deliveries.id, fixture.deliveryId));
      const { storageLocationId } = await preparePureOutputProductFixture(db, fixture.productId);
      const removalTransport = async () => {
        const scope = await resolveScopeForRemoval(ctx, fixture.removalId);
        expect(scope.lineages.map(lineage => lineage.application.id)).toEqual([fixture.applicationId]);
        const legs = await loadTransportLegsByCategory(ctx, {
          feedstockIds: [], biocharProductIds: [fixture.productId], sampleIds: [],
        }, scope.lineages, ["biochar"], fixture.removalId);
        return aggregateBiocharTransportMassDistance(legs.biochar).massDistanceTonneKm;
      };
      const before = await removalTransport();
      expect(before).toBe(EXPECTED_TONNE_KM);
      const idempotencyKey = crypto.randomUUID();
      try {
        const deliveredAt = new Date("2026-06-18T12:00:00Z");
        const preview = await previewOutputStock(ctx, {
          kind: "delivery", facilityId: fixture.facilityId, storageLocationId,
          occurredAt: deliveredAt.toISOString(), wetMassKg: HALF_WET_KG,
          moisturePercent: MOISTURE_PERCENT,
        });
        const [order] = await db.select().from(orders).where(eq(orders.id, fixture.orderId));
        const laterDelivery = await createDelivery(ctx, { vehicleId: fixture.vehicleId, facilityId: fixture.facilityId, code: `DL-FROZEN-${idempotencyKey.toUpperCase()}`, deliveryDate: deliveredAt, distanceKmOverride: LATER_DISTANCE_KM, basisFingerprint: preview.basisFingerprint, idempotencyKey, customerLocationId: order.customerLocationId, lines: [{ orderId: fixture.orderId, storageLocationId, deliveredWetMassKg: HALF_WET_KG, moisturePercent: MOISTURE_PERCENT }] });
        let laterApplicationId: string | null = null;
        try {
          const laterApplication = await createTestApplication(ctx, {
            code: `AP-FROZEN-${crypto.randomUUID().toUpperCase()}`, deliveryLineId: laterDelivery.lines[0].id,
            applicationDate: new Date("2026-06-19T12:00:00Z"),
            appliedWetMassKg: 100, fieldSizeHa: 1,
          });
          laterApplicationId = laterApplication.id;
          const [laterSlice] = await db.select().from(creditBatchApplications)
            .where(eq(creditBatchApplications.applicationId, laterApplication.id));
          expect(laterSlice).toMatchObject({
            creditBatchId: fixture.batchId, removalId: null, allocatedWetMassKg: HALF_WET_KG,
          });
          expect(await removalTransport()).toBe(before);

          // Simulate live-row drift without changing the owned allocation snapshot.
          await db.update(applications).set({ biocharAppliedTons: EDITED_APPLIED_TONS })
            .where(eq(applications.id, fixture.applicationId));
          expect(await removalTransport()).toBe(before);
        } finally {
          if (laterApplicationId) {
            await db.delete(creditBatchApplications)
              .where(eq(creditBatchApplications.applicationId, laterApplicationId));
          }
          await deleteOutputApplicationFixtures(db, eq(applications.deliveryLineId, laterDelivery.lines[0].id));
          await deleteOutputDeliveryFixtures(db, eq(deliveries.id, laterDelivery.id));
        }
      } finally {
        await db.delete(transportLegs).where(eq(transportLegs.entityId, fixture.productId));
      }
    }, "none");
  });

  it("holds a delivery without a vehicle on a single unfiltered owner", async () => {
    await withTransportFixture(async fixture => {
      await preparePureOutputProductFixture(db, fixture.productId);
      await db.update(deliveries).set({ vehicleId: null }).where(eq(deliveries.id, fixture.deliveryId));
      const sources = { owner: { scope: "operating", entryPolicy: "additive", origin: "reviewed", automaticSource: "delivery-transport" } } as const;
      const facts = await loadBatchesEmissionAutomaticFacts(ctx, [fixture.batchId], { templatesByBatch: { [fixture.batchId]: deliveryTransportTemplate(sources) } });
      expect(facts[fixture.batchId]).toMatchObject({ unownedDeliveryCounts: { missingVehicle: 1, unmappedType: 0 }, deliveryComponentFigures: { owner: { count: 0, magnitude: "0" } } });
      const legs = await loadBiocharDeliveryTransportLegs(ctx, { deliveryIds: [fixture.deliveryId], removalId: fixture.removalId, includeExcluded: true });
      expect(buildSubmissionLineageBlockers([], [], {}, [], undefined, { facilityId: fixture.facilityId, sources, legs }))
        .toMatchObject([{ kind: "deliveryVehicle", fixTarget: "deliveries", record: { id: fixture.deliveryId } }]);
    }, "none");
  });

  it.each([false, true])("limits a sent delivery lock to the claimed trip (claimed %s)", async claimed => {
    await withTransportFixture(async fixture => {
      const [delivery] = await db.update(deliveries).set({ vehicleId: null,
        transportClaimedByRemovalId: claimed ? fixture.removalId : null }).where(eq(deliveries.id, fixture.deliveryId)).returning();
      const assign = { vehicleId: fixture.vehicleId, expectedVersion: delivery.version };
      const view = (await getRecordLockViews(ctx, "delivery", [delivery.id]))[delivery.id];
      expect(view.level).toBe("sent");
      expect(!!view.canAssignDeliveryVehicle).toBe(!claimed);
      await expect(updateDelivery(ctx, delivery.id, { ...assign, code: "DL-OTHER" })).rejects.toMatchObject({ code: "certification_locked" });
      if (claimed) {
        await expect(updateDelivery(ctx, delivery.id, assign)).rejects.toMatchObject({ code: "certification_locked" });
        await db.update(deliveries).set({ vehicleId: fixture.vehicleId }).where(eq(deliveries.id, delivery.id));
      } else {
        await expect(updateDelivery(ctx, delivery.id, assign)).resolves.toMatchObject({ vehicleId: fixture.vehicleId });
      }
      const vehicle = (await getVehicle(ctx, fixture.vehicleId))!;
      const edit = updateVehicle(ctx, vehicle.id, { ...vehicle, vehicleType: "van" }, vehicle.version);
      if (claimed) await expect(edit).rejects.toMatchObject({ code: "certification_locked" });
      else await expect(edit).resolves.toMatchObject({ vehicleType: "van" });
    }, "removal");
  });

  it("allows a vehicle type edit when only a rejected attempt still reserves the delivery", async () => {
    await withTransportFixture(async fixture => {
      const ids = [fixture.deliveryId];
      const attempt = await draftTransport(fixture.removalId, 1, ids);
      await reserveTransport(attempt, ids, ids);
      await db.update(certificationSubmissions).set({ status: "rejected", lockedAt: null }).where(eq(certificationSubmissions.id, attempt.id));
      const vehicle = (await getVehicle(ctx, fixture.vehicleId))!;
      await expect(updateVehicle(ctx, vehicle.id, { ...vehicle, vehicleType: "van" }, vehicle.version))
        .resolves.toMatchObject({ vehicleType: "van" });
      // The stale reservation is still on the delivery; release it so fixture cleanup can drop the draft.
      await db.update(deliveries).set({ transportReservedBySubmissionId: null }).where(eq(deliveries.id, fixture.deliveryId));
    }, "none");
  });

  it.each(["remap", "retype"])("rebuilds its own submitted trip on the original component after a %s", async change => {
    await withTransportFixture(async fixture => {
      await db.update(deliveries).set({ distanceKmOverride: DISTANCE_KM }).where(eq(deliveries.id, fixture.deliveryId));
      const scope = { removalId: fixture.removalId, deliveryIds: [fixture.deliveryId] };
      const owner = { automaticSource: "delivery-transport", scope: "operating", origin: "reviewed", entryPolicy: "additive" } as const;
      const first = await loadBiocharDeliveryTransportLegs(ctx, scope);
      const snapshot = deliveryComponentTrips({ original: owner }, first);
      const attempt = await draftTransport(scope.removalId, 1, scope.deliveryIds, snapshot);
      await reserveTransport(attempt, scope.deliveryIds, scope.deliveryIds);
      const vehicle = (await getVehicle(ctx, fixture.vehicleId))!;
      const [delivery] = await db.select({ code: deliveries.code }).from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
      const [removal] = await db.select({ code: certifierRemovals.code }).from(certifierRemovals).where(eq(certifierRemovals.id, fixture.removalId));
      const message = `Delivery ${delivery.code} using this vehicle is in Removal ${removal.code}, so its type cannot change. Add a new vehicle for the other type.`;
      await expect(updateVehicle(ctx, vehicle.id, { ...vehicle, vehicleType: "van" }, vehicle.version))
        .rejects.toMatchObject({ code: "certification_locked", message,
          issues: [{ path: ["vehicleType"], code: "certification_locked", message }] });
      await finalizeTransport(attempt);
      // Model a changed fleet independently of the write guard tested above.
      if (change === "retype") await db.update(vehicles).set({ vehicleType: "van" }).where(eq(vehicles.id, vehicle.id));
      const sources = { original: { ...owner, vehicleTypes: ["trike"] }, other: { ...owner, vehicleTypes: ["truck"] } };
      const rebuilt = await loadBiocharDeliveryTransportLegs(ctx, scope);
      expect(deliveryComponentTrips(sources, rebuilt)).toEqual(snapshot);
      expect(deliveryComponentFigures(sources, rebuilt)).toEqual({
        '["trike"]': { count: 1, magnitude: String(EXPECTED_TONNE_KM) }, '["truck"]': { count: 0, magnitude: "0" },
      });
      expect(buildSubmissionLineageBlockers([], [], {}, ["biochar"], undefined, {
        sources, legs: rebuilt, facilityId: fixture.facilityId,
      })).toEqual([]);
    }, "none");
  });

  it("reserves a shared trip before POST and stamps only the exact attempt", async () => {
    await withTransportFixture(async fixture => {
      const deliveryIds = [fixture.deliveryId];
      const reserve = (row: TransportAttempt) => reserveTransport(row, deliveryIds, deliveryIds);
      await withTripMember(fixture, async other => {
        const first = await draftTransport(fixture.removalId, 1, deliveryIds);
        const rival = await draftTransport(other.id, 1, deliveryIds);
        const [trip] = await db.select({ code: deliveries.code }).from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
        const deliveryVersion = async () => {
          const [row] = await db.select({ version: deliveries.version }).from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
          return row.version;
        };
        await expect(reserveTransport(first, deliveryIds, [])).rejects.toMatchObject({
          code: "conflict", message: `The deliveries counted for transport have changed. Refresh the Removal review. Check ${trip.code}.`,
        });
        await reserve(first);
        const reservedVersion = await deliveryVersion();
        await reserve(first);
        expect(await deliveryVersion()).toBe(reservedVersion);
        await expect(reserve(rival)).rejects.toMatchObject({
          code: "conflict", message: `Another Removal is claiming delivery ${trip.code}. Refresh the Removal review before submitting.`,
        });
        await expect(finalizeTransport(rival)).rejects.toMatchObject({ code: "conflict" });
        const [rolledBack] = await db.select().from(certificationSubmissions).where(eq(certificationSubmissions.id, rival.id));
        expect(rolledBack.status).toBe("draft");
        await finalizeTransport(first);
        await expect(reserve(rival)).rejects.toMatchObject({
          code: "conflict", message: `The deliveries counted for transport have changed. Refresh the Removal review. Check ${trip.code}.`,
        });
        const retry = await draftTransport(fixture.removalId, 2, deliveryIds);
        await reserve(retry);
        await finalizeTransport(retry);
        const [delivery] = await db.select().from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
        expect(delivery).toMatchObject({ transportClaimedByRemovalId: fixture.removalId, transportReservedBySubmissionId: null });
      });
    }, "none");
  });

  it("resumes a frozen zero after the prior transport claim is released, but refuses a fresh zero", async () => {
    await withTransportFixture(async fixture => {
      const ids = [fixture.deliveryId];
      await withTripMember(fixture, async other => {
        const first = await draftTransport(fixture.removalId, 1, ids);
        await reserveTransport(first, ids, ids);
        await finalizeTransport(first);
        const interrupted = await draftTransport(other.id, 1, []);
        await reserveTransport(interrupted, ids, []);
        await db.update(certificationSubmissions).set({ metadata: { externalMutation: "possible" } })
          .where(eq(certificationSubmissions.id, interrupted.id));
        // Reproduce the claim release performed by deletion of the first Removal.
        await db.update(deliveries).set({ transportClaimedByRemovalId: null }).where(eq(deliveries.id, fixture.deliveryId));
        const fresh = await draftTransport(other.id, 2, []);
        await expect(reserveTransport(fresh, ids, [])).rejects.toMatchObject({ code: "conflict" });
        await reserveTransport(interrupted, ids, []);
        await finalizeTransport(interrupted);
        const [submission] = await db.select().from(certificationSubmissions).where(eq(certificationSubmissions.id, interrupted.id));
        expect(submission.status).toBe("submitted");
        const [delivery] = await db.select().from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
        expect(delivery).toMatchObject({ transportClaimedByRemovalId: null, transportReservedBySubmissionId: null });
      });
    }, "none");
  });

  it.each([ { counted: [] as string[] }, { counted: undefined } ])("refuses a replacement that drops its claimed trip (counted $counted)", async ({ counted }) => {
    await withTransportFixture(async fixture => {
      const ids = [fixture.deliveryId];
      const first = await draftTransport(fixture.removalId, 1, ids);
      await reserveTransport(first, ids, ids);
      await finalizeTransport(first);
      const replacement = await draftTransport(fixture.removalId, 2, counted);
      const [delivery] = await db.select().from(deliveries).where(eq(deliveries.id, fixture.deliveryId));
      await expect(reserveTransport(replacement, [], counted)).rejects.toMatchObject({
        code: "conflict",
        message: `This Removal already sent the transport for ${delivery.code}. Keep delivery transport in its template, then refresh the Removal review.`,
      });
    }, "none");
  });

  it("rejects direct edits to a saved biochar leg", async () => {
    await withTransportFixture(async (fixture) => {
      const [leg] = await db.insert(transportLegs).values({
        organizationId: TEST_ORG_ID, entityType: "biochar", entityId: fixture.productId,
        distanceKm: DISTANCE_KM, loadMassKg: HALF_WET_KG,
        transportMethodType: "road", calculationMethodType: "distance_based",
      }).returning();
      await expect(updateTransportLeg(ctx, leg.id, {
        expectedVersion: leg.version, distanceKm: DISTANCE_KM * 2,
      })).rejects.toThrow("Biochar transport is derived from deliveries");
      const [saved] = await db.select().from(transportLegs).where(eq(transportLegs.id, leg.id));
      expect(saved.distanceKm).toBe(DISTANCE_KM);
    }, "none");
  });
});
