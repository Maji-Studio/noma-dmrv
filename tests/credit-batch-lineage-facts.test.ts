import { customerLocationFacilityDistances } from "@/db/schema";
import { feedstockFixtureValues, cleanupFeedstockFixtureParents } from "./helpers/feedstock-fixture";
import { insertOutputApplicationFixture } from "./helpers/output-contract-fixtures";
import { deleteOutputApplicationFixtures } from "./helpers/output-contract-fixtures";
import { outputProductFixtureValues, outputOrderFixtureValues, insertOutputDeliveryFixture, deleteOutputDeliveryFixtures, deleteOutputProductFixtures, deleteOutputFacilityFixtures } from "./helpers/output-contract-fixtures";
import { beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { getChainOfCustodyData } from "@/data-access/chain-of-custody";
import {
  applications,
  biocharProductSourceAllocations,
  biocharProducts,
  creditBatchApplications,
  creditBatchProductionRuns,
  creditBatches,
  customers,
  customerLocations,
  certificationSubmissions,
  certifierRemovals,
  deliveries,
  documents,
  facilities,
  feedstocks,
  feedstockTypes,
  orders,
  productionProcesses,
  productionRunFeedstocks,
  productionRuns,
  reactors,
  storageLocations,
} from "@/db/schema";
import { loadCreditBatchAccounting } from "@/data-access/credit-batch-accounting";
import { loadCreditBatchRollups } from "@/data-access/credit-batch-accounting";
import { getCreditBatchById } from "@/data-access/credit-batches";
import { listCreditBatchCertificationLinks } from "@/data-access/credit-batch-certification-links";
import {
  createRemovalWithCreditBatches,
  listProductionClaimDraftContenders,
} from "@/data-access/certifier-removals";
import { reconcileUnassignedCreditBatchApplicationSlices } from "@/data-access/credit-batch-application-slices";
import {
  getCreditBatchChainData,
  getCreditBatchChainGeoData,
} from "@/data-access/chain-of-custody-batch";
import { TEST_SITE_POSITION, ensureTestOrg, makeTestOrgContext, TEST_ORG_ID } from "./helpers/test-org";
import { NO_LINEAGE_FOR_SELECTED_RUN } from "@/lib/chain-of-custody/copy";

beforeAll(() => ensureTestOrg());

describe("credit batch accounting", () => {
  it("keeps multi-application Roll-up projections aligned behind one deep read", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const applicationIds: string[] = [];
    const removalIds: string[] = [];
    const [facility] = await db.insert(facilities).values({ ...TEST_SITE_POSITION, timezone: "UTC", organizationId: TEST_ORG_ID, code: `LF-F-${tag}`, name: `Lineage ${tag}` }).returning();
    const [sourceBin] = await db.insert(storageLocations).values({ organizationId: TEST_ORG_ID, facilityId: facility.id, code: `LF-SL-${tag}`, name: `Source ${tag}`, type: "biochar_bin" }).returning();
    const [reactor] = await db.insert(reactors).values({ organizationId: TEST_ORG_ID, facilityId: facility.id, code: `LF-R-${tag}`, identifier: `Lineage ${tag}`, reactorType: "fixed-bed" }).returning();
    const [feedstockType] = await db.insert(feedstockTypes).values({ usage: "pyrolysis", organizationId: TEST_ORG_ID, code: `LF-FT-${tag}`, name: `Lineage ${tag}`, category: "forestry" }).returning();
    const [process] = await db.insert(productionProcesses).values({ organizationId: TEST_ORG_ID, facilityId: facility.id, feedstockTypeId: feedstockType.id }).returning();
    const runs = await db.insert(productionRuns).values([1, 2].map((n) => ({ organizationId: TEST_ORG_ID, facilityId: facility.id, reactorId: reactor.id, code: `LF-PR${n}-${tag}`, startTime: new Date(`2026-07-0${n}T10:00:00Z`), feedstockMassDryKg: 2_400 * n, biocharDryMassKg: 100 * n }))).returning();
    const stocks = await db.insert(feedstocks).values(await feedstockFixtureValues(db, runs.map((run, n) => ({ organizationId: TEST_ORG_ID, facilityId: facility.id, feedstockTypeId: feedstockType.id, code: `LF-FS${n}-${tag}`, status: "complete" as const, massDryKg: 200 })))).returning();
    await db.insert(productionRunFeedstocks).values(runs.map((run, n) => ({ organizationId: TEST_ORG_ID, productionRunId: run.id, feedstockId: stocks[n].id, wetMassUsedKg: 100 })));
    const products = await db.insert(biocharProducts).values(await outputProductFixtureValues(db, runs.map((run, n) => ({ organizationId: TEST_ORG_ID, facilityId: facility.id, code: `LF-BP${n}-${tag}`, linkedProductionRunId: run.id, massKg: 100 })))).returning();
    const [multiRunProduct] = await db.insert(biocharProducts).values(await outputProductFixtureValues(db, { organizationId: TEST_ORG_ID, facilityId: facility.id, code: `LF-BPM-${tag}`, sourceBiocharStorageLocationId: sourceBin.id, linkedProductionRunId: null, massKg: 400 })).returning();
    const allocationRows = await db.insert(biocharProductSourceAllocations).values([
      { organizationId: TEST_ORG_ID, biocharProductId: multiRunProduct.id, productionRunId: runs[0].id, sourceStorageLocationId: sourceBin.id, allocatedWetMassKg: 50, allocatedDryMassKg: 40 },
      { organizationId: TEST_ORG_ID, biocharProductId: multiRunProduct.id, productionRunId: runs[1].id, sourceStorageLocationId: sourceBin.id, allocatedWetMassKg: 150, allocatedDryMassKg: 60 },
    ]).returning();
    const [customer] = await db.insert(customers).values({ organizationId: TEST_ORG_ID, code: `LF-C-${tag}`, name: `Lineage ${tag}` }).returning();
    const [location] = await db.insert(customerLocations).values({ ...TEST_SITE_POSITION, organizationId: TEST_ORG_ID, customerId: customer.id, name: `Lineage destination ${tag}` }).returning();
    await db.insert(customerLocationFacilityDistances).values({ organizationId: TEST_ORG_ID, locationId: location.id, facilityId: facility.id, distanceKm: 15, distanceSource: "manual" });
    const ordersRows = await db.insert(orders).values(await outputOrderFixtureValues(db, products.map((product, n) => ({ organizationId: TEST_ORG_ID, facilityId: facility.id, customerId: customer.id, customerLocationId: location.id, biocharProductId: product.id, code: `LF-O${n}-${tag}`, orderDate: new Date("2026-07-03"), quantityKg: 100, packaging: "loose" as const })))).returning();
    const deliveryRows = await insertOutputDeliveryFixture(db, [
      { organizationId: TEST_ORG_ID, facilityId: facility.id, orderId: ordersRows[1].id, biocharProductId: products[0].id, code: `LF-D1-${tag}`, distanceKmOverride: 7, deliveryDate: new Date("2026-07-04"), deliveredWetMassKg: 1_000, massDryKg: 500 },
      { organizationId: TEST_ORG_ID, facilityId: facility.id, orderId: ordersRows[1].id, code: `LF-D2-${tag}`, deliveryDate: new Date("2026-07-04"), deliveredWetMassKg: 2_000, massDryKg: 1_500 },
    ], row => row);
    await db.insert(documents).values({ organizationId: TEST_ORG_ID,
      entityType: "delivery", entityId: deliveryRows[0].id, documentType: "delivery_receipt",
      uploadStatus: "uploaded", fileName: "receipt.pdf", fileUrl: "https://example.test/receipt.pdf",
    });
    const appRows = await insertOutputApplicationFixture(db, deliveryRows.map((delivery, n) => ({ fieldSizeHa: 1, organizationId: TEST_ORG_ID, deliveryId: delivery.id, code: `LF-A${n}-${tag}`, applicationDate: new Date(`2026-08-1${n}T00:00:00Z`), biocharAppliedTons: n + 1, biocharAppliedDryTons: n + 0.5 })), row => row);
    const [multiRunOrder] = await db.insert(orders).values(await outputOrderFixtureValues(db, { organizationId: TEST_ORG_ID, facilityId: facility.id, customerId: customer.id, customerLocationId: location.id, biocharProductId: multiRunProduct.id, code: `LF-OM-${tag}`, orderDate: new Date("2026-07-03"), quantityKg: 400, packaging: "loose" })).returning();
    const [multiRunDelivery] = await insertOutputDeliveryFixture(db, { organizationId: TEST_ORG_ID, facilityId: facility.id, orderId: multiRunOrder.id, biocharProductId: multiRunProduct.id, code: `LF-DM-${tag}`, deliveryDate: new Date("2026-07-04"), deliveredWetMassKg: 4_000, massDryKg: 2_000 }, row => row);
    const [multiRunApplication] = await insertOutputApplicationFixture(db, { fieldSizeHa: 1, organizationId: TEST_ORG_ID, deliveryId: multiRunDelivery.id, code: `LF-AM-${tag}`, applicationDate: new Date("2026-08-12T00:00:00Z"), biocharAppliedTons: 4, biocharAppliedDryTons: 2 }, row => row);
    const [batch] = await db.insert(creditBatches).values({ organizationId: TEST_ORG_ID, facilityId: facility.id, feedstockTypeId: feedstockType.id, productionProcessId: process.id, code: `LF-CB-${tag}`, startDate: "2026-07-01", endDate: "2026-07-31" }).returning();
    await db.insert(creditBatchProductionRuns).values(runs.map((run) => ({ organizationId: TEST_ORG_ID, creditBatchId: batch.id, productionRunId: run.id })));
    await db.insert(creditBatchApplications).values([
      { organizationId: TEST_ORG_ID, creditBatchId: batch.id, applicationId: appRows[0].id, allocatedWetMassKg: 1_000, allocatedDryMassKg: 500 },
      { organizationId: TEST_ORG_ID, creditBatchId: batch.id, applicationId: appRows[1].id, allocatedWetMassKg: 2_000, allocatedDryMassKg: 1_500 },
      { organizationId: TEST_ORG_ID, creditBatchId: batch.id, applicationId: multiRunApplication.id, allocatedWetMassKg: 4_000, allocatedDryMassKg: 2_000 },
    ]);
    applicationIds.push(
      ...appRows.map((application) => application.id),
      multiRunApplication.id,
    );

    try {
      const accounting = (
        await loadCreditBatchAccounting(makeTestOrgContext(), [batch.id])
      )[batch.id];
      const facts = accounting.lineageFacts;
      const detail = await getCreditBatchById(makeTestOrgContext(), batch.id, { skipPreview: true });
      const chain = await getCreditBatchChainData(makeTestOrgContext(), batch.id);
      for (const [index, application] of appRows.entries()) {
        const applicationChain = await getChainOfCustodyData(makeTestOrgContext(), application.id);
        expect(applicationChain.delivery.proofOfDeliveryCount).toBe(index === 0 ? 1 : 0);
      }
      expect(facts.applications.find((application) => application.id === appRows[0].id)?.delivery).toMatchObject({
        customerLocationId: location.id,
        recordedDistanceKm: 15,
        distanceKmOverride: 7,
        status: deliveryRows[0].status,
        proofOfDeliveryCount: 1,
      });
      expect(facts.applications.find((application) => application.id === appRows[1].id)?.delivery).toMatchObject({
        customerLocationId: location.id, recordedDistanceKm: 15,
      });
      expect(facts.applications.find((application) => application.id === multiRunApplication.id)?.delivery.customerLocationId).toBe(location.id);
      expect(facts.productionRunIds).toHaveLength(2);
      expect(facts.runs.map((run) => run.feedstockMassDryKg).sort((a, b) => Number(a) - Number(b))).toEqual([2_400, 4_800]);
      expect(facts.applicationIds).toHaveLength(3);
      expect(facts.appliedWeightTons).toBe(7);
      expect(
        facts.applications.find((application) => application.id === appRows[0].id)
          ?.biocharProduct.id,
      ).toBe(products[0].id);
      expect(
        facts.applications.find((application) => application.id === appRows[1].id)
          ?.biocharProduct.id,
      ).toBe(products[1].id);
      const multiRunSlices = facts.applications.filter(
        (application) => application.id === multiRunApplication.id,
      );
      expect(multiRunSlices).toHaveLength(2);
      expect(
        multiRunSlices
          .map((application) => ({
            runId: application.biocharProduct.linkedProductionRunId,
            wetTons: application.biocharAppliedTons,
            dryTons: application.biocharAppliedDryTons,
          }))
          .sort((left, right) => left.runId.localeCompare(right.runId)),
      ).toEqual(
        [
          { runId: runs[0].id, wetTons: 1.6, dryTons: 0.8 },
          { runId: runs[1].id, wetTons: 2.4, dryTons: 1.2 },
        ].sort((left, right) => left.runId.localeCompare(right.runId)),
      );
      expect(detail?.applicationIds.sort()).toEqual(facts.applicationIds.sort());
      expect(detail?.productionRunIds.sort()).toEqual(facts.productionRunIds.sort());
      expect(detail?.appliedWeightTons).toBe(facts.appliedWeightTons);
      expect(accounting.appliedWeightTons).toBe(facts.appliedWeightTons);
      expect(accounting.feedstockType).toEqual({
        id: feedstockType.id,
        name: feedstockType.name,
        usage: "pyrolysis",
        isometricFeedstockTypeId: null,
      });
      expect(accounting.co2ePreview.co2eStoredTonnes).toBeNull();
      // No Removal holds an application yet: the net's stored side names all three (#1779).
      expect(accounting.co2ePreview.heldCo2eStoredTonnes).toBeNull();
      expect(accounting.co2ePreview.notInRemoval).toEqual({ applicationIds: [...appRows.map((row) => row.id), multiRunApplication.id].sort(), co2eStoredTonnes: null, allOutside: true });
      expect(
        chain.lineages.filter(
          (lineage) => lineage.applicationId === multiRunApplication.id,
        ).map((lineage) => lineage.chain.productionRun?.id).sort(),
      ).toEqual(runs.map((run) => run.id).sort());
      expect(chain.sankey.columns.length).toBeGreaterThan(0);

      // The map's Run filter narrows the geo roll-up to the same lineages the
      // Flow and Sankey show, instead of plotting the whole batch.
      const geoEntityIds = (
        geo: Awaited<ReturnType<typeof getCreditBatchChainGeoData>>,
        kind: string,
      ) =>
        [...new Set(geo.nodes.filter((node) => node.kind === kind).map((node) => node.entityId))].sort();
      const wholeBatchGeo = await getCreditBatchChainGeoData(makeTestOrgContext(), batch.id);
      expect(geoEntityIds(wholeBatchGeo, "productionRun")).toEqual(runs.map((run) => run.id).sort());
      for (const run of runs) {
        const runGeo = await getCreditBatchChainGeoData(makeTestOrgContext(), batch.id, { productionRunId: run.id });
        expect(geoEntityIds(runGeo, "productionRun")).toEqual([run.id]);
        expect(geoEntityIds(runGeo, "application")).toEqual(
          [...new Set(chain.lineages.filter((lineage) => lineage.chain.productionRun?.id === run.id).map((lineage) => lineage.applicationId))].sort(),
        );
      }
      const unrelatedRunGeo = await getCreditBatchChainGeoData(makeTestOrgContext(), batch.id, { productionRunId: crypto.randomUUID() });
      expect(unrelatedRunGeo.nodes).toEqual([]);
      expect(unrelatedRunGeo.warnings).toEqual([NO_LINEAGE_FOR_SELECTED_RUN]);

      const ctx = makeTestOrgContext();
      const foreignCtx = {
        ...ctx,
        organizationId: `org-foreign-${tag}`,
      };
      await expect(
        loadCreditBatchRollups(foreignCtx, [batch.id]),
      ).resolves.toEqual({});
      const slicesBeforeForeignWrite = await db
        .select({
          applicationId: creditBatchApplications.applicationId,
          allocatedWetMassKg: creditBatchApplications.allocatedWetMassKg,
          allocatedDryMassKg: creditBatchApplications.allocatedDryMassKg,
          removalId: creditBatchApplications.removalId,
        })
        .from(creditBatchApplications)
        .where(eq(creditBatchApplications.creditBatchId, batch.id));
      await db.transaction((tx) =>
        reconcileUnassignedCreditBatchApplicationSlices(foreignCtx, tx, {
          applicationIds: [appRows[0].id],
        }),
      );
      const slicesAfterForeignWrite = await db
        .select({
          applicationId: creditBatchApplications.applicationId,
          allocatedWetMassKg: creditBatchApplications.allocatedWetMassKg,
          allocatedDryMassKg: creditBatchApplications.allocatedDryMassKg,
          removalId: creditBatchApplications.removalId,
        })
        .from(creditBatchApplications)
        .where(eq(creditBatchApplications.creditBatchId, batch.id));
      expect(slicesAfterForeignWrite).toEqual(slicesBeforeForeignWrite);
      await expect(
        createRemovalWithCreditBatches(foreignCtx, facility.id, [batch.id]),
      ).rejects.toThrow("Facility was not found.");
      const firstRemovalId = await createRemovalWithCreditBatches(
        ctx,
        facility.id,
        [batch.id],
      );
      removalIds.push(firstRemovalId);
      const firstFrozen = (
        await loadCreditBatchRollups(ctx, [batch.id], {
          removalId: firstRemovalId,
        })
      )[batch.id].lineageFacts;
      const [laterApplication] = await insertOutputApplicationFixture(db, {
          fieldSizeHa: 1,
          organizationId: TEST_ORG_ID,
          deliveryId: deliveryRows[0].id,
          code: `LF-A-LATER-${tag}`,
          applicationDate: new Date("2026-06-20T00:00:00Z"),
          biocharAppliedTons: 0.25,
          biocharAppliedDryTons: 0.125,
        }, row => row);
      applicationIds.push(laterApplication.id);
      await db.transaction((tx) =>
        reconcileUnassignedCreditBatchApplicationSlices(ctx, tx, {
          applicationIds: [laterApplication.id],
        }),
      );
      // The first Removal holds the first three; only the later application is outside one.
      const heldSplit = (await loadCreditBatchAccounting(ctx, [batch.id]))[batch.id].co2ePreview;
      expect(heldSplit.notInRemoval.applicationIds).toEqual([laterApplication.id]);
      expect(heldSplit.notInRemoval.allOutside).toBe(false);
      const secondRemovalId = await createRemovalWithCreditBatches(
        ctx,
        facility.id,
        [batch.id],
      );
      removalIds.push(secondRemovalId);
      const firstAfterSecond = (
        await loadCreditBatchRollups(ctx, [batch.id], {
          removalId: firstRemovalId,
        })
      )[batch.id].lineageFacts;
      const secondFrozen = (
        await loadCreditBatchRollups(ctx, [batch.id], {
          removalId: secondRemovalId,
        })
      )[batch.id].lineageFacts;
      expect(firstAfterSecond.applicationIds).toEqual(firstFrozen.applicationIds);
      expect(firstAfterSecond.appliedWeightTons).toBe(firstFrozen.appliedWeightTons);
      expect(secondFrozen.applicationIds).toEqual([laterApplication.id]);
      expect(secondFrozen.appliedWeightTons).toBe(0.25);

      const draftRows = await db
        .insert(certificationSubmissions)
        .values([
          {
            organizationId: TEST_ORG_ID,
            provider: "isometric" as const,
            submissionType: "removal",
            localEntityType: "removal",
            localEntityId: firstRemovalId,
            version: 1,
            status: "draft" as const,
            createdAt: new Date("2026-08-01T00:00:00Z"),
            lockedAt: new Date(),
          },
          {
            organizationId: TEST_ORG_ID,
            provider: "isometric" as const,
            submissionType: "removal",
            localEntityType: "removal",
            localEntityId: secondRemovalId,
            version: 1,
            status: "draft" as const,
            createdAt: new Date("2026-08-02T00:00:00Z"),
            lockedAt: new Date(),
          },
        ])
        .returning({ id: certificationSubmissions.id });
      const contenders = await listProductionClaimDraftContenders(ctx, [batch.id]);
      expect(contenders.map((contender) => contender.removalId)).toEqual([
        secondRemovalId,
        firstRemovalId,
      ]);
      const certificationLinks = await listCreditBatchCertificationLinks(ctx, [
        batch.id,
      ]);
      expect(
        certificationLinks.map((link) => link.removalId).sort(),
      ).toEqual([firstRemovalId, secondRemovalId].sort());
      await db.delete(certificationSubmissions).where(
        inArray(
          certificationSubmissions.id,
          draftRows.map((row) => row.id),
        ),
      );
    } finally {
      await db.delete(certificationSubmissions).where(
        inArray(certificationSubmissions.localEntityId, removalIds),
      );
      await db.delete(creditBatchApplications).where(eq(creditBatchApplications.creditBatchId, batch.id));
      await db.delete(certifierRemovals).where(inArray(certifierRemovals.id, removalIds));
      await db.delete(creditBatchProductionRuns).where(eq(creditBatchProductionRuns.creditBatchId, batch.id));
      await db.delete(creditBatches).where(eq(creditBatches.id, batch.id));
      await deleteOutputApplicationFixtures(db, inArray(applications.id, applicationIds));
      await db.delete(documents).where(eq(documents.entityId, deliveryRows[0].id));
      await deleteOutputDeliveryFixtures(db, inArray(deliveries.id, [...deliveryRows.map((row) => row.id), multiRunDelivery.id]));
      await db.delete(orders).where(inArray(orders.id, [...ordersRows.map((row) => row.id), multiRunOrder.id]));
      await db.delete(biocharProductSourceAllocations).where(inArray(biocharProductSourceAllocations.id, allocationRows.map((row) => row.id)));
      await deleteOutputProductFixtures(db, inArray(biocharProducts.id, [...products.map((row) => row.id), multiRunProduct.id]));
      await db.delete(productionRunFeedstocks).where(inArray(productionRunFeedstocks.productionRunId, runs.map((row) => row.id)));
      await db.delete(feedstocks).where(inArray(feedstocks.id, stocks.map((row) => row.id)));
      await cleanupFeedstockFixtureParents(db);
      await db.delete(productionRuns).where(inArray(productionRuns.id, runs.map((row) => row.id)));
      await db.delete(productionProcesses).where(eq(productionProcesses.id, process.id));
      await db.delete(reactors).where(eq(reactors.id, reactor.id));
      await db.delete(customerLocations).where(eq(customerLocations.id, location.id));
      await db.delete(customers).where(eq(customers.id, customer.id));
      await db.delete(feedstockTypes).where(eq(feedstockTypes.id, feedstockType.id));
      await db.delete(storageLocations).where(eq(storageLocations.id, sourceBin.id));
      await deleteOutputFacilityFixtures(db, eq(facilities.id, facility.id));
    }
  });
});
