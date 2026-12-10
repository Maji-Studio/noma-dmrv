import { cleanupFeedstockFixtureParents } from "../helpers/feedstock-fixture";
import { deleteOutputApplicationFixtures, deleteOutputDeliveryFixtures, deleteOutputProductFixtures } from "../helpers/output-contract-fixtures";
/**
 * Full Chain UI Smoke Test
 *
 * Single test that creates all 8 core entities through the browser UI
 * in one authenticated session, proving the entire traceability chain works:
 *
 * Facility → Reactor → Production Run → Order → Delivery → Application → Credit Batch → Sample
 * (Samples anchor on a credit batch — issue #309 — so the batch precedes them.)
 *
 * Uses seeded prerequisite data (supplier, feedstock type, customer, etc.)
 * from the auth fixtures.
 */
import { test, expect } from "./fixtures";
import {
  ACTION_LABEL_PREFIX,
  creditBatchRows,
  getCreatedActionCode,
  getListedActionCodes,
  waitForSideSheet,
  waitForSideSheetClose,
  selectEntity as selectEntityById,
  selectFirstCreditBatchProductionRun,
  selectFirstEntity,
  waitForFacilityHydration,
  waitForAppHydration,
} from "./fixtures/page-helpers";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { eq, ilike, inArray, or } from "drizzle-orm";
import * as schema from "../../src/db/schema";
import { fillStockMoisture } from "./helpers/stock-moisture";
import { chooseRunStatus } from "./helpers/run-status";
import { pickDeliveryOrder } from "./helpers/delivery-order";

// ============================================
// Full Chain Smoke Test
// ============================================

test.describe("Full Chain UI Smoke Test", () => {
  test("create all 8 core entities through the UI", async ({
    adminPage: page,
    seededData,
    cleanupTestData,
  }) => {
    void cleanupTestData;

    const runId = Date.now().toString(36);
    const uniq = (ids: string[]) => Array.from(new Set(ids));

    // Clean up chain-created facility (and its reactor) after the test
    // The seeded data cleanup only handles seeded entities, not UI-created ones
    test.setTimeout(90000);
    const cleanupChainCreatedEntities = async () => {
      const databaseUrl =
        process.env.DATABASE_URL ||
        "postgresql://postgres:postgres@localhost:5432/app_template_test";
      const pool = new Pool({ connectionString: databaseUrl });
      const db = drizzle(pool, { schema });
      try {
        await db.transaction(async (tx) => {
          const fieldIdentifierPrefix = `E2E-Field-${runId}`;
          const chainReactorIdentifier = `Chain Reactor ${runId}`;

          // Find chain-created facilities by name
          const chainFacilities = await tx
            .select({ id: schema.facilities.id })
            .from(schema.facilities)
            .where(ilike(schema.facilities.name, `Chain Facility ${runId}%`));
          const facilityIds = chainFacilities.map((f) => f.id);

          const chainReactorsByFacility = facilityIds.length
            ? await tx
                .select({ id: schema.reactors.id })
                .from(schema.reactors)
                .where(inArray(schema.reactors.facilityId, facilityIds))
            : [];
          const chainReactorsByIdentifier = await tx
            .select({ id: schema.reactors.id })
            .from(schema.reactors)
            .where(eq(schema.reactors.identifier, chainReactorIdentifier));
          const reactorIds = uniq([
            ...chainReactorsByFacility.map((r) => r.id),
            ...chainReactorsByIdentifier.map((r) => r.id),
          ]);

          const runsByFacility = facilityIds.length
            ? await tx
                .select({ id: schema.productionRuns.id })
                .from(schema.productionRuns)
                .where(inArray(schema.productionRuns.facilityId, facilityIds))
            : [];
          const runsByReactor = reactorIds.length
            ? await tx
                .select({ id: schema.productionRuns.id })
                .from(schema.productionRuns)
                .where(inArray(schema.productionRuns.reactorId, reactorIds))
            : [];
          const productionRunIds = uniq([
            ...runsByFacility.map((r) => r.id),
            ...runsByReactor.map((r) => r.id),
          ]);

          const appsByField = await tx
            .select({
              id: schema.applications.id,
              deliveryId: schema.deliveryLines.deliveryId,
            })
            .from(schema.applications).innerJoin(schema.deliveryLines, eq(schema.deliveryLines.id, schema.applications.deliveryLineId))
            .where(ilike(schema.applications.fieldIdentifier, `${fieldIdentifierPrefix}%`));

          const deliveriesByFacility = facilityIds.length
            ? await tx
                .select({ id: schema.deliveries.id, orderId: schema.deliveryLines.orderId })
                .from(schema.deliveries).innerJoin(schema.deliveryLines, eq(schema.deliveryLines.deliveryId, schema.deliveries.id))
                .where(inArray(schema.deliveries.facilityId, facilityIds))
            : [];
          const deliveryIdsFromFieldApps = uniq(
            appsByField.map((a) => a.deliveryId).filter((id): id is string => Boolean(id))
          );
          const deliveriesByFieldApps = deliveryIdsFromFieldApps.length
            ? await tx
                .select({ id: schema.deliveries.id, orderId: schema.deliveryLines.orderId })
                .from(schema.deliveries).innerJoin(schema.deliveryLines, eq(schema.deliveryLines.deliveryId, schema.deliveries.id))
                .where(inArray(schema.deliveries.id, deliveryIdsFromFieldApps))
            : [];

          const ordersByFacility = facilityIds.length
            ? await tx
                .select({ id: schema.orders.id })
                .from(schema.orders)
                .where(inArray(schema.orders.facilityId, facilityIds))
            : [];
          const orderIds = ordersByFacility.map((o) => o.id);

          const deliveriesByOrder = orderIds.length
            ? await tx
                .select({ id: schema.deliveries.id, orderId: schema.deliveryLines.orderId })
                .from(schema.deliveries).innerJoin(schema.deliveryLines, eq(schema.deliveryLines.deliveryId, schema.deliveries.id))
                .where(inArray(schema.deliveryLines.orderId, orderIds))
            : [];

          const deliveriesById = new Map<string, { id: string; orderId: string }>();
          for (const delivery of [
            ...deliveriesByFacility,
            ...deliveriesByFieldApps,
            ...deliveriesByOrder,
          ]) {
            deliveriesById.set(delivery.id, delivery);
          }
          const relatedOrderIds = uniq([
            ...orderIds,
            ...[...deliveriesByFacility, ...deliveriesByFieldApps, ...deliveriesByOrder]
              .map((delivery) => delivery.orderId)
              .filter((id): id is string => Boolean(id)),
          ]);
          const deliveriesByRelatedOrders = relatedOrderIds.length
            ? await tx
                .select({ id: schema.deliveries.id, orderId: schema.deliveryLines.orderId })
                .from(schema.deliveries).innerJoin(schema.deliveryLines, eq(schema.deliveryLines.deliveryId, schema.deliveries.id))
                .where(inArray(schema.deliveryLines.orderId, relatedOrderIds))
            : [];
          for (const delivery of deliveriesByRelatedOrders) {
            deliveriesById.set(delivery.id, delivery);
          }
          const allDeliveryIds = Array.from(deliveriesById.keys());

          const appsByDelivery = allDeliveryIds.length
            ? await tx
                .select({ id: schema.applications.id })
                .from(schema.applications).innerJoin(schema.deliveryLines, eq(schema.deliveryLines.id, schema.applications.deliveryLineId))
                .where(inArray(schema.deliveryLines.deliveryId, allDeliveryIds))
            : [];
          const applicationIds = uniq([
            ...appsByField.map((a) => a.id),
            ...appsByDelivery.map((a) => a.id),
          ]);

          const creditBatchLinks = productionRunIds.length
            ? await tx
                .select({ creditBatchId: schema.creditBatchProductionRuns.creditBatchId })
                .from(schema.creditBatchProductionRuns)
                .where(inArray(schema.creditBatchProductionRuns.productionRunId, productionRunIds))
            : [];
          const creditBatchesByFacility = facilityIds.length
            ? await tx
                .select({ id: schema.creditBatches.id })
                .from(schema.creditBatches)
                .where(inArray(schema.creditBatches.facilityId, facilityIds))
            : [];
          const creditBatchIds = uniq([
            ...creditBatchLinks.map((l) => l.creditBatchId),
            ...creditBatchesByFacility.map((cb) => cb.id),
          ]);

          const feedstocksByFacility = facilityIds.length
            ? await tx
                .select({ id: schema.feedstocks.id })
                .from(schema.feedstocks)
                .where(inArray(schema.feedstocks.facilityId, facilityIds))
            : [];
          const feedstockIds = feedstocksByFacility.map((f) => f.id);

          const biocharProductsByFacility = facilityIds.length
            ? await tx
                .select({ id: schema.biocharProducts.id })
                .from(schema.biocharProducts)
                .where(inArray(schema.biocharProducts.facilityId, facilityIds))
            : [];
          const biocharProductsByRun = productionRunIds.length
            ? await tx
                .select({ id: schema.biocharProducts.id })
                .from(schema.biocharProducts)
                .where(inArray(schema.biocharProducts.linkedProductionRunId, productionRunIds))
            : [];
          const biocharProductIds = uniq([
            ...biocharProductsByFacility.map((bp) => bp.id),
            ...biocharProductsByRun.map((bp) => bp.id),
          ]);

          const storageLocationRows = facilityIds.length
            ? await tx
                .select({ id: schema.storageLocations.id })
                .from(schema.storageLocations)
                .where(inArray(schema.storageLocations.facilityId, facilityIds))
            : [];
          const storageLocationIds = storageLocationRows.map((s) => s.id);

          const allEntityIds = uniq([
            ...facilityIds,
            ...reactorIds,
            ...productionRunIds,
            ...relatedOrderIds,
            ...allDeliveryIds,
            ...applicationIds,
            ...creditBatchIds,
            ...feedstockIds,
            ...biocharProductIds,
            ...storageLocationIds,
          ]);

          const documentRows = allEntityIds.length
            ? await tx
                .select({ id: schema.documents.id })
                .from(schema.documents)
                .where(inArray(schema.documents.entityId, allEntityIds))
            : [];
          const documentIds = documentRows.map((d) => d.id);

          if (allEntityIds.length) await tx.delete(schema.activityEvents).where(or(
            facilityIds.length ? inArray(schema.activityEvents.facilityId, facilityIds) : undefined,
            creditBatchIds.length ? inArray(schema.activityEvents.creditBatchId, creditBatchIds) : undefined,
            productionRunIds.length ? inArray(schema.activityEvents.productionRunId, productionRunIds) : undefined,
            allEntityIds.length ? inArray(schema.activityEvents.entityId, [...allEntityIds, ...documentIds]) : undefined,
          ));

          if (documentIds.length) {
            await tx
              .delete(schema.certifierDocumentUploads)
              .where(inArray(schema.certifierDocumentUploads.documentId, documentIds));
            await tx
              .delete(schema.documents)
              .where(inArray(schema.documents.id, documentIds));
          }

          if (applicationIds.length) {
            await tx
              .delete(schema.soilTemperatureMeasurements)
              .where(inArray(schema.soilTemperatureMeasurements.applicationId, applicationIds));
          }

          if (productionRunIds.length) {
            await tx
              .delete(schema.creditBatchProductionRuns)
              .where(inArray(schema.creditBatchProductionRuns.productionRunId, productionRunIds));
          }

          if (creditBatchIds.length) {
            // Samples anchor on the credit batch (issue #309) with a NO ACTION
            // FK — delete them before their batches.
            await tx
              .delete(schema.samples)
              .where(inArray(schema.samples.creditBatchId, creditBatchIds));
            await tx
              .delete(schema.creditBatchProductionRuns)
              .where(inArray(schema.creditBatchProductionRuns.creditBatchId, creditBatchIds));
            await tx
              .delete(schema.creditBatches)
              .where(inArray(schema.creditBatches.id, creditBatchIds));
          }

          if (applicationIds.length) {
            await deleteOutputApplicationFixtures(tx, inArray(schema.applications.id, applicationIds));
          }

          if (allDeliveryIds.length) {
            await deleteOutputDeliveryFixtures(tx, inArray(schema.deliveries.id, allDeliveryIds));
          }

          if (relatedOrderIds.length) {
            await tx
              .delete(schema.orders)
              .where(inArray(schema.orders.id, relatedOrderIds));
          }

          if (productionRunIds.length) {
            await tx
              .delete(schema.productionRunReadings)
              .where(inArray(schema.productionRunReadings.productionRunId, productionRunIds));
            await tx
              .delete(schema.productionSamples)
              .where(inArray(schema.productionSamples.productionRunId, productionRunIds));
            await tx
              .delete(schema.incidentReports)
              .where(inArray(schema.incidentReports.productionRunId, productionRunIds));
            await tx
              .delete(schema.productionRunFeedstocks)
              .where(inArray(schema.productionRunFeedstocks.productionRunId, productionRunIds));
          }

          if (biocharProductIds.length) {
            await deleteOutputProductFixtures(tx, inArray(schema.biocharProducts.id, biocharProductIds));
          }

          if (productionRunIds.length) {
            await tx
              .delete(schema.productionRuns)
              .where(inArray(schema.productionRuns.id, productionRunIds));
          }

          if (feedstockIds.length) {
            await tx
              .delete(schema.productionRunFeedstocks)
              .where(inArray(schema.productionRunFeedstocks.feedstockId, feedstockIds));
            await tx
              .delete(schema.feedstocks)
              .where(inArray(schema.feedstocks.id, feedstockIds));
            await cleanupFeedstockFixtureParents(tx);
          }


          if (reactorIds.length) {
            await tx
              .delete(schema.incidentReports)
              .where(inArray(schema.incidentReports.reactorId, reactorIds));
            await tx
              .delete(schema.reactors)
              .where(inArray(schema.reactors.id, reactorIds));
          }

          if (storageLocationIds.length) {
            await tx
              .delete(schema.storageLocations)
              .where(inArray(schema.storageLocations.id, storageLocationIds));
          }

          if (facilityIds.length) {
            // Reverse FK order: removals must go before ghg_statements
            // (removal.ghg_statement_id FKs it) and all certifier rows before
            // the facility.
            await tx
              .delete(schema.certifierRemovals)
              .where(inArray(schema.certifierRemovals.facilityId, facilityIds));
            await tx
              .delete(schema.certifierGhgStatements)
              .where(inArray(schema.certifierGhgStatements.facilityId, facilityIds));
            await tx
              .delete(schema.certifierProjects)
              .where(inArray(schema.certifierProjects.facilityId, facilityIds));
            await tx
              .delete(schema.facilities)
              .where(inArray(schema.facilities.id, facilityIds));
          }
        });
        await cleanupFeedstockFixtureParents(db);
      } finally {
        await pool.end();
      }
    };

    const today = new Date().toISOString().split("T")[0];
    const productionRunDate = "2025-06-15";

    try {
    // ─── 1. FACILITY ───────────────────────────────────────
    await test.step("Create facility", async () => {
      await page.goto("/facilities");
      await waitForAppHydration(page);

      await page.click('button:has-text("New facility")');
      await waitForSideSheet(page);
      const facilityDialog = page
        .getByRole("dialog")
        .filter({ has: page.getByRole("button", { name: "Create facility" }) });

      await page.fill('input[name="name"]', `Chain Facility ${runId}`);
      await page.fill('input[name="country"]', "Tanzania");
      await page.locator("#gps-latitude").fill("-8.3");
      await page.locator("#gps-longitude").fill("35.3");
      await facilityDialog
        .getByRole("combobox", { name: "Timezone" })
        .fill("Dar es Salaam");
      await page
        .getByRole("option", { name: "Africa/Dar es Salaam (UTC+3)" })
        .click();

      await facilityDialog
        .getByRole("button", { name: "Create facility" })
        .click();
      await facilityDialog.waitFor({ state: "hidden", timeout: 10000 });

      // Search for the new facility (list may be paginated). Scope to the list
      // card's heading — the sidebar FacilitySelector falls back to the first
      // facility, which is this one, so a bare getByText matches twice.
      const facilitySearch = page.getByRole("textbox", {
        name: "Search facilities",
      });
      await facilitySearch.fill(`Chain Facility ${runId}`);
      await page.waitForTimeout(500);
      await expect(
        page.getByRole("heading", { name: `Chain Facility ${runId}` }),
      ).toBeVisible({ timeout: 10000 });
    });

    // ─── 2. REACTOR ────────────────────────────────────────
    await test.step("Create reactor", async () => {
      await page.goto(`/reactors?facility=${seededData.facility.id}`);
      await waitForFacilityHydration(page, seededData.facility.name);

      await page.click('button:has-text("New reactor")');
      await waitForSideSheet(page);

      await page.fill('input[name="identifier"]', `Chain Reactor ${runId}`);
      await page.selectOption('select[name="reactorType"]', "fixed-bed");
      await page.fill('input[name="capacityTph"]', "500");

      await page.locator('[role="dialog"]').locator('button:has-text("Create reactor")').click();
      await waitForSideSheetClose(page);

      // Search for the new reactor (list may be paginated)
      const reactorSearch = page.getByPlaceholder(/search/i);
      await reactorSearch.fill(`Chain Reactor ${runId}`);
      await page.waitForTimeout(500);
      await expect(
        page.locator("table tbody tr").filter({ hasText: `Chain Reactor ${runId}` }).first()
      ).toBeVisible({ timeout: 10000 });
    });

    // ─── 3. PRODUCTION RUN ─────────────────────────────────
    await test.step("Create production run", async () => {
      await page.goto(`/production-runs?facility=${seededData.facility.id}`);
      await waitForFacilityHydration(page, seededData.facility.name);
      const existingRunCodes = await getListedActionCodes(page);

      await page.click('button:has-text("New production run")');
      await waitForSideSheet(page);

      await chooseRunStatus(page, "running");

      await selectEntityById(
        page,
        "Reactor",
        seededData.reactor.id,
        seededData.reactor.identifier
      );

      // Fill start date
      await page.fill('input[name="startDate"]', productionRunDate);
      await page.fill('input[name="startTime"]', "08:00");

      await selectEntityById(
        page,
        "Source Bin",
        seededData.feedstockStorageLocation.id,
        seededData.feedstockStorageLocation.name
      );
      await page.fill('input[name="feedstockDraws.0.wetMassKg"]', "50");
      await page.fill('input[name="feedstockMoisturePercent"]', "15");
      await selectEntityById(
        page,
        "Biochar Storage",
        seededData.biocharStorageLocation.id,
        seededData.biocharStorageLocation.name
      );
      await page.fill('input[name="biocharOutputKg"]', "10");
      await page.fill('input[name="biocharMoisturePercent"]', "10");

      await page.locator('[role="dialog"]').locator('button:has-text("Create production run")').click();
      await waitForSideSheetClose(page);
      const createdRunCode = await getCreatedActionCode(
        page,
        existingRunCodes,
      );

      await expect(async () => {
        await page
          .locator("tbody")
          .getByRole("button", {
            name: `${ACTION_LABEL_PREFIX}${createdRunCode}`,
            exact: true,
          })
          .click({ timeout: 5000 });
        await page
          .getByRole("menuitem", { name: "Edit" })
          .click({ timeout: 5000 });
      }).toPass({ timeout: 30000 });
      await waitForSideSheet(page);
      await page.fill('input[name="endDate"]', productionRunDate);
      await page.fill('input[name="endTime"]', "12:00");
      await chooseRunStatus(page, "complete");
      await page
        .locator('[role="dialog"]')
        .getByRole("button", { name: "Save changes" })
        .click();
      await waitForSideSheetClose(page);

      // Verify a row exists in the list
      await expect(
        page.locator("table tbody tr, [role='row']").first()
      ).toBeVisible({ timeout: 10000 });
    });

    // ─── 4. ORDER ──────────────────────────────────────────
    await test.step("Create order", async () => {
      await page.goto(`/orders?facility=${seededData.facility.id}`);
      await waitForFacilityHydration(page, seededData.facility.name);

      await page.click('button:has-text("New order")');
      await waitForSideSheet(page);

      await page.fill('input[name="orderDate"]', today);
      await selectEntityById(page, "Customer", seededData.customer.id, seededData.customer.name);

      // Wait for cascading customer location select
      await selectEntityById(page, "Customer location", seededData.customerLocation.id, seededData.customerLocation.name);

      // Orders select a formulation without reserving a bin.
      await selectEntityById(
        page,
        "Formulation", seededData.formulation.id, seededData.formulation.name
      );
      await page.selectOption('select[name="packaging"]', "loose");
      await page.fill('input[name="quantityKg"]', "100");

      await page.locator('[role="dialog"]').locator('button:has-text("Create order")').click();
      await waitForSideSheetClose(page);

      // Scope to the table body so the #264 customer-filter <select> options
      // (same names, hidden while collapsed) don't shadow the order-row cell.
      await expect(
        page
          .locator("table tbody")
          .getByText(seededData.customer.name, { exact: false })
          .first()
      ).toBeVisible({ timeout: 8000 });
    });

    // ─── 5. DELIVERY ───────────────────────────────────────
    await test.step("Create delivery", async () => {
      await page.goto(`/deliveries?facility=${seededData.facility.id}`);
      await waitForFacilityHydration(page, seededData.facility.name);

      await page.click('button:has-text("New delivery")');
      await waitForSideSheet(page);

      // Applications require a delivered delivery (issue #284)

      // Select the first available order (FormEntitySelect, not a native <select>)
      await pickDeliveryOrder(page, { location: seededData.customerLocation, bin: seededData.productStorageLocation });
      await selectEntityById(page, "Vehicle", seededData.vehicle.id, seededData.vehicle.name);

      await page.fill('input[name="lines.0.deliveredWetMassKg"]', "95");
      await fillStockMoisture(page, "delivery", "10");

      await page.locator('[role="dialog"]').locator('button:has-text("Create delivery")').click();
      await waitForSideSheetClose(page);

      await expect(
        page.locator("table tbody tr, [role='row']").first()
      ).toBeVisible({ timeout: 10000 });
    });

    // ─── 6. APPLICATION ────────────────────────────────────
    await test.step("Create application", async () => {
      await page.goto(`/applications?facility=${seededData.facility.id}`);
      await waitForFacilityHydration(page, seededData.facility.name);

      await page.click('button:has-text("New application")');
      await waitForSideSheet(page);

      await page.fill('input[name="applicationDate"]', today);

      // Select first delivery
      await selectFirstEntity(page, "Delivery");

      await page.fill('input[name="biocharAppliedKg"]', "50");
      await page.fill('input[name="fieldSizeHa"]', "2");
      await page.fill('input[name="fieldIdentifier"]', `E2E-Field-${runId}`);
      await page.fill('input[name="cropType"]', "maize");

      await page.locator('[role="dialog"]').locator('button:has-text("Create application")').click();
      await waitForSideSheetClose(page);

      await expect(
        page.locator("table tbody tr, [role='row']").first()
      ).toBeVisible({ timeout: 10000 });
    });

    // ─── 7. CREDIT BATCH ───────────────────────────────────
    await test.step("Create credit batch", async () => {
      await page.goto(`/credit-batches?facility=${seededData.facility.id}&view=list`);
      await waitForFacilityHydration(page, seededData.facility.name);

      await page.click('button:has-text("New credit batch")');
      await waitForSideSheet(page);

      await page.fill('input[name="startDate"]', productionRunDate);
      await page.fill('input[name="endDate"]', productionRunDate);

      await selectFirstCreditBatchProductionRun(page, seededData.feedstockType);

      await page.locator('[role="dialog"]').locator('button:has-text("Create credit batch")').click();
      await waitForSideSheetClose(page);

      await expect(creditBatchRows(page).first()).toBeVisible({ timeout: 10000 });
    });

    // ─── 8. SAMPLE ─────────────────────────────────────────
    // Samples anchor on a credit batch (issue #309), so the batch must exist
    // first — the sample is the last link in the chain.
    await test.step("Create Sample", async () => {
      await page.goto(`/lab-samples?facility=${seededData.facility.id}`);
      await waitForFacilityHydration(page, seededData.facility.name);

      await page.click('button:has-text("New Sample")');
      await waitForSideSheet(page);

      // Select the credit batch created above
      await selectFirstEntity(page, "Credit Batch");
      const samplingTime = page.locator('input[name="samplingTime"]');
      await expect(samplingTime).toBeEnabled();
      await expect(samplingTime).toHaveValue("");
      await samplingTime.fill(`${productionRunDate}T12:00`);

      // Fill carbon data
      await page.fill('input[name="totalCarbonPercent"]', "75");
      await page.fill('input[name="organicCarbonPercent"]', "70");

      await page.locator('[role="dialog"]').locator('button:has-text("Create Sample")').click();
      await waitForSideSheetClose(page);

      await expect(
        page.locator("table tbody tr, [role='row']").first()
      ).toBeVisible({ timeout: 10000 });
    });
    } finally {
      // Clean up chain-created entities regardless of test outcome
      await cleanupChainCreatedEntities();
    }
  });
});
